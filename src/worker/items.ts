// The items a session holds (seam: pairing): files and web links, their order, and the link rule.
// Pure, so the machine, the routes and the unit tests share one definition.
import { pagesOf } from "../../public/js/core/demo.js";
import { type ConvertKind, FORMATS, isFormat, type Present } from "../../public/js/shared/formats.js";
import { orderItems as byLabel, MAX_ITEMS, tuneOf } from "../../public/js/shared/session.js";
import type {
  DerivedFlags,
  FileType,
  Item,
  ItemKind,
  Kind,
  Mode,
  OpenMode,
  PhoneItemExtra,
  Shown,
} from "../shared/protocol.ts";
import { type OwnHosts, refused } from "./library/link-guard.ts";
import type { FileRef } from "./machine.ts";
import { previewId } from "./yt-thumb.ts";

/** A web link the source offered. `url` is what `allowedLink` or `savedLink` answered, never the raw input (LINK-01). */
interface LinkRef {
  kind: "link";
  id: string;
  ref: string;
  url: string;
  title: string;
  /** What `allowedPreview` answered: a same-origin thumbnail path, absent when the link has none (PREVIEW-01). */
  preview?: string;
}
/**
 * An item of a kind this build does not know, stored by a later version. Its `kind` is whatever that version wrote,
 * never "other": ask whether an item is a file or a link, and take the rest as this. It is kept as it stands.
 */
interface OtherRef {
  kind: "other";
  id: string;
  title: string;
  ref?: string;
}
export type FileItemRef = FileRef & { kind: "file"; id: string };
export type ItemRef = FileItemRef | LinkRef | OtherRef;
/** An item before approval gives it an id. */
export type ItemDraft = Omit<FileItemRef, "id"> | Omit<LinkRef, "id">;

export { MAX_ITEMS };

/** Hosts the demo's links may point at. A link is a card the presenter clicks, never a frame (LINK-01). */
const LINK_HOSTS: readonly string[] = ["www.vevox.com", "www.youtube.com"];
const MAX_URL_CHARS = 2048;

/**
 * The normalized URL (`url.href`) when the link guard's address rule and `also` take it; else null. Parsed, never
 * pattern-matched, and the caller keeps only the answer: what was checked is what is shown.
 */
function judged(raw: string, own: OwnHosts, also: (url: URL) => boolean): string | null {
  if (raw.length > MAX_URL_CHARS) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  return !refused(url, own) && also(url) && url.href.length <= MAX_URL_CHARS ? url.href : null;
}

/** The demo's rule: a host on `LINK_HOSTS`. */
export const allowedLink = (raw: string): string | null =>
  judged(raw, { zones: [] }, (url) => LINK_HOSTS.includes(url.hostname));

/** A signed-in member's own saved link, read from its row: any host the link guard takes, never one of `own`. */
export const savedLink = (raw: string, own: OwnHosts): string | null => judged(raw, own, () => true);

/**
 * The viewer a present route opens in: a rendition's pages are a deck's slides, its JPEG a photo, its encode a film.
 * A native file opens as its own kind.
 */
const SHOWN_AS: Readonly<Record<Present, ItemKind | null>> = {
  native: null,
  pages: "deck",
  image: "image",
  video: "video",
};
const NATIVE_AS: Readonly<Partial<Record<ConvertKind, ItemKind>>> = {
  deck: "deck",
  pdf: "pdf",
  image: "image",
  video: "video",
};

/**
 * A source's link as the phone may list it, or null: its URL as `allowedLink` normalized it (LINK-01), and a preview
 * only when it is a same-origin thumbnail path, else the link is not listed at all (PREVIEW-01).
 */
export function listedLink<L extends { url: string; preview?: string }>(l: L): L | null {
  const url = allowedLink(l.url);
  const previewOk = l.preview === undefined || allowedPreview(l.preview) !== null;
  return url && previewOk ? { ...l, url } : null;
}

