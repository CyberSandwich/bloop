// The library as the file manager lists it: the whole-library answer (GET /api/library/tree) built once into items and
// their children by folder, then listed by view. Pure: no DOM, no clock but the `now` the caller passes.
/** @import {WireRow} from "../../../src/worker/library/response.ts" */
/** @import {Info} from "../../../src/worker/convert/contract.ts" */
/** @import {WireLink} from "../shared/links.js" */
import { F } from "../core/copy-library.js";
import { group, palette } from "../core/kinds.js";
import { moduleLook } from "../core/module-look.js";
import { PAGE } from "../core/place.js";
import { FORMATS, isFormat, isNative } from "../shared/formats.js";
import { DAY_MS } from "../shared/units.js";

/** Recents lists this many files, the ones used last first. */
const RECENTS_MAX = 14;

/**
 * @typedef {(onChange: () => void, keep?: number) => {shot: (n: number) => {node: any, ready: boolean, failed: boolean},
 *   keep: (from: number, to: number) => void, stop: () => void, retry: (n: number) => void, lost?: (n: number) => any}} Reader an item's pages as canvases (core/live-pages.js); `lost`: the node
 *   that stands for one that did not load
 * @typedef {{id: string, name: string, parent: string | null, isFolder: boolean, ext: string, glyph: string | null,
 *   group: string, palette: string, label: string, bytes: number, status: "ready" | "uploading" | "converting" | "failed",
 *   progress: number, mod: number, created: number, openedAt: number, shownAt: number, pages: number, info: Info | null,
 *   thumb: string | null, count: number, days: number, code?: string | undefined, rendition?: boolean, paused?: boolean,
 *   module?: string | undefined, url?: string, pic?: string | null, fonts?: string[] | undefined, space?: "page",
 *   link?: Record<string, string>, from?: Reader, small?: Reader, text?: () => Promise<any[] | null>, film?: () => Promise<string | null>}} Item
 *   `from`: what reads its pages, where they come by no link of the Library's (phone/session-item.js); `small`: its row's picture, where that is not page 1 of them; `text`: the same of a
 *   text file's page; `film`: the link a film of it plays from.
 *   `parent`: the folder it sits in, null for the top of All Files, PAGE for the top of Your Page.`count`: what a folder holds. `days`: left in Trash, 0 elsewhere.
 *   `code`: why a failed file failed (the converter's or the validator's code). `rendition`: its converted copy is made.
 *   `fonts`: the fonts its conversion had to stand in for.
 *   `paused`: an upload this page holds no file for, which choosing the file again resumes.
 *   `link`: on a visitor's page, what makes its row a link (page/published.js `linkOf`).
 *   A link (glyph "link") has no bytes: `url` is its address ("" when it is no http(s) address, which is never opened),
 *   `thumb` is its site's icon (a row's picture) and `pic` its picture (the pane's), tokened urls on the file origin.
 * @typedef {{item: Item, kids: Node[] | null}} Node an item and, when it is an open folder, its rows
 * @typedef {{all: Item[], kids: Map<string | null, Item[]>, trash: Item[], byId: Map<string, Item>,
 *   page?: {all: Item[]}}} Tree
 *   `all`: what is private, as Recents, the types and a search of All Files read it. `page`: what is on the member's public
 *   page, a space of files of its own.
 * @typedef {{key: string, dir: 1 | -1}} Sort
 * @typedef {{name: "files" | "trash" | "recents" | "kind", folder: string | null, group: string | null}} View
 */

export { PAGE };

const names = new Intl.Collator("en-US", { numeric: true, sensitivity: "base" });

/** The days a row has left in Trash, 0 elsewhere. @param {{purgeAfter?: number | undefined}} row @param {number} now */
const daysLeft = ({ purgeAfter }, now) =>
  purgeAfter === undefined ? 0 : Math.max(1, Math.ceil((purgeAfter - now) / DAY_MS));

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
    ...folderItem(f, f.folderId ?? null),
    isFolder: false,
    ext,
    glyph: f.kind,
    group: group(ext),
    palette: palette(ext),
    module: f.module,
    label: f.module ? moduleLook.words(f.module, f.name) : isFormat(ext) ? FORMATS[ext].label : F.file,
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
    days: daysLeft(f, now),
    code: f.refusal ?? f.derived.code,
    rendition: f.derived.state === "ready",
    fonts: f.derived.fontsMissing,
  };
}

/** Whether an item is a link: an address, with no file behind it. @param {Item} item */
export const isLink = (item) => item.glyph === "link";

/** @param {{id: string, name: string}} f @param {string | null} parent @returns {Item} */
export const folderItem = (f, parent) => ({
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
  days: daysLeft(l, now),
  // The row's picture is the site's icon, the pane's `pic` its picture.
  thumb: l.icon ?? null,
  pic: l.pic ?? null,
  // Only an http(s) address is ever opened or framed: any other scheme (javascript:, data:) is kept as no address.
  url: /^https?:\/\//i.test(l.url) ? l.url : "",
});

/** What stands with the library's own in every tree built: the `rows` a chooser's page adds (phone/choose.js), and what the uploads lay over it (upload.js). @type {{rows: WireRow[], over: (tree: Tree) => Tree}} */
export const beside = { rows: [], over: (tree) => tree };

