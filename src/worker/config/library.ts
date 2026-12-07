// The library, uploads, conversion and the file origin (ADRs 0013, 0016, 0017, 0018, 0019).
import { z } from "zod";
import { MIB } from "../../../public/js/shared/units.js";
import { int, MAX_ORIGIN_CHARS, optional } from "./core.ts";

/** The largest deck the animated view serves (a screen's browser holds the whole file); a bigger one stays on images. */
export const ANIMATED_MAX_BYTES = 100 * MIB;

export const libraryVars = {
  FILE_ORIGIN: optional(
    z
      .url()
      .max(MAX_ORIGIN_CHARS)
      .refine((v) => new URL(v).origin === v, "an origin: scheme and host, no path or trailing slash"),
  ).describe(
    "The separate host that serves session links, bundles and previews (ADR 0018). Unset: no file-origin host, every workers.dev request redirects to PUBLIC_ORIGIN.",
  ),
  R2_DEV_ENDPOINT: optional(z.url().max(MAX_ORIGIN_CHARS)).describe(
    "Test only. The origin of a local S3-compatible stand-in for the R2 EU endpoint; refused unless PUBLIC_ORIGIN is a local address, so it is never set in a deployment.",
  ),
  UPLOAD_MODE: z
    .enum(["direct", "proxy"])
    .default("proxy")
    .describe(
      "direct: the browser PUTs parts to the R2 EU endpoint on presigned URLs. proxy: parts go through the Worker, the fallback and the local path (ADR 0017).",
    ),
  UPLOAD_PART_BYTES: int(5_242_880, 134_217_728)
    .default(16_777_216)
    .describe("Bytes per multipart part; R2 requires at least 5 MiB for every part but the last."),
  UPLOAD_URL_TTL_SECONDS: int(60, 900).default(300).describe("A presigned part URL works this long."),
  LIBRARY_QUOTA_BYTES: int(1, Number.MAX_SAFE_INTEGER)
    .default(5_368_709_120)
    .describe("Library bytes one user may hold, trash included; an admin override per user outranks it."),
  LIBRARY_MAX_FILE_BYTES: int(1, Number.MAX_SAFE_INTEGER)
    .default(524_288_000)
    .describe("Largest single library file in bytes."),
  LIBRARY_MAX_FILES: int(1, 100_000)
    .default(2000)
    .describe("Library rows one user may hold; bounds the in-memory sorts and the count."),
  LIBRARY_FOLDER_DEPTH: int(1, 32)
    .default(8)
    .describe("How deep library folders nest; a move or a new folder past it is refused."),
  LIBRARY_MAX_FOLDERS: int(1, 10_000)
    .default(500)
    .describe("Folders one user may hold, trashed ones included; bounds the tree the move sheet reads."),
  TRASH_DAYS: int(1, 365).default(30).describe("A trashed library file is purged after this many days."),
  LARGE_FILE_CHOICE_BYTES: int(1, Number.MAX_SAFE_INTEGER)
    .default(31_457_280)
    .describe("A presentation over this size gets the choice sheet: PowerPoint, slides here, or download."),
  CONVERT_MODE: z
    .enum(["off", "stub", "on"])
    .default("off")
    .describe(
      "off: no conversion starts. stub: the converter writes fixed outputs and starts no container (tests). on: real conversion. An operational switch, not an access gate.",
    ),
  R2_ACCOUNT_ID: optional(z.string().regex(/^[0-9a-f]{32}$/)).describe(
    "Secret. The Cloudflare account id that names the R2 EU endpoint; never in the repo.",
  ),
  R2_ACCESS_KEY_ID: optional(z.string().min(1)).describe("Secret. R2 S3 access key id for presigning."),
  R2_SECRET_ACCESS_KEY: optional(z.string().min(1)).describe("Secret. R2 S3 secret key for presigning."),
  FILE_TOKEN_KEY: optional(z.string().min(32)).describe(
    "Secret. 32 random bytes that MAC preview tokens and the file-origin checks; at least 32 characters.",
  ),
  FILE_TOKEN_KEY_PREVIOUS: optional(z.string().min(32)).describe(
    "Secret. Set only during a rotation: the key before FILE_TOKEN_KEY, accepted for verification and never used to sign. Remove it five minutes after the swap.",
  ),
};

/** Library, upload and conversion settings (ADRs 0013, 0016, 0017, 0019). */
export interface LibraryConfig {
  /** FILE_ORIGIN, or null while the file host is off. */
  fileOrigin: string | null;
  uploadMode: "direct" | "proxy";
  /** Set only on a local origin: where presigned part URLs point instead of the R2 EU endpoint. */
  r2DevEndpoint: string | null;
  partBytes: number;
  urlTtlSeconds: number;
  quotaBytes: number;
  maxFileBytes: number;
  maxFiles: number;
  folderDepth: number;
  maxFolders: number;
  trashDays: number;
  largeFileChoiceBytes: number;
  convertMode: "off" | "stub" | "on";
}