/** A link's preview path when it is a same-origin `/yt/<id>.jpg` (PREVIEW-01), else null: never an absolute URL. */
const allowedPreview = (raw: string): string | null => (previewId(raw) ? raw : null);

/** What a file of this type is shown as: derived on the server, never taken from a client. */
// Own keys only: a stored type such as "constructor" must not read Object.prototype.
export function kindOf(type: string): ItemKind | null {
  if (!isFormat(type)) return null;
  const { present, kind } = FORMATS[type];
  return SHOWN_AS[present] ?? NATIVE_AS[kind] ?? null;
}

/**
 * The item as a file this build can show, else null: a link, another kind, or a file of a type only a later version
 * knows. That one stands as a card, but its stored `kind` stays "file", so a guest's bytes still go with the session.
 */
const fileOf = (item: ItemRef | undefined): FileItemRef | null =>
  item?.kind === "file" && kindOf(item.type) !== null ? item : null;

/** The viewer an item opens in: the stored kind, or its type's for an item stored before kinds were. */
export const showOf = (file: FileRef): ItemKind | null => file.show ?? kindOf(file.type);

const MAX_FONTS = 50;
const MAX_FONT_CHARS = 100;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const exactKeys = (v: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));

/** The four screen-safe flags, whatever else a later version stored beside them: `itemView` sends these alone. */
export const holdsFlags = (v: unknown): v is DerivedFlags =>
  isRecord(v) &&
  typeof v.slides === "boolean" &&
  typeof v.pdf === "boolean" &&
  typeof v.motion === "boolean" &&
  (v.pages === null || (Number.isSafeInteger(v.pages) && (v.pages as number) >= 1));

/** Exactly the four screen-safe flags (PAIR-16): any other key, or a value of another type, fails. */
export const validDerived = (v: unknown): v is DerivedFlags =>
  holdsFlags(v) && exactKeys({ ...v }, ["slides", "pdf", "pages", "motion"]);

/** The phone-only extras: a notes flag and at most 50 font names of at most 100 characters each. */
export const validExtra = (v: unknown): v is PhoneItemExtra =>
  isRecord(v) &&
  exactKeys(v, ["notes", "fontsMissing"]) &&
  typeof v.notes === "boolean" &&
  Array.isArray(v.fontsMissing) &&
  v.fontsMissing.length <= MAX_FONTS &&
  v.fontsMissing.every((f) => typeof f === "string" && f.length <= MAX_FONT_CHARS);

/** A library list: at least one library file, and nothing else but links. */
const isLibraryList = (items: readonly ItemDraft[]): boolean => {
  const files = items.filter((i) => i.kind === "file");
  return files.length > 0 && files.every((i) => i.source === "library");
};

/** A library file's ref: its 22-character id and its version. */
export const validLibraryRef = (ref: string): boolean => /^[A-Za-z0-9_-]{22}:\d{1,6}$/.test(ref);

/**
 * The order a session stores, links always last. A library list's files keep the caller's order; any other list, links alone
 * included, is files by name, then links by title.
 */
export function orderItems<T extends ItemDraft>(items: readonly T[]): T[] {
  if (!isLibraryList(items)) return byLabel(items);
  return [...items.filter((i) => i.kind === "file"), ...items.filter((i) => i.kind === "link")];
}

/** The id an item holds from approval on: its place in the approved list, written once and never recomputed. */
const itemId = (index: number): string => `i${index + 1}`;

const hasId = (item: ItemDraft | ItemRef): item is ItemRef => "id" in item && typeof item.id === "string";

/**
 * Ids for a list already in `orderItems` order. A list that already holds ids (a guest's file, given its id when
 * it is staged and approved at `open.click`) keeps them, so an item's id never changes, whatever later reorders the
 * list. A list with any item lacking an id is numbered whole, so no two items share one.
 */
export const withIds = (items: readonly (ItemDraft | ItemRef)[]): ItemRef[] =>
  items.every(hasId) ? [...items] : items.map((item, i) => ({ ...item, id: itemId(i) }));

