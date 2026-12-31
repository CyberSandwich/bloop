// Which static page answers a path, by launch mode (ADR 0026). Every non-dynamic request outside the static trees
// (wrangler.jsonc `run_worker_first`) passes through `servePage`, so the rules below hold whatever the asset layer
// would do with the raw path.
import { codePath, pathCode } from "../../public/js/shared/codes.js";
import { readCookie, SESSION_COOKIE, VIEW_COOKIE } from "./auth/cookies.ts";
import { dbOf } from "./auth/db.ts";
import { devRelaxed } from "./auth/local.ts";
import { type Member, type MemberOptions, requireStepUp, resolveMember } from "./auth/member.ts";
import { type Config, configFor } from "./config.ts";
import { DYNAMIC_PAGES, pageCsp, withHeaders } from "./headers.ts";
import { fail, redirect, setHeaders } from "./http.ts";
import { SECRET_SHAPE } from "./ids.ts";
import { launchState } from "./mode.ts";
import { pillRequest, rewriteBody, withAccountPill } from "./nav-pill.ts";
import { AUTH_SHELLS, MEMBER_PAGES, OWN_PAGE, SETTINGS, VARIANTS, type Variant } from "./page-registry.ts";
import { type ForwardEnv, forward, isPublicTree, type PublicSite } from "./public/forward.ts";
import { type Limiter, spendLimit } from "./rate-limit.ts";
import { joiningOn } from "./settings.ts";

const SHELLS: ReadonlySet<string> = new Set(AUTH_SHELLS);
const MEMBERS: ReadonlySet<string> = new Set(MEMBER_PAGES);

const PROTO_NAME = /^[a-z0-9-]+$/;
const DEV_TREES = /^\/(dev|proto)(\/|\.html$|$)/i;
const DEV_BUILD_NAME = "/dev/build.txt";
const DEV_FRAME_ANCESTORS = "frame-ancestors 'self' http://localhost:* http://127.0.0.1:*";

/** The slice of Env this module uses, so Node-side tests can import it (the Worker's Env needs the workers-types). */
export interface PageEnv extends ForwardEnv {
  DEV_LOCAL?: string;
  ASSETS: { fetch(request: Request): Promise<Response> };
  DB: unknown;
  RL_MEMBER_IP?: Limiter;
}

/**
 * The member a page shows for, or null as for a signed-out visitor. A cookie of the wrong shape is dropped before
 * any D1 read; a well-formed one spends the coarse per-IP RL_MEMBER_IP before the session lookup (AUTH-19), and
 * over it the page renders as signed out, never an error.
 */
async function pageMember(request: Request, env: PageEnv, config: Config, options: MemberOptions = {}) {
  const cookie = readCookie(request, SESSION_COOKIE);
  if (!cookie || !SECRET_SHAPE.test(cookie)) return null;
  if (await spendLimit(env.RL_MEMBER_IP, "RL_MEMBER_IP", request, config)) return null;
  const who = await resolveMember(request, env, config, options);
  return who.ok ? who.member : null;
}

/** A path no file has, so the asset layer answers its own 404 page: a hidden page looks exactly like a missing one. */
const MISSING = "/.missing";

/** The bare address is the room screen, so typing it on a room PC shows a code; `/s` stays for old links and codes. */
const ROOT = /^\/(index(\.html)?)?$/i;
const SCREEN = "/s";
/** The audience's page, which is here only while joining is on. */
const JOIN = "/j";

/**
 * The short address of a pairing code (shared/codes.js) leads to the phone's page with it. The code is not looked up here,
 * so the answer is the same for any, and opening the address spends neither the code nor a guess: the page's own claim
 * does (PAIR-07).
 */
function shortCode(request: Request, path: string): Response | null {
  const code = pathCode(path);
  if (!code || codePath(code).length !== path.length || !/^(GET|HEAD)$/.test(request.method)) return null;
  const headers = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };
  return withHeaders(redirect(`/a?c=${code}`, 302, headers), "landing");
}

