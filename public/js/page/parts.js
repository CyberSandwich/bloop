// What the editor of a public page (/page), the library's Share and an admin's look at one have in common: the calls and what
// a refused one says, the kinds of thing a page shows, and the parts a page stands on. What only a sheet needs is
// sheet-parts.js.
/** @import {ErrorCode} from "../../../src/shared/protocol.ts" */
import { createApi } from "../core/api.js";
import { PAGE as T } from "../core/copy-page.js";
import { ICONS } from "../core/icons.js";
import { kindTile } from "../core/tiles.js";
import { toast } from "../core/toast.js";
import { el, icon } from "../core/ui.js";
import { OFFLINE_TOAST, TRY_LATER } from "../shared/errors.js";
import { FORMATS, isFormat } from "../shared/formats.js";

/** @typedef {import("../../../src/shared/contract/public.ts").ItemView} ItemView */
/** @typedef {import("../../../src/shared/contract/public.ts").PageView} PageView */
/** @typedef {import("zod").infer<typeof import("../../../src/shared/contract/public.ts").opensView>} Opens */
/** @typedef {ItemView["kind"]} Kind */

/** The kinds that have pages, and so words and a PDF. @type {ReadonlySet<string>} */
export const PAGED = new Set(["deck", "doc", "sheet", "text", "pdf"]);

/** What visitors read a file as, by its extension, as the server has it (public/store.ts `kindOf`); null for a video. @param {string} ext @returns {Kind | null} */
export function kindOfFile(ext) {
  if (!isFormat(ext)) return null;
  const { glyph, kind } = FORMATS[ext];
  return kind === "video" ? null : glyph === "sheet" ? "sheet" : kind;
}

/** @type {Record<string, [glyph: string, palette: string]>} */
const TILE = {
  link: ["link", "link"],
  image: ["image", "image"],
  deck: ["deck", "pptx"],
  doc: ["document", "docx"],
  sheet: ["sheet", "xlsx"],
  text: ["document", "docx"],
  pdf: ["document", "pdf"],
};
/** @param {string} kind */
export const tileOf = (kind) => {
  const [glyph, palette] = TILE[kind] ?? ["document", "docx"];
  return kindTile({ glyph, palette });
};

const api = createApi();

/** @param {string} title @param {string} [body] @param {Partial<import("../core/toast.js").Toast>} [more] */
export const say = (title, body = "", more = {}) => toast({ title, body, tone: "success", ...more });

/** @type {Partial<Record<ErrorCode, import("../core/toast.js").Toast>>} */
const REFUSED = {
  offline: OFFLINE_TOAST,
  rate_limited: { title: T.tooMany, body: T.tooManyLine, tone: "warning" },
  wrong_state: { title: T.changed, body: T.changedLine, tone: "warning" },
  not_found: { title: T.changed, body: T.changedLine, tone: "warning" },
  file_type_refused: { title: T.kindRefused, body: "", tone: "warning" },
  file_not_found: { title: T.gone, body: "", tone: "error" },
};
/**
 * Says why a change did not happen. One the server failed stays until it is tapped.
 * @param {ErrorCode} error @param {number} [after] seconds: past a minute it is the day's limit, not the minute's
 */
export function refused(error, after = 0) {
  const known = REFUSED[error] ?? { title: T.notSaved, body: TRY_LATER, tone: "error", ms: 0 };
  toast(error === "rate_limited" && after > 60 ? { ...known, body: T.tooManyHours(Math.ceil(after / 3600)) } : known);
}

/** @typedef {"GET" | "POST" | "PUT" | "PATCH" | "DELETE"} Method */
/**
 * One call to the server; a session that has ended goes to sign-in and comes back here.
 * @param {Method} method @param {string} path @param {any} [body] @returns {Promise<import("../core/api.js").Reply<any>>}
 */
export async function call(method, path, body) {
  const res = await api.call(method, path, { body });
  if (!res.ok && res.status === 401) location.assign(`/signin?next=${encodeURIComponent(location.pathname)}`);
  return res;
}
/** A change: what the server says is there now, or null once a toast has said why not. @param {Method} method @param {string} path @param {any} [body] @returns {Promise<any>} */
export async function change(method, path, body) {
  const res = await call(method, path, body);
  if (res.ok) return res.value;
  if (res.status !== 401) refused(res.error, res.retryAfter);
  return null;
}

/** @param {string} text */
export const copy = (text) =>
  navigator.clipboard.writeText(text).then(
    () => say(T.copied),
    () => toast({ title: T.copyFailed, body: text, tone: "error" }),
  );

/** @param {string} label @param {() => void} run @param {string} [cls] @param {Record<string, string>} [attrs] */
export function button(label, run, cls = "framed", attrs = {}) {
  const b = el("button", { class: cls, type: "button", ...attrs }, [label]);
  b.addEventListener("click", run);
  return b;
}

/** A row's or a heading's menu button. @param {string} name @param {(b: HTMLElement) => void} open @param {Record<string, string>} [attrs] */
export function moreButton(name, open, attrs = {}) {
  const b = el(
    "button",
    { class: "row-act", type: "button", "aria-label": T.more(name), "aria-haspopup": "menu", ...attrs },
    [icon(ICONS.ellipsis)],
  );
  b.addEventListener("click", () => open(b));
  return b;
}

/** @param {PageView} page */
export const itemsOf = (page) => page.sections.flatMap((s) => s.items);

export const isDead = (/** @type {ItemView} */ it) => it.state === "refused" || it.state === "hidden";

/** The menu button of an item's row or of a heading. @param {string} id @returns {HTMLElement | null} */
export const menuOf = (id) =>
  id
    ? document.querySelector(`#view :is([data-key="${CSS.escape(id)}"], [data-id="${CSS.escape(id)}"]) > .row-act`)
    : null;

/** What visitors see, as the server draws it. @param {Record<string, string>} [attrs] */
export const frame = (attrs = {}) =>
  el("iframe", {
    ...attrs,
    class: "owner-frame",
    title: T.previewLine,
    // No scripts; the app's own origin, or the font is refused to it.
    sandbox: "allow-same-origin",
    src: "/api/page/view",
  });
