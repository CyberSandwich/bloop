// What the app writes to the public bucket and the public Worker reads: the manifests, the copies and every key.
//
// These schemas are the allow list. A field that is not here is refused when written and when read, so nothing of a file
// or its owner reaches a visitor unless it was added here on purpose (test/public/model.test.ts holds the list).
// The two Workers deploy apart, the public one first. A new field is a new version: raise VERSION for what is written,
// and let the schemas read the version before it as well.
import { z } from "zod";
import { toHex } from "../../../public/js/shared/hex.js";

const VERSION = 1;

/** What a page can show. Video is not one. A file is one of the converter's kinds (formats.js `kind`). */
export const PUBLIC_KINDS = ["link", "image", "deck", "doc", "sheet", "text", "pdf"] as const;
export type PublicKind = (typeof PUBLIC_KINDS)[number];

export const TITLE_MAX = 120;
export const ABOUT_MAX = 300;
/** The owner's answer to "What is in it?", for an item. */
export const ITEM_ABOUT_MAX = 500;
export const SECTIONS_MAX = 30;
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

/** One line of a page. The site of a link is read from its `url`; `copy` names a file's thumbnail. */
const lineSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("link"), slug: id, title, url }),
  z.strictObject({ kind: z.enum(PUBLIC_KINDS).exclude(["link"]), slug: id, title, copy: id }),
  /** A replaced file whose new pages are not ready. */
  z.strictObject({ kind: z.literal("updating"), slug: id, title }),
]);
export type PageLine = z.infer<typeof lineSchema>;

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
  /** In order. The lines before the first heading sit in a section with no title. */
  sections: z.array(z.strictObject({ title: title.nullable(), lines: z.array(lineSchema) })).max(SECTIONS_MAX + 1),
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
 * outputs, where a hash of its bytes is what the owner agrees to.
 */
export const slideText = z.strictObject({
  v,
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

/** The stored object; null when there is none or it is not one this version reads, which is the same as gone. */
export function decode<S extends typeof atPage | typeof atItem | typeof atControl>(
  schema: S,
  text: string | null | undefined,
): z.output<S> | null {
  try {
    const read = schema.safeParse(JSON.parse(text ?? "null"));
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
