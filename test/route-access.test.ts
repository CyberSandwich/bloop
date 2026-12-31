// Who each API route lets in: every route signed out, as the wrong user, with an ended session and as the right user.
// A route with no row here fails the first case. A row names only its access class; the class owns the refusals, taken
// from the access rules (auth/member.ts, seams/pairing.ts) and never from what a route happens to answer. Project `worker`.
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { ENTRIES, LATER } from "../src/shared/contract/index.ts";
import { routes } from "../src/worker/routes/all.ts";
import { room, seated, setRow } from "./crowd-live.ts";
import {
  admin,
  approvePolled,
  call,
  cookie,
  d1,
  freshIp,
  hex,
  links,
  member,
  ORIGIN,
  openSocket,
  screen,
  session,
  upgrade,
  urlOf,
} from "./harness.ts";
import {
  approveAs,
  asMember,
  folder,
  libraryFile,
  listed,
  pairedMember,
  presentedDeck,
  ready,
} from "./library-live.ts";
import { newName, openPublic, putOnPage } from "./public-live.ts";

type Who = { id: string; sid: string };
type Json = Record<string, unknown>;

interface Row {
  /**
   * public: anyone, `why` says so. member: a live session of an active member. fresh: that, proved again just now.
   * admin: an admin with a fresh proof by a day-old passkey. invites: the same, but the first admin's mailed code passes.
   * screen, phone: the sid or pid of a pairing. seat: the key of a phone in the audience. link: a secret URL. bearer: the IT
   * token. signature: a signed body.
   * dev: this machine only, and only while its flag is on.
   */
  access: keyof typeof CASES;
  why?: string;
  /** Makes one thing of `who`, and gives the id that the path (or `query`, or `body`) names. */
  of?: (who: Who) => Promise<string>;
  query?: (id: string) => string;
  /** What passes the route's own body check, so the refusal under test is the access rule's. */
  body?: (id: string) => Json;
  headers?: Record<string, string>;
  vars?: Record<string, string>;
  /** An id that is not the caller's is left out of the answer, where every other route refuses it as not_found. */
  skips?: true;
  /** What a stranger's try must leave as it was, for a row whose answer cannot show it. */
  untouched?: (id: string) => Promise<void>;
  /** Any live session may use it, a suspended member's too: it only ends access. */
  suspended?: true;
  /** The id is a code on show, for any signed-in person to use, so nobody is a stranger to it. */
  shared?: true;
  /** The phone's cookie must hold the pairing's pin as well as its pid (ADR 0015). */
  pinned?: true;
  /** The credential is the socket's first frame. */
  hello?: "sid" | "pid" | "key";
  /** What the room's own key is answered, if not 200: `room()` has seats and no game. */
  seat?: number;
  /** A link that works, and what ends it with its code after. */
  open?: () => Promise<{
    url: string;
    end: () => Promise<unknown>;
    ended: string;
  }>;
}

const newId = () => crypto.randomUUID().replaceAll("-", "").slice(0, 22);
const CREDENTIAL = { id: "x", rawId: "x", type: "public-key", response: { clientDataJSON: "x" } };
const PROOF = { challengeId: "A".repeat(22), code: "123456" };
const KEK = btoa("\x07".repeat(32));
const GRAPH = {
  FILE_SOURCE: "graph",
  ENTRA_CLIENT_ID: "client-id-1",
  ENTRA_CLIENT_SECRET: "c".repeat(16),
  TOKEN_KEKS: JSON.stringify({ k1: KEK }),
};
/** IT_EXPORT_TOKEN of vitest.config.ts. */
const IT_TOKEN = "t".repeat(40);
const TALLY = "tally-signing-secret-for-tests";
/** The live site's file source, with every optional feature set up, so none answers "not here" before its access rule. */
const VARS = {
  FILE_SOURCE: "library",
  CODE_PEPPER: "p".repeat(40),
  COOKIE_KEY: KEK,
  OIDC_GOOGLE_CLIENT_ID: "google-client-id",
  OIDC_GOOGLE_CLIENT_SECRET: "g".repeat(16),
  OIDC_MICROSOFT_CLIENT_ID: "microsoft-client-id",
  OIDC_MICROSOFT_CLIENT_SECRET: "m".repeat(16),
  TALLY_SIGNING_SECRET: TALLY,
};

// What a row's `of` makes. Rows go straight to D1 where a route would cost more.
const TRASHED = { trashed_at: 1, purge_after: 9e15 };
const file = async (w: Who) => (await ready({ ...w, email: "" }, { bytes: 5 })).id;
const CHESS = JSON.stringify({
  bloop: 1,
  module: "chess",
  version: 1,
  setup: { time: null, add: [0, 0] },
  saved: null,
});
const chessFile = async (w: Who) =>
  (await libraryFile(w.id, { name: "Chess.bloop", ext: "bloop", module: "chess" }, CHESS)).id;
