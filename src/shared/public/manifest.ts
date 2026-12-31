// What the app writes to the public bucket and the public Worker reads: the manifests, the copies and every key.
//
// These schemas are the allow list. A field that is not here is refused when written and when read, so nothing of a file
// or its owner reaches a visitor unless it was added here on purpose (test/public/model.test.ts holds the list).
// The two Workers deploy apart, the public one first. A new field is a new version: raise VERSION for what is written,
// and let `decode` bring the version before it to this one (`fromBefore`).
import { z } from "zod";
import { toHex } from "../../../public/js/shared/hex.js";

/** 2: a page has folders and items in place of sections and lines. */
const VERSION = 2;

/** What a page can show. Video is not one. A file is one of the converter's kinds (formats.js `kind`). */
export const PUBLIC_KINDS = ["link", "image", "deck", "doc", "sheet", "text", "pdf"] as const;
export type PublicKind = (typeof PUBLIC_KINDS)[number];

export const TITLE_MAX = 120;
export const ABOUT_MAX = 300;
/** The owner's answer to "What is in it?", for an item. */
export const ITEM_ABOUT_MAX = 500;
/** On one page; a Confirm of more is refused before anything is written. */
export const FOLDERS_MAX = 100;
export const ITEMS_MAX = 200;

/** An item's address, and the name of one copy of its files: 128 random bits (ids.ts `newRef`). */
export const RANDOM_ID = /^[A-Za-z0-9_-]{22}$/;
const id = z.string().regex(RANDOM_ID);
const title = z.string().max(TITLE_MAX);
/** Already through `cleanLink`; checked again because it becomes an `href`. */
const url = z
  .string()
  .max(2048)
  .regex(/^https?:\/\//)
  .refine((text) => URL.canParse(text), "not an address");
const v = z.literal(VERSION);
/**
 * Random for every write, and says nothing of when, who or what. R2's ETag is a hash of the bytes, so two equal
 * manifests would share one, and a put that holds only for an ETag could pass over a write in between.
 */
const w = z.string().regex(/^[0-9a-f]{32}$/);

/**
 * The well-known sites whose sign a link shows, with the hosts that are theirs. The signs are drawn in bloop, never
 * fetched. A host where anyone can publish under a name of their own is not one: the sign says whose page it is.
 */
const SITES = {
  youtube: ["youtube.com", "youtu.be"],
  vimeo: ["vimeo.com"],
  spotify: ["spotify.com"],
  instagram: ["instagram.com"],
  tiktok: ["tiktok.com"],
  facebook: ["facebook.com"],
  x: ["x.com", "twitter.com"],
  bluesky: ["bsky.app"],
  linkedin: ["linkedin.com"],
  github: ["github.com"],
  orcid: ["orcid.org"],
  scholar: ["scholar.google.com"],
  wikipedia: ["wikipedia.org"],
} as const;
export type Sign = keyof typeof SITES;
const SIGNS = Object.keys(SITES) as [Sign, ...Sign[]];

/** The sign a drawing gives a manifest's `url`: its host or a subdomain of it, never one that only ends in the name. */
export function signOf(link: string): Sign | null {
  const host = new URL(link).hostname;
  return SIGNS.find((name) => SITES[name].some((site) => host === site || host.endsWith(`.${site}`))) ?? null;
}

/** What stands for the owner while there is no picture: letters of the page's title on one of the style's colors. */
export const COLORS = 6;
export const ownerMark = {
  initials: z.string().max(8),
  color: z
    .number()
    .int()
    .min(0)
    .max(COLORS - 1),
};

/** A folder of a page. `id` is random and the page's own, never the library's; `parent` null: at the top. */
const folderSchema = z.strictObject({ id, title, parent: id.nullable() });
export type PageFolder = z.infer<typeof folderSchema>;

const placed = {
  slug: id,
  title,
  /** The folder it lies in, by its `id`; null: at the top. */
  folder: id.nullable(),
  /** The day it was confirmed (UTC), never a time of day. Absent in what version 1 wrote. */
  at: z.iso.date().optional(),
};
/** One item of a page. The site of a link is read from its `url`; `copy` names a file's small picture. */
const itemSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...placed, kind: z.literal("link"), url }),
  z.strictObject({
    ...placed,
    kind: z.enum(PUBLIC_KINDS).exclude(["link"]),
    copy: id,
    /** How many pages it has; 0 for none. Not known in what version 1 wrote. */
    pages: z.number().int().nonnegative().default(0),
    /** The ending of the owner's file, which `title` leaves out. Absent in what version 1 wrote. */
    ext: z
      .string()
      .regex(/^[a-z0-9]{1,8}$/)
      .optional(),
    /** The size of what Download gives (the PDF, or a picture's largest JPEG); absent where it gives nothing. */
    bytes: z.number().int().nonnegative().optional(),
  }),
  /** A replaced file whose new pages are not ready. */
  z.strictObject({ ...placed, kind: z.literal("updating") }),
]);
export type PageItem = z.infer<typeof itemSchema>;

