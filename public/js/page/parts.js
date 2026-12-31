// What Your Page's parts, its card in Settings and an admin's look at a page have in common: the calls and what a refused
// one says, and the small pieces a page stands on. What only a sheet needs is sheet-parts.js.
/** @import {AppError, ErrorCode} from "../../../src/shared/protocol.ts" */
import { createApi } from "../core/api.js";
import { PAGE as T } from "../core/copy-page.js";
import { kindTile } from "../core/tiles.js";
import { toast } from "../core/toast.js";
import { el } from "../core/ui.js";
import { OFFLINE_TOAST, TRY_LATER } from "../shared/errors.js";
import { APP_ERRORS } from "../shared/errors-app.js";

/** @typedef {import("../../../src/shared/contract/page.ts").PageView} PageView */
/** @typedef {import("zod").infer<typeof import("../../../src/shared/contract/page.ts").opensView>} Opens */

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

/** The palettes a page's `color` counts, as the visitors' page has them (src/shared/public/render.ts). */
const MARKS = ["docx", "pptx", "xlsx", "image", "video", "link"];
/** What stands for the page, or a member, where it has no picture: its initials on its color; in a list's row, `thumb`, the row's tile. @param {Pick<PageView, "color" | "initials">} page @param {"mark" | "thumb"} [look] */
export const markOf = (page, look = "mark") =>
  el("span", { class: `${look} fm-k fm-k-${MARKS[page.color] ?? "docx"}`, "aria-hidden": "true" }, [page.initials]);

// The page's own refusals are in the accounts' table: without it api.js reads them as a bad request.
const api = createApi({ extra: APP_ERRORS });

/** @param {string} title @param {string} [body] @param {Partial<import("../core/toast.js").Toast>} [more] */
export const say = (title, body = "", more = {}) => toast({ title, body, tone: "success", ...more });

/** @type {Partial<Record<AppError | ErrorCode, import("../core/toast.js").Toast>>} */
const REFUSED = {
  offline: OFFLINE_TOAST,
  rate_limited: { title: T.tooMany, body: T.tooManyLine, tone: "warning" },
  wrong_state: { title: T.changed, body: T.changedLine, tone: "warning" },
  not_found: { title: T.changed, body: T.changedLine, tone: "warning" },
  page_full: { title: T.full, body: T.fullLine, tone: "warning" },
  file_type_refused: { title: T.kindRefused, body: "", tone: "warning" },
  file_not_found: { title: T.gone, body: "", tone: "error" },
};
/**
 * Says why a change did not happen. One the server failed stays until it is tapped.
 * @param {AppError | ErrorCode} error @param {number} [after] seconds: past a minute it is the day's limit, not the minute's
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
  if (!res.ok && res.status === 401)
    location.assign(`/signin?next=${encodeURIComponent(location.pathname + location.search)}`);
  return res;
}
/** The changes on their way. @type {Set<Promise<any>>} */
const going = new Set();
/** Once every change on its way is answered: whether all of them took. */
export const saves = async () => !(await Promise.all(going)).includes(null);

/** A change: what the server says is there now, or null once a toast has said why not. @param {Method} method @param {string} path @param {any} [body] @returns {Promise<any>} */
export function change(method, path, body) {
  const answer = call(method, path, body).then((res) => {
    going.delete(answer);
    if (res.ok) return res.value;
    if (res.status !== 401) refused(res.error, res.retryAfter);
    return null;
  });
  going.add(answer);
  return answer;
}

/** @param {string} text */
export const copy = (text) =>
  (navigator.clipboard?.writeText(text) ?? Promise.reject()).then(
    () => say(T.copied),
    () => toast({ title: T.copyFailed, body: text, tone: "error" }),
  );

/** @param {string} label @param {() => void} run @param {string} [cls] @param {Record<string, string>} [attrs] */
export function button(label, run, cls = "framed", attrs = {}) {
  const b = el("button", { class: cls, type: "button", ...attrs }, [label]);
  b.addEventListener("click", run);
  return b;
}