const trashed = async (w: Who) => (await ready({ ...w, email: "" }, TRASHED)).id;
const folderOf = (w: Who) => folder({ ...w, email: "" }, "Mine");
const link = async ({ id: user }: Who) => {
  const id = newId();
  const sql = "INSERT INTO library_link (id, user_id, url, name, created_at, updated_at) VALUES (?, ?, ?, 'L', 1, 1)";
  await d1(sql, id, user, "https://site.example/a");
  return id;
};
/** An item open on the member's page: a link, or a file with its copy. */
const linkShown = async (w: Who) => (await putOnPage(w.id, "link", await link(w))).id;
const fileShown = async (w: Who) => (await putOnPage(w.id, "file", await file(w))).id;
/** A file with words to read before they go out. */
const WORDS = JSON.stringify({ v: 1, pages: [{ n: 1, text: "Hello", cut: false }] });
const wordsShown = async (w: Who) => {
  const source = await file(w);
  const { id } = await putOnPage(w.id, "file", source);
  await env.LIBRARY.put(`u/${w.id}/${source}/v1/c/text.json`, WORDS);
  await d1("UPDATE public_page SET downloads = 1 WHERE user_id = ?", w.id);
  await d1("UPDATE public_item SET text_state = 'made', text_hash = ? WHERE id = ?", await hex(WORDS), id);
  return id;
};
/** For an admin: a page waiting to be looked at, and a file on one that a doubtful match stopped. */
const pageWaiting = async () => {
  const w = await member();
  return (await putOnPage(w.id, "link", await link(w))).page;
};
/** The address of an item that is shown, as somebody would write it. */
const addressShown = async () => {
  const [row] = await d1("SELECT slug FROM public_item WHERE id = ?", await linkShown(await member()));
  return `http://localhost:8787/i/${row?.slug}`;
};
const fileStopped = async () => {
  const id = await fileShown(await member());
  await d1(
    "UPDATE public_item SET check_state = 'refused', check_key = NULL, copy_key = NULL, hidden_why = 'hash_low' WHERE id = ?",
    id,
  );
  return id;
};
/** Words that are out and a PDF that waits for a look. */
const extrasShown = async () => {
  const id = await wordsShown(await member());
  await d1("UPDATE public_item SET passed_text = text_hash WHERE id = ?", id);
  return id;
};
const passkey = async ({ id: user }: Who, age = 0) => {
  const id = newId();
  const sql =
    "INSERT INTO passkey (id, user_id, public_key, sign_count, backed_up, name, created_at) VALUES (?, ?, x'00', 0, 1, 'P', ?)";
  await d1(sql, id, user, Date.now() - age);
  return id;
};
const otherSession = async ({ id: user }: Who) => {
  const hash = await hex(await session(user));
  return (await d1("SELECT public_id FROM phone_session WHERE id_hash = ?", hash))[0]?.public_id as string;
};
const connection = async ({ id: user }: Who) => {
  const id = newId();
  const sql =
    "INSERT INTO oidc_identity (id, provider, issuer, subject, user_id, created_at) VALUES (?, 'google', 'i', ?, ?, 1)";
  await d1(sql, id, id, user);
  return id;
};
const liveScreen = async (w: Who) => {
  const { pid } = await pairedMember(w);
  const { ref } = await ready({ ...w, email: "" });
  await listed(pid, w.sid);
  expect((await approveAs(pid, w.sid, [ref])).status).toBe(200);
  const live = await asMember({ ...w, email: "" }, "/api/me/screens");
  return live.body.screens[0].sessionId as string;
};
/** The ref of a screen whose first item is a saved link with a picture. */
const linkOnScreen = async (w: Who) => {
  const { scr, pid } = await pairedMember(w);
  const id = await link(w);
  const key = `u/${w.id}/l/${id}/pic.png`;
  await env.LIBRARY.put(key, "picture");
  await d1("UPDATE library_link SET pic_key = ? WHERE id = ?", key, id);
  await listed(pid, w.sid);
  expect((await approveAs(pid, w.sid, [id])).status).toBe(200);
  return scr.ref;
};
const liveCode = async () => (await screen("live")).code;
const invite = async () => {
  const id = newId();
  const sql =
    "INSERT INTO invite (id, token_hash, email_norm, email, created_at, expires_at) VALUES (?, ?, ?, ?, 1, ?)";
  await d1(sql, id, id, `${id}@example.test`.toLowerCase(), `${id}@example.test`, Date.now() + 1e9);
  return id;
};
const NEW_FILE = { name: "Talk.pdf", bytes: 64, fingerprint: "a".repeat(64) };
const uploadBy = (path: string) => async (w: Who & { pid?: string }) => {
  const made = await ask("POST", path, { sid: w.sid, auth: w.pid, body: { ...NEW_FILE } });
  expect(made.status, made.text).toBe(201);
  return (JSON.parse(made.text) as { uploadId: string }).uploadId;
};
const upload = uploadBy("/api/uploads");
const staged = uploadBy("/api/stage");

/** One link of each file path. A pairing's links die with the session; a preview's with the member's sign-out. */
const original = async () => {
  const { scr, pid } = await approvePolled();
  const url = urlOf((await links(scr.sid, "protocol", 0)).body.links);
  return {
    url,
    end: () => ask("POST", "/api/end", { auth: pid }),
    ended: "link_revoked",
  };
};
const bundle = async () => {
  const deck = await presentedDeck();
  const url = `${deck.bundle.replace(/\/$/, "")}/slides.json`;
  return {
    url,
    end: () => ask("POST", "/api/end", { auth: deck.pid }),
    ended: "link_revoked",
  };
};
const preview = async () => {
  const w = await member();
  const made = await asMember(w, `/api/library/${await file(w)}/preview`, { asset: "original" });
  return {
    url: made.body.base as string,
    end: () => expire(w.sid),
    ended: "link_unknown",
  };
};

const ids = (key: string) => (id: string) => ({ [key]: [id] });
const named = () => ({ name: "New" });
/** The route reads the file again as its asker, so a stranger's rename would still answer not_found. */
const notRenamed = async (id: string) =>
  expect((await d1("SELECT name FROM library_file WHERE id = ?", id))[0]?.name).not.toMatch(/^New/);
const COUNTER = { item: "i", page: 1, present: false, seq: 1 };