const pageSchema = z.strictObject({
  v,
  w,
  is: z.literal("page"),
  /** For a report: not the account's id. */
  id,
  name: z.string(),
  title,
  about: z.string().max(ABOUT_MAX),
  search: z.boolean(),
  ...ownerMark,
  picture: z.strictObject({ slug: id, copy: id }).nullable(),
  /** The visitor sorts both lists. A folder that shows nothing, itself or below, is not here. */
  folders: z.array(folderSchema).max(FOLDERS_MAX),
  items: z.array(itemSchema).max(ITEMS_MAX),
});
export type PageManifest = z.infer<typeof pageSchema>;

/** `page` is the name of the page it stands on; null for an item shared by its link alone, which names nobody. */
const shown = { v, w, slug: id, title, page: z.string().nullable(), search: z.boolean() };
const linkSchema = z.strictObject({ ...shown, is: z.literal("link"), url });
const updatingSchema = z.strictObject({ ...shown, is: z.literal("updating") });
const int = z.number().int().nonnegative();
const fileSchema = z
  .strictObject({
    ...shown,
    is: z.literal("file"),
    kind: z.enum(PUBLIC_KINDS).exclude(["link"]),
    copy: id,
    /** The pages' sizes in order, and by width where each page's picture lies in that width's pack: [start, length]. */
    pages: z.array(z.strictObject({ w: int, h: int })),
    packs: z.record(z.string().regex(/^[1-9]\d{1,3}$/), z.array(z.tuple([int, int]))),
    /** The widths of an image's JPEGs; none for anything with pages. */
    image: z.array(z.union([z.literal(1920), z.literal(3840)])),
    pdf: z.boolean(),
    /** The size of the PDF in the copy, to say beside its button; null when none is offered. */
    pdfBytes: int.nullable(),
    /** Whether the copy holds the pages' words, `slideText`. False beside a PDF while they are being made. */
    text: z.boolean(),
    /** What the owner says is in it, for who cannot see the pictures; null beside a PDF, which says it itself. */
    about: z.string().max(ITEM_ABOUT_MAX).nullable(),
  })
  .refine((file) => file.pdf === (file.pdfBytes !== null), "pdf and pdfBytes disagree")
  .refine((file) => !file.pdf || file.about === null, "about beside a PDF");
export type FileManifest = z.infer<typeof fileSchema>;

const PAGE_TEXT_MAX = 4_000;
/**
 * The pages' words, `text.json` in a copy: in order, and a page without words is left out. `cut`: it had more. It is a
 * member's text and can hold what the pictures hide; never HTML. The job writes the same object beside the file's private
 * outputs, where a hash of its bytes is what a look lets through: so it has a version of its own.
 */
export const slideText = z.strictObject({
  v: z.literal(1),
  pages: z.array(z.strictObject({ n: z.number().int().min(1), text: z.string().max(PAGE_TEXT_MAX), cut: z.boolean() })),
});

/** A removal writes this and deletes nothing first: one write takes the address down. */
const goneSchema = z.strictObject({ v, w, is: z.literal("gone") });
/** A name its owner changed: forward to `to`. */
const movedSchema = z.strictObject({ v, w, is: z.literal("moved"), to: z.string() });