/**
 * The path the rules look at: percent-decoded once, repeated slashes collapsed, dot segments resolved. Null (answer
 * 404) when it still holds `%` or `\`, when it is not valid UTF-8 escapes, or when its first segment is `open` in any
 * letter case: no request string reaches the open subtree except through a listed variant in open mode.
 */
function normalizePath(pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("%") || decoded.includes("\\")) return null;
  const segments: string[] = [];
  for (const part of decoded.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") segments.pop();
    else segments.push(part);
  }
  if (/^open(\.html)?$/i.test(segments[0] ?? "")) return null;
  return `/${segments.join("/")}`;
}

const fetchAs = (
  env: Pick<PageEnv, "ASSETS">,
  request: Request,
  path: string,
  headers: Headers = request.headers,
): Promise<Response> => env.ASSETS.fetch(new Request(new URL(path, request.url), { method: request.method, headers }));

export const notFound = (env: Pick<PageEnv, "ASSETS">, request: Request): Promise<Response> =>
  fetchAs(env, request, MISSING);

/** The page's own file, never served at its own address (`servePath`): it answers a member page in its place. */
const RESTRICTED = "/restricted";

/**
 * What a browser navigation to a member page gets in preview when no member is behind it: the sign-in prompt, with a
 * 403 (not 401, which promises a WWW-Authenticate challenge) that no cache keeps. Any other request keeps the 404.
 */
async function restricted(env: PageEnv, request: Request): Promise<Response> {
  const page = await fetchAs(env, request, RESTRICTED, wholeFile(request).headers);
  if (page.status !== 200) return notFound(env, request);
  return noindex(privateCopy(new Response(page.body, { status: 403, headers: page.headers })));
}

/** The build output path of a variant's open file: `/` is `/open`, because `/open/` would be redirected. */
const openAsset = (path: string): string => (path === "/" ? "/open" : `/open${path}`);

const noindex = (response: Response): Response => setHeaders(response, { "X-Robots-Tag": "noindex" });

/** A page whose visibility depends on the cookie: no shared cache may keep or reuse it. */
const privateCopy = (response: Response): Response => {
  const out = setHeaders(response, { "Cache-Control": "private, no-store" });
  out.headers.append("Vary", "Cookie");
  return out;
};

/**
 * An admin's own preview of the open site: the view cookie plus a session that is an ADMIN_EMAILS member right now and
 * holds the admin step-up (AUTH-16), so a mailbox alone never shows it. The /admin shell itself needs only the role:
 * it holds nothing, and its first call is the one that raises the step-up pill.
 */
async function adminViewing(request: Request, env: PageEnv): Promise<boolean> {
  if (readCookie(request, VIEW_COOKIE) !== "open") return false;
  const config = configFor(env);
  if (!config.ok) return false;
  try {
    const member = await pageMember(request, env, config.config);
    if (!member?.admin) return false;
    const relax = devRelaxed(request, config.config);
    return (await requireStepUp(member, dbOf(env.DB), config.config, Date.now(), relax)) === null;
  } catch {
    console.error("admin_view_check_failed");
    return false;
  }
}

/**
 * Whom the page shows to: a session of an active email member the lockout admits (the C gate every member route
 * uses), and for an admin page an address in ADMIN_EMAILS. `allowDeleting`: also a member in the deletion grace (C(d)),
 * who has /settings alone: Cancel Deletion is there. An Entra user is not a member of the invite-only product, so they
 * see what a signed-out visitor sees.
 */
async function visibleMember(
  request: Request,
  env: PageEnv,
  config: Config,
  key: string,
  allowDeleting = false,
): Promise<Member | null> {
  const admin = key === "/admin";
  try {
    const member = await pageMember(request, env, config, { fresh: admin, allowDeleting });
    return member && (!admin || member.admin) ? member : null;
  } catch {
    // A database error hides the page like any other doubt; it never shows it and never answers 500.
    console.error("member_page_check_failed");
    return null;
  }
}

