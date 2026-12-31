// The conversion container's job contract as the Worker reads it. container/README.md owns it; change
// both together. Pure: no Workers types.
import { z } from "zod";
import { EXTS, FORMATS, type Ext as FormatExt } from "../../../public/js/shared/formats.js";
import { GIB, HOUR_MS, MIB } from "../../../public/js/shared/units.js";
import type { NoteLine } from "../../shared/contract/files.ts";
import { slideText } from "../../shared/public/manifest.ts";
import { ANIMATED_MAX_BYTES } from "../config/library.ts";
import { int, outputFile, sha } from "../shapes.ts";

/** The kinds the deployed image converts. A format of any other kind (formats.js) is `unsupported` until it is added. */
const KINDS = ["deck", "doc", "sheet", "pdf", "video", "image", "text"] as const;
export type Kind = (typeof KINDS)[number];

/** The formats whose kind the image converts. */
export type Ext = { [E in FormatExt]: (typeof FORMATS)[E]["kind"] extends Kind ? E : never }[FormatExt];

const converts = (ext: FormatExt): ext is Ext => (KINDS as readonly string[]).includes(FORMATS[ext].kind);

export const KIND_BY_EXT = Object.fromEntries(EXTS.filter(converts).map((ext) => [ext, FORMATS[ext].kind])) as Readonly<
  Record<Ext, Kind>
>;

export const isExt = (ext: string): ext is Ext => Object.hasOwn(KIND_BY_EXT, ext);
/** The kinds that render to pages (a PDF, slide images, notes). */
export const isDocument = (kind: Kind): boolean => kind !== "video" && kind !== "image";
/** Legacy formats the container converts twice (office to PDF, then to pptx for notes and fonts). */
export const SECOND_CONVERT_EXTS: readonly string[] = ["ppt", "pps", "odp"];

const STAGES = ["inspect", "convert", "rasterize", "video", "heic", "hash", "done"] as const;

/** Seconds, the container's per-stage defaults; video is the ceiling its own budget stays under. */
export const STAGE_TIMEOUT_S = { inspect: 30, convert: 180, rasterize: 500, video: 1440, heic: 60 } as const;

export const CONTAINER_ERRORS = [
  "bad_magic",
  "bad_archive",
  "bomb",
  "too_large",
  "bad_page_size",
  "bad_media",
  "convert_failed",
  "output_invalid",
  "timeout",
  "upload_failed",
  "internal",
] as const;

export const OUTPUT_CAPS = {
  webp: 40 * MIB,
  jpeg: 40 * MIB,
  pptx: ANIMATED_MAX_BYTES,
  pdf: GIB,
  mp4: 4 * GIB,
  json: 5 * MIB,
  total: 8 * GIB,
} as const;
export const CHUNK_BYTES = 64 * MIB;

/** The widths the container renders by default; `BLOOP_WIDTHS` overrides them. */
export const FULL_WIDTHS: readonly number[] = [3840, 1920, 480];

export const statusSchema = z.looseObject({
  state: z.enum(["idle", "running", "done", "failed"]),
  stage: z.enum(STAGES).nullable(),
  pct: z.number().min(0).max(100),
  error: z.enum(CONTAINER_ERRORS).nullable(),
  pages: z.strictObject({ done: int, total: int }).nullable(),
  ready: z.array(z.string().max(64)).max(20),
});

export const manifestSchema = z.strictObject({
  v: z.literal(1),
  jobId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  kind: z.enum(KINDS),
  pages: z.strictObject({ total: int, rendered: int }).nullable(),
  groups: z.record(z.string(), z.strictObject({ ok: z.boolean(), error: z.string().max(64).optional() })),
  files: z.array(outputFile.extend({ type: z.string().max(100) })).max(2000),
});
export type Manifest = z.infer<typeof manifestSchema>;

/** One slide of a playable deck, hidden slides included: `clicks` main-sequence click groups, `auto` a first group that starts itself, `triggers` a sequence the player cannot step. */
export const slideTimingSchema = z.strictObject({
  hidden: z.boolean(),
  clicks: z.number().int().min(0).max(1000),
  auto: z.boolean(),
  triggers: z.boolean(),
});
export type SlideTiming = z.infer<typeof slideTimingSchema>;

export const slidesInSchema = z.strictObject({
  v: z.literal(1),
  widths: z.array(z.number().int().positive().max(4095)).min(1).max(6),
  pages: z.array(
    z.strictObject({ n: z.number().int().positive(), w: z.number().int().positive(), h: z.number().int().positive() }),
  ),
  motion: z.boolean(),
  media: z.boolean(),
  timing: z.array(slideTimingSchema).max(2000).optional(),
});
export type SlidesIn = z.infer<typeof slidesInSchema>;

