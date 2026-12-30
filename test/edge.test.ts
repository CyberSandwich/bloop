import { createScheduledController, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withStepUp } from "../public/js/auth/again.js";
import { codeFailure } from "../public/js/auth/code-rules.js";
import { landing } from "../public/js/auth/rules.js";
import { TURNSTILE_SCRIPT, turnstileUrl } from "../public/js/core/tt.js";
import { create, get } from "../public/js/core/webauthn.js";
import { linkFileName } from "../public/js/shared/names.js";
import { DEMO_ITEMS, DEMO_VIDEO_ID } from "../src/shared/demo-catalog.ts";
import { mailerFor } from "../src/worker/auth/email.ts";
import { devRelaxed, testRelaxed } from "../src/worker/auth/local.ts";
import { safeNext } from "../src/worker/auth/signin.ts";
import { configFor } from "../src/worker/config.ts";
import worker from "../src/worker/index.ts";
import { servePage } from "../src/worker/pages.ts";
import { GraphFileSource } from "../src/worker/seams/file-source/graph.ts";
import { mintLink, protocolUri } from "../src/worker/seams/open-path/links.ts";
import foreignHost from "./fixtures/graph/item-foreign-host.json";
import thumb from "./fixtures/media/yt-thumb.jpg";
import {
  admin,
  api,
  approve,
  call,
  claim,
  cookie,
  d1,
  fetchLink,
  files,
  freshIp,
  later,
  links,
  logs,
  member,
  ORIGIN,
  opened,
  PROTOCOL_PREFIX,
  pair,
  pick,
  problemOf,
  screen,
  screenObject,
  setLaunchMode,
  type View,
} from "./harness.ts";
import { converted, libraryFile } from "./library-live.ts";
import { powerpoint } from "./pdf-corpus.ts";
import { validPdf } from "./zip-builder.ts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// Written out in full, not derived from headers.ts, so a drifting policy fails here.
const LANDING_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'; upgrade-insecure-requests";
const APP_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'; upgrade-insecure-requests";
const SCREEN_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; media-src 'self'; connect-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'; upgrade-insecure-requests";
// The sign-in, invite and report pages: the app policy plus the Turnstile script and frame, and the one Trusted Types
// policy that script's URL goes through.
const AUTH_CSP =
  "default-src 'none'; script-src 'self' https://challenges.cloudflare.com; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; frame-src https://challenges.cloudflare.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types bloop-turnstile; upgrade-insecure-requests";
const API_CSP = "default-src 'none'; frame-ancestors 'none'";
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

/** The answer's status (key `status`) and each named header (null: absent) equal these literals. */
const expectHas = (res: { status: number; headers: Headers }, want: Record<string, string | number | null>, why = "") =>
  expect(
    Object.fromEntries(Object.keys(want).map((k) => [k, k === "status" ? res.status : res.headers.get(k)])),
    why,
  ).toEqual(want);

/** A demo screen with its first item approved, and the first link minted over the poll path. */
async function approved(purpose = "protocol", ids = [DEMO_ITEMS.deck.id], item = 0) {
  const scr = await screen("demo");
  const { pid } = await pair(scr.code);
  await files(pid);
  expect((await approve(pid, ids)).status).toBe(200);
  const mint = await links(scr.sid, purpose, item);
  expect(mint.status, JSON.stringify(mint.body)).toBe(200);
  const minted = mint.body.links;
  const url = (minted.protocol?.replace(PROTOCOL_PREFIX, "") ?? minted.download ?? minted.view ?? minted.pdf) as string;
  return { scr, pid, url };
}

