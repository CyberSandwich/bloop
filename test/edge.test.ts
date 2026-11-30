// What every response and every request at the edge must hold: headers on real responses, origin and file-origin
// isolation, the export endpoint, logs, the deploy token, the thumbnail proxy, the incident switches and the guards on
// the test relaxations. Project `worker`: no socket, so a screen is driven over its poll path.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { codeFailure, landing, withStepUp } from "../public/js/auth/rules.js";
import { TURNSTILE_SCRIPT, turnstileUrl } from "../public/js/core/tt.js";
import { create, get } from "../public/js/core/webauthn.js";
import { linkFileName, slugBase } from "../public/js/shared/names.js";
import { DEMO_ITEMS, DEMO_VIDEO_ID } from "../src/shared/demo-catalog.ts";
import { devRelaxed, testRelaxed } from "../src/worker/auth/local.ts";
import { configFor } from "../src/worker/config.ts";
import { servePage } from "../src/worker/pages.ts";
import { GraphFileSource } from "../src/worker/seams/file-source/graph.ts";
import { MAX_LINK_CHARS, mintLink, protocolUri } from "../src/worker/seams/open-path/links.ts";
import foreignHost from "./fixtures/graph/item-foreign-host.json";
import thumb from "./fixtures/media/yt-thumb.jpg";
import {
  api,
  approve,
  call,
  claim,
  cookie,
  d1,
  fetchLink,
  files,
  links,
  logs,
  member,
  ORIGIN,
  PROTOCOL_PREFIX,
  pair,
  problemOf,
  screen,
  screenObject,
  screenSocket,
  setLaunchMode,
  stagePut,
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
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; media-src 'self'; connect-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types bloop-worker; upgrade-insecure-requests";
// The sign-in, invite and report pages: the app policy plus the Turnstile script and frame, and the one Trusted Types
// policy that script's URL goes through.
const AUTH_CSP =
  "default-src 'none'; script-src 'self' https://challenges.cloudflare.com; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; frame-src https://challenges.cloudflare.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types bloop-turnstile; upgrade-insecure-requests";
const API_CSP = "default-src 'none'; frame-ancestors 'none'";
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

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
        expect.stringMatching(/^<script type="module" src="\/js\/\w+\.js">$/),
      ]);
      expect(html).not.toMatch(/<script\b[^>]*>\s*[^<\s]/i);
      expect(html).not.toMatch(/\son[a-z]+\s*=|\sstyle\s*=|javascript:/i);
    },
  );

  it("SITE-01 SITE-08 OPEN-05 every response is unframeable, HSTS for two years and sends no Referer, the 404 page and API problems included", async () => {
    const unknownApi = await api("/api/no-such-route");
    expect(unknownApi.status).toBe(404);
    expect(unknownApi.headers.get("Content-Security-Policy")).toBe(API_CSP);
    expect(unknownApi.headers.get("Cache-Control")).toBe("no-store");
    const unknownPage = await api("/no-such-page");
    expect(unknownPage.status).toBe(404);
    expect(unknownPage.body).toContain("This Page Isn't Here");
    expect(unknownPage.headers.get("Content-Security-Policy")).toBe(LANDING_CSP);
    for (const path of ["/", "/a", "/s", "/no-such-page", "/api/health", "/api/no-such-route", "/yt/nope.jpg"]) {
      const res = await api(path);
      expect(res.headers.get("Content-Security-Policy"), path).toContain("frame-ancestors 'none'");
      expect(res.headers.get("X-Frame-Options"), path).toBe("DENY");
      expect(res.headers.get("Strict-Transport-Security"), path).toBe("max-age=63072000; includeSubDomains");
      expect(res.headers.get("Referrer-Policy"), path).toBe("no-referrer");
    }
  });

  it("OPEN-08 a deck is a no-store, nosniff attachment under a sandbox whatever the query, a PDF view inline under object-src 'self', both CORP same-origin", async () => {
    const { url } = await approved();
    const deck = await fetchLink(`${url}?OR=ProtocolHandler&CID=abc`);
    expect(deck.status).toBe(200);
    expect(deck.headers.get("Content-Type")).toBe(PPTX);
    expect(deck.headers.get("Content-Disposition")).toBe("attachment");
    expect(deck.headers.get("Content-Security-Policy")).toContain("sandbox");
    expect(deck.headers.get("Cross-Origin-Resource-Policy")).toBe("same-origin");
    expect(deck.headers.get("Cache-Control")).toBe("no-store");
    expect(deck.headers.get("X-Content-Type-Options")).toBe("nosniff");
    const deckBytes = new Uint8Array(await deck.arrayBuffer());
    expect([...deckBytes.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    expect(Number(deck.headers.get("Content-Length"))).toBe(deckBytes.length);

    // A guest PDF, offered and then clicked open: the view link serves it inline.
    const scr = await screen("live");
    const { pid } = await pair(scr.code, "guest");
    const bytes = powerpoint();
    expect((await stagePut(pid, bytes, { name: "Notes.pdf" })).body.state).toBe("ready");
    await runInDurableObject(screenObject(scr.ref), (screenObj) =>
      (screenObj as unknown as { apply(e: unknown): Promise<unknown> }).apply({
        e: "open.click",
        now: Date.now(),
        minutes: 60,
      }),
    );
    const minted = await links(scr.sid, "protocol", 0);
    expect(minted.status, JSON.stringify(minted.body)).toBe(200);
    const view = minted.body.links;
    const pdf = await fetchLink(view.pdf as string);
    expect(pdf.headers.get("Content-Type")).toBe("application/pdf");
    expect(pdf.headers.get("Content-Disposition")).toBe("inline");
    expect(pdf.headers.get("Content-Security-Policy")).toBe(
      "default-src 'none'; object-src 'self'; frame-ancestors 'none'",
    );
    expect(pdf.headers.get("Cross-Origin-Resource-Policy")).toBe("same-origin");
    expect(new Uint8Array(await pdf.arrayBuffer())).toEqual(bytes);
  });

  it("IMG-01 the demo photo's view link is its fixed image/jpeg, inline, nosniff, no-store, under a sandbox", async () => {
    const { url } = await approved("protocol", [DEMO_ITEMS.horizontal.id]);
    const image = await fetchLink(url);
    expect(image.status).toBe(200);
    expect(image.headers.get("Content-Type")).toBe("image/jpeg");
    expect(image.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(image.headers.get("Content-Disposition")).toBe("inline");
    expect(image.headers.get("Content-Security-Policy")).toBe("default-src 'none'; sandbox; frame-ancestors 'none'");
    expect(image.headers.get("Cache-Control")).toBe("no-store");
    expect([...new Uint8Array(await image.arrayBuffer()).slice(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
  });
});

describe("the /f/ path", () => {
  it("OPEN-07 OPTIONS, PROPFIND and every write are 405 with Allow: GET, HEAD, and cost no fetch", async () => {
    const { url } = await approved();
    for (const method of ["OPTIONS", "PROPFIND", "PUT", "POST", "DELETE", "PATCH", "MKCOL"]) {
      const res = await fetchLink(url, { method, ...(method === "POST" || method === "PUT" ? { body: "x" } : {}) });
      expect(res.status, method).toBe(405);
      expect(res.headers.get("Allow"), method).toBe("GET, HEAD");
      expect((await problemOf(res)).code).toBe("method_not_allowed");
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
        expect(slugBase(name)).toMatch(/^[A-Za-z0-9-]{1,60}$/);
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
      expect(link.url.length).toBeLessThanOrEqual(MAX_LINK_CHARS);
      expect(MAX_LINK_CHARS).toBe(200);
      expect(protocolUri(link.url).length).toBeLessThanOrEqual(256);
    }
  });
});

describe("origins", () => {
  const OLD = "https://bloop.dsap.workers.dev";
  const SITE = { PUBLIC_ORIGIN: "https://bloop.here" };

  it("a workers.dev GET is 301 to PUBLIC_ORIGIN, a secret path no-store; a POST is 403 with no Location", async () => {
    const moved = await call(new Request(`${OLD}/a?c=ABC123`), SITE);
    expect(moved.status).toBe(301);
    expect(moved.headers.get("Location")).toBe("https://bloop.here/a?c=ABC123");
    expect(moved.headers.get("Cache-Control")).toBe("max-age=3600");
    expect(await moved.text()).toBe("");
    for (const path of ["/f/token/name.pdf?x=1", "/b/token", "/p/token", "/fo/other"]) {
      const secret = await call(new Request(`${OLD}${path}`), SITE);
      expect(secret.status, path).toBe(301);
      expect(secret.headers.get("Cache-Control"), path).toBe("no-store");
    }
    const post = await call(new Request(`${OLD}/api/screens`, { method: "POST", body: "{}" }), SITE);
    expect(post.status).toBe(403);
    expect(post.headers.get("Location")).toBeNull();
    expect(await problemOf(post)).toMatchObject({ code: "forbidden_origin" });
    const upgrade = await call(new Request(`${OLD}/api/screen/ws?ref=x`, { headers: { Upgrade: "websocket" } }), SITE);
    expect(upgrade.status).toBe(403);
  });

  it("FO-01 the file origin answers only /fo/ping and its file paths; every other path on it moves to PUBLIC_ORIGIN", async () => {
    const vars = { FILE_ORIGIN: "https://files.example.test" };
    const ping = await call(new Request("https://files.example.test/fo/ping"), vars);
    expect(ping.status).toBe(204);
    expect(ping.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);
    const other = await call(new Request("https://files.example.test/privacy?x=1"), vars);
    expect(other.status).toBe(301);
    expect(other.headers.get("Location")).toBe(`${ORIGIN}/privacy?x=1`);
    // On PUBLIC_ORIGIN the path is as unknown as any other.
    expect((await api("/fo/ping", { vars })).status).toBe(404);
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

  it("OPEN-08 a request that carries a Service-Worker header is refused on the file origin, the same request without it is served", async () => {
    const { base } = await previewBase();
    const refused = await get(`${base}/t.webp`, { "Service-Worker": "script" });
    expect(refused.status).toBe(403);
    expect(await problemOf(refused)).toMatchObject({ code: "forbidden_origin" });
    expect((await get(`${base}/t.webp`)).status).toBe(200);
  });

  it("LIB-04 a preview serves only the version it was minted for and only while its minting session lives", async () => {
    const { m, file, base } = await previewBase();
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
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(await seen()).toBe(stale);
    // The same cookie on the app's own origin is read and touches the session: the check above can see a read.
    expect((await api("/api/me", { ...cookie(m.sid), vars })).status).toBe(200);
    expect(Number(await seen())).toBeGreaterThan(stale);
    expect((await get(base.replace(HOST, ORIGIN) + "/t.webp")).status).toBe(404);
  });
});

describe("guards on the test relaxations", () => {
  it("a deployed PUBLIC_ORIGIN refuses TEST_TIMING, DEV_MAILBOX and DEV_LOCAL, and a deployed request relaxes no limit", () => {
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
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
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
    async (_name, vars, headers) => {
      const page = await serve("/plain?proto=both", vars, headers);
      expect(page.headers.get("Content-Security-Policy")).toBe(
        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
      );
      expect(page.headers.get("X-Frame-Options")).toBe("DENY");
      expect(await page.text()).toBe(PAGE);
      const staged = await serve("/plain?state=x", vars, headers);
      expect([await staged.text(), staged.headers.get("ETag")]).toEqual([PAGE, '"v1"']);
      for (const path of ["/dev/page", "/proto/x.css", "/DEV/page", "/proto", "/dev.html", "/Proto.html"]) {
        expect((await serve(path, vars, headers)).status, path).toBe(404);
      }
    },
  );

  const STAGE = '<script type="module" src="/dev/stage.js"></script>';

  it("SITE-10 on and local: ?state= puts the stage script first in the head under its own ETag, from the whole file", async () => {
    seen.length = 0;
    const page = await serve(
      "/plain?state=s-open",
      { DEV_LOCAL: "1" },
      { Range: "bytes=0-9", "If-None-Match": '"v1"' },
    );
    expect(await page.text()).toBe(`<html><head>${STAGE}<title>t</title></head><body>b</body></html>`);
    expect([page.status, page.headers.get("ETag"), page.headers.get("Cache-Control")]).toEqual([
      200,
      '"v1-state-s-open"',
      "private, no-cache",
    ]);
    expect(seen[0]?.get("Range")).toBeNull();
    expect(seen[0]?.get("If-None-Match")).toBeNull();
    const both = await serve("/plain?state=a&proto=both", { DEV_LOCAL: "1" });
    expect(await both.text()).toBe(
      `<html><head>${STAGE}<title>t</title><link rel="stylesheet" href="/proto/both.css"><script type="module" src="/proto/both.js"></script></head><body>b</body></html>`,
    );
    expect(both.headers.get("ETag")).toBe('"v1-proto-both-state-a"');
  });

  it.each(["", "X", "a_b", "../x", "x.css", "x%2Fy"])(
    "SITE-10 on and local: ?state=%s is no state and the page is served as written",
    async (id) => {
      const page = await serve(`/plain?state=${encodeURIComponent(id)}`, { DEV_LOCAL: "1" });
      expect([page.status, await page.text(), page.headers.get("ETag")]).toEqual([200, PAGE, '"v1"']);
    },
  );

  it("SITE-10 on and local: the gallery's own pages are never staged", async () => {
    const page = await serve("/dev/page?state=x", { DEV_LOCAL: "1" });
    expect(await page.text()).toBe(PAGE);
  });

  it.each([
    ["off", {}, 404],
    ["on and a deployed origin", { DEV_LOCAL: "1", PUBLIC_ORIGIN: "https://bloop.here", FILE_ORIGIN: "" }, 404],
    ["on and local", { DEV_LOCAL: "1" }, 200],
  ])(
    "SITE-10 %s: a member page's shell with ?state= answers %s in preview, with no session",
    async (_n, vars, want) => {
      await setLaunchMode("preview");
      const shell = await api("/library?state=l-rows", { vars });
      expect(shell.status).toBe(want);
      if (want === 200) {
        expect(shell.body).toContain(STAGE);
        expect(shell.headers.get("Cache-Control")).toBe("private, no-cache");
        // The shell only: the API still wants a session.
        expect((await api("/api/library?state=l-rows", { vars })).status).toBe(401);
      }
      // Without a state nothing opens.
      expect((await api("/library", { vars })).status).toBe(404);
    },
  );

  it("SITE-10 on and a non-loopback client: a member page's shell with ?state= still answers 404", async () => {
    await setLaunchMode("preview");
    expect((await api("/library?state=l-rows", { vars: { DEV_LOCAL: "1" }, ip: "203.0.113.7" })).status).toBe(404);
  });

  it("SITE-10 on and local: a page may be framed from localhost and carries no X-Frame-Options", async () => {
    const page = await serve("/plain", { DEV_LOCAL: "1" });
    expect(page.headers.get("Content-Security-Policy")).toBe(`default-src 'none'; ${SELF_FRAMES}; base-uri 'none'`);
    expect(page.headers.get("X-Frame-Options")).toBeNull();
    expect(await page.text()).toBe(PAGE);
    const real = await api("/a", { vars: { DEV_LOCAL: "1" } });
    expect(real.headers.get("Content-Security-Policy")).toContain(SELF_FRAMES);
    expect(real.headers.get("X-Frame-Options")).toBeNull();
  });

  it.each([
    ["a stylesheet", "x", '<link rel="stylesheet" href="/proto/x.css">'],
    [
      "a stylesheet and a module",
      "both",
      '<link rel="stylesheet" href="/proto/both.css"><script type="module" src="/proto/both.js"></script>',
    ],
  ])(
    "SITE-10 on and local: ?proto= adds %s before </head> under its own ETag, from the whole file",
    async (_n, name, tags) => {
      seen.length = 0;
      const page = await serve(
        `/plain?proto=${name}`,
        { DEV_LOCAL: "1" },
        { Range: "bytes=0-9", "If-None-Match": '"v1"' },
      );
      expect(await page.text()).toBe(`<html><head><title>t</title>${tags}</head><body>b</body></html>`);
      expect(page.status).toBe(200);
      expect(page.headers.get("ETag")).toBe(`"v1-proto-${name}"`);
      expect(page.headers.get("Cache-Control")).toBe("private, no-cache");
      expect(page.headers.get("Content-Length")).toBeNull();
      expect(seen[0]?.get("Range")).toBeNull();
      expect(seen[0]?.get("If-None-Match")).toBeNull();
      expect((await serve(`/plain?proto=${name}`, { DEV_LOCAL: "1" }, {}, "HEAD")).body).toBeNull();
    },
  );

  it.each(["", "X", "a_b", "../x", "x.css", "x%2Fy", "none"])(
    "SITE-10 on and local: ?proto=%s is not a file here and the page is served as written",
    async (name) => {
      const page = await serve(`/plain?proto=${encodeURIComponent(name)}`, { DEV_LOCAL: "1" });
      expect([page.status, await page.text(), page.headers.get("ETag")]).toEqual([200, PAGE, '"v1"']);
    },
  );

  it("SITE-10 on and local: /dev and /proto files are served, an asset that is not HTML untouched", async () => {
    expect((await serve("/dev/page", { DEV_LOCAL: "1" })).status).toBe(200);
    const css = await serve("/proto/x.css?proto=x", { DEV_LOCAL: "1" });
    expect([css.status, await css.text(), css.headers.get("ETag")]).toEqual([200, "a{}", null]);
  });
});

describe("logs, export and the deploy token", () => {
  it("SITE-03 a demo pair, approve, fetch and end log no sid, pid, code, link token, pepper or raw IP", async () => {
    const out = logs();
    const ip = "198.51.100.77";
    const scr = await screen("demo", ip);
    const claimed = await claim(scr.code, "owner", { ip });
    const { pid } = claimed.body;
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

  const TOKEN = (env as unknown as { IT_EXPORT_TOKEN: string }).IT_EXPORT_TOKEN;
  const exportAt = <T = unknown>(
    query = "",
    token: string | null = TOKEN,
    o: { ip?: string; vars?: Record<string, string> } = {},
  ) => api<T>(`/api/it/export${query}`, { ...(token === null ? {} : { auth: token }), ...o });
  type Row = Record<string, string | number | null>;

  it("SITE-06 a guest file named =HYPERLINK(1).pptx reaches the CSV as '=HYPERLINK(1).pptx, and no line starts with a formula character", async () => {
    const scr = await screen("live");
    const { pid } = await pair(scr.code, "guest");
    const sock = await screenSocket(scr.sid);
    const staged = await stagePut(pid, validPdf(), { name: "=HYPERLINK(1).pdf" });
    expect(staged.body.state).toBe("ready");
    sock.send({ t: "open.click" });
    await sock.waitFor((f) => f.t === "open");
    await api("/api/end", { body: {}, auth: pid });
    const csv = await vi.waitFor(async () => {
      const text = (await exportAt<string>("?format=csv")).body;
      expect(text).toContain("HYPERLINK");
      return text;
    });
    expect(csv.split("\r\n").find((l) => l.includes("HYPERLINK"))).toContain(",'=HYPERLINK(1).pdf,guest,");
    expect(csv.split("\r\n").some((l) => /^[=+\-@]/.test(l))).toBe(false);
  });

  it("SITE-07 no, wrong and short tokens are 401, and so is any token when none is set", async () => {
    for (const token of [null, "wrong-token-wrong-token-wrong-token-00", "x"]) {
      const res = await exportAt("?format=json", token);
      expect(res.status, String(token)).toBe(401);
      expect(res.body).toEqual({ type: "about:blank", status: 401, code: "unauthorized" });
    }
    expect((await exportAt("", TOKEN, { vars: { IT_EXPORT_TOKEN: "" } })).status).toBe(401);
  });

  it("SITE-07 the right token gets strict headers and no caching; every run writes an export.run row; a bad range is 400", async () => {
    const res = await exportAt("?format=csv");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("Content-Disposition")).toMatch(/^attachment; filename="bloop-audit-.*\.csv"$/);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Content-Security-Policy")).toBe(API_CSP);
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
    expect([ci?.needs].flat()).toContain("check");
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

  it("PREVIEW-01 a good answer is image/jpeg, nosniff, a day of cache and under the api policy; a repeat is served from the cache", async () => {
    const seen = upstream();
    const s = site();
    const res = await s.get(PATH);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/jpeg");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=86400");
    expect(res.headers.get("Content-Security-Policy")).toBe(API_CSP);
    expect(res.headers.get("Set-Cookie")).toBeNull();
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array(thumb));
    for (let i = 0; i < 3; i++) expect((await (await s.get(PATH)).arrayBuffer()).byteLength).toBe(thumb.byteLength);
    expect(seen).toHaveLength(1);
  });

  it("PREVIEW-01 every bad upstream answer is a 404 no-store problem with no detail, and the next good one is served", async () => {
    const s = site();
    for (const mode of ["redirect", "status", "png", "html", "no-type", "bad-magic", "big", "throw"] as const) {
      const seen = upstream(mode);
      const res = await s.get(PATH);
      expect(res.status, mode).toBe(404);
      expect(res.headers.get("Cache-Control"), mode).toBe("no-store");
      expect(res.headers.get("Content-Type"), mode).toBe("application/problem+json");
      const body = await res.text();
      expect(JSON.parse(body), mode).toEqual({ type: "about:blank", status: 404, code: "not_found" });
      expect(body).not.toMatch(/ytimg|evil|upstream/i);
      expect(seen, mode).toHaveLength(1);
      vi.restoreAllMocks();
    }
    upstream();
    expect((await s.get(PATH)).status).toBe(200);
  });

  it("PREVIEW-01 one fixed upstream request carries nothing of the client's", async () => {
    const seen = upstream();
    const res = await site().get(`${PATH}?cb=1&next=https://evil.example`, {
      headers: {
        Cookie: "__Host-bloop_sid=secret",
        Authorization: "Bearer secret",
        Referer: "https://elsewhere.example/",
      },
    });
    expect(res.status).toBe(200);
    await res.arrayBuffer();
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe(`https://i.ytimg.com/vi/${DEMO_VIDEO_ID}/hqdefault.jpg`);
    expect(seen[0]?.init?.redirect).toBe("manual");
    const sent = JSON.stringify(seen[0]?.init?.headers).toLowerCase();
    for (const secret of ["secret", "evil", "elsewhere", "cookie", "authorization", "referer"]) {
      expect(sent, secret).not.toContain(secret);
    }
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
      expect(res.status, path).toBe(404);
      expect(res.headers.get("Cache-Control"), path).toBe("no-store");
      await res.text();
    }
    for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
      const res = await s.get(PATH, { method });
      expect(res.status, method).toBe(405);
      expect(res.headers.get("Allow"), method).toBe("GET");
      await res.text();
    }
    expect(seen).toHaveLength(0);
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
    ["code_invalid", 1, 0, "That code didn't match. Try again."],
    ["code_invalid", 5, 0, "Too many tries. Ask for a new code."],
    ["code_invalid", 1, -1, "That code expired. Ask for a new one."],
    ["offline", 1, 0, "You're offline. Check your connection."],
  ])("AUTH-10 one server answer, %s on try %i with %i ms left, reads as %j", (error, tries, left, line) => {
    const now = Date.now();
    expect(codeFailure(error, { tries, expiresAt: now + left, now: now + (left < 0 ? 1 : 0) })).toBe(line);
  });

  // A loop would never settle, so each case has a short timeout.
  it.each([[true], [false]])(
    "AUTH-11 a write the server keeps refusing for a fresh proof ends with that refusal, never a loop (proof made: %s)",
    async (proved) => {
      const refusal = { ok: false, error: "reauth_required" };
      expect(
        await withStepUp(
          async () => refusal,
          async () => proved,
        ),
      ).toEqual(refusal);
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

  it("AUTH-12 an assertion goes out as base64url JSON, the challenge decoded to bytes for the browser", async () => {
    const seen: unknown[] = [];
    const bytes = (...b: number[]) => new Uint8Array(b).buffer;
    vi.stubGlobal("navigator", {
      credentials: {
        get: async (o: { publicKey: { challenge: Uint8Array; allowCredentials: { id: Uint8Array }[] } }) => {
          seen.push([...o.publicKey.challenge], [...(o.publicKey.allowCredentials[0]?.id ?? [])]);
          return {
            id: "cred",
            type: "public-key",
            rawId: bytes(251, 255),
            authenticatorAttachment: "platform",
            getClientExtensionResults: () => ({}),
            response: { clientDataJSON: bytes(1), authenticatorData: bytes(2), signature: bytes(3), userHandle: null },
          };
        },
      },
    });
    const got = await get({ challenge: "-_8", allowCredentials: [{ id: "AQID", type: "public-key" }] });
    expect(seen).toEqual([
      [251, 255],
      [1, 2, 3],
    ]);
    expect(got).toEqual({
      id: "cred",
      rawId: "-_8",
      type: "public-key",
      authenticatorAttachment: "platform",
      clientExtensionResults: {},
      response: { clientDataJSON: "AQ", authenticatorData: "Ag", signature: "Aw", userHandle: null },
    });
  });

  it("AUTH-12 a registration decodes the challenge, user id and excluded ids to bytes, and sends the attestation as base64url", async () => {
    const seen: unknown[] = [];
    const bytes = (...b: number[]) => new Uint8Array(b).buffer;
    vi.stubGlobal("navigator", {
      credentials: {
        create: async (o: {
          publicKey: {
            challenge: Uint8Array;
            user: { id: Uint8Array; name: string };
            excludeCredentials: { id: Uint8Array }[];
          };
        }) => {
          const k = o.publicKey;
          seen.push([...k.challenge], [...k.user.id], [...(k.excludeCredentials[0]?.id ?? [])], k.user.name);
          return {
            id: "cred",
            type: "public-key",
            rawId: bytes(251, 255),
            response: { clientDataJSON: bytes(1), attestationObject: bytes(2), getTransports: () => ["internal"] },
          };
        },
      },
    });
    const got = await create({
      challenge: "-_8",
      user: { id: "AQID", name: "a@example.test" },
      excludeCredentials: [{ id: "BAU", type: "public-key" }],
    });
    expect(seen).toEqual([[251, 255], [1, 2, 3], [4, 5], "a@example.test"]);
    expect(got).toEqual({
      id: "cred",
      rawId: "-_8",
      type: "public-key",
      clientExtensionResults: {},
      response: { clientDataJSON: "AQ", attestationObject: "Ag", transports: ["internal"] },
    });
  });
});
