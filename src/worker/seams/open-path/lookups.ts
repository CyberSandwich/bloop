// Pure bodies of the Screen object's thin RPCs, so they are tested without an object.
import { type FileItemRef, fileById } from "../../items.ts";
import type { Effect, Event, Machine } from "../../machine.ts";

/** The end an owner's account action asks for: only the session `sessionId` of `userId`'s pairing, and only while it lives. */
export const ownerEnd = (m: Machine | null, userId: string, sessionId: string, now: number): Event | null =>
  m?.pairing && m.pairing.userId === userId && m.pairing.sessionId === sessionId && m.state !== "ended"
    ? { e: "end", now, by: "account" }
    : null;

/**
 * An account end is committed before its effects run, so a revoke that threw is retried by calling again. The end
 * dropped the pairing's user, so any caller re-runs it; revoking and pushing again is idempotent. An owner session
 * stored nothing, so there is no purge to repeat.
 */
export const accountEndRedo = (m: Machine | null): Effect[] =>
  m?.state === "ended" && m.endReason === "account" ? [{ fx: "revokeLinks" }, { fx: "push", to: "both" }] : [];

export interface Pinned {
  userId: string | null;
  sessionPublicId: string | null;
}

/** Whom the pairing is pinned to (ADR 0015), for the routes' cookie check. Null with no pairing. */
export const pinnedUser = (m: Machine | null): Pinned | null =>
  m?.pairing ? { userId: m.pairing.userId, sessionPublicId: m.pairing.phoneSession ?? null } : null;

/**
 * The approve gate (ADR 0015): the cookie user must be the pinned one, signed out included. Only the mock source pins
 * no user (null matches null); the library and Graph sources refuse a signed-out claim, so none of their pairings hold null.
 */
export const cookieMismatch = (m: Machine | null, cookieUser: string | null): boolean =>
  !m?.pairing || m.pairing.userId !== cookieUser;

/** The ref of the file the screen shows now, when it comes from `source`; else null. */
function shownRef(m: Machine | null, source: FileItemRef["source"]): string | null {
  const shown = m?.session?.shown;
  const file = shown && m?.session ? fileById(m.session.items, shown.item) : null;
  return file?.source === source ? file.ref : null;
}

/** The library file id of the item the screen shows, for a report's file (OSA-06); a guest, link or mock item is null. */
export const shownLibraryFile = (m: Machine | null): string | null => shownRef(m, "library")?.split(":")[0] ?? null;

/** The same for a guest's file: its object key in the guest bucket (`guest_item.r2_key`), never sent to a client. */
export const shownGuestFile = (m: Machine | null): string | null => shownRef(m, "guest");
