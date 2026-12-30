// The pages against the contract (src/shared/contract/): every API path they name is in it, the gallery's answers fit
// its schemas, and the remote sends what it says. Project `node`.
import { readdirSync, readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { ERRORS } from "../public/js/shared/errors.js";
import { PROBLEM_TYPE } from "../src/shared/contract/errors.ts";
import { ENTRIES, LATER } from "../src/shared/contract/index.ts";
import { phoneFrameOut, screenFrameOut } from "../src/shared/contract/pairing.ts";
import { HIDE_REASONS, NAME_ANSWERS } from "../src/shared/contract/public.ts";
import { isRaw, type RouteEntry } from "../src/shared/contract/route.ts";
import { NAMES_MAX } from "../src/shared/public/names.ts";
import { stepDays } from "../src/worker/public/gate.ts";

/** A browser module, loaded by URL: this project is type-checked without the DOM library. */
// biome-ignore lint/suspicious/noExplicitAny: the gallery's states are untyped data
const browser = (file: string): Promise<any> =>
  import(/* @vite-ignore */ new URL(`../public/${file}`, import.meta.url).href);

const matches = (path: string, pattern: string) => new URLPattern({ pathname: pattern }).test({ pathname: path });
/** A path a page builds, where `x` stands for whatever it puts there: an id, or the name of an action. */
const builds = (path: string, entry: RouteEntry) => {
  const [named, told] = [path.split("/"), entry.path.split("/")];
  return named.length === told.length && named.every((part, i) => part === "x" || matches(part, told[i] as string));
};
const entryFor = (method: string, path: string) =>
  ENTRIES.find((e) => (e.methods as readonly string[]).includes(method) && matches(path, e.path));

describe("the pages' paths", () => {
  it("every API path named under public/js has an entry, or is still to come", () => {
    const root = "public/js";
    const files = readdirSync(root, { recursive: true })
      .map(String)
      .filter((f) => f.endsWith(".js") && !f.startsWith("vendor"));
    const named = files.flatMap((f) =>
      [...String(readFileSync(`${root}/${f}`, "utf8")).matchAll(/["'`](\/api\/(?:\$\{[^}]*\}|[\w./-])*)/g)].map((m) =>
        (m[1] as string).replace(/\$\{[^}]*\}/g, "x"),
      ),
    );
    expect(named.length).toBeGreaterThan(50);
    const unknown = named.filter(
      (p) => !ENTRIES.some((e) => matches(p, e.path) || builds(p, e)) && !LATER.some((l) => l.test(p)),
    );
    expect([...new Set(unknown)]).toEqual([]);
  });
});

/** What a handler of the gallery is asked with: enough for the ones that read their body. */
const ASKED: Record<string, object> = {
  "POST /api/control": { item: "demo-deck", page: 1, present: false, seq: 1 },
  "POST /api/screens": { mode: "live" },
  "POST /api/screen/link": { purpose: "view", item: 0, approvedAt: 1 },
  "POST /api/stage": { name: "a.pdf", bytes: 5, fingerprint: "a".repeat(64) },
  "POST /api/uploads": { name: "a.pdf", bytes: 5, fingerprint: "a".repeat(64) },
  "POST /api/library/trash/delete": { all: true },
  "POST /api/library/links": { url: "https://www.vevox.com/" },
  "POST /api/library/folders": { name: "New Folder" },
  "POST /api/library/move": { files: [], to: null },
};

interface Stub {
  id: string;
  api?: Record<string, (body: unknown, query: URLSearchParams) => unknown>;
  frames?: (url: string) => { t: string }[];
}
type Reply = { status: number; body: { code?: string }; headers: Record<string, string> };

function departure(method: string, path: string, reply: Reply): string | null {
  // The states of a network that answers in bloop's place.
  if (reply.headers["X-Bloop"] === "0") return null;
  // So are the codes a page makes itself when no answer of bloop's comes: no status, so the Worker cannot send one.
  if ((ERRORS as Record<string, { status: number }>)[reply.body.code ?? ""]?.status === 0) return null;
  const entry = entryFor(method, path);
  if (!entry) return LATER.some((l) => l.test(path)) ? null : "no entry";
  if (reply.status >= 300 || reply.headers["Content-Type"] === PROBLEM_TYPE) {
    const code = reply.body.code ?? "";
    return (entry.errors as readonly string[]).includes(code) ? null : `the code ${code} is not declared`;
  }
  const answer = Object.values(entry.answers)[0];
  if (!answer || isRaw(answer)) return null;
  const parsed = answer.safeParse(reply.body);
  return parsed.success ? null : parsed.error.message;
}

describe("the gallery", () => {
  let states: Stub[] = [];
  beforeAll(async () => {
    Object.assign(globalThis, { location: new URL("http://localhost:8787/dev/states.html") });
    states = (await browser("dev/fixtures.js")).STATES;
  });

  it("offers the reasons for a Hide that the contract names", async () => {
    expect((await browser("js/core/copy-public.js")).PUBLIC.hideReasons).toEqual(HIDE_REASONS);
  });

  it("has words for every answer about a name, and says how many names there can be", async () => {
    const { PAGE } = await browser("js/core/copy-page.js");
    expect(Object.keys(PAGE.name)).toEqual(expect.arrayContaining([...NAME_ANSWERS]));
    for (const line of [PAGE.namesMax, PAGE.name.full()]) expect(line).toContain(` ${NAMES_MAX} addresses`);
  });

  it("asks for every step a public pages' switch waits for, and names each", async () => {
    const { GATES } = await browser("js/core/copy-gates.js");
    const named = GATES.flatMap((g: { steps: object }) => Object.keys(g.steps));
    expect(named).toEqual(Object.keys(stepDays({})));
  });

  it("answers as the contract says, in every state", async () => {
    const wrong = new Set<string>();
    let checked = 0;
    for (const state of states) {
      // Reads first, as a page does: the gallery's library takes a write once its tree has been read.
      const read = ([key]: [string, unknown]) => (key.startsWith("GET ") ? 0 : 1);
      // A state whose tree hangs or is refused shows no library to write to.
      let noTree = false;
      for (const [key, handler] of Object.entries(state.api ?? {}).sort((a, b) => read(a) - read(b))) {
        const [method = "", path = ""] = key.split(" ");
        // A raw answer's handler fetches a picture or a file: no schema to hold it to.
        if (Object.values(entryFor(method, path)?.answers ?? {}).every(isRaw)) continue;
        if (noTree && method !== "GET" && path.startsWith("/api/library/")) continue;
        const reply = await Promise.race([
          Promise.resolve(handler(ASKED[key] ?? (method === "PATCH" ? { name: "New" } : {}), new URLSearchParams())),
          new Promise((resolve) => setImmediate(resolve, null)),
        ]);
        if (key === "GET /api/library/tree") noTree = (reply as Reply | null)?.status !== 200;
        if (typeof reply !== "object" || reply === null) continue;
        const why = departure(method, path, reply as Reply);
        checked += 1;
        if (why) wrong.add(`${state.id} ${key}: ${why}`);
      }
      for (const [url, schema] of [
        ["/api/screen/ws", screenFrameOut],
        ["/api/pair/ws", phoneFrameOut],
      ] as const) {
        // A state is one surface's: its frames are read by the socket its page opens.
        const own = state.id.startsWith("s-") ? "/api/screen/ws" : "/api/pair/ws";
        if (url !== own) continue;
        for (const frame of state.frames?.(url) ?? []) {
          const parsed = schema.safeParse({ v: 1, ...frame });
          checked += 1;
          if (!parsed.success) wrong.add(`${state.id} frame ${frame.t}: ${parsed.error.message}`);
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
    expect([...wrong]).toEqual([]);
  });

  /** The page's own fetch wrapper over the gallery's stub, which answers `view` to whatever it admits. */
  async function stubbed(route: string, view: unknown) {
    const { installStubs, ok } = await browser("dev/stubs.js");
    const sent: unknown[] = [];
    const area = { clear() {}, setItem() {} };
    const win = {
      setTimeout,
      location: new URL("http://localhost:8787/a"),
      sessionStorage: area,
      localStorage: area,
      WebSocket: null,
      fetch: null as unknown as typeof fetch,
    };
    const wiring = {
      api: {
        [route]: (body: unknown) => {
          sent.push(body);
          return ok(view);
        },
      },
    };
    installStubs(win, wiring, () => Promise.reject(new Error("no network")));
    const { createApi } = await browser("js/core/api.js");
    return { api: createApi({ fetch: win.fetch }), sent };
  }

  it("takes what the remote sends, each command as the contract says", async () => {
    const deck = { kind: "file", id: "demo-deck", name: "Deck.pptx", type: "pptx", size: null, show: "deck" };
    const view = {
      mode: "demo",
      kind: "owner",
      items: [deck],
      shown: { item: deck.id, page: 1, present: false, steps: 2 },
      seq: 0,
      v: 1,
    };
    const { api, sent } = await stubbed("POST /api/control", { ...view, v: 2 });
    const { createRemote } = await browser("js/core/remote.js");
    const answers: { ok: boolean }[] = [];
    const remote = createRemote({
      view: () => view,
      post: async (command: unknown) => {
        const answer = await api.call("POST", "/api/control", { body: command });
        answers.push(answer);
        return answer;
      },
      adopt() {},
      refused() {},
      paint() {},
    });
    const taps = [{ step: 1 }, { slide: 1 }, { present: true }, { item: deck.id }];
    for (const tap of taps) await remote.tap(tap);
    expect(answers.map((a) => a.ok)).toEqual(answers.map(() => true));
    expect(sent.length).toBeGreaterThan(2);
    const body = ENTRIES.find((e) => e.path === "/api/control")?.body as z.ZodType;
    for (const command of sent) expect(body.safeParse(command).error?.message).toBeUndefined();
  });
});
