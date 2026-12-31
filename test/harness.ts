// Shared helpers of the suite: HTTP into the Worker, WebSocket clients that keep
// every frame, the pairing steps, and rows written through env.DB. Nothing here sleeps: a wait is a promise that
// resolves when the frame it names arrives.
import {
  createExecutionContext,
  evictDurableObject,
  runInDurableObject,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { expect, TestRunner, vi } from "vitest";
import { ERRORS } from "../public/js/shared/errors.js";
import { APP_ERRORS } from "../public/js/shared/errors-app.js";
import { DRAWS, SCREEN_STATE } from "../public/js/shared/session.js";
import { MARKER, PROBLEM_TYPE, problem } from "../src/shared/contract/errors.ts";
import { ENTRIES, LATER } from "../src/shared/contract/index.ts";
import { seatFrameOut } from "../src/shared/contract/join.ts";
import { phoneFrameOut, screenFrameOut } from "../src/shared/contract/pairing.ts";
import { isRaw, type RouteEntry } from "../src/shared/contract/route.ts";
import { DEMO_ITEMS } from "../src/shared/demo-catalog.ts";
import type { BatchDb, Statement } from "../src/worker/auth/db.ts";
import worker from "../src/worker/index.ts";
import { screenStub } from "../src/worker/stubs.ts";
import "./query-plan.ts";

/** The demo account's ids in list order. */
export const DEMO_IDS = Object.values(DEMO_ITEMS).map((i) => i.id);
export const ORIGIN = "http://localhost:8787";
export const PROTOCOL_PREFIX = "ms-powerpoint:ofv|u|";

export interface Reply<T = Record<string, unknown>> {
  status: number;
  headers: Headers;
  body: T;
}

export interface ApiOptions {
  method?: string;
  /** JSON-encoded unless it is a string, which is sent as is. */
  body?: unknown;
  /** Bearer credential: a screen's sid or a phone's pid. */
  auth?: string;
  /** Defaults to the Worker's own origin; null sends none. */
  origin?: string | null;
  contentType?: string | null;
  headers?: Record<string, string>;
  /** CF-Connecting-IP. A non-loopback address turns TEST_TIMING's rate-limit relaxation off (src/worker/auth/local.ts). */
  ip?: string;
  /** Worker vars changed for this call alone; routes through the Worker's fetch with `{ ...env, ...vars }`. Only a var no Durable Object reads. */
  vars?: Record<string, string>;
}

// ---- The contract (src/shared/contract/) --------------------------------------------------------------------------
// Every answer of the Worker and every frame of its sockets is held to it, so a test of anything is also a test that
// the backend has not left it.

/** The routes the Worker itself answers; everything else is a page. */
const DYNAMIC = /^\/(api|f|b|p|x|auth|yt|j)\/|^\/fo\/ping$/;
const TABLE = ENTRIES.map((entry) => ({ entry, pattern: new URLPattern({ pathname: entry.path }) }));
const statusOf = (code: string): number | undefined =>
  ({ ...ERRORS, ...APP_ERRORS })[code as keyof typeof ERRORS]?.status;

/** The entry for a request, or null where there is none to hold it to. */
function entryFor(method: string, path: string): RouteEntry | null {
  const found = TABLE.find(
    (t) => (t.entry.methods as readonly string[]).includes(method) && t.pattern.test({ pathname: path }),
  );
  return found?.entry ?? null;
}

/** Noted on the running test, for the check that every `used` answer was seen (vitest.config.ts). */
function seen(entry: RouteEntry, status: number): void {
  const test = TestRunner.getCurrentTest();
  if (!test) return;
  const meta = test.meta as { contract?: string[] };
  meta.contract ??= [];
  meta.contract.push(`${entry.methods[0]} ${entry.path} ${status}`);
}

/** Why `answer` leaves the contract, or null when it keeps to it. */
async function departure(request: Request, sent: string | null, answer: Response): Promise<string | null> {
  const url = new URL(request.url);
  const { method } = request;
  // The only 301 is the move to PUBLIC_ORIGIN, made before any route.
  if (!DYNAMIC.test(url.pathname) || answer.status === 301) return null;
  const entry = entryFor(method, url.pathname);
  if (!entry) {
    const unknown = answer.status === 404 || answer.status === 405;
    return unknown || LATER.some((later) => later.test(url.pathname)) ? null : "a route with no entry";
  }
  const type = answer.headers.get("Content-Type") ?? "";
  const good = entry.answers[answer.status];
  if (good && !type.startsWith(PROBLEM_TYPE)) {
    seen(entry, answer.status);
    if (sent !== null) {
      const body = entry.body?.safeParse(JSON.parse(sent === "" ? "{}" : sent));
      if (body && !body.success) return `the request body: ${body.error.message}`;
    }
    const query = entry.query?.safeParse(Object.fromEntries(url.searchParams));
    if (query && !query.success) return `the query: ${query.error.message}`;
    if (isRaw(good) || method === "HEAD") return null;
    if (!type.startsWith("application/json")) return `status ${answer.status} is not JSON`;
    if (answer.headers.get(MARKER.name) !== MARKER.value) return `no ${MARKER.name} header`;
    const parsed = good.safeParse(await answer.clone().json());
    return parsed.success ? null : `the answer: ${parsed.error.message}`;
  }
  if (method === "HEAD") {
    const declared = entry.errors.some((code) => statusOf(code) === answer.status);
    return declared ? null : `status ${answer.status} is not declared`;
  }
  if (!type.startsWith(PROBLEM_TYPE)) return `status ${answer.status} is not declared`;
  const body = problem.safeParse(await answer.clone().json());
  if (!body.success) return `the refusal: ${body.error.message}`;
  const { code, status } = body.data;
  if (!(entry.errors as readonly string[]).includes(code)) return `the code ${code} is not declared`;
  return status === answer.status && statusOf(code) === status ? null : `${code} with status ${answer.status}`;
}

/** The one way into the Worker's fetch for the suite. */
export async function call(request: Request, vars?: Record<string, string>): Promise<Response> {
  // Read before the Worker does: a body is read once. Only a JSON body has a schema.
  const json = request.headers.get("Content-Type")?.startsWith("application/json");
  const sent = json && request.body ? await request.clone().text() : null;
  const answer = await raw(request, vars);
  // A body the Worker refused to read whole is no page's request.
  const why = await departure(request, answer.ok ? sent : null, answer);
  if (why) throw new Error(`contract: ${request.method} ${new URL(request.url).pathname}: ${why}`);
  return answer;
}

/** The Worker as the platform calls it. A var override cannot reach a Durable Object, which reads its own env. */
async function raw(request: Request, vars?: Record<string, string>): Promise<Response> {
  if (!vars) return exports.default.fetch(request);
  const ctx = createExecutionContext();
  const res = await worker.fetch(request as Request<unknown, IncomingRequestCfProperties>, { ...env, ...vars }, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

export function request(path: string, o: ApiOptions = {}): Request {
  const method = o.method ?? (o.body === undefined ? "GET" : "POST");
  const headers: Record<string, string> = { ...o.headers };
  const origin = o.origin === undefined ? ORIGIN : o.origin;
  if (origin !== null) headers.Origin = origin;
  const type = o.contentType === undefined ? "application/json" : o.contentType;
  if (type !== null && method !== "GET") headers["Content-Type"] = type;
  if (o.auth) headers.Authorization = `Bearer ${o.auth}`;
  if (o.ip) headers["CF-Connecting-IP"] = o.ip;
  const body = method === "GET" ? undefined : typeof o.body === "string" ? o.body : JSON.stringify(o.body ?? {});
  return new Request(`${ORIGIN}${path}`, { method, headers, ...(body === undefined ? {} : { body }) });
}

/** A request and its whole answer, the body parsed when it is JSON. */
export async function api<T = Record<string, unknown>>(path: string, o: ApiOptions = {}): Promise<Reply<T>> {
  const res = await call(request(path, o), o.vars);
  const text = await res.text();
  const json = res.headers.get("Content-Type")?.includes("json") && text !== "";
  return { status: res.status, headers: res.headers, body: (json ? JSON.parse(text) : text) as T };
}

/** A link fetch that reports a redirect instead of following it. */
export const fetchLink = (url: string, init: RequestInit = {}): Promise<Response> =>
  call(new Request(url, { redirect: "manual", ...init }));

export const problemOf = async (res: Response) => (await res.json()) as { status: number; code: string };

export interface Frame {
  v: number;
  t: string;
  [key: string]: unknown;
}

/** A screen or phone view as a frame carries it; tests read it by field and the shape differs by state. */
// biome-ignore lint/suspicious/noExplicitAny: read by field across every view shape
export type View = Record<string, any>;

/** A WebSocket that records every frame, so a test can wait for one that already arrived. */
export class Sock {
  readonly frames: Frame[] = [];
  closed: { code: number; reason: string } | null = null;
  private readonly wake = new Set<() => void>();
  /** A frame outside the contract, which fails the next wait and the close. */
  private broke: Error | null = null;

  constructor(
    private readonly ws: WebSocket,
    frames: typeof screenFrameOut | typeof phoneFrameOut | typeof seatFrameOut | null = null,
  ) {
    ws.accept();
    ws.addEventListener("message", (e) => {
      const frame = JSON.parse(String(e.data)) as Frame;
      const parsed = frames?.safeParse(frame);
      if (parsed && !parsed.success) this.broke ??= new Error(`contract: frame ${frame.t}: ${parsed.error.message}`);
      this.frames.push(frame);
      this.notify();
    });
    ws.addEventListener("close", (e) => {
      this.closed = { code: e.code, reason: e.reason };
      this.notify();
    });
  }

  private notify(): void {
    for (const w of [...this.wake]) w();
  }

  send(frame: Record<string, unknown> | string): void {
    this.ws.send(typeof frame === "string" ? frame : JSON.stringify({ v: 1, ...frame }));
  }

  /** Resolves with `read()` once it is non-null. The timer only turns a missing frame into a readable failure. */
  private until<T>(read: () => T | null, what: string, ms: number): Promise<T> {
    return new Promise((resolve, reject) => {
      const check = () => {
        if (this.broke) {
          done();
          return reject(this.broke);
        }
        const got = read();
        if (got === null) return;
        done();
        resolve(got);
      };
      const timer = setTimeout(() => {
        done();
        reject(new Error(`${what}: not seen in ${ms} ms; frames ${JSON.stringify(this.frames)}`));
      }, ms);
      const done = () => {
        clearTimeout(timer);
        this.wake.delete(check);
      };
      this.wake.add(check);
      check();
    });
  }

  /** The first frame, past or future, that matches; `from` skips the frames before that index (`frames.length` as a mark). */
  waitFor(match: (f: Frame) => boolean, ms = 5000, from = 0): Promise<Frame> {
    return this.until(() => this.frames.slice(from).find(match) ?? null, "waitFor", ms);
  }

  stateWhere(match: (view: View) => boolean, ms = 5000, from = 0): Promise<Frame> {
    return this.waitFor((f) => f.t === "state" && match(f.view as View), ms, from);
  }

  waitClosed(ms = 5000): Promise<{ code: number; reason: string }> {
    return this.until(() => this.closed, "waitClosed", ms);
  }

  close(): void {
    this.ws.close();
    if (this.broke) throw this.broke;
  }
}

/** An upgrade through the Worker. Refused ones come back as their status in the error. */
export async function openSocket(path: string, o: { origin?: string | null; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { Upgrade: "websocket", ...o.headers };
  const origin = o.origin === undefined ? ORIGIN : o.origin;
  if (origin !== null) headers.Origin = origin;
  const res = await call(new Request(`${ORIGIN}${path}`, { headers }));
  if (res.status !== 101 || !res.webSocket) throw new Error(`upgrade refused: ${res.status} ${await res.text()}`);
  const frames = path.startsWith("/api/screen/")
    ? screenFrameOut
    : path.startsWith("/api/pair/")
      ? phoneFrameOut
      : path.startsWith("/j/")
        ? seatFrameOut
        : null;
  return new Sock(res.webSocket, frames);
}

export interface Screen {
  sid: string;
  ref: string;
  code: string;
}

const refOf = (credential: string) => credential.split(".")[0] as string;

/** A screen and its first code, read by polling (which issues one when none is fresh). */
export async function screen(mode: "demo" | "live" = "demo", ip?: string): Promise<Screen> {
  const created = await api<{ sid: string }>("/api/screens", { body: { mode }, ...(ip ? { ip } : {}) });
  if (created.status !== 201) throw new Error(`create failed: ${created.status} ${JSON.stringify(created.body)}`);
  const { sid } = created.body;
  const state = await api<{ code: { code: string } }>(SCREEN_STATE, { auth: sid, ...(ip ? { ip } : {}) });
  return { sid, ref: refOf(sid), code: state.body.code.code };
}

/** The screen's authenticated socket, open once it has shown its first state; `can`: what its page says it can draw. */
export async function screenSocket(sid: string, can = `&${DRAWS}`): Promise<Sock> {
  const sock = await openSocket(`/api/screen/ws?ref=${refOf(sid)}${can}`);
  sock.send({ t: "hello", sid });
  await sock.stateWhere(() => true);
  return sock;
}

export async function phoneSocket(pid: string): Promise<Sock> {
  const sock = await openSocket(`/api/pair/ws?ref=${refOf(pid)}`);
  sock.send({ t: "hello", pid });
  await sock.stateWhere(() => true);
  return sock;
}

export interface Claimed {
  pid: string;
  match: string | null;
  choices: string[] | null;
  kind: string;
  needsAuth: boolean;
}

export const claim = (code: string, kind: "owner" | "guest" = "owner", o: ApiOptions = {}) =>
  api<Claimed>("/api/claim", { body: { code, kind }, ...o });

/** A claim that must land: the pairing every later step starts from. */
export async function pair(code: string, kind: "owner" | "guest" = "owner"): Promise<Claimed> {
  const claimed = await claim(code, kind);
  if (claimed.status !== 200) throw new Error(`claim failed: ${claimed.status} ${JSON.stringify(claimed.body)}`);
  return claimed.body;
}

/** The number and the choices of an open pick (`openPick`). */
export const PICK = { match: "42", wrong: "17", choices: ["17", "42", "85"] };
/** Makes a claim what the build before this one stored: its phone has yet to pick the number. The object wakes to it. */
export async function openPick(ref: string): Promise<void> {
  await runInDurableObject(screenObject(ref), (_, { storage }) => {
    const m = storage.kv.get<{ pairing: object | null }>("machine");
    if (!m?.pairing) throw new Error("openPick: nothing is claimed");
    storage.kv.put("machine", {
      ...m,
      pairing: { ...m.pairing, match: PICK.match, choices: PICK.choices, confirmed: false },
    });
  });
  await evictDurableObject(screenObject(ref));
}
export const pick = (pid: string, choice: string): Promise<Reply> => api("/api/match", { body: { choice }, auth: pid });

export const files = (pid: string) => api<{ items: { id: string; kind: string }[] }>("/api/files", { auth: pid });

export const approve = (pid: string, ids: string[], staged: string[] = []) =>
  api("/api/approve", { body: { ids, staged }, auth: pid });

export interface Links {
  protocol: string | null;
  download: string | null;
  pdf: string | null;
  view: string | null;
  bundle?: string;
}

/** The https URL inside the protocol link (or the PDF link) a screen was given. */
export const urlOf = (links: Partial<Links>): string =>
  (links.protocol ?? links.pdf ?? "").replace(PROTOCOL_PREFIX, "");

/** The poll path's mint, `POST /api/screen/link`, for the session the screen's view shows (none: 0, no session's). */
export async function links(sid: string, purpose: string, item?: number) {
  const { approvedAt } = (await api<{ approvedAt: number | null }>(SCREEN_STATE, { auth: sid })).body;
  return api<{ links: Links }>("/api/screen/link", {
    body: { purpose, ...(item === undefined ? {} : { item }), approvedAt: approvedAt ?? 0 },
    auth: sid,
  });
}

/** A demo screen and phone paired and `ids` approved over the poll path: no socket anywhere. */
export async function approvePolled(ids = [DEMO_ITEMS.deck.id]) {
  const scr = await screen("demo");
  const { pid } = await pair(scr.code);
  await files(pid);
  const approved = await approve(pid, ids);
  expect(approved.status).toBe(200);
  return { scr, pid, approved };
}

/** A screen with `bytes` added and presented by a guest phone, and its first link (a live deck stands in the page and asks for none). */
export async function opened(bytes: Uint8Array, name: string, o: { mode?: "demo" | "live" } = {}) {
  const scr = await screen(o.mode ?? "live");
  const sock = await screenSocket(scr.sid);
  const { pid } = await pair(scr.code, "guest");
  const res = await stagePut(pid, bytes, { name });
  expect([res.status, res.body.state], JSON.stringify(res.body)).toEqual([200, "ready"]);
  const presented = await approve(pid, [], [res.fileId as string]);
  expect(presented.status, JSON.stringify(presented.body)).toBe(200);
  const inPage = o.mode !== "demo" && (presented.body as View).items[0].show === "deck";
  const got = inPage
    ? (await links(scr.sid, "protocol", 0)).body.links
    : ((await sock.waitFor((f) => f.t === "open")).links as Links);
  return { scr, sock, pid, links: got, url: got.view ?? urlOf(got) };
}

/** Moves `Date` (the Worker and its Durable Objects share this isolate) ahead of the current time by `ms`; cumulative until the case ends. */
export function later(ms: number): void {
  const now = Date.now();
  if (!vi.isFakeTimers()) vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now + ms);
}

let ipSeq = 0;
/** A fresh non-loopback address, so a rate limit counts this case alone. */
export const freshIp = () => `198.51.${100 + Math.floor(++ipSeq / 250)}.${(ipSeq % 250) + 1}`;

/** A raw upgrade: refused ones come back as their status, accepted ones are closed. */
export async function upgrade(path: string, o: { origin?: string | null; ip?: string; plain?: boolean } = {}) {
  const headers: Record<string, string> = {};
  if (!o.plain) headers.Upgrade = "websocket";
  if (o.origin !== null) headers.Origin = o.origin ?? ORIGIN;
  if (o.ip) headers["CF-Connecting-IP"] = o.ip;
  const res = await call(new Request(`${ORIGIN}${path}`, { headers }));
  if (res.webSocket) {
    res.webSocket.accept();
    res.webSocket.close();
  } else await res.text();
  return res.status;
}

export interface Approved {
  scr: Screen;
  screenSock: Sock;
  pid: string;
  /** The https link inside the `ms-powerpoint:ofv|u|` URI the screen received. */
  url: string;
  links: Links;
}

/** A demo screen and phone paired, `ids` approved, and the first `open` frame received. */
export async function approveDemo(ids: string[] = [DEMO_ITEMS.deck.id]): Promise<Approved> {
  const scr = await screen("demo");
  const screenSock = await screenSocket(scr.sid);
  const { pid } = await pair(scr.code);
  await files(pid);
  const approved = await approve(pid, ids);
  if (approved.status !== 200) throw new Error(`approve failed: ${approved.status}`);
  const open = await screenSock.waitFor((f) => f.t === "open");
  const got = open.links as Links;
  return { scr, screenSock, pid, url: urlOf(got), links: got };
}

export interface Staged {
  /** The failing step's status, or the complete answer's. */
  status: number;
  /** The failing step's problem body, or the complete answer (`state` is `ready` or `refused`). */
  body: { code?: string; state?: string; file?: { id: string; status: string; refusal?: string } };
  /** Set once the create passed. */
  fileId?: string;
  uploadId?: string;
}

/**
 * One file through the phone's multipart upload: create under `/api/stage` (the fingerprint is the bytes plus a nonce, so
 * two sends of the same bytes are two files), its one part, then complete. Stops at the first step that fails.
 */
export async function stagePut(
  pid: string,
  bytes: Uint8Array,
  o: { name?: string; vars?: Record<string, string>; ip?: string; fingerprint?: string } = {},
): Promise<Staged> {
  const body = JSON.stringify({
    name: o.name ?? "Talk.pdf",
    bytes: bytes.length,
    fingerprint: o.fingerprint ?? (await hex(`${await hex(bytes)}${token(8)}`)),
  });
  // A request handed straight to the Worker under changed vars carries no Content-Length of its own.
  const made = await api<{ uploadId: string; fileId: string; code?: string }>("/api/stage", {
    body,
    auth: pid,
    ...(o.vars ? { vars: o.vars, headers: { "Content-Length": String(new TextEncoder().encode(body).length) } } : {}),
  });
  // 200: a create already open under this fingerprint.
  if (made.status !== 201 && made.status !== 200) return { status: made.status, body: made.body };
  const { uploadId, fileId } = made.body;
  const part = await call(
    new Request(`${ORIGIN}/api/stage/${uploadId}/parts/1`, {
      method: "PUT",
      headers: { Origin: ORIGIN, Authorization: `Bearer ${pid}`, "Content-Type": "application/octet-stream" },
      body: bytes,
    }),
  );
  if (part.status !== 200) return { status: part.status, body: await part.json(), fileId, uploadId };
  await part.text();
  const done = await api<Staged["body"]>(`/api/stage/${uploadId}/complete`, {
    body: {},
    auth: pid,
    ...(o.ip ? { ip: o.ip } : {}),
  });
  return { status: done.status, body: done.body, fileId, uploadId };
}

/** Runs `fn` with the convert switch on (a guest phone may then stage a deck); the row goes whatever `fn` does. */
export async function withConvertOn<T>(fn: () => Promise<T>): Promise<T> {
  await d1("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('convert', 'on', 0)");
  try {
    return await fn();
  } finally {
    await d1("DELETE FROM setting WHERE key = 'convert'");
  }
}

/** The Screen object behind a ref, for `runInDurableObject` and `runDurableObjectAlarm`. */
export const screenObject = (ref: string) => screenStub(env, ref);

/**
 * This Screen's own D1 from here on, until the object restarts: `slow` answers nothing while it stays so, `down` fails
 * every call, `deaf` does the work and then fails, as when the answer is lost on its way.
 */
export async function screenDb(ref: string, first: "slow" | "down" | "deaf") {
  const db: { mode: "up" | "slow" | "down" | "deaf"; calls: number } = { mode: first, calls: 0 };
  const through = async <T>(run: () => Promise<T>): Promise<T> => {
    db.calls++;
    while (db.mode === "slow") await new Promise((r) => setTimeout(r, 5));
    if (db.mode === "down") throw new Error("D1 is down");
    const got = await run();
    if (db.mode === "deaf") throw new Error("the answer was lost");
    return got;
  };
  await runInDurableObject(screenObject(ref), (instance) => {
    const held = instance as unknown as { env: { DB: BatchDb } };
    const real = held.env.DB;
    const inner = new WeakMap<Statement, Statement>();
    const wrap = (s: Statement): Statement => {
      const w: Statement = {
        bind: (...values) => wrap(s.bind(...values)),
        first: <T>() => through(() => s.first<T>()),
        run: () => through(() => s.run()),
        all: <T>() => through(() => s.all<T>()),
      };
      inner.set(w, s);
      return w;
    };
    const DB: BatchDb = {
      prepare: (sql) => wrap(real.prepare(sql)),
      batch: (list) => through(() => real.batch(list.map((s) => inner.get(s) as Statement))),
    };
    Object.assign(instance, { env: { ...held.env, DB } });
  });
  return db;
}

/** How many audit and metric records this Screen still keeps for D1. */
export const recordsKept = (ref: string): Promise<number> =>
  runInDurableObject(
    screenObject(ref),
    (_, state) => [...state.storage.kv.list()].filter(([key]) => key.startsWith("record:")).length,
  );

/** Waits until D1 has every record of this Screen: they are on their way when a call answers, not in it yet. */
export const recorded = (ref: string): Promise<void> =>
  vi.waitFor(async () => expect(await recordsKept(ref)).toBe(0), { timeout: 5000, interval: 5 });

// Rows written through env.DB.

export const hex = async (v: string | Uint8Array) =>
  [
    ...new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        typeof v === "string" ? new TextEncoder().encode(v) : (v as Uint8Array<ArrayBuffer>),
      ),
    ),
  ]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
const token = (bytes: number) =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(bytes))))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

