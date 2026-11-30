// GuestDrop seam (seam: guest drop). No R2 type crosses it: `r2.ts` adapts the bucket, so
// a Node or Screen-object chunk store, a fallback, replaces one file.

import { GIB, MIB, MINUTE_MS } from "../../../../public/js/shared/units.js";
import type { DropError, FileType, Mode } from "../../../shared/protocol.ts";
import type { Config } from "../../config.ts";
import type { ByteRange } from "../open-path/range.ts";

export type GuestPolicy = "off" | "pass" | "open";

/** Clock skew and the hourly schedule's own lag. */
const SWEEP_SLACK_MS = 10 * MINUTE_MS;

/**
 * An object is deleted at its session's end; one older than the longest session (an upload, the offer, the cap) is a
 * leftover for the hourly sweep (architecture 4.3). A fixed age would delete the file of a session the phone made longer.
 */
export const sweepAgeMs = (config: Pick<Config, "longestSessionMs">): number =>
  config.longestSessionMs + SWEEP_SLACK_MS;

/** Demo screens always take drops (capped smaller); a live room uses its own policy, else the configured one. */
export const effectivePolicy = (room: GuestPolicy | null, mode: Mode, configured: GuestPolicy): GuestPolicy =>
  mode === "demo" ? "open" : (room ?? configured);

/** Thrown by `read` when this month's R2 operation cap is reached (meter.ts); the bytes stay in the bucket. */
export class QuotaExhausted extends Error {}

export type Reservation = { ok: true; r2Key: string } | { ok: false; error: DropError };

export interface Upload {
  /** The session id: ties the object to its session for deletion by session when no file ref exists yet. */
  sessionKey: string;
  /** From `reserve`. */
  r2Key: string;
  /** The display name, already sanitized; its extension is the declared type. */
  name: string;
  declaredType: FileType;
  /** Content-Length, required. */
  length: number;
  body: ReadableStream<Uint8Array>;
}

interface GuestFile {
  r2Key: string;
  name: string;
  type: FileType;
  bytes: number;
  sha256: string;
}

export type Accepted = { ok: true; file: GuestFile } | { ok: false; error: DropError };

export interface GuestDrop {
  /** Streams to storage, then validates by range reads. Deletes the object on any failure. */
  accept(u: Upload, maxBytes: number): Promise<Accepted>;
  /** Throws `QuotaExhausted` when the month's class B cap is reached. */
  read(r2Key: string, range?: ByteRange): Promise<{ body: ReadableStream<Uint8Array>; size: number } | null>;
  /** Idempotent. */
  delete(r2Key: string): Promise<void>;
  /**
   * Deletes the session's objects and ledger rows (`guest_file` and `guest_item`): by the key when known, else by
   * session. `items` limits it to those `guest_item` ids. Returns whether an object existed.
   */
  purge(sessionId: string | null, r2Key: string | null, items?: readonly string[]): Promise<boolean>;
  /** The live `guest_item` ids of a session, or of those named that belong to it. */
  itemIds(sessionId: string, items?: readonly string[]): Promise<string[]>;
  /** Picks the object key and reserves budget for one session's file before any byte is stored: `storage_full` when it would pass the budget or the month's R2 operation caps are reached. */
  reserve(sessionId: string, bytes: number, name: string, type: FileType): Promise<Reservation>;
  /** Hourly backstop: deletes objects older than the given age. Returns the count. */
  sweep(olderThanMs: number): Promise<number>;
}

/** Pure checks over byte ranges (validate.ts). */
export interface RangeReader {
  size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

/** A read that came back shorter than asked: the object is gone or cut. `validate` refuses it as `bad_structure`. */
export class ShortRead extends Error {}

/**
 * Exactly `length` bytes at `offset`, else `ShortRead`. A validator reads only through this or the read plan
 * (read-plan.ts), so no check runs on fewer bytes than it asked for.
 */
export async function readExact(r: RangeReader, offset: number, length: number): Promise<Uint8Array> {
  const bytes = await r.read(offset, length);
  if (bytes.length !== length) throw new ShortRead();
  return bytes;
}

export const ZIP_LIMITS = {
  maxEntries: 5000,
  maxCentralDirectoryBytes: 2 * MIB,
  maxTotalUncompressed: GIB,
  maxEntryRatio: 200,
  /** The ratio rule applies from this size: tiny, repetitive parts legitimately pass 200:1. */
  ratioFloorBytes: 64 * 1024,
  /** The one entry inflated, to read its content types; never more than this. */
  maxContentTypesBytes: 256 * 1024,
  refusedParts: [/^ppt\/vbaProject\.bin$/i, /^ppt\/activeX\//i, /\.bin$/i],
  refusedContentTypes: [/macroEnabled/i, /vbaProject/i],
} as const;
