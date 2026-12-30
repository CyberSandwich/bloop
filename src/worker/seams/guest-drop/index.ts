// GuestDrop seam (seam: guest drop). No R2 type crosses it: `r2.ts` adapts the bucket, so
// a Node or Screen-object chunk store, a fallback, replaces one file.

import { GIB, MIB, MINUTE_MS } from "../../../../public/js/shared/units.js";
import type { Mode } from "../../../shared/protocol.ts";
import type { Config } from "../../config.ts";
import { effectiveSwitch } from "../../spend/switches.ts";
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

/** The policy a new guest claim or upload meets: the stricter of the GUEST_DROP var and the `guest_drop` switch. */
export const policyInForce = (configured: GuestPolicy, guestDropSwitch: string): GuestPolicy =>
  effectiveSwitch("guest_drop", configured, guestDropSwitch) as GuestPolicy;

/** The guest policy never governs a demo screen (`demo_drop` does); a live room uses its own, else the configured one. */
export const effectivePolicy = (room: GuestPolicy | null, mode: Mode, configured: GuestPolicy): GuestPolicy =>
  mode === "demo" ? "open" : (room ?? configured);

/** Thrown by `read` when this month's R2 operation cap is reached (meter.ts); the bytes stay in the bucket. */
export class QuotaExhausted extends Error {}

export interface GuestDrop {
  /** Throws `QuotaExhausted` when the month's class B cap is reached. */
  read(r2Key: string, range?: ByteRange): Promise<{ body: ReadableStream<Uint8Array>; size: number } | null>;
  /** Idempotent. */
  delete(r2Key: string): Promise<void>;
  /**
   * Deletes the session's objects and `guest_item` rows: by the key when known, else by
   * session. `items` limits it to those ids. Returns whether an object existed.
   */
  purge(sessionId: string | null, r2Key: string | null, items?: readonly string[]): Promise<boolean>;
  /** The live `guest_item` ids of a session, or of those named that belong to it. */
  itemIds(sessionId: string, items?: readonly string[]): Promise<string[]>;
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