/** Whether a browser is opening a page, which is asked to sign in where any other request is told the page is missing. */
const navigating = (request: Request): boolean => (request.headers.get("Accept") ?? "").includes("text/html");

/** The way to the member's own page in the Library; missing while pages are off, and for a member who has none to fill. */
async function ownPage(request: Request, env: PageEnv, site: PublicSite): Promise<Response> {
  if (!(await site())) return notFound(env, request);
  const config = configFor(env);
  const member = config.ok ? await visibleMember(request, env, config.config, OWN_PAGE) : null;
  if (member) {
    return (await site(member.userId))
      ? privateCopy(redirect("/library?space=page"))
      : privateCopy(await notFound(env, request));
  }
  return navigating(request) ? restricted(env, request) : notFound(env, request);
}

/**
 * Answers a static request: a 404 for any form of `/open`, the public Worker's answer for its trees, the mode's file for a
 * listed variant, the preview rules for the account pages, else the plain asset, else a public page. The mode is read
 * only for a path that needs it, and `site` only for `OWN_PAGE`, the public trees and a path that no page or asset
 * answers.
 */
export async function servePage(
  original: Request,
  env: PageEnv,
  variants: readonly Variant[] = VARIANTS,
  site: PublicSite = async () => null,
): Promise<Response> {
  // The flag is read off the raw env first, so a request with it off costs nothing and a bad config means off.
  const config = env.DEV_LOCAL === "1" ? configFor(env) : null;
  if (!config?.ok || !devRelaxed(original, config.config)) return servePath(original, env, variants, site, false);
  const proto = protoName(original);
  const state = stateName(original);
  const request = proto || state ? wholeFile(original) : original;
  return devPage(request, await servePath(request, env, variants, site, true), env, proto, state);
}

/** `?proto=<name>` when it is a plain name, else null (the page is served as written). */
function protoName(request: Request): string | null {
  const name = new URL(request.url).searchParams.get("proto") ?? "";
  return PROTO_NAME.test(name) ? name : null;
}

/** `?state=<id>` when it is a plain name, else null: a state of the gallery (public/dev/), which stubs the page's network. */
function stateName(request: Request): string | null {
  const name = new URL(request.url).searchParams.get("state") ?? "";
  return PROTO_NAME.test(name) ? name : null;
}

/** First in the head, so it runs before every module script the page carries (module scripts run in document order). */
const STAGE_TAG = '<script type="module" src="/dev/stage.js"></script>';

/** The request without its conditions and range, so the asset layer answers with the whole file to rewrite. */
function wholeFile(request: Request): Request {
  const headers = new Headers(request.headers);
  for (const name of ["If-None-Match", "If-Modified-Since", "Range", "If-Range"]) headers.delete(name);
  return new Request(request, { headers });
}

/**
 * A local HTML page under DEV_LOCAL: framable from localhost, without the upgrade to https (Safari applies it to
 * 127.0.0.1 too, so no file of the page loads), and with the stylesheet and script of `public/proto/<name>`
 * (those that exist) added before `</head>` when asked for, and the gallery's stage script first in the head for a
 * `?state=` (never on the gallery's own pages). Anything else is as served.
 */
async function devPage(
  request: Request,
  response: Response,
  env: PageEnv,
  proto: string | null,
  state: string | null,
): Promise<Response> {
  if (!(response.headers.get("Content-Type") ?? "").includes("text/html")) return response;
  const out = new Response(response.body, response);
  const csp = out.headers.get("Content-Security-Policy");
  const tree = DEV_TREES.test(normalizePath(new URL(request.url).pathname) ?? "");
  if (csp) {
    let local = csp.replace("frame-ancestors 'none'", DEV_FRAME_ANCESTORS).replace("; upgrade-insecure-requests", "");
    // The gallery's frame and fit pages frame the states.
    if (tree) local = local.replace("default-src 'none';", "default-src 'none'; frame-src 'self';");
    out.headers.set("Content-Security-Policy", local);
  }
  out.headers.delete("X-Frame-Options");
  if (out.status !== 200) return out;
  const tags = proto ? await protoTags(env, request, proto) : "";
  const stage = state !== null && !tree;
  if (!tags && !stage) return out;
  const suffix = `${tags ? `-proto-${proto}` : ""}${stage ? `-state-${state}` : ""}`;
  return rewriteBody(request, out, new Headers(out.headers), suffix, (html) => {
    const staged = stage ? html.replace(/<head(?:\s[^>]*)?>/i, (head) => `${head}${STAGE_TAG}`) : html;
    return tags ? staged.replace("</head>", () => `${tags}</head>`) : staged;
  });
}

