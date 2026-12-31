// The per-screen record of minted links (architecture section 8.2, `links`). It holds hashes and counters,
// never a token or a URL, and survives `end` as revoked tombstones until the next session mints its first link: a
// holder of that session's token gets "gone" (410) while a guess, or an older session's token, gets "unknown" (404).
// One Screen object hosts many sessions, so the next mint drops every tombstone to keep the record bounded.

import type { OpenError } from "../../shared/protocol.ts";
import type { LinkConfig } from "../config.ts";
import { findLink, type LinkRecord, readsInRanges, refusal } from "../seams/open-path/links.ts";

/** The slice of Durable Object KV storage the ledger needs. */
export interface Kv {
  get<T>(key: string): T | undefined;
  put(key: string, value: unknown): void;
}

const KEY = "links";

/** A refusal carries the record it found (null for an unknown hash), so the caller can audit a view link once. */
export type Use = { ok: true; record: LinkRecord } | { ok: false; error: OpenError; record: LinkRecord | null };

type Barred = (record: LinkRecord) => OpenError | null;

export class LinkLedger {
  constructor(private readonly kv: Kv) {}

  private all(): LinkRecord[] {
    return this.kv.get<LinkRecord[]>(KEY) ?? [];
  }

  add(record: LinkRecord): void {
    // A revoked record is from an ended session: links are revoked only at end.
    this.kv.put(KEY, [...this.all().filter((r) => !r.revoked), record]);
  }

  /** Drops the phone's own links that are over (it asks anew each time) and counts those to item `itemId` that are not. */
  ofPhone(itemId: string, now: number, limits: LinkConfig): number {
    const [all, stands] = [this.all(), (r: LinkRecord) => !r.phone || refusal(r, now, limits) === null];
    const kept = all.filter(stands);
    if (kept.length < all.length) this.kv.put(KEY, kept);
    return kept.filter((r) => r.phone && r.itemId === itemId).length;
  }

  /** The link rules alone: counts nothing. `barred`: the session's own reason against a link that passes them. */
  check(
    tokenHash: string,
    now: number,
    limits: LinkConfig,
    binding: "link_binding_failed" | null,
    barred: Barred,
  ): Use {
    const found = findLink(this.all(), tokenHash);
    if (!found) return { ok: false, error: "link_unknown", record: null };
    // The binding is to the screen's address, which the phone's own download never comes from.
    const error = refusal(found, now, limits) ?? (found.phone ? null : binding) ?? barred(found);
    return error ? { ok: false, error, record: found } : { ok: true, record: found };
  }

  /**
   * Checks a link and, when it passes, counts the fetch in the same synchronous step: two requests cannot
   * both take the last allowed fetch. A link read in ranges has no such limit (`refusal`): it stores its first fetch
   * alone, so a film writes nothing for each range, and `fetches` says after that only that it is not the first.
   */
  use(tokenHash: string, now: number, limits: LinkConfig, binding: "link_binding_failed" | null, barred: Barred): Use {
    const checked = this.check(tokenHash, now, limits, binding, barred);
    if (!checked.ok) return checked;
    const { record } = checked;
    const counted = { fetches: record.fetches + 1, firstFetchAt: record.firstFetchAt ?? now };
    const stored = readsInRanges(record.purpose) && record.firstFetchAt !== null;
    return { ok: true, record: stored ? { ...record, ...counted } : this.update(record, counted) };
  }

  /** Writes `change` onto the stored record with `record`'s hash; call in the same synchronous step as the read. */
  update(record: LinkRecord, change: Partial<LinkRecord>): LinkRecord {
    const next: LinkRecord = { ...record, ...change };
    this.kv.put(
      KEY,
      this.all().map((r) => (r.tokenHash === record.tokenHash ? next : r)),
    );
    return next;
  }

  revokeAll(): void {
    this.kv.put(
      KEY,
      this.all().map((r) => ({ ...r, revoked: true })),
    );
  }
}
