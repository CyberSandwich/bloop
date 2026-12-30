// The library as the file manager lists it: the whole-library answer (GET /api/library/tree) built once into items and
// their children by folder, then listed by view. Pure: no DOM, no clock but the `now` the caller passes.
/** @import {WireRow} from "../../../src/worker/library/response.ts" */
/** @import {Info} from "../../../src/worker/convert/contract.ts" */
/** @import {WireLink} from "../shared/links.js" */
import { F } from "../core/copy-library.js";
import { group, palette } from "../core/kinds.js";
import { FORMATS, isFormat, isNative } from "../shared/formats.js";
import { DAY_MS } from "../shared/units.js";

/** Recents lists this many files, the ones used last first. */
const RECENTS_MAX = 14;

/**
 * @typedef {{id: string, name: string, parent: string | null, isFolder: boolean, ext: string, glyph: string | null,
 *   group: string, palette: string, label: string, bytes: number, status: "ready" | "uploading" | "converting" | "failed",
 *   progress: number, mod: number, created: number, openedAt: number, shownAt: number, pages: number, info: Info | null,
 *   thumb: string | null, count: number, days: number, code?: string | undefined, rendition?: boolean, paused?: boolean,
 *   url?: string, pic?: string | null, fonts?: string[] | undefined}} Item
 *   `parent`: the folder it sits in, null for the top. `count`: what a folder holds. `days`: left in Trash, 0 elsewhere.
 *   `code`: why a failed file failed (the converter's or the validator's code). `rendition`: its converted copy is made.
 *   `fonts`: the fonts its conversion had to stand in for.
 *   `paused`: an upload this page holds no file for, which choosing the file again resumes.
 *   A link (glyph "link") has no bytes: `url` is its address ("" when it is no http(s) address, which is never opened),
 *   `thumb` is its site's icon (a row's picture) and `pic` its picture (the pane's), tokened urls on the file origin.
 * @typedef {{item: Item, kids: Node[] | null}} Node an item and, when it is an open folder, its rows
 * @typedef {{all: Item[], kids: Map<string | null, Item[]>, trash: Item[], byId: Map<string, Item>}} Tree
 * @typedef {{key: string, dir: 1 | -1}} Sort
 * @typedef {{name: "files" | "trash" | "recents" | "kind", folder: string | null, group: string | null}} View
 */

const names = new Intl.Collator("en-US", { numeric: true, sensitivity: "base" });

/** @param {number} purgeAfter @param {number} now */
const daysLeft = (purgeAfter, now) => Math.max(1, Math.ceil((purgeAfter - now) / DAY_MS));

/** @param {WireRow} f @returns {Item["status"]} */
function statusOf(f) {
  if (f.status === "checking") return "uploading";
  if (f.derived.state === "failed" || f.disabled) return "failed";
  return f.derived.state === "preparing" ? "converting" : "ready";
}

/** @param {WireRow} f @param {number} now @returns {Item} */
export function fileItem(f, now) {
  const ext = f.ext.toLowerCase();
  const { done = 0, total = 0 } = f.derived;
  return {
    id: f.id,
    name: f.name,
    parent: f.folderId ?? null,
    isFolder: false,
    ext,
    glyph: f.kind,
    group: group(ext),
    palette: palette(ext),
    label: isFormat(ext) ? FORMATS[ext].label : F.file,
    bytes: f.bytes,
    status: statusOf(f),
    progress: total ? done / total : 0,
    mod: f.updatedAt,
    created: f.createdAt,
    openedAt: f.openedAt ?? 0,
    shownAt: f.lastPresentedAt ?? 0,
    pages: f.derived.pages ?? 0,
    info: f.derived.info ?? null,
    thumb: f.thumb ?? null,
    count: 0,
    days: f.purgeAfter === undefined ? 0 : daysLeft(f.purgeAfter, now),
    code: f.refusal ?? f.derived.code,
    rendition: f.derived.state === "ready",
    fonts: f.derived.fontsMissing,
  };
}

/** Whether an item is a link: an address, with no file behind it. @param {Item} item */
export const isLink = (item) => item.glyph === "link";

/** @param {{id: string, name: string}} f @param {string | null} parent @returns {Item} */
const folderItem = (f, parent) => ({
  id: f.id,
  name: f.name,
  parent,
  isFolder: true,
  ext: "",
  glyph: null,
  group: "folders",
  palette: "folder",
  label: F.folder,
  bytes: 0,
  status: "ready",
  progress: 0,
  mod: 0,
  created: 0,
  openedAt: 0,
  shownAt: 0,
  pages: 0,
  info: null,
  thumb: null,
  count: 0,
  days: 0,
});