const NOTE_CHARS = 12_000;
/** C0 controls and DEL, except a newline. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: this is the check
const CONTROLS = /[\u0000-\u0009\u000b-\u001f\u007f]/;
/** A paragraph of a note as stored: the page's shape (contract/files.ts `noteLine`), with no empty run in it. */
const storedLine: z.ZodType<NoteLine> = z.strictObject({
  list: z.enum(["bullet", "number"]).optional(),
  level: z.number().int().min(0).max(8).optional(),
  runs: z.array(
    z.strictObject({ text: z.string().min(1), bold: z.literal(true).optional(), italic: z.literal(true).optional() }),
  ),
});
export const notesSchema = z.strictObject({
  v: z.literal(1),
  notes: z.array(
    z
      .strictObject({
        n: z.number().int().positive().max(2000),
        text: z
          .string()
          .max(NOTE_CHARS)
          .refine((t) => !CONTROLS.test(t), "control character"),
        rich: z.array(storedLine).optional(),
      })
      // The same words, so its length and characters are checked with the text's.
      .refine((n) => !n.rich || n.rich.map((l) => l.runs.map((r) => r.text).join("")).join("\n") === n.text, "words"),
  ),
});

const name = z
  .string()
  .max(100)
  .refine((t) => !CONTROLS.test(t) && !t.includes("\n"), "control character");
/** Camera and lens: no format characters (bidi overrides, zero-width) that would spoof what a row says. */
const text = name.min(1).refine((t) => !/\p{Cf}/u.test(t), "format character");
/** The longest side of a picture; the container's own pixel limit (BLOOP_MAX_IMAGE_PIXELS) caps the product. */
const MAX_SIDE = 1_000_000;
const MAX_ISO = 10_000_000;
/** What the first video and audio streams of the source say: the codec, the frame rate, the sound. */
const videoFacts = {
  codec: text.optional(),
  fps: z.number().positive().max(1000).optional(),
  audio: text.optional(),
};
/**
 * What the Information rows say about a file: the one shape the container sends, the Worker stores and the page reads.
 * Strict and fixed: a key outside it (above all a position or place) is refused, never stored.
 */
export const infoSchema = z.strictObject({
  w: z.number().int().positive().max(MAX_SIDE).optional(),
  h: z.number().int().positive().max(MAX_SIDE).optional(),
  durationMs: int.max(4 * HOUR_MS).optional(),
  /** The camera's clock as written, no zone: `2026-11-24T14:41:05`. */
  taken: z
    .string()
    .regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/)
    .optional(),
  camera: text.optional(),
  lens: text.optional(),
  /** The aperture as the f-number (1.8 reads "f/1.8"). */
  fnum: z.number().positive().max(100).optional(),
  /** The exposure time as written under the bar: `1/120`, or seconds for a long one (`2`, `2.5`). */
  shutter: z
    .string()
    .regex(/^(1\/[1-9]\d{0,5}|[1-9]\d{0,2}(\.\d)?)$/)
    .optional(),
  iso: z.number().int().positive().max(MAX_ISO).optional(),
  software: text.optional(),
  colorSpace: text.optional(),
  profile: text.optional(),
  ...videoFacts,
});
export type Info = z.infer<typeof infoSchema>;

export const metaSchema = z.strictObject({
  v: z.literal(1),
  sha256: sha,
  kind: z.enum(KINDS),
  fontsMissing: z.array(name).max(50).optional(),
  /** A picture's own size, camera, exposure and colour. A video's facts are `video`. */
  info: infoSchema.optional(),
  video: z
    .strictObject({
      w: z.number().int().positive().max(8192),
      h: z.number().int().positive().max(8192),
      durationMs: int.max(4 * HOUR_MS),
      ...videoFacts,
    })
    .optional(),
  image: z
    .strictObject({ w: z.number().int().positive(), h: z.number().int().positive() })
    .refine((i) => i.w * i.h <= 1e8)
    .optional(),
});

/**
 * A 256-bit PDQ hash and its quality. `turned`: the hashes of the same picture turned and mirrored, each different one
 * once.
 */
const pictureHash = z.strictObject({ hash: sha, quality: int.max(100), turned: z.array(sha).max(7) });
/**
 * check.json (hash-job.ts): a hash of each rendered page, in page order (a picture file is one page), and of each picture
 * inside doc.pdf, with counts that must add up.
 */
export const hashesSchema = z.strictObject({
  v: z.literal(1),
  pages: z.array(pictureHash).max(2000),
  pictures: z
    .strictObject({ found: int, hashed: int, skipped: int, hashes: z.array(pictureHash).max(2000) })
    .refine((p) => p.hashes.length === p.hashed && p.found === p.hashed + p.skipped, "counts"),
});
export type Hashes = z.infer<typeof hashesSchema>;

/** The words of a whole file, over every page's own limit. */
const WORDS_MAX = 400_000;
/** text.json as the container may send it (hash-job.ts): what visitors' `slideText` takes, in page order and with no control character. */
export const wordsSchema = slideText
  .refine((t) => t.pages.every((p, i) => p.n > (t.pages[i - 1]?.n ?? 0)), "order")
  .refine((t) => t.pages.every((p) => !CONTROLS.test(p.text)), "control character")
  .refine((t) => t.pages.reduce((n, p) => n + p.text.length, 0) <= WORDS_MAX, "too long");

/** The `POST /job/start` body. */
export interface StartBody {
  jobId: string;
  ext: string;
  size: number;
  sha256: string;
  chunks: number;
}