/** What lies at `pageKey`. */
export const atPage = z.discriminatedUnion("is", [pageSchema, movedSchema, goneSchema]);
export type AtPage = z.infer<typeof atPage>;
/** What lies at `itemKey`. */
export const atItem = z.discriminatedUnion("is", [linkSchema, fileSchema, updatingSchema, goneSchema]);
export type AtItem = z.infer<typeof atItem>;
/** An item a visitor can open. */
export type ItemManifest = Exclude<AtItem, { is: "gone" }>;
/** What lies at `CONTROL_KEY`. No object there means `off`, and no `files` that links alone are shown. */
export const atControl = z.strictObject({ v, w, state: z.enum(["on", "busy", "off"]), files: z.boolean().optional() });
export type Control = z.infer<typeof atControl>;

/** The object to store; throws on a field outside the list. `v` and `w` are made here and nowhere else. */
export const encode = <S extends typeof atPage | typeof atItem | typeof atControl>(
  schema: S,
  value: z.input<S> extends infer T ? (T extends unknown ? Omit<T, "v" | "w"> : never) : never,
): string =>
  JSON.stringify(schema.parse({ ...value, v: VERSION, w: toHex(crypto.getRandomValues(new Uint8Array(16))) }));

type Raw = Record<string, unknown>;
/** The id a heading of version 1 gets here: it had none, and `from` and its place make one. */
const headingId = (from: string, i: number): string => `${from.slice(0, 19)}${String(i).padStart(3, "0")}`;

/**
 * What version 1 wrote, as this version has it: the other shapes are the same, and a page's headings become folders with
 * their lines in them. Every other field goes through as it is, so one that is not on the list is refused here too.
 */
function fromBefore(value: unknown): unknown {
  const old = value as Raw | null;
  if (typeof old !== "object" || old?.v !== 1) return value;
  if (old.is !== "page" || !Array.isArray(old.sections)) return { ...old, v: VERSION };
  const { sections, ...rest } = old;
  const of = (sections as Raw[]).map((s, i) => ({ ...s, id: s.title === null ? null : headingId(String(old.id), i) }));
  return {
    ...rest,
    v: VERSION,
    folders: of.flatMap(({ lines: _, ...s }: Raw) => (s.id === null ? [] : [{ ...s, parent: null }])),
    items: of.flatMap((s: Raw) => (s.lines as Raw[]).map((line) => ({ ...line, folder: s.id }))),
  };
}

/** The stored object; null when there is none or it is not one this version reads, which is the same as gone. */
export function decode<S extends typeof atPage | typeof atItem | typeof atControl>(
  schema: S,
  text: string | null | undefined,
): z.output<S> | null {
  try {
    const read = schema.safeParse(fromBefore(JSON.parse(text ?? "null")));
    return read.success ? (read.data as z.output<S>) : null;
  } catch {
    return null;
  }
}

// ---- Keys: built only here, only from a checked name, slug and copy ---------------------------------------------------
export const CONTROL_KEY = "control.json";

/** The library's stored names (convert/outputs.ts STORED) that a copy may hold; everything else stays private. */
const COPIED = /^(?:t\.webp|doc\.pdf|text\.json|i\/(?:1920|3840)\.jpg|s\/[1-9]\d{1,3}\.pack)$/;

function checked(value: string, form: RegExp): string {
  if (!form.test(value)) throw new RangeError("not a public key part");
  return value;
}
/** `name` in the form names.ts gives. */
export const pageKey = (name: string): string => `page/${checked(name, /^[a-z0-9-]{3,30}$/)}.json`;
export const itemKey = (slug: string): string => `item/${checked(slug, RANDOM_ID)}.json`;
/** Every copy an item ever had lies under it, so a removal needs no list of them. */
export const copiesPrefix = (slug: string): string => `copy/${checked(slug, RANDOM_ID)}/`;
export const copyKey = (slug: string, copy: string, file: string): string =>
  `${copiesPrefix(slug)}${checked(copy, RANDOM_ID)}/${checked(file, COPIED)}`;