const TABLE: Record<string, Row> = {
  "GET /api/health": { access: "public", why: "says only that the Worker runs" },

  // Pairing. Creating a screen is open: a room's computer has no account.
  "POST /api/screens": { access: "public", why: "a room's computer has no account", body: () => ({ mode: "live" }) },
  "GET /api/screen/ws": { access: "screen", hello: "sid" },
  "GET /api/screen/state": { access: "screen" },
  "POST /api/screen/restart": { access: "screen" },
  "POST /api/screen/end": { access: "screen" },
  // As an owner, on a live code (PAIR-15). A guest's claim is open while GUEST_DROP is, and so is a demo screen's.
  "POST /api/claim": { access: "member", of: liveCode, shared: true, body: (id) => ({ code: id }) },
  "GET /api/pair/ws": { access: "phone", hello: "pid" },
  "GET /api/pair/state": { access: "phone" },
  "POST /api/cancel": { access: "phone" },
  "POST /api/end": { access: "phone" },
  "GET /api/files": { access: "phone", pinned: true },
  "POST /api/approve": { access: "phone", pinned: true, body: () => ({ ids: ["x"] }) },
  "POST /api/session/items": { access: "phone", pinned: true, body: () => ({ ids: ["x"] }) },
  "POST /api/control": { access: "phone", body: () => COUNTER },
  "POST /api/control/module": { access: "phone", body: () => ({ item: "i", seq: 1, do: "undo" }) },
  "GET /api/control/module/file": { access: "phone", query: () => "?item=i" },
  "POST /api/screen/shown": { access: "screen", body: () => ({ ...COUNTER, base: 0 }) },
  "POST /api/control/link": { access: "phone", body: () => ({ item: "i" }) },
  "POST /api/screen/opened": { access: "screen", body: () => ({ n: 1, opened: true }) },
  "POST /api/session/remove": { access: "phone", pinned: true, body: () => ({ items: ["i"], undo: false }) },
  "POST /api/session/download": { access: "phone", pinned: true, body: () => ({ item: "i" }) },
  "GET /api/session/own": { access: "phone", pinned: true },
  "GET /api/session/picture/:id/:item": { access: "member", of: linkOnScreen },
  "POST /api/session/length": { access: "phone", body: () => ({ seconds: 3600 }) },
  "POST /api/match": { access: "phone", body: () => ({ choice: "00" }) },
  "POST /api/join": { access: "phone", body: () => ({ act: "hide" }) },
  "GET /api/join": { access: "phone" },

  // An audience phone, by the code on the Screen.
  "GET /j/:code": { access: "public", why: "the join page, the same for every code" },
  "HEAD /j/:code": { access: "public", why: "the join page, the same for every code" },
  "POST /j/open": { access: "public", why: "the code on the Screen is the proof", body: () => ({ code: "222222" }) },
  "POST /j/seat": { access: "seat" },
  "GET /j/state": { access: "seat" },
  "GET /j/game": { access: "seat" },
  "POST /j/game": { access: "seat", body: () => ({ item: "i1", seq: 1, act: {} }), seat: 409 },
  "POST /j/answer": { access: "seat", body: () => ({ round: "i1.1", answer: [0] }) },
  "POST /j/duel": { access: "seat", body: () => ({ act: "empty" }), seat: 409 },
  "GET /j/duel/file": { access: "seat", seat: 409 },
  "GET /j/ws": { access: "seat", hello: "key" },
  "POST /api/screen/link": { access: "screen", body: () => ({ purpose: "protocol", item: 0, approvedAt: 1 }) },
  "GET /api/notes": { access: "phone", query: () => "?item=i" },
  "GET /api/notes/slide": { access: "phone", query: () => "?item=i&page=1" },
  "POST /api/stage": { access: "phone", body: () => ({ ...NEW_FILE }) },
  "POST /api/stage/:id/urls": { access: "phone", of: staged, body: () => ({ parts: [1] }) },
  "PUT /api/stage/:id/parts/:n": { access: "phone", of: staged },
  "POST /api/stage/:id/complete": { access: "phone", of: staged },
  "GET /api/stage/:id": { access: "phone", of: staged },
  "DELETE /api/stage/:id": { access: "phone", of: staged },

  // Sign-in: what a person with no session needs in order to get one.
  "GET /api/auth/config": { access: "public", why: "what the sign-in page may offer" },
  "GET /auth/start": { access: "public", why: "starts a sign-in", vars: GRAPH },
  "GET /auth/callback": { access: "public", why: "ends a sign-in; the sealed cookie is the proof", vars: GRAPH },
  "POST /api/auth/passkey/options": { access: "public", why: "starts a sign-in; a reauth asks for the session itself" },
  "POST /api/auth/passkey/verify": {
    access: "public",
    why: "the passkey is the proof",
    body: () => ({ challengeId: PROOF.challengeId, credential: CREDENTIAL }),
  },
  "POST /api/auth/code/request": {
    access: "public",
    why: "asks for a code, answered the same for any address",
    body: () => ({ email: "someone@example.test", turnstile: "t" }),
  },
  "POST /api/auth/code/verify": { access: "public", why: "the mailed code is the proof", body: () => PROOF },
  "POST /api/invite/peek": { access: "public", why: "the invite's token is the proof", body: () => ({ token: "x" }) },
  "POST /api/invite/accept": {
    access: "public",
    why: "the invite's token is the proof",
    body: () => ({ token: "x", turnstile: "t" }),
  },
  "POST /api/invite/verify": { access: "public", why: "the mailed code is the proof", body: () => PROOF },
  "GET /auth/google/start": { access: "public", why: "starts a sign-in" },
  "GET /auth/google/callback": { access: "public", why: "ends a sign-in; the sealed cookie is the proof" },
  "GET /auth/microsoft/start": { access: "public", why: "starts a sign-in" },
  "GET /auth/microsoft/callback": { access: "public", why: "ends a sign-in; the sealed cookie is the proof" },
  "POST /api/auth/oidc/verify": {
    access: "public",
    why: "the mailed code is the proof",
    body: () => ({ code: PROOF.code }),
  },
  "POST /api/email/revert": {
    access: "public",
    why: "the old mailbox's token is the proof (AUTH-14)",
    body: () => ({ token: "x.123456" }),
  },

  // The account.
  "GET /api/me": { access: "public", why: "says whether you are signed in" },
  "POST /api/me/signout": { access: "member", suspended: true },
  "POST /api/me/signout-all": { access: "member", suspended: true },
  "POST /api/me/disconnect": { access: "member", vars: GRAPH, suspended: true },
  "GET /api/me/sessions": { access: "member" },
  "DELETE /api/me/sessions/:id": { access: "member", of: otherSession },
  "GET /api/me/passkeys": { access: "member" },
  "PATCH /api/me/passkeys/:id": { access: "member", of: passkey, body: named },
  "DELETE /api/me/passkeys/:id": { access: "fresh", of: passkey },
  "POST /api/me/passkeys/options": { access: "fresh" },
  "POST /api/me/passkeys": {
    access: "fresh",
    body: () => ({ challengeId: PROOF.challengeId, credential: CREDENTIAL }),
  },
  // The two ways to make a proof fresh cannot ask for a fresh one.
  "POST /api/me/reauth/code/request": { access: "member" },
  "POST /api/me/reauth/code/verify": { access: "member", body: () => PROOF },
  "POST /api/me/reauth/passkey": {
    access: "member",
    body: () => ({ challengeId: PROOF.challengeId, credential: CREDENTIAL }),
  },
  "POST /api/me/email/request": { access: "fresh", body: () => ({ email: "new@example.test" }) },
  "POST /api/me/email/verify": { access: "fresh", body: () => PROOF },
  "GET /api/me/connections": { access: "member" },
  "POST /api/me/connections/:provider/start": { access: "fresh" },
  "DELETE /api/me/connections/:id": { access: "fresh", of: connection },
  "POST /api/me/restore": { access: "member" },
  "GET /api/me/audit": { access: "member" },
  "DELETE /api/me": { access: "fresh" },
  "GET /api/me/screens": { access: "member" },
  "DELETE /api/me/screens/:sessionId": { access: "member", of: liveScreen, skips: true },
  "PUT /api/me/prefs": { access: "member" },
  "GET /api/me/export.zip": {
    access: "fresh",
    query: () => "?k=export-key-1",
    headers: { "Sec-Fetch-Site": "same-origin" },
  },

  // Admin (AUTH-16), and the invites carve-out (AUTH-21).
  "GET /api/admin/invites": { access: "invites" },
  "POST /api/admin/invites": { access: "invites" },
  "POST /api/admin/invites/:id/resend": { access: "invites", of: invite },
  "DELETE /api/admin/invites/:id": { access: "invites", of: invite },
  "POST /api/admin/view": { access: "admin" },
  "GET /api/admin/status": { access: "admin" },
  "GET /api/admin/spend": { access: "admin" },
  "GET /api/admin/usage": { access: "admin" },
  "PUT /api/admin/settings/:key": { access: "admin" },
  "POST /api/admin/stop": { access: "admin" },
  "POST /api/admin/breakers/reset": { access: "admin" },
  "GET /api/admin/members": { access: "admin" },
  "POST /api/admin/members/:id/suspend": { access: "admin" },
  "POST /api/admin/members/:id/unsuspend": { access: "admin" },
  "GET /api/admin/reports": { access: "admin" },
  "POST /api/admin/reports/:id/resolve": { access: "admin" },
  "POST /api/admin/reports/:id/nca": { access: "admin" },
  "POST /api/admin/reports": { access: "admin" },
  "POST /api/admin/reports/:id/enable": { access: "admin" },
  "POST /api/admin/reports/:id/hold": { access: "admin" },
  "POST /api/admin/reports/:id/release": { access: "admin" },
  "POST /api/admin/blocks": { access: "admin" },
  "POST /api/admin/members/:id/hold": { access: "admin" },
  "POST /api/admin/members/:id/release": { access: "admin" },
  "POST /api/admin/members/:id/email": { access: "admin" },
  "POST /api/admin/members/:id/quota": { access: "admin" },
  "POST /api/admin/members/:id/close": { access: "admin" },

  // The library (LIB-01) and its uploads (UP-03).
  "GET /api/library/tree": { access: "member" },
  "POST /api/library/:id/preview": { access: "member", of: file, body: () => ({ asset: "original" }) },
  "POST /api/library/trash/delete": { access: "member", of: trashed, body: ids("ids") },
  "POST /api/library/folders": { access: "member", of: folderOf, body: (id) => ({ name: "In", parentId: id }) },
  "PATCH /api/library/folders/:id": { access: "member", of: folderOf, body: named },
  "POST /api/library/move": { access: "member", of: file, body: (id) => ({ files: [id], to: null }) },
  "POST /api/library/copy": { access: "member", of: file, body: (id) => ({ files: [id], to: null }) },
  "POST /api/library/save": { access: "member", body: () => ({ page: "somename", items: ["A".repeat(22)] }) },
  "POST /api/library/trash": { access: "member", of: file, body: ids("files") },
  "POST /api/library/restore": { access: "member", of: trashed, body: ids("files") },
  "PATCH /api/library/:id": { access: "member", of: file, body: named, untouched: notRenamed },
  "POST /api/library/:id/retry": { access: "member", of: file },
  "POST /api/library/:id/play": { access: "member", of: chessFile },
  "POST /api/library/links": {
    access: "member",
    of: folderOf,
    body: (id) => ({ url: "https://site.example/a", folderId: id }),
  },
  "PATCH /api/library/links/:id": { access: "member", of: link, body: named },
  "GET /api/uploads": { access: "member" },
  "POST /api/uploads": { access: "member", of: folderOf, body: (id) => ({ ...NEW_FILE, folderId: id }) },
  "POST /api/uploads/:id/urls": { access: "member", of: upload, body: () => ({ parts: [1] }) },
  "PUT /api/uploads/:id/parts/:n": { access: "member", of: upload },
  "POST /api/uploads/:id/complete": { access: "member", of: upload },
  "GET /api/uploads/:id": { access: "member", of: upload },
  "DELETE /api/uploads/:id": { access: "member", of: upload },

  // The member's public page. Where a page is asked for, one without a page has nothing there to be refused.
  "GET /api/page": { access: "member" },
  "GET /api/page/opens": { access: "member" },
  "GET /api/page/name": { access: "member", query: () => "?try=somename" },
  "PUT /api/page/name": { access: "member", body: () => ({ name: newName() }) },
  "PATCH /api/page": { access: "member", of: linkShown, body: () => ({ title: "New" }), skips: true },
  "POST /api/page/confirm": { access: "member", body: () => ({ seen: 0 }) },
  "POST /api/page/undo": { access: "member", body: () => ({ seen: 0 }) },
  "PUT /api/page/picture": { access: "member", of: fileShown, body: () => ({ file: null }), skips: true },
  "GET /api/reports/named": {
    access: "public",
    why: "what any visitor of a public page reads there",
    query: () => `?item=${"A".repeat(22)}`,
  },
  "GET /api/admin/public": { access: "admin" },
  "GET /api/admin/public/taken": { access: "admin" },
  "GET /api/admin/public/find": {
    access: "admin",
    of: addressShown,
    query: (address) => `?address=${encodeURIComponent(address)}`,
  },
  "GET /api/admin/public/pages/:id/view": { access: "admin", of: pageWaiting },
  "GET /api/admin/public/items/:id/p/:n": { access: "admin", of: fileStopped },
  "GET /api/admin/public/items/:id/words": { access: "admin", of: extrasShown },
  "GET /api/admin/public/items/:id/pdf": { access: "admin", of: extrasShown },
  "POST /api/admin/public/items/:id": { access: "admin" },
  "POST /api/admin/public/pages/:id": { access: "admin" },

  // Files under a secret URL, and the static parts of the file host.
  "GET /f/:token/:name": { access: "link", open: original },
  "HEAD /f/:token/:name": { access: "link", open: original },
  "GET /b/:token/:rel*": { access: "link", open: bundle },
  "HEAD /b/:token/:rel*": { access: "link", open: bundle },
  "GET /p/:token/:rel*": { access: "link", open: preview },
  "HEAD /p/:token/:rel*": { access: "link", open: preview },
  "GET /fo/ping": { access: "public", why: "says only that the file host answers" },
  "HEAD /fo/ping": { access: "public", why: "says only that the file host answers" },
  "GET /x/player": { access: "public", why: "the player's public code" },
  "HEAD /x/player": { access: "public", why: "the player's public code" },
  "GET /x/:file": { access: "public", why: "the player's public code" },
  "HEAD /x/:file": { access: "public", why: "the player's public code" },
  "GET /yt/:file": { access: "public", why: "the demo's own video pictures" },

  // Machines, reports and the dev mailbox.
  "GET /api/it/export": { access: "bearer" },
  "POST /api/hooks/tally": { access: "signature" },
  "POST /api/reports": {
    access: "public",
    why: "anyone may report abuse, in both modes (OSA-06)",
    body: () => ({ category: "other", detail: "x", turnstile: "t" }),
  },
  "GET /api/dev/mailbox": { access: "dev" },
  "DELETE /api/dev/mailbox": { access: "dev" },
};