/** @param {WireLink} l @param {number} now @returns {Item} */
const linkItem = (l, now) => ({
  ...folderItem(l, l.folderId ?? null),
  isFolder: false,
  glyph: "link",
  group: "links",
  palette: "link",
  label: F.link,
  mod: l.updatedAt,
  created: l.createdAt,
  days: l.purgeAfter === undefined ? 0 : daysLeft(l.purgeAfter, now),
  // The row's picture is the site's icon, the pane's `pic` its picture.
  thumb: l.icon ?? null,
  pic: l.pic ?? null,
  // Only an http(s) address is ever opened or framed: any other scheme (javascript:, data:) is kept as no address.
  url: /^https?:\/\//i.test(l.url) ? l.url : "",
});

/**
 * @param {{folders: {id: string, parentId: string | null, name: string, createdAt: number, updatedAt: number}[],
 *   files: WireRow[], links?: WireLink[], trash: {files: WireRow[], links?: WireLink[],
 *   folders: {id: string, name: string, items: number, purgeAfter?: number}[]}}} wire
 * @param {number} now
 * @returns {Tree}
 */
export function build(wire, now) {
  const folders = wire.folders.map((f) => ({
    ...folderItem(f, f.parentId),
    created: f.createdAt,
    mod: f.updatedAt,
  }));
  const files = [
    ...wire.files.filter((f) => f.status !== "refused").map((f) => fileItem(f, now)),
    ...(wire.links ?? []).map((l) => linkItem(l, now)),
  ];
  /** @type {Map<string | null, Item[]>} */
  const kids = new Map();
  for (const item of [...folders, ...files]) kids.set(item.parent, [...(kids.get(item.parent) ?? []), item]);
  /** @param {Item} folder @returns {number} */
  const bytesIn = (folder) => (kids.get(folder.id) ?? []).reduce((n, k) => n + (k.isFolder ? bytesIn(k) : k.bytes), 0);
  for (const folder of folders) {
    folder.count = kids.get(folder.id)?.length ?? 0;
    folder.bytes = bytesIn(folder);
  }
  // A trashed folder is its row alone: what it held is not listed, only how many.
  const trash = [
    ...wire.trash.folders.map((f) => ({
      ...folderItem(f, null),
      count: f.items,
      days: f.purgeAfter === undefined ? 0 : daysLeft(f.purgeAfter, now),
    })),
    ...wire.trash.files.map((f) => fileItem(f, now)),
    ...(wire.trash.links ?? []).map((l) => linkItem(l, now)),
  ];
  const all = [...folders, ...files];
  return { all, kids, trash, byId: new Map([...all, ...trash].map((i) => [i.id, i])) };
}

/** An item and everything inside it, at any depth: what a folder's tick covers. @param {Tree} tree @param {string} id @returns {string[]} */
export function closure(tree, id) {
  const ids = [id];
  for (let i = 0; i < ids.length; i++) for (const kid of tree.kids.get(ids[i] ?? null) ?? []) ids.push(kid.id);
  return ids;
}

/** The folders from the top down to `id`. @param {Tree | null} tree @param {string} id @returns {string[]} */
export function pathOf(tree, id) {
  /** @type {string[]} */
  const path = [];
  for (let at = tree?.byId.get(id); at; at = at.parent ? tree?.byId.get(at.parent) : undefined) path.unshift(at.id);
  return path;
}

/**
 * Whether a file's tick counts in a chooser: not a failed one's, nor one's no screen can show until it is converted (a
 * PowerPoint deck can be, before its slides are made).
 * @param {Item | undefined} item
 */
export const tickable = (item) =>
  !!item && item.status !== "failed" && (item.status !== "converting" || (isFormat(item.ext) && isNative(item.ext)));

/** The files among the ticks, in the library's order: what a chooser sends (a ticked folder stands for its files). @param {Tree} tree @param {ReadonlySet<string>} sel @returns {string[]} */
export const leaves = (tree, sel) => tree.all.filter((i) => !i.isFolder && sel.has(i.id)).map((i) => i.id);

/**
 * The ticks after one row's tick is flipped: a folder takes everything inside it along, and taking a tick away takes it
 * from every folder above too, so a ticked folder always means all of it.
 * @param {Tree} tree @param {ReadonlySet<string>} sel @param {string} id @returns {Set<string>}
 */
export function ticked(tree, sel, id) {
  const next = new Set(sel);
  const on = !sel.has(id);
  for (const k of closure(tree, id)) {
    if (on) next.add(k);
    else next.delete(k);
  }
  if (!on) for (let up = tree.byId.get(id)?.parent; up; up = tree.byId.get(up)?.parent) next.delete(up);
  return next;
}

