// The one header policy; public/_headers is generated from it for static pages.

// `landing` is also the static default (`/*` in _headers): Cloudflare does not detach `/*`'s CSP on the root path,
// so the root receives the default too. No page under it fetches anything or has a manifest, so it carries neither
// `connect-src` nor `manifest-src`; a page that needs one changes this policy.
export type Policy =
  | "landing"
  | "app"
  | "screen"
  | "library"
  | "files"
  | "auth"
  | "report"
  | "worker"
  | "api"
  | "api-revalidate"
  | "thumb"
  | "file-origin"
  | "file-pptx"
  | "file-pdf"
  | "file-image"
  | "file-bundle"
  | "file-original"
  | "file-player"
  | "file-player-asset";

const PERMISSION_FEATURES = [
  "accelerometer",
  "autoplay",
  "browsing-topics",
  "camera",
  "display-capture",
  "encrypted-media",
  "fullscreen",
  "geolocation",
  "gyroscope",
  "hid",
  "idle-detection",
  "magnetometer",
  "microphone",
  "midi",
  "payment",
  "publickey-credentials-create",
  "publickey-credentials-get",
  "screen-wake-lock",
  "serial",
  "usb",
  "xr-spatial-tracking",
];

/** Features a page keeps for itself: the screen page `/s`, the phone and library pages (a wake lock keeps a long upload or a talk running), and the sign-in pages (passkeys). */
const PAGE_FEATURES = {
  none: new Set<string>(),
  screen: new Set(["fullscreen", "screen-wake-lock"]),
  wake: new Set(["screen-wake-lock"]),
  auth: new Set(["publickey-credentials-create", "publickey-credentials-get"]),
  files: new Set(["screen-wake-lock", "fullscreen"]),
};
type PermissionPage = keyof typeof PAGE_FEATURES;

/** The origins /files lets its player frames go fullscreen in (the origins of PLAYER_FRAMES); autoplay stays off, a play is a click. */
const PLAYER_ORIGINS = [
  "https://www.youtube-nocookie.com",
  "https://player.vimeo.com",
  "https://www.loom.com",
  "https://embed.ted.com",
];

function permissionsPolicy(page: PermissionPage = "none"): string {
  const grant = (f: string) =>
    !PAGE_FEATURES[page].has(f)
      ? "()"
      : page === "files" && f === "fullscreen"
        ? `(self ${PLAYER_ORIGINS.map((o) => `"${o}"`).join(" ")})`
        : "(self)";
  return PERMISSION_FEATURES.map((f) => `${f}=${grant(f)}`).join(", ");
}

/** The permissions a policy's pages keep. */
const PAGE_OF: Readonly<Partial<Record<Policy, PermissionPage>>> = {
  screen: "screen",
  app: "wake",
  library: "wake",
  files: "files",
  auth: "auth",
};

export const BASE_HEADERS: Readonly<Record<string, string>> = {
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Origin-Agent-Cluster": "?1",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": permissionsPolicy(),
};

const PAGE_HEAD = "base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script';";
const PAGE_TAIL = `${PAGE_HEAD} trusted-types 'none'; upgrade-insecure-requests`;
/** The one Trusted Types policy of the sign-in and report pages (public/js/core/tt.js): the Turnstile script, an exact URL. */
const TURNSTILE_TAIL = `${PAGE_HEAD} trusted-types bloop-turnstile; upgrade-insecure-requests`;
const SELF = "script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'";
const TURNSTILE = "https://challenges.cloudflare.com";

const TURNSTILE_CSP = `default-src 'none'; script-src 'self' ${TURNSTILE}; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; frame-src ${TURNSTILE}; ${TURNSTILE_TAIL}`;

const API_CSP = "default-src 'none'; frame-ancestors 'none'";

/** The players a video link opens in: YouTube from its no-cookie domain, Vimeo, Loom's embed path and TED's embed host. */
const PLAYER_FRAMES =
  "https://www.youtube-nocookie.com https://player.vimeo.com https://www.loom.com/embed/ https://embed.ted.com";