interface Ask {
  /** The session cookie's value. */
  sid?: string | undefined;
  /** A Bearer credential. */
  auth?: string | undefined;
  body?: Json | string | undefined;
  headers?: Record<string, string> | undefined;
  /** null: this machine. By default a new outside address, so no rate limit or test relaxation is in play. */
  ip?: string | null;
  vars?: Record<string, string> | undefined;
  /** In place of the row's own query. */
  query?: string;
}
interface Answer {
  status: number;
  code: string | undefined;
  text: string;
}

async function ask(method: string, path: string, o: Ask = {}): Promise<Answer> {
  const reads = method === "GET" || method === "HEAD";
  const body = typeof o.body === "string" ? o.body : JSON.stringify(o.body ?? {});
  const ip = o.ip === undefined ? freshIp() : o.ip;
  const headers = {
    Origin: ORIGIN,
    ...(reads ? {} : { "Content-Type": "application/json", "Content-Length": String(body.length) }),
    ...(ip === null ? {} : { "CF-Connecting-IP": ip }),
    ...(o.sid === undefined ? {} : cookie(o.sid).headers),
    ...(o.auth === undefined ? {} : { Authorization: `Bearer ${o.auth}` }),
    ...o.headers,
  };
  const init = { method, headers, redirect: "manual" as const, ...(reads ? {} : { body }) };
  const res = await call(new Request(new URL(path, ORIGIN), init), { ...VARS, ...o.vars });
  if (res.webSocket) {
    res.webSocket.accept();
    res.webSocket.close();
    return { status: res.status, code: undefined, text: "" };
  }
  const text = await res.text();
  const json = res.headers.get("Content-Type")?.includes("json") && text !== "";
  return {
    status: res.status,
    code: json ? (JSON.parse(text) as { code?: string }).code : undefined,
    text,
  };
}

