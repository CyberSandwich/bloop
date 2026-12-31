// Which pages the launch mode and a session gate (ADR 0026), and nothing else: no imports, so tools/live-check.mjs
// reads the same lists the Worker serves by (pages.ts). Frozen arrays, not Sets: freezing a Set leaves add() working.

/**
 * A page whose file differs by mode. `both`: the path exists in both modes with different files (the open one sits
 * under /open/ in the build output at the same relative path). `open-only`: 404 in preview. `preview-only`: 301 to `to`
 * in open.
 */
export interface Variant {
  readonly path: string;
  readonly kind: "both" | "open-only" | "preview-only";
  readonly to?: string;
}
// Every site page differs by mode, because the nav does. This list must match the files the build emits under
// public/open/. The 404 page is one for both modes.
const BOTH = [
  "/about",
  "/help",
  "/privacy",
  "/terms",
  "/security",
  "/accessibility",
  "/articles",
  "/articles/how-bloop-works",
  "/articles/threat-model-for-it-teams",
  "/articles/what-stays-on-the-pc",
  "/articles/data-and-retention",
  "/articles/reporting",
  "/sitemap.xml",
  "/robots.txt",
  "/llms.txt",
];
export const VARIANTS: readonly Variant[] = Object.freeze([
  ...BOTH.map((path): Variant => ({ path, kind: "both" })),
  { path: "/articles/features", kind: "open-only" },
]);

/**
 * The visitors' one sheet on the app's own address, for a member's page in a preview frame: the Worker writes that html
 * and cannot know the build's folder. tools/build-assets-cli.mjs puts the same bytes there as in dist-public/.
 */
export const PREVIEW_SHEET = "/css/page-view.css";

/** Served and linked in open; in preview served unlinked and noindex, so test accounts reach them on the real host. */
export const AUTH_SHELLS: readonly string[] = Object.freeze(["/signin", "/invite"]);
/**
 * Need a session: in preview a signed-out request, or one the lockout refuses, gets the 404 any unknown path gets; a
 * browser navigation to any but /admin gets the sign-in prompt instead (pages.ts, `restricted`).
 */
export const MEMBER_PAGES: readonly string[] = Object.freeze(["/library", "/settings", "/admin"]);

/** The one page whose file has another name than its address; the file's own address forwards to the page's. */
export const SETTINGS = Object.freeze({ page: "/settings", file: "/account" });
/** The member's own public page: a way into the Library, there only while public pages are on. */
export const OWN_PAGE = "/page";
