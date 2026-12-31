// Pure bodies of the Screen object's thin RPCs, so they are tested without an object.
import { staged } from "../../../../public/js/shared/stage.js";
import { fileById, libraryIdOf } from "../../items.ts";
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

/** What a Screen's Report link says was on it: an item's id, which every session counts from 1, and so its session's approval. */
export interface Pressed {
  approvedAt: number;
  item: string;
}

/** What a report from a Screen takes of the item it is about (OSA-06): kept on the server, never sent to a client. */
interface ShownItem {
  /** Its id in the library, a module's too. */
  fileId: string | null;
  /** A guest's file: its object key in the guest bucket (`guest_item.r2_key`). */
  guestKey: string | null;
  /** What no file tells, for who reads the report. */
  line: string | null;
  /** The item itself, by its id in the session. */
  item: string | null;
}

/**
 * The item Report was `pressed` on. Without one this session has, the item on the stage, in words alone: it may be another
 * by now, and what is named as a file is copied and judged. No title goes in, and of what was typed into a module only
 * `question`, as it stands now: the names on a wheel or a scoreboard are mostly of people in the room, and the person
 * reporting says which one it is about.
 */
export function shownItem(
  m: Machine | null,
  pressed: Pressed | null,
  question: (id: string) => string | null,
): ShownItem {
  const none: ShownItem = { fileId: null, guestKey: null, line: null, item: null };
  if (!m?.session) return none;
  const { items, shown, approvedAt } = m.session;
  const named = pressed?.approvedAt === approvedAt ? items.find(({ id }) => id === pressed?.item) : undefined;
  const item = named ?? staged(items, shown);
  if (!item) return none;
  const file = fileById(items, item.id);
  // A link is named by its line alone.
  const fileId = item.kind === "link" ? null : libraryIdOf(item);
  const guestKey = file?.source === "guest" ? file.ref : null;
  const asked = item.kind === "module" ? question(item.id) : null;
  const kind = item.kind === "module" ? `${item.module}.` : item.kind === "link" ? `a link to ${item.url}` : null;
  if (named) {
    const line = kind && `On the Screen: ${kind}${asked ? ` When this was sent: ${asked}` : ""}`;
    return { fileId, guestKey, line, item: item.id };
  }
  const what = kind ?? (fileId ? `file ${fileId}.` : guestKey ? "a guest's file." : null);
  return {
    ...none,
    item: item.id,
    line: what && `On the Screen when this was sent: ${what}${asked ? ` ${asked}` : ""}`,
  };
}