/** The route of `key`, asked about `id` with what its row says passes everything but the access rule. */
function visit(key: string, id: string, o: Ask = {}): Promise<Answer> {
  const row = TABLE[key] as Row;
  const [method = "", pattern = ""] = key.split(" ");
  const params: Record<string, string> = {
    provider: "google",
    key: "launch_mode",
    n: "1",
    file: "frame.js",
    item: "i1",
  };
  const path = pattern.replace(/:(\w+)/g, (_, name: string) => params[name] ?? id);
  return ask(method, `${path}${o.query ?? row.query?.(id) ?? ""}`, {
    body: row.body?.(id),
    ...o,
    headers: { ...row.headers, ...o.headers },
    vars: { ...row.vars, ...o.vars },
  });
}

const refusal = (a: Answer) => [a.status, a.code];
/** The answer with the id it was asked about taken out, so two ids' answers compare. */
const about = (a: Answer, id: string) => [a.status, a.text.replaceAll(id, "ID")];
const SIGNED_OUT = [401, "auth_required"];
const HIDDEN = [404, "not_found"];
const STALE = [401, "reauth_required"];

/** The right caller's answer: not one of the refusals, not a failure that hides one, and a plain read is a 200. */
function admits(key: string, got: Answer): void {
  const { of, access } = TABLE[key] as Row;
  expect(got.status, got.text).not.toBe(401);
  expect(got.status, got.text).toBeLessThan(500);
  if (of || access === "admin" || access === "invites") expect(refusal(got), got.text).not.toEqual(HIDDEN);
  if (key.startsWith("GET ") && access !== "phone") expect([200, 101], got.text).toContain(got.status);
}

const expire = async (sid: string) => {
  await d1("UPDATE phone_session SET expires_at = ? WHERE id_hash = ?", Date.now() - 1, await hex(sid));
  return sid;
};
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Someone with one of everything, whose name and ids no other person's answer may hold. */
let ann: string[] = [];
beforeAll(async () => {
  await openPublic();
  await setRow("crowd", "on");
  await setRow("modules", "on");
  const w = await member();
  const made = [];
  for (const make of [file, trashed, folderOf, link, passkey, otherSession, connection, upload])
    made.push(await make(w));
  ann = [w.id, w.email, ...made];
});
const namesNobody = (got: Answer) => expect(ann.filter((id) => got.text.includes(id))).toEqual([]);

