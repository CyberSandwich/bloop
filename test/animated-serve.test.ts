// The animated view's serving half (ANIM-01, ANIM-04, ANIM-07; seam: animated view): the player document and its
// scripts on the file origin, and `/b/<token>/deck` behind its predicate. Project `sockets`: the file origin is set.
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { ANIMATED_MAX_BYTES } from "../src/worker/config/library.ts";
import { api, call, d1, member, ORIGIN, problemOf } from "./harness.ts";
import { approveAs, converted, LIBRARY, type LibraryFile, libraryFile, listed, pairedMember } from "./library-live.ts";

const HOST = "https://files.example.test";
const get = (url: string, headers: Record<string, string> = {}, vars: Record<string, string> = {}) =>
  call(new Request(url, { headers, redirect: "manual" }), { ...LIBRARY, ...vars });

/** The frame's whole policy, written out so a drifting directive fails here (never allow-popups or allow-top-navigation). */
const PLAYER_CSP =
  "default-src 'none'; script-src https://files.example.test/x/; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; media-src data: blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox allow-scripts; frame-ancestors http://localhost:8787";
const API_CSP = "default-src 'none'; frame-ancestors 'none'";
const UNIT = "pptx2html-2223bf7d";

describe("the player on the file origin", () => {
  it("ANIM-01 /x/player is the sandboxed document the app origin alone may frame: the exact policy, no X-Frame-Options, revalidated", async () => {
    const res = await get(`${HOST}/x/player`);
    const h = (k: string) => res.headers.get(k);
    expect([res.status, h("content-type")]).toEqual([200, expect.stringContaining("text/html")]);
    expect([h("content-security-policy"), h("x-frame-options"), h("cache-control"), h("set-cookie")]).toEqual([
      PLAYER_CSP,
      null,
      "no-cache",
      null,
    ]);
    expect(await res.text()).toContain('src="/x/frame.js"');
  });

  it.each([
    [`${UNIT}.js`, "public, max-age=31536000, immutable"],
    [`${UNIT}.player.js`, "public, max-age=31536000, immutable"],
    ["frame.js", "no-cache"],
  ])(
    "ANIM-01 /x/%s is public code an opaque-origin frame may load: CORP cross-origin, CORS *, no policy of its own beyond none",
    async (name, cache) => {
      const res = await get(`${HOST}/x/${name}`);
      const h = (k: string) => res.headers.get(k);
      expect([
        res.status,
        h("cross-origin-resource-policy"),
        h("access-control-allow-origin"),
        h("cache-control"),
      ]).toEqual([200, "cross-origin", "*", cache]);
      expect([h("content-security-policy"), h("x-content-type-options"), h("x-frame-options")]).toEqual([
        API_CSP,
        "nosniff",
        "DENY",
      ]);
      expect((await res.text()).length).toBeGreaterThan(100);
    },
  );

  it("ANIM-01 the scripts frame.js asks for are the files /x/ serves", async () => {
    const source = await (await get(`${HOST}/x/frame.js`)).text();
    const asked = [...source.matchAll(/["'`](\/x\/[\w.-]+\.js)["'`]/g)].map((m) => m[1]);
    expect(asked).toHaveLength(2);
    for (const path of asked) expect((await get(`${HOST}${path}`)).status, path).toBe(200);
  });

  it.each([
    ["/x/nope.js"],
    ["/x/player.html"],
    ["/x/constructor"],
    ["/x/__proto__"],
    [`/x/${UNIT}/pptx2html.js`],
    ["/x/"],
  ])("ANIM-01 %s is no file of the player's: 404", async (path) => {
    expect((await get(`${HOST}${path}`)).status).toBe(404);
  });

  it("ANIM-01 the player is never framed from the app's own origin, and the old host's request moves; a Service-Worker fetch is refused", async () => {
    for (const path of ["/x/player", "/x/frame.js", `/x/${UNIT}.js`]) {
      expect((await get(`${ORIGIN}${path}`)).status, path).toBe(404);
    }
    const old = await get("https://bloop.dsap.workers.dev/x/player");
    expect([old.status, old.headers.get("location")]).toEqual([301, `${ORIGIN}/x/player`]);
    const worker = await get(`${HOST}/x/frame.js`, { "Service-Worker": "script" });
    expect([worker.status, (await problemOf(worker)).code]).toEqual([403, "forbidden_origin"]);
  });

  it("ANIM-01 with no file origin configured nothing answers /x/", async () => {
    for (const origin of [ORIGIN, HOST]) {
      expect((await get(`${origin}/x/player`, {}, { FILE_ORIGIN: "" })).status, origin).toBe(404);
    }
  });

  it("ANIM-01 only /s may frame the file origin: its policy gains frame-src and no other page's does", async () => {
    const policy = async (path: string) => (await get(`${ORIGIN}${path}`)).headers.get("content-security-policy");
    expect(await policy("/s")).toBe(
      `default-src 'none'; frame-src ${HOST}; script-src 'self'; style-src 'self'; img-src 'self' ${HOST}; font-src 'self'; media-src 'self' ${HOST}; connect-src 'self' ${HOST}; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'; upgrade-insecure-requests`,
    );
    for (const path of ["/", "/a", "/library", "/files"]) {
      expect(await policy(path), path).not.toContain("frame-src https://files");
    }
  });
});

/** A valid deck's slides.json: one visible slide of two rendered pages, and a hidden one. */
const TIMING = [{ hidden: false }, { hidden: true }, { hidden: false }];
const DECK = "PPTX-BYTES-0123456789";

interface Setup {
  /** Library row columns. */
  file?: Record<string, string | number>;
  /** The deck's slides.json fields; `null` leaves out `timing`. */
  timing?: { hidden: boolean }[] | null;
  rendered?: number;
  motion?: boolean;
  setting?: string | null;
  /** The file's owner is an admin (by ADMIN_EMAILS). */
  admin?: boolean;
  /** Names the outputs list but the bundle does not allow. */
  extraFile?: string;
}

/** A presented library deck as a bundle link reads it, with the setting, the conversion's flags and the owner as `o` says. */
async function deck(o: Setup = {}) {
  const m = await member();
  const { scr, pid } = await pairedMember(m);
  const file: LibraryFile = await libraryFile(m.id, o.file, DECK);
  const rendered = o.rendered ?? 2;
  await converted(m.id, file, rendered);
  const prefix = `u/${m.id}/${file.id}/v1`;
  const slides = JSON.stringify({ v: 2, rendered, ...(o.timing === null ? {} : { timing: o.timing ?? TIMING }) });
  await env.LIBRARY.put(`${prefix}/d/slides.json`, slides);
  const rows = await d1("SELECT outputs FROM derived WHERE file_id = ?", file.id);
  const outputs = JSON.parse(String(rows[0]?.outputs)) as { files: { path: string; size: number; sha256: string }[] };
  for (const f of outputs.files) if (f.path === "slides.json") f.size = slides.length;
  if (o.extraFile) {
    await env.LIBRARY.put(`${prefix}/d/${o.extraFile}`, DECK);
    outputs.files.push({ path: o.extraFile, size: DECK.length, sha256: "a".repeat(64) });
  }
  await d1(
    "UPDATE derived SET has_motion = ?, outputs = ? WHERE file_id = ?",
    o.motion === false ? 0 : 1,
    JSON.stringify(outputs),
    file.id,
  );
  await d1("DELETE FROM setting WHERE key = 'animated_view'");
  if (o.setting !== null)
    await d1("INSERT INTO setting (key, value, updated_at) VALUES ('animated_view', ?, 0)", o.setting ?? "on");
  await listed(pid, m.sid);
  const approved = await approveAs(pid, m.sid, [file.ref]);
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  const minted = await api<{ links: { bundle?: string } }>("/api/screen/link", {
    body: { purpose: "bundle", item: 0 },
    auth: scr.sid,
  });
  expect(minted.status, JSON.stringify(minted.body)).toBe(200);
  const base = minted.body.links.bundle ?? "";
  const vars = o.admin ? { ADMIN_EMAILS: m.email } : {};
  return { m, base, read: (rel: string, headers: Record<string, string> = {}) => get(`${base}${rel}`, headers, vars) };
}

afterEach(() => d1("DELETE FROM setting WHERE key = 'animated_view'"));

describe("a deck's animated bytes", () => {
  it("ANIM-04 the owner's setting serves the original with range, to the app's origin alone, sandboxed and never stored", async () => {
    const { read } = await deck({ setting: "owner", admin: true });
    const whole = await read("deck");
    const h = (r: Response, k: string) => r.headers.get(k);
    expect([whole.status, await whole.text()]).toEqual([200, DECK]);
    expect([h(whole, "access-control-allow-origin"), h(whole, "cross-origin-resource-policy")]).toEqual([
      ORIGIN,
      "cross-origin",
    ]);
    expect([h(whole, "cache-control"), h(whole, "set-cookie"), h(whole, "content-security-policy")]).toEqual([
      "no-store",
      null,
      "default-src 'none'; sandbox; frame-ancestors 'none'",
    ]);
    const range = await read("deck", { Range: "bytes=2-9" });
    expect([range.status, h(range, "content-range"), await range.text()]).toEqual([
      206,
      `bytes 2-9/${DECK.length}`,
      DECK.slice(2, 10),
    ]);
  });

  it("ANIM-07 the setting is the switch: on serves every owner, a ppsx too; off, unset and anything unknown 404 at once", async () => {
    expect((await (await deck({ setting: "on" })).read("deck")).status).toBe(200);
    expect((await (await deck({ setting: "on", file: { ext: "ppsx", name: "show.ppsx" } })).read("deck")).status).toBe(
      200,
    );
    for (const setting of ["off", "", "ON", "members", null]) {
      expect((await (await deck({ setting, admin: true })).read("deck")).status, String(setting)).toBe(404);
    }
  });

  it.each<[string, Setup]>([
    ["owner and a member who is no admin", { setting: "owner" }],
    ["a type that is not a deck", { file: { ext: "xlsx", name: "sheet.xlsx" } }],
    ["a ppt with no stored deck.pptx", { file: { ext: "ppt", name: "old.ppt" } }],
    ["a conversion that found no motion", { motion: false }],
    ["slides.json without timing", { timing: null }],
    ["slides.json with an empty timing", { timing: [] }],
    ["more visible slides than rendered pages", { rendered: 1, timing: [{ hidden: false }, { hidden: false }] }],
    ["a file over the size cap", { file: { bytes: ANIMATED_MAX_BYTES + 1 } }],
  ])("ANIM-04 %s: the bad token's 404", async (_name, setup) => {
    const res = await (await deck(setup)).read("deck");
    expect([res.status, (await problemOf(res)).code]).toEqual([404, "link_unknown"]);
  });

  it.each(["ppt", "pps", "odp"])(
    "ANIM-04 a .%s plays from its stored deck.pptx, which is no bundle name",
    async (ext) => {
      const { read } = await deck({ setting: "on", file: { ext, name: `old.${ext}` }, extraFile: "deck.pptx" });
      const res = await read("deck");
      expect([res.status, await res.text()]).toEqual([200, DECK]);
      expect((await read("deck.pptx")).status).toBe(404);
    },
  );

  it("ANIM-04 a dead pairing or a made-up token reads no deck, and a stored deck.pptx is never a bundle name", async () => {
    const live = await deck({ extraFile: "deck.pptx" });
    expect((await live.read("deck.pptx")).status).toBe(404);
    expect((await live.read("deck")).status).toBe(200);
    expect((await get(`${HOST}/b/${"a".repeat(40)}/deck`)).status).toBe(404);
    await d1("DELETE FROM phone_session WHERE user_id = ?", live.m.id);
    expect((await live.read("deck")).status).toBe(404);
  });
});