/**
 * @param {{folders: {id: string, parentId: string | null, name: string, createdAt: number, updatedAt: number, space?: "page" | null}[],
 *   files: (WireRow & {space?: "page" | null})[], links?: (WireLink & {space?: "page" | null})[], trash: {files: WireRow[],
 *   links?: WireLink[], folders: {id: string, name: string, items: number, purgeAfter?: number}[]}}} wire
 * @param {number} now
 * @returns {Tree}
 */
export function build(wire, now) {
  const here = new Set(wire.files.map((f) => f.id));
  const rows = [...wire.files, ...beside.rows.filter((f) => !here.has(f.id))];
  /** A row at the page's top sits in PAGE, as one at the top of All Files sits in null. @param {Item} item @param {{space?: "page" | null}} row */
  const placed = (item, { space }) => (item.parent === null && space === PAGE ? { ...item, parent: PAGE } : item);
  const folders = wire.folders.map((f) =>
    placed({ ...folderItem(f, f.parentId), created: f.createdAt, mod: f.updatedAt }, f),
  );
  const files = [
    ...rows.filter((f) => f.status !== "refused").map((f) => placed(fileItem(f, now), f)),
    ...(wire.links ?? []).map((l) => placed(linkItem(l, now), l)),
  ];
  // A trashed folder is its row alone: what it held is not listed, only how many.
  const trash = [
    ...wire.trash.folders.map((f) => ({
      ...folderItem(f, null),
      count: f.items,
      days: daysLeft(f, now),
    })),
    ...wire.trash.files.map((f) => fileItem(f, now)),
    ...(wire.trash.links ?? []).map((l) => linkItem(l, now)),
  ];
  return beside.over(plant(folders, files, trash));
}

/**
 * The items as a tree, each in its `parent`, a folder with how much it holds.
 * @param {Item[]} folders @param {Item[]} files @param {Item[]} [trash] @returns {Tree}
 */
export function plant(folders, files, trash = []) {
  const every = [...folders, ...files];
  /** @type {Map<string | null, Item[]>} */
  const kids = new Map();
  for (const item of every) if (!kids.get(item.parent)?.push(item)) kids.set(item.parent, [item]);
  /** @param {Item} folder @returns {number} */
  const bytesIn = (folder) => (kids.get(folder.id) ?? []).reduce((n, k) => n + (k.isFolder ? bytesIn(k) : k.bytes), 0);
  for (const folder of folders) {
    folder.count = kids.get(folder.id)?.length ?? 0;
    folder.bytes = bytesIn(folder);
  }
  // What is inside a folder of the page is on the page, whatever its own row last said (a folder moved a moment ago).
  const onIt = new Set(kids.get(PAGE) ?? []);
  for (const item of onIt) {
    item.space = PAGE;
    for (const kid of kids.get(item.id) ?? []) onIt.add(kid);
  }
  return {
    all: every.filter((i) => !onIt.has(i)),
    kids,
    trash,
    byId: new Map([...every, ...trash].map((i) => [i.id, i])),
    page: { all: [...onIt] },
  };
}

/** What is private and what is on the public page, together: for what counts or measures them all. @param {Tree} tree */
export const everyItem = (tree) => [...tree.all, ...(tree.page?.all ?? [])];

/** Whether a place or an item is on the public page. @param {Tree | null} tree @param {string | null} id */
export const onPage = (tree, id) => id === PAGE || (id !== null && tree?.byId.get(id)?.space === PAGE);

/** The place in front: a folder's id, or the top it is under (null: All Files, PAGE: Your Page). @param {{folder: string | null, space?: "page" | null | undefined}} s */
export const placeOf = (s) => s.folder ?? s.space ?? null;

/** What a place is called. @param {{tree: Tree | null, rootName?: string}} s @param {string | null} place */
export const placeName = (s, place) => {
  if (place === null) return s.rootName ?? F.rootName;
  return place === PAGE ? F.ownPage : (s.tree?.byId.get(place)?.name ?? "");
};

/**
 * Whether a file's tick counts in a chooser: not a failed one's, nor one's no screen can show until it is converted (a
 * PowerPoint deck can be, before its slides are made), nor one of a kind no screen shows, which a library may keep.
 * @param {Item | undefined} item
 */
export const tickable = (item) =>
  !!item &&
  (item.isFolder || isLink(item) || isFormat(item.ext)) &&
  item.status !== "failed" &&
  (item.status !== "converting" || (isFormat(item.ext) && isNative(item.ext)));

/** When the user last did anything with a file: what Recents orders by. @param {Item} item */
export const usedAt = (item) => Math.max(item.mod, item.openedAt, item.shownAt);

/** @type {Record<string, (item: Item) => string | number>} */
const SORT_VALUE = {
  name: (i) => i.name,
  size: (i) => i.bytes || 0,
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

/** @typedef {Pick<import("./state.js").State, "tree" | "view" | "folder" | "group" | "sort" | "trashSort" | "open"> & {space?: "page" | null | undefined, found?: readonly string[] | null | undefined}} Reading */
const READ = /** @type {const} */ (["tree", "view", "folder", "space", "group", "sort", "trashSort", "open", "found"]);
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
  const ids = idsOf(listing(s.tree, { name: s.view, folder: placeOf(s), group: s.group }, s));
  last = { reading: s, ids };
  return ids;
}