async function memberCase(key: string): Promise<void> {
  const { of, skips, untouched, suspended, shared, access } = TABLE[key] as Row;
  const [owner, other] = [await member(), await member()];
  const id = of ? await of(owner) : "";
  expect(refusal(await visit(key, id)), "signed out").toEqual(SIGNED_OUT);
  const old = await expire(await session(owner.id));
  expect(refusal(await visit(key, id, { sid: old })), "an ended session").toEqual(SIGNED_OUT);
  if (!suspended) {
    const held = await member();
    await d1("UPDATE app_user SET suspended_at = 1 WHERE id = ?", held.id);
    expect(refusal(await visit(key, id, { sid: held.sid })), "a suspended member").toEqual(SIGNED_OUT);
  }
  if (access === "fresh") {
    const sid = await session(owner.id, Date.now() - HOUR);
    expect(refusal(await visit(key, id, { sid })), "an old proof").toEqual(STALE);
  }
  if (shared) {
    // Still unspent after the refusals above.
    expect((await visit(key, id, { sid: other.sid })).status).toBe(200);
    return;
  }
  const foreign = await visit(key, id, { sid: other.sid });
  namesNobody(foreign);
  await untouched?.(id);
  if (of) {
    const unknown = newId();
    // Another new person, since the first ask may have spent or changed something of the asker's.
    const nobody = await visit(key, unknown, { sid: (await member()).sid });
    expect(about(foreign, id), "another member's id reads as an unknown one").toEqual(about(nobody, unknown));
    if (!skips) expect(refusal(foreign), foreign.text).toEqual(HIDDEN);
  }
  // Last, so it also proves that nobody above changed what the owner has.
  const own = await visit(key, id, { sid: owner.sid });
  admits(key, own);
  if (of) expect(about(own, id), "the owner's answer is not the stranger's").not.toEqual(about(foreign, id));
}

async function adminCase(key: string): Promise<void> {
  const { of, access } = TABLE[key] as Row;
  const id = of ? await of({ id: "", sid: "" }) : newId();
  const unknown = await ask("GET", "/api/no-such-path");
  const hidden = [404, unknown.text];
  const owner = await admin();
  const seen = async (sid?: string) => about(await visit(key, id, { sid }), id);
  expect(await seen(), "signed out").toEqual(hidden);
  expect(await seen(await expire((await admin()).sid)), "an ended session").toEqual(hidden);
  expect(await seen((await member()).sid), "a member").toEqual(hidden);
  const proofs: [string, string][] = [
    ["an old proof", (await admin({ reauthAt: Date.now() - HOUR })).sid],
    ["a mailed code", await session(owner.id)],
    ["a passkey added today", (await admin({ passkeyAge: DAY - HOUR })).sid],
  ];
  for (const [name, sid] of proofs) expect(refusal(await visit(key, id, { sid })), name).toEqual(STALE);
  admits(key, await visit(key, id, { sid: owner.sid }));
  // The first admin has no passkey yet: a mailed code opens the invites and nothing else.
  await d1("DELETE FROM passkey WHERE user_id = ?", owner.id);
  const again = of ? await of({ id: "", sid: "" }) : id;
  const first = await visit(key, again, { sid: await session(owner.id) });
  if (access === "invites") admits(key, first);
  else expect(refusal(first), "a mailed code, no passkey held").toEqual(STALE);
}

const forged = (credential: string) => `${credential.split(".")[0]}.${"A".repeat(43)}`;
const GONE = [410, "screen_gone"];

/** What a socket's first frame gets: its state, or the refusal under the status its code has on every other route. */
async function hello(role: "sid" | "pid" | "key", credential: string): Promise<[number, string | undefined]> {
  const socket = { sid: "/api/screen/ws", pid: "/api/pair/ws", key: "/j/ws" }[role];
  const path = `${socket}?ref=${credential.split(".")[0]}`;
  // The upgrade names the screen alone, and a missing one is refused there, with no body to carry a code.
  if ((await upgrade(path)) === 410) return [410, "screen_gone"];
  const sock = await openSocket(path);
  sock.send({ t: "hello", [role]: credential });
  const first = await sock.waitFor((f) => f.t === "error" || f.t === "state");
  sock.close();
  const code = first.code as string | undefined;
  return [code === undefined ? 200 : 401, code];
}

/** `wrong` is the refusal of a well-formed credential that is not this pairing's. */
async function credentialCase(key: string, wrong: [number, string]): Promise<void> {
  const { of, access, hello: role, pinned } = TABLE[key] as Row;
  const paired = async () => {
    const { m, scr, pid } = await pairedMember();
    return {
      ...m,
      pid,
      own: access === "screen" ? scr.sid : pid,
      crossed: access === "screen" ? pid : scr.sid,
    };
  };
  const mine = await paired();
  const id = of ? await of(mine) : "";
  const tried = async (auth: string, sid: string | undefined = mine.sid) =>
    role ? await hello(role, auth) : refusal(await visit(key, id, { auth, sid }));
  if (!role) expect(refusal(await visit(key, id, { sid: mine.sid })), "no credential").toEqual([401, "unauthorized"]);
  expect(await tried(forged(mine.own)), "a guessed secret").toEqual(wrong);
  expect(await tried(mine.crossed), "the other side's credential").toEqual(wrong);
  expect(await tried(`${newId()}.${"A".repeat(43)}`), "a screen that is closed or never was").toEqual(GONE);
  if (access === "phone") {
    // Canceled: the pairing is over at once.
    const over = await paired();
    expect((await ask("POST", "/api/cancel", { auth: over.pid })).status).toBe(200);
    expect(await tried(over.pid), "a pairing that is over").toEqual(wrong);
  }
  if (pinned) {
    const expired = await expire(await session(mine.id));
    expect(refusal(await visit(key, id, { auth: mine.own })), "signed out").toEqual(SIGNED_OUT);
    expect(await tried(mine.own, expired), "an ended session").toEqual(SIGNED_OUT);
    expect(await tried(mine.own, (await member()).sid), "another member's cookie").toEqual(wrong);
  }
  if (of) {
    const unknown = newId();
    const other = (await paired()).own;
    const foreign = await visit(key, id, { auth: other });
    expect(refusal(foreign), "another phone's upload").toEqual(HIDDEN);
    expect(about(foreign, id)).toEqual(about(await visit(key, unknown, { auth: other }), unknown));
  }
  if (role) expect(await hello(role, mine.own)).toEqual([200, undefined]);
  else admits(key, await visit(key, id, { auth: mine.own, sid: mine.sid }));
}