/** The tags for the files `public/proto/<name>.css` and `.js` that the build holds. */
async function protoTags(env: PageEnv, request: Request, name: string): Promise<string> {
  const held = async (file: string) =>
    (await env.ASSETS.fetch(new Request(new URL(`/proto/${file}`, request.url), { method: "HEAD" }))).status === 200;
  const [css, js] = await Promise.all([held(`${name}.css`), held(`${name}.js`)]);
  return (
    (css ? `<link rel="stylesheet" href="/proto/${name}.css">` : "") +
    (js ? `<script type="module" src="/proto/${name}.js"></script>` : "")
  );
}

async function servePath(
  original: Request,
  env: PageEnv,
  variants: readonly Variant[],
  site: PublicSite,
  dev: boolean,
): Promise<Response> {
  const url = new URL(original.url);
  const named = normalizePath(url.pathname);
  const path = named !== null && ROOT.test(named) ? SCREEN : named;
  if (path === null) return notFound(env, original);
  const scanned = shortCode(original, path);
  if (scanned) return scanned;
  if (isPublicTree(path)) return (await forward(original, path, env, site)) ?? notFound(env, original);
  // The path that was checked is the path that is served.
  const request =
    path === url.pathname ? original : new Request(new URL(`${path}${url.search}`, original.url), original);
  const variant = variants.find((v) => v.path === path);
  // The file forms of a gated page (`/library.html`, `/library/index.html`) and its other letter cases are the page.
  const key = path.replace(/(\/index)?\.html$/i, "").toLowerCase() || "/";
  // The 404 page is no page of its own: asked for by name it answers as any unknown path does, in either mode.
  // `/_launch.json` (tools/build-pages.mjs launchManifest) is read through the asset binding, never served: it names unreleased pages.
  if (key === "/404" || path.toLowerCase() === "/_launch.json") {
    return notFound(env, request);
  }
  // The local dev loop's trees look missing unless DEV_LOCAL is on for this request.
  if (!dev && (DEV_TREES.test(path) || key === RESTRICTED)) return notFound(env, request);
  // The dev loop's gallery shows its states all the same.
  if (key === JOIN && !(dev && stateName(request)) && !(await joiningOn(env))) return notFound(env, request);
  if (key === OWN_PAGE) return ownPage(request, env, site);
  // The browser keeps the part after `#`. It says nothing of who asks: the page's own address decides that.
  if (key === SETTINGS.file) return redirect(`${SETTINGS.page}${url.search}`, 301, { "Cache-Control": "no-cache" });
  // The dev build's folder name (tools/build-assets.mjs), read by the compare grid on another local port to reload its frames.
  if (path === DEV_BUILD_NAME) {
    const answer = await env.ASSETS.fetch(request);
    return new Response(answer.body, {
      status: answer.status,
      headers: { "Content-Type": "text/plain", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" },
    });
  }
  // An open-only page has no file of its own in `public/`, so its `.html` forms redirect here, as the asset layer does for the rest.
  const bare = path.replace(/(\/index)?\.html$/, "");
  if (bare !== path && variants.some((v) => v.kind === "open-only" && v.path === bare)) {
    return (await launchState(env)).mode === "open"
      ? redirect(`${bare}${url.search}`, 307, { "Cache-Control": "no-cache" })
      : asset(env, request, path);
  }
  const shell = SHELLS.has(key);
  const member = MEMBERS.has(key);
  if (!variant && !shell && !member) {
    // The homepage is one file in both modes, and carries the account pill as every site page does.
    if (path === "/home") return withAccountPill(request, await asset(env, pillRequest(request), path));
    const answer = await asset(env, request, path);
    return (answer.status === 404 && (await forward(original, path, env, site))) || answer;
  }
  // /admin acts on the owner's word, so it never trusts a cached mode (ADR 0026).
  const state = await launchState(env, { fresh: key === "/admin" });
  if (shell || member) {
    const page = () =>
      key === SETTINGS.page
        ? asset(env, new Request(new URL(SETTINGS.file, request.url), request), SETTINGS.file)
        : asset(env, request, path);
    if (state.mode === "open") return page();
    if (shell) return noindex(await page());
    // A gallery state shows a member page's shell with no session; its API calls are stubbed, and the real ones still need auth.
    if (dev && stateName(request)) return privateCopy(await page());
    const config = configFor(env);
    const who = config.ok ? await visibleMember(request, env, config.config, key, true) : null;
    if (who && (who.status === "active" || key === SETTINGS.page)) return privateCopy(await page());
    // /admin never reveals itself; the others ask a browser to sign in (the lockout's and an Entra user's refusals too:
    // a refused session is told nothing a signed-out one is not).
    if (key === "/admin" || !navigating(request)) return notFound(env, request);
    // A member whose deletion is scheduled is logged in: the one page they have, not the ask to log in.
    return who ? privateCopy(redirect(SETTINGS.page, 307)) : restricted(env, request);
  }
  if (!variant) return asset(env, request, path);
  const viewing = state.mode !== "open" && (await adminViewing(request, env));
  if (state.mode !== "open" && !viewing) {
    if (variant.kind === "open-only") return notFound(env, request);
    return withAccountPill(request, await asset(env, pillRequest(request), path));
  }
  const answer =
    variant.kind === "preview-only"
      ? redirect(variant.to ?? "/", 301, { "Cache-Control": "no-cache" })
      : await openFile(env, request, variant, url.search);
  return viewing ? noindex(privateCopy(answer)) : answer;
}

/** A variant's open file. A redirect from the asset layer would leak the build path, so it is a fault, never passed on. */
async function openFile(env: PageEnv, request: Request, variant: Variant, search: string): Promise<Response> {
  const target = new URL(`${openAsset(variant.path)}${search}`, request.url);
  const response = await asset(env, new Request(target, pillRequest(request)), variant.path);
  if (response.status >= 300 && response.status <= 399 && response.status !== 304) {
    console.error("variant_redirect");
    return withHeaders(fail("internal"), "api");
  }
  return response.status === 404 ? response : withAccountPill(request, response);
}

/** The asset, with the policy of a page whose sources come from configuration completed (headers.ts `pageCsp`). */
async function asset(env: PageEnv, request: Request, path: string): Promise<Response> {
  const response = await env.ASSETS.fetch(request);
  const config = configFor(env);
  // A 304 too: a browser replaces its stored headers with the revalidation's, so it must carry the same policy.
  if (!(path in DYNAMIC_PAGES) || ![200, 304].includes(response.status) || !config.ok) return response;
  const csp = pageCsp(path, config.config.library.fileOrigin);
  if (!csp) return response;
  return setHeaders(response, { "Content-Security-Policy": csp });
}

/**
 * Whether every open draft's date is final: the build's `/_launch.json` (tools/build-pages.mjs launchManifest), read
 * through the asset binding, which skips `servePage` (the public request is 404). A missing file, a non-200, bad JSON
 * or anything but `launchReady: true` is false, so a broken build never reads as ready.
 */
export async function launchReady(env: Pick<PageEnv, "ASSETS">, request: Request): Promise<boolean> {
  try {
    const res = await env.ASSETS.fetch(new Request(new URL("/_launch.json", request.url)));
    if (res.status !== 200) return false;
    const body: unknown = await res.json();
    return typeof body === "object" && body !== null && (body as { launchReady?: unknown }).launchReady === true;
  } catch {
    return false;
  }
}