describe("headers on real responses", () => {
  const PAGES: [string, string][] = [
    ["/", LANDING_CSP],
    ["/a", APP_CSP],
    ["/s", SCREEN_CSP],
  ];

  it("SITE-02 every page policy forbids inline and eval script, and a Trusted Types policy beyond the screen's worker one", async () => {
    for (const [path, csp] of PAGES) {
      const res = await api(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("Content-Security-Policy"), path).toBe(csp);
      expect(csp).not.toMatch(/unsafe-(inline|eval)/);
    }
    expect(LANDING_CSP).not.toMatch(/connect-src|manifest-src/);
  });

  it.each([["/signin"], ["/invite"]])(
    "SITE-02 %s is served under the auth policy (Turnstile named, nothing else widened) and holds no inline script, handler or style",
    async (path) => {
      const res = await api(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("Content-Security-Policy"), path).toBe(AUTH_CSP);
      expect(res.headers.get("Permissions-Policy"), path).toContain("publickey-credentials-get=(self)");
      const html = res.body as unknown as string;
      // Every script is an external module file; no attribute carries code or style.
      expect(html.match(/<script\b[^>]*>/gi)).toEqual([
        expect.stringMatching(/^<script type="module" src="\/v\/[0-9a-f]{12}\/js\/\w+\.js">$/),
      ]);
      expect(html).not.toMatch(/<script\b[^>]*>\s*[^<\s]/i);
      expect(html).not.toMatch(/\son[a-z]+\s*=|\sstyle\s*=|javascript:/i);
    },
  );

  it("SITE-01 SITE-08 OPEN-05 every response is unframeable, HSTS for two years and sends no Referer, the 404 page and API problems included", async () => {
    const unknownApi = await api("/api/no-such-route");
    expectHas(unknownApi, { status: 404, "Content-Security-Policy": API_CSP, "Cache-Control": "no-store" });
    const unknownPage = await api("/no-such-page");
    expect([unknownPage.status, unknownPage.headers.get("Content-Security-Policy")]).toEqual([404, LANDING_CSP]);
    expect(unknownPage.body).toContain("This Page Isn't Here");
    for (const path of ["/", "/a", "/s", "/no-such-page", "/api/health", "/api/no-such-route", "/yt/nope.jpg"]) {
      const res = await api(path);
      expect(res.headers.get("Content-Security-Policy"), path).toContain("frame-ancestors 'none'");
      const hsts = "max-age=63072000; includeSubDomains";
      expectHas(res, { "X-Frame-Options": "DENY", "Strict-Transport-Security": hsts }, path);
      expectHas(res, { "Referrer-Policy": "no-referrer" }, path);
    }
  });

  it("OPEN-08 a deck is a no-store, nosniff attachment under a sandbox whatever the query, a PDF view inline under object-src 'self', both CORP same-origin", async () => {
    const { url } = await approved();
    const deck = await fetchLink(`${url}?OR=ProtocolHandler&CID=abc`);
    const deckBytes = new Uint8Array(await deck.arrayBuffer());
    expectHas(deck, { status: 200, "Content-Type": PPTX, "Content-Disposition": "attachment" });
    expectHas(deck, { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    expectHas(deck, { "Cross-Origin-Resource-Policy": "same-origin" });
    expect(deck.headers.get("Content-Security-Policy")).toContain("sandbox");
    expect([...deckBytes.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    expect(Number(deck.headers.get("Content-Length"))).toBe(deckBytes.length);

    // A guest PDF, offered and then clicked open: the view link serves it inline.
    const bytes = powerpoint();
    const { links: view, sock } = await opened(bytes, "Notes.pdf");
    const pdf = await fetchLink(view.pdf as string);
    expectHas(pdf, { "Content-Type": "application/pdf", "Content-Disposition": "inline" });
    expectHas(pdf, { "Content-Security-Policy": "default-src 'none'; object-src 'self'; frame-ancestors 'none'" });
    expectHas(pdf, { "Cross-Origin-Resource-Policy": "same-origin" });
    expect(new Uint8Array(await pdf.arrayBuffer())).toEqual(bytes);
    sock.close();
  });

  it("IMG-01 the demo photo's view link is its fixed image/jpeg, inline, nosniff, no-store, under a sandbox", async () => {
    const { url } = await approved("protocol", [DEMO_ITEMS.horizontal.id]);
    const image = await fetchLink(url);
    expectHas(image, { status: 200, "Content-Type": "image/jpeg", "X-Content-Type-Options": "nosniff" });
    expectHas(image, { "Content-Disposition": "inline", "Cache-Control": "no-store" });
    expect(image.headers.get("Content-Security-Policy")).toBe("default-src 'none'; sandbox; frame-ancestors 'none'");
    expect([...new Uint8Array(await image.arrayBuffer()).slice(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
  });
});

describe("the /f/ path", () => {
  it("OPEN-07 OPTIONS, PROPFIND and every write are 405 with Allow: GET, HEAD, and cost no fetch", async () => {
    const { url } = await approved();
    for (const method of ["OPTIONS", "PROPFIND", "PUT", "POST", "DELETE", "PATCH", "MKCOL"]) {
      const res = await fetchLink(url, { method, ...(method === "POST" || method === "PUT" ? { body: "x" } : {}) });
      const got = [res.status, res.headers.get("Allow"), (await problemOf(res)).code];
      expect(got, method).toEqual([405, "GET, HEAD", "method_not_allowed"]);
    }
    for (let i = 1; i <= 10; i++) expect((await fetchLink(url)).status, `fetch ${i}`).toBe(200);
  });

  it("OPEN-04 a crafted path or query never yields a Location", async () => {
    const { url } = await approved();
    const crafted = [
      url.replace(/\/[^/]+$/, "/..%2F..%2Fhttps:%2F%2Fevil.example"),
      `${url}?next=https://evil.example&url=//evil.example&redirect=https://evil.example`,
      `${ORIGIN}/f//evil.example/x`,
      `${ORIGIN}/f/https:%2F%2Fevil.example/x.pptx`,
      `${ORIGIN}/f/${url.split("/f/")[1]}/extra/segment`,
    ];
    for (const target of crafted) {
      const res = await fetchLink(target);
      expect(res.headers.get("Location"), target).toBeNull();
      expect([200, 404], target).toContain(res.status);
      await res.arrayBuffer();
    }
  });

  it("OPEN-04 a download host off GRAPH_DOWNLOAD_HOSTS is dropped, leaving streaming as the only way", async () => {
    const source = new GraphFileSource({
      fetch: async () => new Response(JSON.stringify(foreignHost)),
      downloadHosts: ["*.sharepoint.com"],
    });
    const res = await source.resolve(
      { mode: "live", userId: "u1", folderId: null, accessToken: async () => ({ ok: true, token: "tok" }) },
      "01SYNTHETICNEWDECK",
    );
    expect(res.ok && res.file.url).toBeNull();
  });

  it("OPEN-06 every name slug is 1 to 60 characters of [A-Za-z0-9-], and the longest link stays under 200 and the Office URI under 256", async () => {
    const origin = `https://${"a".repeat(112)}`;
    const names = fc.string({ unit: "binary", maxLength: 300 });
    fc.assert(
      fc.property(names, (name) => {
        expect(linkFileName(name, "pdf")).toMatch(/^[A-Za-z0-9-]{1,60}\.pdf$/);
      }),
      { numRuns: 200 },
    );
    expect(linkFileName("Lecture 4.PPTX", "pptx")).toBe("Lecture-4.pptx");
    const longest = `${"Ünïcode name | with * every ? bad : char ".repeat(30)}.pptx`;
    for (const purpose of ["protocol", "download", "pdf"] as const) {
      const link = await mintLink(
        "AAAAAAAAAAAAAAAAAAAAAA",
        { source: "mock", ref: "x", name: longest, type: "pptx" },
        purpose,
        origin,
      );
      expect(link.url.length).toBeLessThanOrEqual(200);
      expect(protocolUri(link.url).length).toBeLessThanOrEqual(256);
    }
  });
});

describe("origins", () => {
  const OLD = "https://bloop.dsap.workers.dev";
  const SITE = { PUBLIC_ORIGIN: "https://bloop.here" };

  it("a workers.dev GET is 301 to PUBLIC_ORIGIN, a secret path no-store; a POST is 403 with no Location", async () => {
    const moved = await call(new Request(`${OLD}/a?c=ABC123`), SITE);
    expectHas(moved, { status: 301, Location: "https://bloop.here/a?c=ABC123", "Cache-Control": "max-age=3600" });
    expect(await moved.text()).toBe("");
    for (const path of ["/f/token/name.pdf?x=1", "/b/token", "/p/token", "/fo/other"]) {
      const secret = await call(new Request(`${OLD}${path}`), SITE);
      expect([secret.status, secret.headers.get("Cache-Control")], path).toEqual([301, "no-store"]);
    }
    const post = await call(new Request(`${OLD}/api/screens`, { method: "POST", body: "{}" }), SITE);
    expectHas(post, { status: 403, Location: null });
    expect((await problemOf(post)).code).toBe("forbidden_origin");
    const upgrade = await call(new Request(`${OLD}/api/screen/ws?ref=x`, { headers: { Upgrade: "websocket" } }), SITE);
    expect(upgrade.status).toBe(403);
  });

  it("FO-01 the file origin answers only /fo/ping and its file paths; every other path on it moves to PUBLIC_ORIGIN", async () => {
    const vars = { FILE_ORIGIN: "https://files.example.test" };
    const ping = await call(new Request("https://files.example.test/fo/ping"), vars);
    expect([ping.status, ping.headers.get("Access-Control-Allow-Origin")]).toEqual([204, ORIGIN]);
    const other = await call(new Request("https://files.example.test/privacy?x=1"), vars);
    expect([other.status, other.headers.get("Location")]).toEqual([301, `${ORIGIN}/privacy?x=1`]);
    // On PUBLIC_ORIGIN the path is as unknown as any other.
    expect((await api("/fo/ping", { vars })).status).toBe(404);
    // A new live screen is told the host to ask; a demo's files are never there.
    const told = async (mode: string) => (await api<{ fo: unknown }>("/api/screens", { body: { mode }, vars })).body.fo;
    expect([await told("live"), await told("demo")]).toEqual(["https://files.example.test", null]);
  });
});

describe("a member's preview on the file origin", () => {
  const HOST = "https://files.example.test";
  const vars = { FILE_ORIGIN: HOST };
  const get = (url: string, headers: Record<string, string> = {}) => call(new Request(url, { headers }), vars);

  async function previewBase() {
    const m = await member();
    const file = await libraryFile(m.id);
    await converted(m.id, file);
    const minted = await api<{ base: string }>(`/api/library/${file.id}/preview`, {
      ...cookie(m.sid),
      body: { asset: "bundle" },
      vars,
    });
    expect(minted.status, JSON.stringify(minted.body)).toBe(200);
    return { m, file, base: minted.body.base };
  }

  it("OPEN-08 LIB-04 a request that carries a Service-Worker header is refused on the file origin; a preview serves only the version it was minted for and only while its minting session lives", async () => {
    const { m, file, base } = await previewBase();
    const refused = await get(`${base}/t.webp`, { "Service-Worker": "script" });
    expect([refused.status, (await problemOf(refused)).code]).toEqual([403, "forbidden_origin"]);
    const served = async () => (await get(`${base}/t.webp`)).status;
    expect(await served()).toBe(200);
    await d1("UPDATE library_file SET version = 2 WHERE id = ?", file.id);
    expect(await served()).toBe(404);
    await d1("UPDATE library_file SET version = 1 WHERE id = ?", file.id);
    expect(await served()).toBe(200);
    await d1("DELETE FROM phone_session WHERE user_id = ?", m.id);
    expect(await served()).toBe(404);
  });

  it("LIB-05 the file origin reads no cookie and sets none, and the app's own origin serves no preview", async () => {
    const { m, base } = await previewBase();
    const stale = Date.now() - 2 * 3_600_000;
    const seen = async () =>
      (await d1("SELECT last_seen_at FROM phone_session WHERE user_id = ?", m.id))[0]?.last_seen_at;
    await d1("UPDATE phone_session SET last_seen_at = ? WHERE user_id = ?", stale, m.id);
    const res = await get(`${base}/t.webp`, cookie(m.sid).headers);
    expect([res.status, res.headers.get("set-cookie"), await seen()]).toEqual([200, null, stale]);
    // The same cookie on the app's own origin is read and touches the session: the check above can see a read.
    expect((await api("/api/me", { ...cookie(m.sid), vars })).status).toBe(200);
    expect(Number(await seen())).toBeGreaterThan(stale);
    expect((await get(`${base.replace(HOST, ORIGIN)}/t.webp`)).status).toBe(404);
  });
});

describe("guards on the test relaxations", () => {
  it("SITE-10 a deployed PUBLIC_ORIGIN refuses TEST_TIMING, DEV_MAILBOX and DEV_LOCAL, and a deployed request relaxes no limit", () => {
    for (const flag of ["TEST_TIMING", "DEV_MAILBOX", "DEV_LOCAL"]) {
      const parsed = configFor({ ...env, PUBLIC_ORIGIN: "https://bloop.here", FILE_ORIGIN: "", [flag]: "1" });
      expect(parsed.ok, flag).toBe(false);
      expect(!parsed.ok && parsed.problems.join(), flag).toContain(flag);
    }
    for (const r of [
      new Request("https://bloop.here/x"),
      new Request("https://bloop.here/x", { headers: { "CF-Connecting-IP": "127.0.0.1" } }),
      new Request("http://localhost:8787/x", { headers: { "CF-Connecting-IP": "203.0.113.7" } }),
    ]) {
      expect(testRelaxed(r, { testTiming: true }), r.url).toBe(false);
      expect(devRelaxed(r, { devLocal: true }), r.url).toBe(false);
    }
    expect(testRelaxed(new Request("http://localhost:8787/x"), { testTiming: true })).toBe(true);
    expect(devRelaxed(new Request("http://localhost:8787/x"), { devLocal: true })).toBe(true);
    expect(devRelaxed(new Request("http://localhost:8787/x"), { devLocal: false })).toBe(false);
  });
});

describe("the local dev loop (DEV_LOCAL)", () => {
  const SELF_FRAMES = "frame-ancestors 'self' http://localhost:* http://127.0.0.1:*";
  const PAGE = "<html><head><title>t</title></head><body>b</body></html>";
  const HTML_HEADERS = {
    "Content-Type": "text/html",
    ETag: '"v1"',
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; upgrade-insecure-requests",
    "X-Frame-Options": "DENY",
  };
  const FILES: Record<string, [string, string]> = {
    "/proto/x.css": ["a{}", "text/css"],
    "/proto/both.css": ["a{}", "text/css"],
    "/proto/both.js": ["1", "text/javascript"],
  };
  const seen: Headers[] = [];
  const assets = {
    async fetch(req: Request): Promise<Response> {
      seen.push(req.headers);
      const path = new URL(req.url).pathname;
      if (["/plain", "/dev/page", "/dev.html", "/Proto.html"].includes(path))
        return new Response(PAGE, { headers: HTML_HEADERS });
      const file = FILES[path];
      return file
        ? new Response(file[0], { headers: { "Content-Type": file[1] } })
        : new Response("nope", { status: 404 });
    },
  };
  const serve = (url: string, vars: Record<string, string>, headers: Record<string, string> = {}, method = "GET") =>
    servePage(new Request(`http://localhost:8787${url}`, { method, headers }), { ...env, ...vars, ASSETS: assets });

  it.each([
    ["off", {}, {}],
    ["on and a non-loopback client", { DEV_LOCAL: "1" }, { "CF-Connecting-IP": "203.0.113.7" }],
    ["on and a deployed origin", { DEV_LOCAL: "1", PUBLIC_ORIGIN: "https://bloop.here", FILE_ORIGIN: "" }, {}],
  ])(
    "SITE-10 %s: pages keep DENY and 'none', ?proto= adds nothing, /dev and /proto answer 404",
    async (_name, vars, client) => {
      const page = await serve("/plain?proto=both", vars, client);
      const csp = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; upgrade-insecure-requests";
      expectHas(page, { "Content-Security-Policy": csp, "X-Frame-Options": "DENY" });
      expect(await page.text()).toBe(PAGE);
      const staged = await serve("/plain?state=x", vars, client);
      expect([await staged.text(), staged.headers.get("ETag")]).toEqual([PAGE, '"v1"']);
      for (const path of ["/dev/page", "/proto/x.css", "/DEV/page", "/proto", "/dev.html", "/Proto.html"]) {
        expect((await serve(path, vars, client)).status, path).toBe(404);
      }
    },
  );

  const STAGE = '<script type="module" src="/dev/stage.js"></script>';

  it.each([
    ...["", "X", "a_b", "../x", "x.css", "x%2Fy"].map((id) => `/plain?state=${encodeURIComponent(id)}`),
    ...["", "X", "a_b", "../x", "x.css", "x%2Fy", "none"].map((name) => `/plain?proto=${encodeURIComponent(name)}`),
    // The gallery's own pages are never staged.
    "/dev/page?state=x",
  ])("SITE-10 on and local: %s names no state or file here and the page is served as written", async (url) => {
    const page = await serve(url, { DEV_LOCAL: "1" });
    expect([page.status, await page.text(), page.headers.get("ETag")]).toEqual([200, PAGE, '"v1"']);
  });

  it.each([
    ["off", {}, undefined, 404],
    [
      "on and a deployed origin",
      { DEV_LOCAL: "1", PUBLIC_ORIGIN: "https://bloop.here", FILE_ORIGIN: "" },
      undefined,
      404,
    ],
    ["on and a non-loopback client", { DEV_LOCAL: "1" }, "203.0.113.7", 404],
    ["on and local", { DEV_LOCAL: "1" }, undefined, 200],
  ])(
    "SITE-10 %s: a member page's shell with ?state= answers %s in preview, with no session",
    async (_n, vars, ip, want) => {
      await setLaunchMode("preview");
      const shell = await api("/library?state=l-list", { vars, ...(ip ? { ip } : {}) });
      expect(shell.status).toBe(want);
      if (want === 200) {
        expect(shell.body).toContain(STAGE);
        expect(shell.headers.get("Cache-Control")).toBe("private, no-cache");
        // The shell only: the API still wants a session.
        expect((await api("/api/library/tree?state=l-list", { vars })).status).toBe(401);
      }
      // Without a state nothing opens.
      expect((await api("/library", { vars })).status).toBe(404);
    },
  );

  it("SITE-10 on and local: a page may be framed from localhost and carries no X-Frame-Options; /dev and /proto files are served, an asset that is not HTML untouched", async () => {
    const local = { DEV_LOCAL: "1" };
    const page = await serve("/plain", local);
    expectHas(page, { "Content-Security-Policy": `default-src 'none'; ${SELF_FRAMES}; base-uri 'none'` });
    expectHas(page, { "X-Frame-Options": null });
    expect(await page.text()).toBe(PAGE);
    const real = await api("/a", { vars: local });
    expect(real.headers.get("Content-Security-Policy")).toContain(SELF_FRAMES);
    expect(real.headers.get("X-Frame-Options")).toBeNull();
    // Only the dev trees may frame (frame.html, fit.html).
    const gallery = await serve("/dev/page", local);
    expectHas(gallery, {
      status: 200,
      "Content-Security-Policy": `default-src 'none'; frame-src 'self'; ${SELF_FRAMES}; base-uri 'none'`,
    });
    const css = await serve("/proto/x.css?proto=x", local);
    expect([css.status, await css.text(), css.headers.get("ETag")]).toEqual([200, "a{}", null]);
  });

  const BOTH = '<link rel="stylesheet" href="/proto/both.css"><script type="module" src="/proto/both.js"></script>';
  it.each([
    ["?state= puts the stage script first in the head", "state=s-open", STAGE, "", '"v1-state-s-open"'],
    [
      "?proto= adds a stylesheet before </head>",
      "proto=x",
      "",
      '<link rel="stylesheet" href="/proto/x.css">',
      '"v1-proto-x"',
    ],
    ["?proto= adds a stylesheet and a module before </head>", "proto=both", "", BOTH, '"v1-proto-both"'],
    ["?state= and ?proto= add both", "state=a&proto=both", STAGE, BOTH, '"v1-proto-both-state-a"'],
  ])("SITE-10 on and local: %s under its own ETag, from the whole file", async (_n, query, head, tail, etag) => {
    seen.length = 0;
    const url = `/plain?${query}`;
    const page = await serve(url, { DEV_LOCAL: "1" }, { Range: "bytes=0-9", "If-None-Match": '"v1"' });
    expect(await page.text()).toBe(`<html><head>${head}<title>t</title>${tail}</head><body>b</body></html>`);
    expectHas(page, { status: 200, ETag: etag, "Cache-Control": "private, no-cache", "Content-Length": null });
    expect([seen[0]?.get("Range"), seen[0]?.get("If-None-Match")]).toEqual([null, null]);
    expect((await serve(url, { DEV_LOCAL: "1" }, {}, "HEAD")).body).toBeNull();
  });
});

describe("logs, export and the deploy token", () => {
  it("SITE-03 a demo pair, approve, fetch and end log no sid, pid, code, link token, pepper or raw IP", async () => {
    const out = logs();
    const ip = "198.51.100.77";
    const scr = await screen("demo", ip);
    const claimed = await claim(scr.code, "owner", { ip });
    const { pid } = claimed.body;
    await pick(pid);
    await files(pid);
    await approve(pid, [DEMO_ITEMS.deck.id]);
    const url = ((await links(scr.sid, "protocol")).body.links.protocol as string).replace(PROTOCOL_PREFIX, "");
    expect((await fetchLink(url)).status).toBe(200);
    await api("/api/end", { body: {}, auth: pid });
    const secrets = [
      scr.sid,
      pid,
      scr.sid.split(".")[1],
      pid.split(".")[1],
      scr.code,
      url.split("/")[4],
      ip,
      "fake-test-pepper",
    ];
    for (const secret of secrets) expect(out.text(), String(secret)).not.toContain(secret as string);
  });

  it("SITE-03 an unhandled error names its route's pattern and method, never the token, file name, id or query of the address", async () => {
    const out = logs();
    const token = `${"r".repeat(22)}${"d".repeat(32)}`;
    const vars = { SCREEN: null, DB: null, ASSETS: null } as unknown as Record<string, string>;
    expect((await api(`/f/${token}/Secret%20Plan.pdf?q=hidden`, { vars })).status).toBe(502);
    expect(
      (await api("/api/screen/state?q=hidden", { auth: `${"r".repeat(22)}.${"T".repeat(43)}`, vars })).status,
    ).toBe(500);
    expect((await api("/a?c=ABC123", { vars })).status).toBe(500);
    const unhandled = out.lines.filter((l) => l.includes("unhandled")).map((l) => JSON.parse(l));
    expect(unhandled).toEqual([
      { evt: "unhandled", route: "GET /f/:token/:name", error: "TypeError" },
      { evt: "unhandled", route: "GET /api/screen/state", error: "TypeError" },
      { evt: "unhandled", route: "GET page", error: "TypeError" },
    ]);
    for (const secret of [token, "TTTT", "Secret", "hidden", "ABC123"])
      expect(out.text(), secret).not.toContain(secret);
  });

  it("SITE-03 a failed write of a session names its effect, never the file, the person or the error's own words", async () => {
    const { pid, sock, scr } = await opened(validPdf(), "Secret Plan.pdf");
    const out = logs();
    await runInDurableObject(screenObject(scr.ref), (instance) => {
      const prepare = () => {
        throw new Error("Secret Plan.pdf");
      };
      Object.assign(instance, { env: { ...env, DB: { prepare, batch: prepare } } });
    });
    expect((await api("/api/end", { body: {}, auth: pid })).status).toBe(200);
    sock.close();
    const effects = out.lines.filter((l) => l.includes("record_failed")).map((l) => JSON.parse(l).effect);
    expect(effects).toEqual(["audit"]);
    expect(out.text()).not.toContain("Secret");
  });

  const TOKEN = (env as unknown as { IT_EXPORT_TOKEN: string }).IT_EXPORT_TOKEN;
  const exportAt = <T = unknown>(query: string) => api<T>(`/api/it/export${query}`, { auth: TOKEN });
  type Row = Record<string, string | number | null>;

  it("SITE-06 a guest file named =HYPERLINK(1).pptx reaches the CSV as '=HYPERLINK(1).pptx, and no line starts with a formula character", async () => {
    const { pid, sock } = await opened(validPdf(), "=HYPERLINK(1).pdf");
    await api("/api/end", { body: {}, auth: pid });
    sock.close();
    const csv = await vi.waitFor(async () => {
      const text = (await exportAt<string>("?format=csv")).body;
      expect(text).toContain("HYPERLINK");
      return text;
    });
    expect(csv.split("\r\n").find((l) => l.includes("HYPERLINK"))).toContain(",'=HYPERLINK(1).pdf,guest,");
    expect(csv.split("\r\n").some((l) => /^[=+\-@]/.test(l))).toBe(false);
  });

  it("SITE-07 the right token gets strict headers and no caching; every run writes an export.run row; a bad range is 400", async () => {
    const res = await exportAt("?format=csv");
    expectHas(res, { status: 200, "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "no-store" });
    expectHas(res, { "X-Content-Type-Options": "nosniff", "Content-Security-Policy": API_CSP });
    expect(res.headers.get("Content-Disposition")).toMatch(/^attachment; filename="bloop-audit-.*\.csv"$/);
    await exportAt("?format=json&from=2026-01-01&to=2026-01-31");
    const rows = (await exportAt<Row[]>("?format=json")).body;
    expect(rows.find((e) => e.type === "export.run" && e.reason === "2026-01-01..2026-01-31")).toMatchObject({
      actor: "it",
      purpose: "audit.json",
    });
    for (const q of [
      "?format=xml",
      "?format=__proto__",
      "?data=files",
      "?from=nope",
      "?from=2026-02-01&to=2026-01-01",
    ]) {
      expect((await exportAt(q)).status, q).toBe(400);
    }
    expect((await api("/api/it/export", { method: "POST", auth: TOKEN, body: {} })).status).toBe(405);
  });

  it("SITE-05 the deploy token is named only by a step of a job in the production environment, behind the check job", () => {
    interface Job {
      environment?: string;
      needs?: string | string[];
      env?: Record<string, unknown>;
      steps?: { env?: Record<string, unknown> }[];
    }
    const workflows = env.TEST_WORKFLOWS as Record<
      string,
      { env?: Record<string, unknown>; jobs: Record<string, Job> }
    >;
    const TOKEN_NAME = "CLOUDFLARE_API_TOKEN";
    let stepsWithToken = 0;
    for (const [file, wf] of Object.entries(workflows)) {
      expect(wf.env?.[TOKEN_NAME], `${file}: workflow env`).toBeUndefined();
      for (const [name, job] of Object.entries(wf.jobs)) {
        expect(job.env?.[TOKEN_NAME], `${file} ${name}: job env`).toBeUndefined();
        for (const step of job.steps ?? []) {
          if (step.env?.[TOKEN_NAME] === undefined) continue;
          stepsWithToken++;
          expect(job.environment, `${file} ${name}`).toBe("production");
        }
      }
    }
    expect(stepsWithToken).toBeGreaterThan(0);
    const ci = workflows["ci.yml"]?.jobs.deploy;
    expect(ci?.environment).toBe("production");
    expect(ci?.needs).toBe("check");
  });

  it("CONV-06 the Converter's image is the one placeholder the deploy fills with the digest in container/digest.txt", () => {
    const { digest, wrangler } = env.TEST_PIN;
    expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(digest).not.toBe(`sha256:${"0".repeat(64)}`);
    const placeholder = `registry.cloudflare.com/${"0".repeat(32)}/bloop-converter@sha256:${"0".repeat(64)}`;
    expect(wrangler.split(placeholder)).toHaveLength(2);
    expect(wrangler).toContain('"class_name": "Converter"');
    expect(wrangler).not.toMatch(/bloop-converter:[a-z0-9.-]+"/);
  });
});

describe("the thumbnail proxy", () => {
  const PATH = `/yt/${DEMO_VIDEO_ID}.jpg`;
  let port = 9000;
  type Mode = "ok" | "redirect" | "status" | "png" | "html" | "no-type" | "bad-magic" | "big" | "throw";

  /** The upstream, answering as `mode` says; every request it gets is kept. */
  function upstream(mode: Mode = "ok") {
    const seen: { url: string; init: RequestInit | undefined }[] = [];
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (!String(input).startsWith("https://i.ytimg.com/")) return real(input, init);
      seen.push({ url: String(input), init });
      const type = (t: string) => ({ headers: { "Content-Type": t } });
      const answers: Record<Mode, () => Response> = {
        ok: () => new Response(thumb, type("image/jpeg")),
        redirect: () => new Response(null, { status: 302, headers: { Location: "https://evil.example/x" } }),
        status: () => new Response("no", { status: 500, ...type("image/jpeg") }),
        png: () => new Response(thumb, type("image/png")),
        html: () => new Response("<html>", type("text/html")),
        "no-type": () => new Response(thumb),
        "bad-magic": () => new Response("GIF89a", type("image/jpeg")),
        big: () => new Response(new Uint8Array(300_000), type("image/jpeg")),
        throw: () => {
          throw new TypeError("network");
        },
      };
      return answers[mode]();
    });
    return seen;
  }
  /** Each case its own PUBLIC_ORIGIN, so the cache entry one case writes is never read by another. */
  const site = () => {
    const origin = `http://localhost:${++port}`;
    return {
      get: (path: string, init: RequestInit = {}) =>
        call(new Request(`${origin}${path}`, { redirect: "manual", ...init }), { PUBLIC_ORIGIN: origin }),
    };
  };

  it("PREVIEW-01 a good answer is image/jpeg, nosniff, a day of cache and under the api policy; one fixed upstream request carries nothing of the client's; a repeat is served from the cache", async () => {
    const seen = upstream();
    const s = site();
    const res = await s.get(`${PATH}?cb=1&next=https://evil.example`, {
      headers: {
        Cookie: "__Host-bloop_sid=secret",
        Authorization: "Bearer secret",
        Referer: "https://elsewhere.example/",
      },
    });
    expectHas(res, { status: 200, "Content-Type": "image/jpeg", "X-Content-Type-Options": "nosniff" });
    expectHas(res, {
      "Cache-Control": "public, max-age=86400",
      "Content-Security-Policy": API_CSP,
      "Set-Cookie": null,
    });
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array(thumb));
    expect(seen[0]?.url).toBe(`https://i.ytimg.com/vi/${DEMO_VIDEO_ID}/hqdefault.jpg`);
    expect(seen[0]?.init?.redirect).toBe("manual");
    const sent = JSON.stringify(seen[0]?.init?.headers).toLowerCase();
    for (const secret of ["secret", "evil", "elsewhere", "cookie", "authorization", "referer"]) {
      expect(sent, secret).not.toContain(secret);
    }
    for (let i = 0; i < 3; i++) expect((await (await s.get(PATH)).arrayBuffer()).byteLength).toBe(thumb.byteLength);
    expect(seen).toHaveLength(1);
  });

  it("PREVIEW-01 every bad upstream answer is a 404 no-store problem with no detail, and the next good one is served", async () => {
    const s = site();
    for (const mode of ["redirect", "status", "png", "html", "no-type", "bad-magic", "big", "throw"] as const) {
      const seen = upstream(mode);
      const res = await s.get(PATH);
      expectHas(res, { status: 404, "Cache-Control": "no-store", "Content-Type": "application/problem+json" }, mode);
      const body = await res.text();
      expect(JSON.parse(body), mode).toEqual({ type: "about:blank", status: 404, code: "not_found" });
      expect(body).not.toMatch(/ytimg|evil|upstream/i);
      expect(seen, mode).toHaveLength(1);
      vi.restoreAllMocks();
    }
    upstream();
    expect((await s.get(PATH)).status).toBe(200);
  });

  it("PREVIEW-01 only the catalog's ids are served, only GET reaches it, and none of the refusals fetches", async () => {
    const seen = upstream();
    const s = site();
    for (const path of [
      "/yt/ZZZZZZZZZZZ.jpg",
      "/yt/short.jpg",
      `/yt/${DEMO_VIDEO_ID}x.jpg`,
      `/yt/${DEMO_VIDEO_ID}.png`,
      `/yt/${DEMO_VIDEO_ID}`,
      `/yt/${DEMO_VIDEO_ID}.JPG`,
      "/yt/..%2F..%2Fapi%2Fhealth.jpg",
      "/yt/http%3A%2F%2Fevil.example%2Fx.jpg",
    ]) {
      const res = await s.get(path);
      expect([res.status, res.headers.get("Cache-Control")], path).toEqual([404, "no-store"]);
      await res.text();
    }
    for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
      const res = await s.get(PATH, { method });
      expect([res.status, res.headers.get("Allow")], method).toEqual([405, "GET"]);
      await res.text();
    }
    expect(seen).toHaveLength(0);
  });
});

describe("the health answer", () => {
  const down = async () => {
    throw new Error("no such table: app_user");
  };
  /** Health under changed bindings, a minute after the last case, so no earlier answer is reused. */
  const health = (vars: object, ip?: string) =>
    api("/api/health", { vars: vars as Record<string, string>, ...(ip ? { ip } : {}) });
  const directory = (asked: () => Promise<unknown>) => ({
    idFromName: () => "directory",
    get: () => ({
      alive: asked,
      runs: async (names: string[]) => {
        return Object.fromEntries(names.map((name) => [name, { ok: Date.now(), failed: null }]));
      },
    }),
  });
  const database = (first: () => Promise<unknown>) => ({ prepare: () => ({ first, bind: () => ({ first }) }) });
  const rooms = async () => (await api("/api/health?of=rooms")).status;
  let clock = 0;
  beforeEach(() => later(Math.max(0, clock - Date.now()) + 60_000));
  afterEach(() => {
    clock = Date.now();
    vi.useRealTimers();
  });

  it("is ok only when the database and the Directory both answer", async () => {
    const res = await health({});
    expect([res.status, res.body, res.headers.get("Cache-Control")]).toEqual([200, { status: "ok" }, "no-store"]);
  });

  it.each([
    ["database", { DB: database(down) }],
    ["directory", { DIRECTORY: directory(down) }],
  ])(
    "SITE-03 with the %s down it is a 503 that names no part; the log names it, without the error's words",
    async (name, vars) => {
      const out = logs();
      const res = await health(vars);
      expect([res.status, res.body]).toEqual([503, { type: "about:blank", status: 503, code: "service_busy" }]);
      expect(out.lines).toEqual([JSON.stringify({ evt: "health_failed", part: name })]);
    },
  );

  it("SITE-04 a crowd of callers costs one check in 20 seconds, and an address past its limit costs none", async () => {
    let checks = 0;
    // A number no restore guard finds too low, so the answer is ok.
    const counted = async () => ({ value: `${++checks}999999999999999` });
    const vars = { DB: database(counted), DIRECTORY: directory(counted) };
    await health(vars);
    await Promise.all(Array.from({ length: 20 }, () => health(vars)));
    later(19_000);
    expect((await health(vars)).status).toBe(200);
    expect(checks).toBe(3);
    later(2_000);
    const refusing = { limit: async () => ({ success: false }) };
    expect((await health({ ...vars, RL_HEALTH: refusing }, freshIp())).status).toBe(429);
    expect(checks).toBe(3);
    await health(vars);
    expect(checks).toBe(6);
  });

  it("LIB-08 a database put back to an earlier day is not ok, until the restore is undone", async () => {
    const set = (value: string) => d1("UPDATE setting SET value = ? WHERE key = 'restore_guard'", value);
    const [before] = await d1("SELECT value FROM setting WHERE key = 'restore_guard'");
    await set("1");
    const out = logs();
    expect((await health({})).status).toBe(503);
    expect(out.lines).toEqual([JSON.stringify({ evt: "health_failed", part: "restore_guard" })]);
    expect(await rooms()).toBe(503);
    await set(String(before?.value));
    later(60_000);
    expect((await health({})).status).toBe(200);
  });

  const JOBS = {
    "*/5 * * * *": ["restore_guard", "spend_breaker", "convert_sweep", "public_sweep", "public_links", "public_files"],
    "0 * * * *": ["guest_files", "uploads", "stale_sessions", "library_due"],
    "30 3 * * *": ["quota_reconcile", "retention", "library_daily", "public_compare", "public_opens", "db_copy"],
  };
  const TRIGGERS = Object.keys(JOBS) as (keyof typeof JOBS)[];
  /** Runs the triggers as if at `hour` UTC; at noon the hourly one runs no daily job again. */
  const tick = async (triggers: string[], vars: object = {}, hour = 12) => {
    const scheduledTime = Date.UTC(2026, 0, 1, hour);
    for (const cron of triggers)
      await worker.scheduled(createScheduledController({ cron, scheduledTime }), { ...env, ...vars });
  };
  /** The answer a minute on, and what its log names. */
  const next = async () => {
    later(60_000);
    const out = logs();
    const res = await health({});
    if (res.status !== 200) expect(res.body).toEqual({ type: "about:blank", status: 503, code: "service_busy" });
    const lines = out.lines.map((line) => JSON.parse(line)).filter((line) => line.evt === "health_failed");
    return [res.status, ...lines.map(({ part, job, why }) => (job ? `${job} ${why}` : part))];
  };

  // Break: a job stops running and nobody hears of it until its work is missed.
  it.each([
    ["*/5 * * * *", 20],
    ["0 * * * *", 130],
    ["30 3 * * *", 26 * 60],
  ] as const)("SITE-03 the jobs of %s are late after %i minutes without a success", async (trigger, minutes) => {
    await tick(TRIGGERS);
    later((minutes - 1) * 60_000);
    await tick(TRIGGERS.filter((other) => other !== trigger));
    expect(await next()).toEqual([200]);
    expect(await next()).toEqual([503, ...JOBS[trigger].map((job) => `${job} late`)]);
    await tick([trigger]);
    expect(await next()).toEqual([200]);
  });

  // Break: a job runs on time and throws every time. `uploads` does nothing, rightly, while the restore guard is unreadable,
  // nor does a public page's job while the switch is.
  it.each([
    ["0 * * * *", ["guest_files", "stale_sessions", "library_due"]],
    ["30 3 * * *", ["quota_reconcile", "retention", "library_daily", "db_copy"]],
  ] as const)(
    "SITE-03 a job of %s that throws is not ok until it succeeds; a five-minute job has its next run first",
    async (trigger, thrown) => {
      await tick(TRIGGERS);
      await tick(["*/5 * * * *"], { DB: database(down) });
      expect(await next()).toEqual([200]);
      // The day's copy is made already, and a second is not tried: here there is none yet.
      const DB_COPY = { list: async () => ({ objects: [] }) };
      await tick([trigger], { DB: database(down), DB_COPY });
      expect(await next()).toEqual([503, ...thrown.map((job) => `${job} failed`)]);
      // Break: one failed job reads as an outage, to the uptime check, the lockdown tool and the check after a deploy.
      expect(await rooms()).toBe(200);
      await tick([trigger]);
      expect(await next()).toEqual([200]);
    },
  );

  // Break: the database is away for a moment at 03:30 and health is not ok until 03:30 the next day.
  it("SITE-03 a failed daily job runs again at 04:00, 05:00, 09:00 and 15:00 until it succeeds, a missed one at 05:00", async () => {
    await tick(TRIGGERS);
    const ran = async (hour: number, vars: object = {}) => {
      const out = logs();
      await tick(["0 * * * *"], vars, hour);
      return out.lines.some((line) => line.includes('"evt":"retention"'));
    };
    expect(await ran(5)).toBe(false);
    await tick(["30 3 * * *"], { DB: database(down) });
    for (const hour of [3, 6, 12, 23]) expect(await ran(hour), `${hour}`).toBe(false);
    for (const hour of [4, 5, 9, 15]) {
      expect(await ran(hour), `${hour}`).toBe(true);
      expect(await ran(hour), `${hour} again`).toBe(false);
      await tick(["30 3 * * *"], { DB: database(down) });
    }
    await tick(["0 * * * *", "*/5 * * * *"], {}, 4);
    expect(await next()).toEqual([200]);
    later(25.5 * 3_600_000);
    expect(await ran(5)).toBe(true);
    await tick(["*/5 * * * *"]);
    expect(await next()).toEqual([200]);
  });

  // Break: the log says which job failed and never what kind of error it was.
  it("SITE-03 a failed job's log line has the error's name and not its words", async () => {
    const out = logs();
    const failing = () => {
      throw new RangeError("u/someone/a.pdf");
    };
    await tick(["30 3 * * *"], { DB: { prepare: failing, batch: failing } });
    expect(out.lines).toContain(
      JSON.stringify({ evt: "cron_job_failed", job: "quota_reconcile", error: "RangeError" }),
    );
    expect(out.text()).not.toContain("someone");
    await tick(["30 3 * * *"]);
  });

  // Break: the mail service refuses every sign-in code and only the people waiting for one know.
  it("SITE-03 mail the service refuses is not ok for an hour or until one is sent", async () => {
    await tick(TRIGGERS);
    const parsed = configFor(env);
    if (!parsed.ok) throw new Error("config");
    const config = { ...parsed.config, account: { ...parsed.config.account, devMailbox: false } };
    const mail = async (code: string | null) => {
      const sent: Promise<unknown>[] = [];
      const send = async () => {
        if (code !== null) throw Object.assign(new Error("someone@example.test"), { code });
      };
      const mailer = await mailerFor({ ...env, EMAIL: { send } } as never, config, {
        waitUntil: (promise) => void sent.push(promise),
      });
      expect(await mailer({ to: "someone@example.test", subject: "s", text: "t", html: "h" })).toBe(true);
      await Promise.all(sent);
    };
    for (const code of ["E_DELIVERY_FAILED", "E_VALIDATION_ERROR", "E_RECIPIENT_SUPPRESSED"]) {
      await mail(code);
      expect(await next(), code).toEqual([200]);
    }
    await mail("E_SENDER_DOMAIN_NOT_CONFIGURED");
    expect(await next()).toEqual([503, "mail"]);
    expect(await rooms()).toBe(200);
    await mail("E_DELIVERY_FAILED");
    expect(await next()).toEqual([503, "mail"]);
    await mail(null);
    expect(await next()).toEqual([200]);
    await mail("E_DAILY_LIMIT_EXCEEDED");
    expect(await next()).toEqual([503, "mail"]);
    later(58 * 60_000);
    await tick(TRIGGERS);
    expect(await next()).toEqual([200]);
  });
});

describe("incident switches", () => {
  it("DEMO-03 with DEMO_ENABLED=false a demo create and a demo claim are 404 not_found; live works; /s?mode=demo still serves", async () => {
    const vars = { DEMO_ENABLED: "false" };
    const demo = await screen("demo");
    const create = await api("/api/screens", { body: { mode: "demo" }, vars });
    expect(create.status).toBe(404);
    expect(create.body).toEqual({ type: "about:blank", status: 404, code: "not_found" });
    expect((await claim(demo.code, "owner", { vars })).status).toBe(404);
    expect((await api("/api/screens", { body: { mode: "live" }, vars })).status).toBe(201);
    expect((await api("/s?mode=demo", { vars })).status).toBe(200);
  });

  it("DEMO-03 the demo switch off refuses a demo create and a demo claim the same way; live and a demo already paired go on", async () => {
    const [waiting, paired] = [await screen("demo"), await screen("demo")];
    const { pid } = await pair(paired.code);
    await d1("INSERT INTO setting (key, value, updated_at) VALUES ('demo', 'off', 0)");
    try {
      const create = await api("/api/screens", { body: { mode: "demo" } });
      expect([create.status, create.body.code]).toEqual([404, "not_found"]);
      expect((await claim(waiting.code)).status).toBe(404);
      expect((await api("/api/screens", { body: { mode: "live" } })).status).toBe(201);
      const { items } = (await files(pid)).body;
      expect((await approve(pid, [items[0]?.id as string])).status).toBe(200);
    } finally {
      await d1("DELETE FROM setting WHERE key = 'demo'");
    }
  });

  // Break: /admin says Open or On while a var has the feature off.
  it("DEMO-03 /admin shows the stricter of the switch and the var for guest_drop and demo", async () => {
    const { sid } = await admin();
    const shown = async (vars: Record<string, string>) => {
      const { body } = await api("/api/admin/status", { ...cookie(sid), vars });
      const all = Object.fromEntries(
        (body.switches as { name: string; value: string }[]).map((s) => [s.name, s.value]),
      );
      return [all.guest_drop, all.demo];
    };
    expect(await shown({ GUEST_DROP: "off", DEMO_ENABLED: "false" })).toEqual(["off", "off"]);
    await d1("INSERT INTO setting (key, value, updated_at) VALUES ('guest_drop', 'pass', 0)");
    try {
      expect(await shown({ GUEST_DROP: "open", DEMO_ENABLED: "true" })).toEqual(["off", "on"]);
    } finally {
      await d1("DELETE FROM setting WHERE key = 'guest_drop'");
    }
  });
});

describe("the sign-in pages' client rules", () => {
  it.each([
    ["/library", "/library"],
    ["/account", "/account"],
    ["//evil.example/x", "/library"],
    ["https://evil.example/", "/library"],
    ["/\\evil.example", "/library"],
    ["/\t/evil.example", "/library"],
    ["javascript:alert(1)", "/library"],
    [undefined, "/library"],
  ])("AUTH-22 a sign-in's next %j lands on %s, never off this site", (next, expected) => {
    expect(landing(next)).toBe(expected);
  });

  const FOLDER = "Ab3_-Zz9Ab3_-Zz9Ab3_-Z";
  it.each([
    [`/library?f=${FOLDER}`, `/library?f=${FOLDER}`],
    ["/library", "/library"],
    ["/account", "/account"],
    ["/library?f=", "/library"],
    [`/library?f=${FOLDER}A`, "/library"],
    [`/library?f=${FOLDER.slice(1)}`, "/library"],
    [`/library?f=${"a".repeat(200)}`, "/library"],
    [`/library?f=${FOLDER}&next=//evil.example`, "/library"],
    [`/library?f=${FOLDER}&x=1`, "/library"],
    [`/library?f=${FOLDER}#//evil.example`, "/library"],
    [`/library?f=${FOLDER}\n`, "/library"],
    [`/library?f=${FOLDER.slice(0, 20)}%2F%2F`, "/library"],
    ["/library?f=%2F%2Fevil.example", "/library"],
    ["/library?f=//evil.example/aaaaaa", "/library"],
    [`/library?f=${FOLDER.slice(0, 21)}.`, "/library"],
    [`//library?f=${FOLDER}`, "/library"],
    [`/library/?f=${FOLDER}`, "/library"],
    [`/library?F=${FOLDER}`, "/library"],
    [`/files?f=${FOLDER}`, "/library"],
    [`/\\evil.example?f=${FOLDER}`, "/library"],
    ["//evil.example", "/library"],
  ])("AUTH-22 the server's allow-list: next %j becomes %s", (next, expected) => {
    expect(safeNext(next)).toBe(expected);
  });

  it("SITE-02 the Turnstile policy passes its one script URL and refuses every other, in the page and in the browser's own policy", () => {
    const made: { name: string; rules: { createScriptURL(u: string): string } }[] = [];
    vi.stubGlobal("trustedTypes", {
      createPolicy: (name: string, rules: { createScriptURL(u: string): string }) => {
        made.push({ name, rules });
        return rules;
      },
    });
    expect(turnstileUrl(TURNSTILE_SCRIPT)).toBe(
      "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit",
    );
    expect(made.map((p) => p.name)).toEqual(["bloop-turnstile"]);
    for (const url of [
      "https://evil.example/api.js",
      "https://challenges.cloudflare.com/turnstile/v0/api.js",
      "/js/x.js",
    ]) {
      expect(() => turnstileUrl(url), url).toThrow("script URL not allowed");
      expect(() => made[0]?.rules.createScriptURL(url), url).toThrow("script URL not allowed");
    }
  });

  it.each([
    [1, 0, "That code didn't match, try again"],
    [5, 0, "Too many tries, ask for a new code"],
    [1, -1, "That code expired, ask for a new one"],
  ])("AUTH-10 one server answer, on try %i with %i ms left, reads as %j", (tries, left, line) => {
    const now = Date.now();
    expect(codeFailure({ tries, expiresAt: now + left, now: now + (left < 0 ? 1 : 0) })).toBe(line);
  });

  // A loop would never settle, so each case has a short timeout.
  it.each([[true], [false]])(
    "AUTH-11 a write the server keeps refusing for a fresh proof ends with that refusal, never a loop (proof made: %s)",
    async (proved) => {
      const refusal = () => ({ ok: false, error: "reauth_required" });
      expect(
        await withStepUp(
          async () => refusal(),
          async () => proved,
        ),
      ).toEqual(proved ? refusal() : { ...refusal(), away: true });
    },
    1000,
  );

  it("AUTH-23 a canceled or failed passkey sheet is null, so the caller changes nothing", async () => {
    const credentials = {
      create: () => Promise.reject(new DOMException("canceled", "NotAllowedError")),
      get: () => Promise.resolve(null),
    };
    vi.stubGlobal("navigator", { credentials });
    const options = { challenge: "AQID", user: { id: "AQID" }, allowCredentials: [{ id: "AQID", type: "public-key" }] };
    expect(await create(options)).toBeNull();
    expect(await get(options)).toBeNull();
  });

  const buf = (...b: number[]) => new Uint8Array(b).buffer;
  /** The browser's credential sheet: records what `read` takes from the options it was handed and answers `reply`. */
  function sheet(method: "get" | "create", read: (k: View) => unknown[], reply: object) {
    const seen: unknown[] = [];
    vi.stubGlobal("navigator", {
      credentials: {
        [method]: async (o: { publicKey: View }) => {
          seen.push(...read(o.publicKey));
          return { id: "cred", type: "public-key", rawId: buf(251, 255), ...reply };
        },
      },
    });
    return seen;
  }
  const decoded = { id: "cred", rawId: "-_8", type: "public-key", clientExtensionResults: {} };

  it("AUTH-12 an assertion goes out as base64url JSON, the challenge decoded to bytes for the browser", async () => {
    const seen = sheet("get", (k) => [[...k.challenge], [...k.allowCredentials[0].id]], {
      authenticatorAttachment: "platform",
      getClientExtensionResults: () => ({}),
      response: { clientDataJSON: buf(1), authenticatorData: buf(2), signature: buf(3), userHandle: null },
    });
    const got = await get({ challenge: "-_8", allowCredentials: [{ id: "AQID", type: "public-key" }] });
    expect(seen).toEqual([
      [251, 255],
      [1, 2, 3],
    ]);
    expect(got).toEqual({
      ...decoded,
      authenticatorAttachment: "platform",
      response: { clientDataJSON: "AQ", authenticatorData: "Ag", signature: "Aw", userHandle: null },
    });
  });

  it("AUTH-12 a registration decodes the challenge, user id and excluded ids to bytes, and sends the attestation as base64url", async () => {
    const seen = sheet(
      "create",
      (k) => [[...k.challenge], [...k.user.id], [...k.excludeCredentials[0].id], k.user.name],
      { response: { clientDataJSON: buf(1), attestationObject: buf(2), getTransports: () => ["internal"] } },
    );
    const got = await create({
      challenge: "-_8",
      user: { id: "AQID", name: "a@example.test" },
      excludeCredentials: [{ id: "BAU", type: "public-key" }],
    });
    expect(seen).toEqual([[251, 255], [1, 2, 3], [4, 5], "a@example.test"]);
    expect(got).toEqual({
      ...decoded,
      response: { clientDataJSON: "AQ", attestationObject: "Ag", transports: ["internal"] },
    });
  });
});