/** A key opens the room that gave it, and no other: not another room's, not a pairing's, not after the room is over. */
async function seatCase(key: string): Promise<void> {
  const { hello: role, seat = 200 } = TABLE[key] as Row;
  const wrong = [401, "pairing_invalid"];
  const [mine, other] = [await room(), await room()];
  const own = await seated(mine.code);
  const tried = async (auth: string) => (role ? await hello(role, auth) : refusal(await visit(key, "", { auth })));
  if (!role) expect(refusal(await visit(key, "")), "no key").toEqual(wrong);
  expect(await tried(forged(own)), "a guessed key").toEqual(wrong);
  expect(await tried(`${other.ref}.${own.split(".")[1]}`), "another room's key").toEqual(wrong);
  expect(await tried(`${newId()}.${"A".repeat(43)}`), "a room that is over or never was").toEqual(GONE);
  expect((await tried(own))[0], "the seat").toBe(seat);
  await mine.stub.end();
  expect(await tried(own), "its room is over").toEqual(GONE);
}

/** Read as GET, since HEAD carries no code; the HEAD route's own status is compared with it. */
async function linkCase(key: string): Promise<void> {
  const method = key.split(" ")[0] as string;
  const { url, end, ended } = await (TABLE[key] as Required<Row>).open();
  const at = new URL(url).pathname;
  const token = at.split("/")[2] as string;
  // `/f/` and `/b/`: the screen's 22 characters, then the secret. `/p/`: dotted, the MAC last.
  const secret = token.includes(".") ? token.lastIndexOf(".") + 1 : 22;
  const changed = (i: number) => `${token.slice(0, i)}${token[i] === "A" ? "B" : "A"}${token.slice(i + 1)}`;
  const check = async (path: string, expected: unknown[], name: string) => {
    expect(refusal(await ask("GET", path)), name).toEqual(expected);
    if (method === "HEAD") expect((await ask("HEAD", path)).status, name).toBe(expected[0]);
  };
  await check(at.replace(token, "x"), [404, "link_unknown"], "no token");
  await check(at.replace(token, changed(secret)), [404, "link_unknown"], "a guessed secret");
  await check(at.replace(token, changed(0)), [404, "link_unknown"], "a screen or key that is not there");
  expect((await ask(method, at)).status, "the link").toBe(200);
  await end();
  await check(at, [ended === "link_revoked" ? 410 : 404, ended], "a link whose session is over");
}

async function publicCase(key: string): Promise<void> {
  expect((TABLE[key] as Row).why, "a public route says why").toBeTruthy();
  const nobody = await visit(key, "x");
  expect([401, 500], nobody.text).not.toContain(nobody.status);
  namesNobody(nobody);
  const w = await member();
  const over = await visit(key, "x", { sid: await expire(w.sid) });
  expect(refusal(over), "an ended session is nobody").toEqual(refusal(nobody));
  expect(over.text).not.toContain(w.email);
  const other = await visit(key, "x", { sid: (await member()).sid });
  expect([401, 500], other.text).not.toContain(other.status);
  namesNobody(other);
}

async function bearerCase(key: string): Promise<void> {
  const refused = [401, "unauthorized"];
  expect(refusal(await visit(key, "")), "no token").toEqual(refused);
  expect(refusal(await visit(key, "", { auth: "u".repeat(40) })), "another token").toEqual(refused);
  expect(refusal(await visit(key, "", { sid: (await admin()).sid })), "an admin's session").toEqual(refused);
  const vars = { IT_EXPORT_TOKEN: "" };
  expect(refusal(await visit(key, "", { auth: IT_TOKEN, vars })), "no token set up").toEqual(refused);
  admits(key, await visit(key, "", { auth: IT_TOKEN }));
}

async function signed(secret: string, text: string): Promise<string> {
  const enc = new TextEncoder();
  const algorithm = { name: "HMAC", hash: "SHA-256" };
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), algorithm, false, ["sign"]);
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(text)))));
}

async function signatureCase(key: string): Promise<void> {
  const refused = [401, "unauthorized"];
  const event = (createdAt: number) =>
    JSON.stringify({
      eventId: crypto.randomUUID(),
      eventType: "FORM_RESPONSE",
      createdAt: new Date(createdAt).toISOString(),
      data: { fields: [{ label: "Email", type: "INPUT_EMAIL", value: "w@example.test" }] },
    });
  const send = async (body: string, by: string | null, vars = {}) =>
    visit(key, "", { body, vars, headers: by === null ? {} : { "Tally-Signature": await signed(by, body) } });
  const now = event(Date.now());
  expect(refusal(await send(now, null)), "no signature").toEqual(refused);
  expect(refusal(await send(now, "another-secret")), "another secret").toEqual(refused);
  expect(refusal(await send(now, TALLY, { TALLY_SIGNING_SECRET: "" })), "no secret set up").toEqual(refused);
  expect(refusal(await send(event(Date.now() - 3 * DAY), TALLY)), "an old event").toEqual([400, "bad_request"]);
  expect((await send(now, TALLY)).status).toBe(200);
}

async function devCase(key: string): Promise<void> {
  expect(refusal(await visit(key, "")), "from outside").toEqual(HIDDEN);
  const vars = { DEV_MAILBOX: "0" };
  expect(refusal(await visit(key, "", { ip: null, vars })), "with the flag off").toEqual(HIDDEN);
  expect([200, 204]).toContain((await visit(key, "", { ip: null })).status);
}

const CASES = {
  public: publicCase,
  member: memberCase,
  fresh: memberCase,
  admin: adminCase,
  invites: adminCase,
  screen: (key: string) => credentialCase(key, [401, "unauthorized"]),
  phone: (key: string) => credentialCase(key, [401, "pairing_invalid"]),
  seat: seatCase,
  link: linkCase,
  bearer: bearerCase,
  signature: signatureCase,
  dev: devCase,
};