export async function d1(sql: string, ...binds: unknown[]): Promise<Record<string, unknown>[]> {
  const { results } = await env.DB.prepare(sql)
    .bind(...binds)
    .all();
  return results as Record<string, unknown>[];
}

let seq = 0;
/** An email member, with any extra app_user columns, and one live session; more sessions come from `session`. */
export async function member(
  // Lowercase, as email_norm is: a request for this address normalizes to the same row.
  email = `m${++seq}-${token(6)}@example.test`.toLowerCase(),
  columns: Record<string, string | number> = {},
) {
  const id = token(16);
  const now = Date.now();
  const row: Record<string, string | number> = {
    id,
    tid: "email",
    oid: id,
    email,
    email_norm: email,
    created_at: now,
    last_seen_at: now,
    ...columns,
  };
  await d1(
    `INSERT INTO app_user (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row)
      .map(() => "?")
      .join(", ")})`,
    ...Object.values(row),
  );
  return { id, email, sid: await session(id) };
}

/**
 * The ADMIN_EMAILS member (email_norm is unique), with a new session each call: by default a fresh proof from a
 * passkey registered `passkeyAge` ms ago, which passes the admin step-up. `proof` replaces the session's method and
 * `reauthAt` its proof time.
 */
export async function admin(o: { passkeyAge?: number; proof?: string; reauthAt?: number | null } = {}) {
  const email = "admin@example.test";
  const [row] = await d1("SELECT id FROM app_user WHERE email_norm = ?", email);
  const id = (row?.id as string | undefined) ?? (await member(email)).id;
  const credential = crypto.randomUUID();
  await d1(
    "INSERT INTO passkey (id, user_id, public_key, sign_count, backed_up, name, created_at) VALUES (?, ?, x'00', 0, 1, 'Passkey', ?)",
    credential,
    id,
    Date.now() - (o.passkeyAge ?? 2 * 86_400_000),
  );
  return {
    id,
    sid: await session(id, o.reauthAt === undefined ? Date.now() : o.reauthAt, o.proof ?? `passkey:${credential}`),
  };
}