/** The file item with this id, or null for a link, a card or an unknown id (PAIR-11, LINK-01). */
export const fileById = (items: readonly ItemRef[], id: string): FileItemRef | null =>
  fileOf(items.find((i) => i.id === id));

/** How many pages a file shows: its converted pages, the demo account's pre-rendered ones for the deck, else one. */
const pageCount = (file: FileItemRef, view: { mode: Mode; kind: Kind | null }): number =>
  file.derived?.pages ?? pagesOf(itemView(file), view)?.length ?? 1;

/**
 * Why `shown` cannot stand in this session, or null when it can: the item must be a FILE in the list by id, so a link
 * (LINK-01) or an unknown id (PAIR-11) is `file_not_found`, and the page must be one of the item's. `link` also takes a
 * link's id, at page 1: the screen's own report that it shows a link card, never a command to open one. `via` is only
 * for a deck that has converted slides, the one item a viewer and an app can both show.
 */
export function shownFault(
  items: readonly ItemRef[],
  shown: Shown,
  view: { mode: Mode; kind: Kind | null },
  link = false,
): "file_not_found" | "bad_request" | null {
  const item = items.find((i) => i.id === shown.item);
  const file = fileOf(item);
  if (!item || (!file && !link)) return "file_not_found";
  const { page } = shown;
  if (shown.via !== undefined && !(file && showOf(file) === "deck" && file.derived?.slides)) {
    return "bad_request";
  }
  return Number.isInteger(page) && page >= 1 && page <= (file ? pageCount(file, view) : 1) ? null : "bad_request";
}

/** Absent play state fields and an absent `step` read as their defaults, so an old sender's command equals a new one's. */
export const sameShown = (a: Shown | null, b: Shown): boolean =>
  a !== null &&
  a.item === b.item &&
  a.page === b.page &&
  a.present === b.present &&
  a.via === b.via &&
  (a.step ?? 0) === (b.step ?? 0) &&
  a.steps === b.steps &&
  (a.black ?? false) === (b.black ?? false) &&
  tuneOf(a).play === tuneOf(b).play &&
  tuneOf(a).sound === tuneOf(b).sound;

/** The index of the item an approval launches: the first file. -1 when the session holds none. */
export const launchIndex = (items: readonly ItemRef[]): number => items.findIndex((i) => fileOf(i) !== null);

/**
 * The purpose a link for this type really serves. Download is a download for every type. A PDF file is its own
 * inline view, a photo or film is only ever shown (`view`), a pptx's view is its PDF rendition, and a file shown from
 * its rendition's pages has no app to open in, so it opens as that PDF.
 */
export function effectivePurpose(type: FileType, purpose: OpenMode): OpenMode {
  if (purpose === "download") return purpose;
  if (type === "pdf") return "pdf";
  if (type === "pptx") return purpose === "view" ? "pdf" : purpose;
  return kindOf(type) === "deck" ? "pdf" : "view";
}

/** The file at `index`, or null for a link, a card or an index out of range. */
export const fileAt = (items: readonly ItemRef[], index: number): FileItemRef | null => fileOf(items[index]);

/**
 * What a page may see of an item: no source id, no ref (SRC-01). Of conversion only the four screen-safe flags, picked
 * by name, so a stored object holding more can never pass it through (PAIR-16).
 */
export const itemView = (i: ItemRef): Item => {
  if (i.kind === "link") {
    const preview = i.preview ? allowedPreview(i.preview) : null;
    return { kind: "link", id: i.id, url: i.url, title: i.title, ...(preview ? { preview } : {}) };
  }
  if (i.kind !== "file") return { kind: "other", id: i.id, title: i.title };
  if (!fileOf(i)) return { kind: "other", id: i.id, title: i.name };
  const d = i.derived;
  return {
    kind: "file",
    id: i.id,
    name: i.name,
    type: i.type,
    size: i.size ?? null,
    show: showOf(i) ?? undefined,
    derived: d ? { slides: d.slides, pdf: d.pdf, pages: d.pages, motion: d.motion } : null,
    ...(i.held ? { held: i.held } : {}),
  };
};
