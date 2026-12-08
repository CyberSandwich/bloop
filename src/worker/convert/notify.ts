// Progress to whoever is watching: the user's library page or the guest's screen. Best effort and never fatal: the D1
// row is the truth on reconnect. Each event is an upsert keyed by (fileId, version); an older version is ignored by the
// receiver and a terminal state is never overwritten (seam: convert).

import type { Db } from "../auth/db.ts";
import type { Target } from "../do/converter-schema.ts";
import { convertedOf } from "../library/present.ts";
import { readRun } from "./results.ts";

export type EndState = "done" | "failed" | "cancelled" | "skipped";

export interface Notifier {
  progress(
    t: Target,
    fileId: string,
    version: number,
    stage: string,
    done: number | null,
    total: number | null,
  ): Promise<void>;
  /** Page 1 is stored: the library can show the first slide while the rest packs. */
  pageReady(t: Target, fileId: string, version: number): Promise<void>;
  /** A guest's file whose conversion was held starts again. */
  guestQueued(screenRef: string, fileId: string): Promise<void>;
  terminal(t: Target, fileId: string, version: number, state: EndState, code: string | null): Promise<void>;
}

type Rpc = Record<string, (...args: unknown[]) => Promise<unknown>>;

let missingLogged = false;

/** Calls `method` on the receiver; a missing method or an unreachable object is logged once and swallowed. */
async function send(stub: unknown, method: string, args: unknown[], log: (line: string) => void): Promise<void> {
  try {
    await (stub as Rpc)[method]?.(...args);
  } catch (e) {
    if (missingLogged) return;
    missingLogged = true;
    log(JSON.stringify({ evt: "convert_notify_missing", method, error: e instanceof Error ? e.message : "unknown" }));
  }
}

/**
 * Tells a library's UserLibrary: `progress(id, version, stage, done, total)`, `pageReady(id)`, then `derivedReady(id,
 * version)` or `derivedFailed(id, version, code)`. A cancelled run says nothing (the trash or purge that cancelled it
 * already told the page). A guest's screen hears the end: `derivedReady(ref, derived, extra)` or `derivedHeld(ref, code)`,
 * the ref being the item's stored key, sent to the screen the job was started for; the Screen ignores a ref it does not
 * hold.
 * `library` resolves a user's stub and `guest.screen` a Screen's; the Workers wiring is do/converter.ts.
 */
export function notifierFor(
  library: (userId: string) => unknown,
  guest: GuestSide,
  log: (line: string) => void = console.error,
): Notifier {
  return {
    progress: (t, fileId, version, stage, done, total) =>
      t.kind === "library"
        ? send(library(t.userId), "progress", [fileId, version, stage, done ?? 0, total ?? 0], log)
        : Promise.resolve(),
    pageReady: (t, fileId) =>
      t.kind === "library" ? send(library(t.userId), "pageReady", [fileId], log) : Promise.resolve(),
    guestQueued: (screenRef, fileId) => guestQueued(guest, screenRef, fileId, log),
    terminal: (t, fileId, version, state, code) => {
      if (t.kind === "guest") {
        return state === "cancelled"
          ? Promise.resolve()
          : guestEnd(guest, t.screenRef, fileId, version, code ?? state, log);
      }
      if (state === "cancelled") return Promise.resolve();
      return state === "done"
        ? send(library(t.userId), "derivedReady", [fileId, version], log)
        : send(library(t.userId), "derivedFailed", [fileId, version, code ?? state], log);
    },
  };
}

export interface GuestSide {
  db: Db;
  screen: (screenRef: string) => unknown;
}

async function guestEnd(
  g: GuestSide,
  screenRef: string,
  fileId: string,
  version: number,
  /** `done`, or the failed or skipped run's code. */
  code: string,
  log: (line: string) => void,
): Promise<void> {
  // A finish whose row is not done tells nothing.
  await toGuestItem(g, fileId, log, async (ref) => {
    if (code !== "done") return send(g.screen(screenRef), "derivedHeld", [ref, code], log);
    const row = await readRun(g.db, fileId, version, "guest");
    const done = row ? convertedOf(row) : null;
    if (done) await send(g.screen(screenRef), "derivedReady", [ref, done.derived, done.extra], log);
  });
}

/** A guest's held file runs again: its screen drops the hold. */
const guestQueued = (g: GuestSide, screenRef: string, fileId: string, log: (line: string) => void): Promise<void> =>
  toGuestItem(g, fileId, log, (ref) => send(g.screen(screenRef), "derivedQueued", [ref], log));

/** Runs `tell` with the item's stored ref. The ref comes from D1, never from the job: a deleted item tells nobody. */
async function toGuestItem(
  g: GuestSide,
  fileId: string,
  log: (line: string) => void,
  tell: (ref: string) => Promise<void>,
): Promise<void> {
  try {
    const item = await g.db
      .prepare("SELECT r2_key FROM guest_item WHERE id = ? AND deleted_at IS NULL")
      .bind(fileId)
      .first<{ r2_key: string }>();
    if (item) await tell(item.r2_key);
  } catch (e) {
    log(JSON.stringify({ evt: "guest_end_failed", error: e instanceof Error ? e.message : "unknown" }));
  }
}