export const CSP: Readonly<Record<Policy, string>> = {
  landing: `default-src 'none'; ${SELF}; ${PAGE_TAIL}`,
  app: `default-src 'none'; ${SELF}; connect-src 'self'; ${PAGE_TAIL}`,
  // The screen page plays a guest video from its own origin and runs the viewers' workers; the file origin is added
  // at serve time (`pageCsp`).
  screen: `default-src 'none'; ${SELF}; media-src 'self'; connect-src 'self'; worker-src 'self'; ${PAGE_TAIL}`,
  // The library page is the app policy plus what the screen page has, so previews play; the file origin and the R2
  // endpoint are added at serve time.
  library: `default-src 'none'; ${SELF}; media-src 'self'; connect-src 'self'; worker-src 'self'; ${PAGE_TAIL}`,
  // The file manager is the library policy plus the frames a video link plays in (public/js/shared/links.js playerOf):
  // each player's own address, no wildcard, and no other page frames them.
  files: `default-src 'none'; ${SELF}; media-src 'self'; connect-src 'self'; worker-src 'self'; frame-src ${PLAYER_FRAMES}; ${PAGE_TAIL}`,
  // Sign-in, invite, account and admin: the app policy plus the Turnstile widget; /report is the same
  // policy without the passkey permissions.
  auth: TURNSTILE_CSP,
  report: TURNSTILE_CSP,
  // A viewer worker script (the SheetJS and CSV workers, the pdf.js worker) fetches nothing and loads only its own
  // origin's scripts: a parsed file can never reach the network from inside it.
  worker: "default-src 'none'; script-src 'self'",
  api: API_CSP,
  "api-revalidate": API_CSP,
  // A same-origin link preview picture (PREVIEW-01): an image an <img> loads, never a frame.
  thumb: API_CSP,
  // The workers.dev host answers only what it must; a document there could run nothing.
  "file-origin": "default-src 'none'; sandbox; frame-ancestors 'none'",
  "file-pptx": "default-src 'none'; sandbox; frame-ancestors 'none'",
  // `object-src 'self'` is the one hole: Chromium's PDF viewer is an embedded plugin, which the
  // `default-src 'none'` fallback would block (field check F-PDF). `sandbox` stays out: it stops the viewer.
  "file-pdf": "default-src 'none'; object-src 'self'; frame-ancestors 'none'",
  // A photo or video, read by the screen page (its canvas, its <video>); opened on its own, the document is sandboxed
  // with an opaque origin and plays nothing, so the screen never opens it in a window.
  "file-image": "default-src 'none'; sandbox; frame-ancestors 'none'",
  // A converted page, a pack, `slides.json` or a preview, read by the app's own pages from the file origin: never a
  // document of its own, so it is sandboxed whatever its type (LIB-05, OPEN-08).
  "file-bundle": "default-src 'none'; sandbox; frame-ancestors 'none'",
  // A preview's original, read by the same pages or saved by Download: sandboxed the same way.
  "file-original": "default-src 'none'; sandbox; frame-ancestors 'none'",
  // The animated view's document, framed by /s alone (ANIM-01): scripts of its own host only, styles inline (the converter
  // writes its CSS at run time), pictures, fonts and media from the deck as data: or blob:, and no network, no nested
  // frame, no plugin. `sandbox` gives it an opaque origin and no popup, navigation or form right. `frame-ancestors`
  // is completed at serve time with PUBLIC_ORIGIN (`headersFor`); without it, no one may frame it.
  "file-player":
    "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; media-src data: blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox allow-scripts; frame-ancestors 'none'",
  // The player's scripts: public code, never a document.
  "file-player-asset": API_CSP,
};

const EXTRA: Readonly<Record<Policy, Record<string, string>>> = {
  landing: {},
  app: {},
  screen: {},
  library: {},
  files: {},
  auth: {},
  report: {},
  worker: {},
  // X-Bloop marks an answer as ours, so the client can tell a campus filter's block page from a real reply.
  api: { "Cache-Control": "no-store", "X-Bloop": "1" },
  // A read the client revalidates with an ETag (the library list): kept private, never shared, never reused unasked.
  "api-revalidate": { "Cache-Control": "private, no-cache", "X-Bloop": "1" },
  // The handler sets Cache-Control: a good picture is cached, a failure never is (it answers under `api`).
  thumb: {},
  // A cross-origin probe from the app reads it; the handler adds Access-Control-Allow-Origin.
  "file-origin": { "Cross-Origin-Resource-Policy": "cross-origin", "Cache-Control": "no-store" },
  "file-pptx": { "Content-Disposition": "attachment", "Cache-Control": "no-store" },
  "file-pdf": { "Content-Disposition": "inline", "Cache-Control": "no-store" },
  "file-image": { "Content-Disposition": "inline", "Cache-Control": "no-store" },
  // Cross-origin on purpose: the app's pages load these from the file origin; the handler adds the CORS answer.
  "file-bundle": {
    "Content-Disposition": "inline",
    "Cache-Control": "no-store",
    "Cross-Origin-Resource-Policy": "cross-origin",
  },
  // The handler sets `Content-Disposition: attachment` with the file's own name, which no fixed policy can hold.
  "file-original": { "Cache-Control": "no-store", "Cross-Origin-Resource-Policy": "cross-origin" },
  // Public code: the same for everyone, and the frame loads it from an opaque origin, which needs CORS `*` (no
  // credentials are involved) and CORP cross-origin. The handler sets Cache-Control per file.
  "file-player-asset": { "Cross-Origin-Resource-Policy": "cross-origin", "Access-Control-Allow-Origin": "*" },
  // Revalidated: it names the frame script, which changes with a release.
  "file-player": { "Cache-Control": "no-cache" },
};