// No route here may reach the network: a link's site, a sign-in provider and Turnstile all answer "no".
beforeEach(() => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("", { status: 404 }));
});
afterEach(() => vi.restoreAllMocks());

it("AUTH-16 LIB-01 every route of the Worker is in the table, and every row is a route", () => {
  const live = routes.flatMap((r) => r.methods.map((m) => `${m} ${r.pattern.pathname}`));
  expect(live.filter((key) => !TABLE[key]).map((key) => `${key} is not in the table`)).toEqual([]);
  expect(Object.keys(TABLE).filter((key) => !live.includes(key))).toEqual([]);
  expect(new Set(live).size, "a route is listed twice").toBe(live.length);
  // Judged by path, so a row that is changed along with its route shows here.
  expect(rows("invites").filter((key) => !key.includes(" /api/admin/invites"))).toEqual([]);
});

it("every route has its contract entry and every entry its route, or the route is still listed as to come", () => {
  const live = routes.flatMap((r) => r.methods.map((m) => `${m} ${r.pattern.pathname}`));
  const told = ENTRIES.flatMap((e) => e.methods.map((m) => `${m} ${e.path}`));
  const later = (key: string) => LATER.some((l) => l.test(key.split(" ")[1] as string));
  expect(live.filter((key) => !told.includes(key) && !later(key))).toEqual([]);
  expect(told.filter((key) => !live.includes(key))).toEqual([]);
});

/** How each class proves itself, as an entry has to say it. */
const CREDENTIALS = {
  public: /./,
  screen: /<sid>|\{sid\}/,
  phone: /<pid>|\{pid\}/,
  seat: /<key>|\{key\}/,
  member: /cookie/,
  fresh: /cookie/,
  admin: /cookie/,
  link: /secret URL/,
};

it("an entry's access class and credential are the ones its route is tried with", () => {
  const wrong = ENTRIES.flatMap((e) =>
    e.methods
      .map((m) => `${m} ${e.path}`)
      .filter(
        (key) =>
          (TABLE[key]?.access === "invites" ? "admin" : TABLE[key]?.access) !== e.access ||
          !CREDENTIALS[e.access].test(e.credential),
      ),
  );
  expect(wrong).toEqual([]);
});

/** A right caller's requests for `key`, one for each way its route counts. */
async function rightly(key: string): Promise<[id: string, o: Ask][]> {
  const { access, open } = TABLE[key] as Row;
  if (open) return [["", {}]];
  if (key === "POST /api/screens")
    return [
      ["", { body: { mode: "demo" } }],
      ["", { body: { mode: "live" } }],
    ];
  if (key === "POST /api/claim")
    return [
      [await liveCode(), { sid: (await member()).sid }],
      [(await screen("demo")).code, {}],
    ];
  if (access === "seat" && !key.endsWith("/ws")) return [["", { auth: await seated((await room()).code) }]];
  if (key.endsWith("/ws") && access !== "member") {
    const scr = await screen("demo");
    return [["", { headers: { Upgrade: "websocket" }, query: `?ref=${scr.sid.split(".")[0]}` }]];
  }
  if (key === "GET /api/me/export.zip")
    return [["", { sid: (await member()).sid, headers: { "Sec-Fetch-Site": "same-origin" }, query: "?k=abcdefgh" }]];
  if (access === "screen") return [["", { auth: (await screen("demo")).sid }]];
  if (access === "phone") return [["x", { auth: (await approvePolled()).pid }]];
  // An id has to stand in the path for the route to be reached.
  if (access === "admin" || access === "invites") return [["x", { sid: (await admin()).sid }]];
  const upgrade: Ask = key.endsWith("/ws") ? { headers: { Upgrade: "websocket" } } : {};
  return [["x", access === "public" ? {} : { sid: (await member()).sid, ...upgrade }]];
}

/** Every rate limit binding, letting all through and noting that it was asked. */
const counting = (asked: Set<string>) =>
  Object.fromEntries(
    Object.keys(env)
      .filter((name) => name.startsWith("RL_"))
      .map((name) => [
        name,
        {
          limit: async () => {
            asked.add(name);
            return { success: true };
          },
        },
      ]),
  ) as unknown as Record<string, string>;

it("an entry's rates name the limits its route asks, no more and no fewer", async () => {
  const wrong: string[] = [];
  for (const e of ENTRIES) {
    const key = `${e.methods[0]} ${e.path}`;
    const asked = new Set<string>();
    for (const [id, o] of await rightly(key)) {
      const vars = counting(asked);
      const { open } = TABLE[key] as Row;
      if (open) await ask(e.methods[0] as string, (await open()).url, { ...o, vars });
      else await visit(key, id, { ...o, vars });
    }
    const [got, told] = [
      [...asked].sort().join(" "),
      Object.keys(e.rates ?? {})
        .sort()
        .join(" "),
    ];
    if (got !== told) wrong.push(`${key}: asks [${got}], entry names [${told}]`);
  }
  expect(wrong).toEqual([]);
});

const rows = (...classes: Row["access"][]) =>
  Object.keys(TABLE).filter((k) => classes.includes((TABLE[k] as Row).access));
const run = (key: string) => CASES[(TABLE[key] as Row).access](key);

it.each(rows("admin", "invites"))("AUTH-16 %s is a missing path to all but an admin with a fresh passkey", run);
it.each(rows("member", "fresh"))("LIB-01 %s takes a live session and only the caller's own things", run);
it.each(rows("screen", "phone"))("PAIR-08 %s takes only its own pairing's credential", run);
it.each(rows("seat"))("CROWD-14 %s takes only a key its own room gave", run);
it.each(rows("link"))("LIB-04 %s serves only a live link", run);
it.each(rows("bearer", "signature", "dev"))("%s takes only its own proof", run);
it.each(rows("public"))("%s is open, and an ended session is nobody", run);

it("AUTH-13 GET /api/me calls only a live session signed in", async () => {
  const w = await member();
  const me = async (sid?: string) => (JSON.parse((await visit("GET /api/me", "", { sid })).text) as Json).signedIn;
  expect([await me(), await me(await expire(await session(w.id))), await me(w.sid)]).toEqual([false, false, true]);
});