/** A phone session for `userId`; returns the cookie value. */
export async function session(userId: string, reauthAt: number | null = Date.now(), method = "code"): Promise<string> {
  const value = token(32);
  const now = Date.now();
  await d1(
    "INSERT INTO phone_session (id_hash, user_id, created_at, last_seen_at, expires_at, public_id, method, label, reauth_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'Safari on iPhone', ?)",
    await hex(value),
    userId,
    now,
    now,
    now + 86_400_000,
    token(16),
    method,
    reauthAt,
  );
  return value;
}

export const cookie = (value: string) => ({ headers: { Cookie: `__Host-bloop_sid=${value}` } });

export async function r2Has(bucket: "GUEST_FILES" | "LIBRARY", key: string): Promise<boolean> {
  return (await env[bucket].head(key)) !== null;
}

/** The `setting` rows the Worker reads for the launch mode; TEST_TIMING turns its 30 s cache off. */
export async function setLaunchMode(mode: "preview" | "open", lockout = false): Promise<void> {
  await d1("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('launch_mode', ?, 0)", mode);
  await d1("DELETE FROM setting WHERE key = 'preview_lockout'");
  if (lockout) await d1("INSERT INTO setting (key, value, updated_at) VALUES ('preview_lockout', '1', 0)");
}

/** Every console line the Worker writes from now on, for SITE-03; undone by `vi.restoreAllMocks()`. */
export function logs(): { lines: string[]; text(): string } {
  const lines: string[] = [];
  const keep = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
  vi.spyOn(console, "log").mockImplementation(keep);
  vi.spyOn(console, "error").mockImplementation(keep);
  return { lines, text: () => lines.join("\n") };
}