/** What a `file-player` document's policy is completed with at serve time: who may frame it, and where its scripts live. */
export interface PlayerSources {
  /** PUBLIC_ORIGIN, the one origin that may frame it. */
  ancestor: string;
  /** `<FILE_ORIGIN>/x/`: its scripts, and no other path of the file host. */
  scripts: string;
}

/** The player is the one response the app's own page frames, so it alone carries no X-Frame-Options. */
export function headersFor(policy: Policy, player?: PlayerSources): Record<string, string> {
  const base = { ...BASE_HEADERS };
  let csp = CSP[policy];
  if (policy === "file-player") {
    delete base["X-Frame-Options"];
    // Without sources it stays fail-closed: framed by no one, scripts of its host's own origin.
    if (player) {
      csp = csp
        .replace("frame-ancestors 'none'", `frame-ancestors ${player.ancestor}`)
        .replace("script-src 'self'", `script-src ${player.scripts}`);
    }
  }
  return {
    ...base,
    "Permissions-Policy": permissionsPolicy(PAGE_OF[policy]),
    "Content-Security-Policy": csp,
    ...EXTRA[policy],
  };
}

/**
 * `csp` with `sources` appended to `directive`, which is added when absent. How the file origin and the R2 EU
 * endpoint reach the policies: both come from configuration, so the static `_headers` cannot carry them.
 */
function withSources(csp: string, directive: string, sources: readonly string[]): string {
  if (sources.length === 0) return csp;
  const parts = csp.split("; ");
  const at = parts.findIndex((p) => p === directive || p.startsWith(`${directive} `));
  if (at < 0) parts.splice(1, 0, `${directive} ${sources.join(" ")}`);
  else parts[at] = `${parts[at]} ${sources.join(" ")}`;
  return parts.join("; ");
}

/** What a page's CSP gains at serve time. Null entries add nothing. */
export interface PageSources {
  fileOrigin: string | null;
  r2Endpoint: string | null;
}

/** Pages whose policy is completed at serve time: the policy, and which of the two sources each takes. */
export const DYNAMIC_PAGES: Readonly<Record<string, { policy: Policy; file: boolean; r2: boolean; frame?: boolean }>> =
  {
    // `frame`: the page frames the animated player from the file origin (ANIM-01), and no other page frames anything.
    "/s": { policy: "screen", file: true, r2: false, frame: true },
    "/a": { policy: "app", file: false, r2: true },
    "/library": { policy: "library", file: true, r2: true },
    "/files": { policy: "files", file: true, r2: true },
  };

/** The full CSP of a dynamic page, or null for any other path. */
export function pageCsp(page: string, sources: PageSources): string | null {
  const spec = DYNAMIC_PAGES[page];
  if (!spec) return null;
  let csp = CSP[spec.policy];
  const file = spec.file && sources.fileOrigin ? [sources.fileOrigin] : [];
  const r2 = spec.r2 && sources.r2Endpoint ? [sources.r2Endpoint] : [];
  if (file.length > 0) {
    for (const directive of ["img-src", "media-src"]) csp = withSources(csp, directive, file);
  }
  if (spec.frame && file.length > 0) csp = withSources(csp, "frame-src", file);
  return withSources(csp, "connect-src", [...file, ...r2]);
}

const chosen = new WeakMap<Response, Policy>();
const playerOf = new WeakMap<Response, PlayerSources>();

/** A `file-player` answer completed with its serve-time sources (`headersFor`). */
export function withPlayerSources(response: Response, sources: PlayerSources): Response {
  playerOf.set(response, sources);
  return withPolicy(response, "file-player");
}

/** Lets a handler pick the policy for one response, where the route's own policy does not fit (/f/ files). */
export function withPolicy(response: Response, policy: Policy): Response {
  chosen.set(response, policy);
  return response;
}

/** The policy a handler chose for this response, else the route's. */
export const policyOf = (response: Response, fallback: Policy): Policy => chosen.get(response) ?? fallback;

/** Returns a copy of `response` with the policy applied; the policy wins over anything already set. */
export function withHeaders(response: Response, policy: Policy): Response {
  const out = new Response(response.body, response);
  // The static layer's own base headers ride on the asset: the one that forbids framing must go too.
  if (policy === "file-player") out.headers.delete("X-Frame-Options");
  for (const [name, value] of Object.entries(headersFor(policy, playerOf.get(response)))) out.headers.set(name, value);
  return out;
}