/** When the user last did anything with a file: what Recents orders by. @param {Item} item */
export const usedAt = (item) => Math.max(item.mod, item.openedAt, item.shownAt);

/** @type {Record<string, (item: Item) => string | number>} */
const SORT_VALUE = {
  name: (i) => i.name,
  size: (i) => i.bytes,
  kind: (i) => i.label,
  slides: (i) => i.pages,
  days: (i) => i.days,
  presented: (i) => i.shownAt,
  mod: (i) => i.mod,
  created: (i) => i.created,
  used: usedAt,
};

/** @param {Item[]} list @param {Sort} sort */
const sorted = (list, { key, dir }) =>
  [...list].sort((a, b) => {
    const [x, y] = [SORT_VALUE[key]?.(a) ?? 0, SORT_VALUE[key]?.(b) ?? 0];
    const order = typeof x === "string" && typeof y === "string" ? names.compare(x, y) : Number(x) - Number(y);
    return (order || names.compare(a.name, b.name)) * dir;
  });

/**
 * Folders on top, then files, each in the column sort; `mixed` (Trash, read by when each goes) sorts them together.
 * @param {Item[]} list @param {Sort} sort @param {boolean} [mixed]
 */
const listed = (list, sort, mixed = false) =>
  mixed
    ? sorted(list, sort)
    : [
        ...sorted(
          list.filter((i) => i.isFolder),
          sort,
        ),
        ...sorted(
          list.filter((i) => !i.isFolder),
          sort,
        ),
      ];

/**
 * The rows of a view as a tree: an open folder holds its own rows. A search (`found`, the ids best first) lists what it
 * found flat, in any view but Trash: a matching folder is one row, never open, and its matching contents are rows of
 * their own.
 * @param {Tree} tree @param {View} view
 * @param {{sort: Sort, trashSort: Sort, open: ReadonlySet<string>, found?: readonly string[] | null | undefined}} how
 * @returns {Node[]}
 */
export function listing(tree, view, { sort, trashSort, open, found }) {
  /** @param {Item} item @returns {Node} */
  const node = (item) => ({
    item,
    kids: item.isFolder && open.has(item.id) ? listed(tree.kids.get(item.id) ?? [], sort).map(node) : null,
  });
  if (view.name === "trash") return listed(tree.trash, trashSort, true).map((item) => ({ item, kids: null }));
  if (found)
    return found
      .map((id) => tree.byId.get(id))
      .filter((item) => item !== undefined)
      .map((item) => ({ item, kids: null }));
  const files = tree.all.filter((i) => !i.isFolder);
  if (view.name === "recents") {
    const used = [...files].sort((a, b) => usedAt(b) - usedAt(a) || names.compare(a.name, b.name));
    return used.slice(0, RECENTS_MAX).map((item) => ({ item, kids: null }));
  }
  if (view.name === "kind")
    return listed(
      files.filter((i) => i.group === view.group),
      sort,
    ).map(node);
  return listed(tree.kids.get(view.folder) ?? [], sort).map(node);
}

/** Every id in the rows, an open folder's own after it: the order the keys and a range walk. @param {Node[]} nodes @returns {string[]} */
const idsOf = (nodes) => nodes.flatMap((n) => [n.item.id, ...(n.kids ? idsOf(n.kids) : [])]);

/** @typedef {Pick<import("./state.js").State, "tree" | "view" | "folder" | "group" | "sort" | "trashSort" | "open"> & {found?: readonly string[] | null | undefined}} Reading */
const READ = /** @type {const} */ (["tree", "view", "folder", "group", "sort", "trashSort", "open", "found"]);
/** @type {{reading: Reading, ids: string[]} | null} */
let last = null;

/**
 * The ids of the rows in front, in the order the keys and a range walk. Derived, never stored: the same list (the same
 * array) comes back while what it is made from is the same, so a region may read it as often as it likes.
 * @param {Reading} s @returns {string[]}
 */
export function orderOf(s) {
  if (!s.tree) return [];
  const seen = last?.reading;
  if (last && seen && READ.every((k) => Object.is(seen[k], s[k]))) return last.ids;
  const ids = idsOf(listing(s.tree, { name: s.view, folder: s.folder, group: s.group }, s));
  last = {
    reading: {
      tree: s.tree,
      view: s.view,
      folder: s.folder,
      group: s.group,
      sort: s.sort,
      trashSort: s.trashSort,
      open: s.open,
      found: s.found,
    },
    ids,
  };
  return ids;
}
