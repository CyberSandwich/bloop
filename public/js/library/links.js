// A file's bytes by the short-lived link the server mints for its original or its rendition (a `/p/` link on FILE_ORIGIN,
// never a path on this origin): for the regions that show or save them (pane, info sheet, large view, Download).
/** @import {Item} from "./tree.js" */
/** @import {Source} from "./source.js" */
import { createApi } from "../core/api.js";
import { V } from "../core/copy-library-pane.js";
import { refusedToast } from "../core/lazy.js";
import { toast } from "../core/toast.js";
import { el } from "../core/ui.js";
import { need } from "./regions.js";

const api = createApi();

/** A link is asked for again this long before it lapses, so a step never fetches with a dead one. */
const EARLY_MS = 15_000;

/** @typedef {(id: string, asset: Source["asset"]) => Promise<{base: string, exp: number} | null>} Mint */

/** @type {Map<string, Promise<{base: string, exp: number} | null>>} */
const links = new Map();

/** @type {Mint} the Library's own: the owner's preview link */
export const ownLink = (id, asset) =>
  api
    .call("POST", `/api/library/${id}/preview`, { body: { asset }, timeout: true })
    .then((a) => (a.ok ? { base: String(a.value.base), exp: Number(a.value.exp) } : null));
let mint = ownLink;

/** Where links come from on a page that is not the Library (the phone's list mints its own); the links held go with the old source. @param {Mint} source */
export function setLinkSource(source) {
  mint = source;
  links.clear();
}

/**
 * The link for an item's asset, minted again once it is near its end; null when the source refuses.
 * @param {string} id @param {Source["asset"]} asset @returns {Promise<{base: string, exp: number} | null>}
 */
export async function linkOf(id, asset) {
  const key = `${id}:${asset}`;
  const held = await links.get(key);
  if (held && held.exp - Date.now() > EARLY_MS) return held;
  const made = mint(id, asset);
  links.set(key, made);
  return made;
}

/**
 * A text file's page: its start, read from the original and set as a page; null when it did not load.
 * @param {Item} it @param {string} base the original's link @returns {Promise<Node[] | null>}
 */
export async function textOf(it, base) {
  try {
    const m = await need("text");
    const head = await m?.readHead(api, base, it.bytes);
    return m && head ? await m.pageView(it.ext, head) : null;
  } catch {
    return null;
  }
}

/** The original as the browser's own download; a toast when its link did not come. @param {string} id */
export async function download(id) {
  const link = await linkOf(id, "original");
  if (!link) return void toast(refusedToast(V.downloadFailed, navigator.onLine ? "internal" : "offline"));
  save(link.base);
}

/** Saves what a link leads to. @param {string} href */
export function save(href) {
  // The link is on FILE_ORIGIN, where `download` is ignored until its handler answers an original as an attachment: an
  // inline PDF or picture opens in a new tab, never over this page.
  const a = el("a", { href, download: "", target: "_blank", rel: "noopener" });
  document.body.append(a);
  a.click();
  a.remove();
}
