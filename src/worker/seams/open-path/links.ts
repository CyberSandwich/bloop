// The /f/ link: its shape, its life rules and the request classification. Pure apart from the random
// draw and the hash, so unit tests cover every rule without a Worker (threat model OPEN-01).
import { linkFileName, MAX_BASE } from "../../../../public/js/shared/names.js";
import { secToMs } from "../../../../public/js/shared/units.js";
import type { LinkPurpose, OpenError, OpenMode } from "../../../shared/protocol.ts";
import type { LinkConfig } from "../../config.ts";
import { base64url, randomBytes, safeEqual, sha256Hex } from "../../ids.ts";
import { effectivePurpose } from "../../items.ts";
import type { FileRef } from "../../machine.ts";

/** screenRef (22) plus this many base64url characters of secret: 192 bits. */
const SECRET_CHARS = 32;
const TOKEN = /^([A-Za-z0-9_-]{22})([A-Za-z0-9_-]{32})$/;
/** A link is at most this long; the Office URI adds 20 and stays far under its 256 cap. */
const MAX_LINK_CHARS = 200;
const PROTOCOL_PREFIX = "ms-powerpoint:ofv|u|";

export interface MintedLink {
  /** screenRef plus secret. Only its SHA-256 is stored. */
  token: string;
  tokenHash: string;
  purpose: LinkPurpose;
  url: string;
}

/** What a Screen object keeps per link. No token, no URL. */
export interface LinkRecord {
  tokenHash: string;
  purpose: LinkPurpose;
  /** Id of the session item this link serves: an id, never a list index (design rule 5). */
  itemId: string;
  /** Always -1: a build from before `itemId` reads it as no item, and its schema step 2 leaves the record alone. */
  item: number;
  mintedAt: number;
  firstFetchAt: number | null;
  fetches: number;
  revoked: boolean;
  /** A view link's audit trail (VID-02): the IP hashes not matching the screen's that already wrote a row, at most MAX_AUDITED_IPS. */
  ips: string[];
  /** A view link's refusal already wrote its one row. */
  refused: boolean;
  /** The session that minted it: a refusal is audited against that session, even after the screen paired again. Optional, so a record stored without it still loads. */
  sessionId?: string;
  /** Minted for the phone that drives, to save the original itself (PAIR-17); absent: the screen's. */
  phone?: true;
}

/** A link as it is minted: never fetched. */
export const newRecord = (
  { tokenHash, purpose }: Pick<MintedLink, "tokenHash" | "purpose">,
  itemId: string,
  mintedAt: number,
  sessionId: string,
): LinkRecord => ({
  tokenHash,
  purpose,
  itemId,
  item: -1,
  mintedAt,
  firstFetchAt: null,
  fetches: 0,
  revoked: false,
  ips: [],
  refused: false,
  sessionId,
});

/** The page fetches its link at once; one that is not used is gone within the minute. */
const PHONE_FIRST_FETCH_SECONDS = 60;

/**
 * The session a refusal of `record` is audited against: its own; for a record stored without one, the current
 * session while the record is unrevoked (links are revoked only at a session's end, so an unrevoked one is the
 * current session's); else none.
 */
export const refusalSession = (record: LinkRecord, current: string): string | null =>
  record.sessionId ?? (record.revoked ? null : current);

/** Distinct foreign IP hashes audited per view link: enough to show a leak, and the record stays small. */
export const MAX_AUDITED_IPS = 16;

/** The purposes a player or viewer reads in many requests (ranges, seeks, one per page pack): never counted or windowed after the first fetch. */
export const readsInRanges = (purpose: LinkPurpose): boolean => purpose === "view" || purpose === "bundle";

/** screenRef plus a fresh secret. */
export const newToken = (screenRef: string): string => `${screenRef}${base64url(randomBytes((SECRET_CHARS * 3) / 4))}`;

/** The longest name segment that keeps the whole link inside MAX_LINK_CHARS for this origin. */
function nameBudget(origin: string, extLength: number): number {
  const fixed = `${origin}/f//`.length + SECRET_CHARS + 22 + 1 + extLength;
  return Math.max(1, Math.min(MAX_BASE, MAX_LINK_CHARS - fixed));
}

/** Mints a link for `file` (see `effectivePurpose`). A deck's PDF link serves the rendition, so its name ends in .pdf too. */
export async function mintLink(
  screenRef: string,
  file: FileRef,
  purpose: OpenMode,
  origin: string,
): Promise<MintedLink> {
  const effective = effectivePurpose(file.type, purpose);
  const ext = effective === "pdf" ? "pdf" : file.type;
  const token = newToken(screenRef);
  const url = `${origin}/f/${token}/${linkFileName(file.name, ext, nameBudget(origin, ext.length))}`;
  if (url.length > MAX_LINK_CHARS) throw new Error("link too long for this origin");
  return { token, tokenHash: await sha256Hex(token), purpose: effective, url };
}

/** `ms-powerpoint:ofv|u|<url>`: opens read-only. The URI as a whole stays under Office's 256 characters. */
export const protocolUri = (url: string): string => `${PROTOCOL_PREFIX}${url}`;

/** The route's view of a token: the Screen object it addresses, or null for anything not shaped like one. */
export function parseToken(token: string): { screenRef: string } | null {
  const m = TOKEN.exec(token);
  return m ? { screenRef: m[1] as string } : null;
}

/** The record a hash names, compared without an early exit. */
export function findLink(records: readonly LinkRecord[], tokenHash: string): LinkRecord | null {
  return records.find((r) => safeEqual(r.tokenHash, tokenHash)) ?? null;
}

/** Why a link cannot be used at `now`, or null. The caller has already checked the session is live. */
export function refusal(rec: LinkRecord, now: number, limits: LinkConfig): OpenError | null {
  if (rec.revoked) return "link_revoked";
  const first = rec.phone ? Math.min(PHONE_FIRST_FETCH_SECONDS, limits.firstFetchSeconds) : limits.firstFetchSeconds;
  if (rec.firstFetchAt === null) return now >= rec.mintedAt + secToMs(first) ? "link_expired" : null;
  // A view link feeds an <img> or a <video>, and a bundle link a viewer, which read in ranges and seek back at any
  // point of the talk: once fetched it has no count and no window, and dies with the session (revoked at end); its own
  // rate limit bounds it.
  if (readsInRanges(rec.purpose)) return null;
  if (rec.fetches >= limits.maxFetches) return "link_exhausted";
  return now >= rec.firstFetchAt + secToMs(limits.fetchWindowSeconds) ? "link_expired" : null;
}

export type ClientClass = "office" | "browser" | "other";

/** A coarse class of the requesting client for the audit log. The raw User-Agent is never stored. */
export function clientClass(userAgent: string | null): ClientClass {
  const ua = userAgent ?? "";
  if (/ms-?office|microsoft office|powerpoint|office\//i.test(ua)) return "office";
  return /^Mozilla\/5\.0/.test(ua) ? "browser" : "other";
}
