// What the sub-reducers share: the step constructors, the clock units, a new session and how a session ends.
import { IN_SESSION } from "../../../public/js/shared/session.js";
import type { EndReason } from "../../shared/protocol.ts";
import type { FileItemRef, ItemRef } from "../items.ts";
import type { Effect, Machine, MachineConfig, MachineError, Step } from "../machine.ts";

export type Actor = "screen" | "phone" | "system";
export type Session = NonNullable<Machine["session"]>;

export const SECOND = 1000;
/** An approved session that shows or fetches nothing in this long is a failed start (REL-16). */
export const START_SECONDS = 15;

/** A pairing whose phone has not picked the match yet: every owner or guest action waits for it (PAIR-14). */
export const unconfirmed = (m: Machine): boolean => m.pairing?.confirmed === false;

/**
 * The session's first sign of life: `startedAt` set once, and the one ok data point while the start was awaited. A
 * start after a recorded failure sets `startedAt` and writes nothing, so a session writes at most one point.
 */
export function withStart(session: Session, now: number): { session: Session; effects: Effect[] } {
  if (session.startedAt != null || session.approvedAt == null) return { session, effects: [] };
  const awaited = session.startBy != null;
  return {
    session: { ...session, startedAt: now, startBy: null },
    effects: awaited ? [{ fx: "start", ok: true, cause: null }] : [],
  };
}

export const inSession = (m: Machine): boolean => IN_SESSION.includes(m.state) && m.session !== null;

/** Whether `item` is a file this pairing's own confirmed phone sent, by its rows, which an approval keeps. */
const sentHere = (m: Machine, item: ItemRef | undefined): boolean =>
  !unconfirmed(m) &&
  item?.kind === "file" &&
  item.source === "guest" &&
  !!m.pairing?.staged.some((r) => r.ref === item.ref);

/** A guest's phone has the original and the pages of the files it sent to a live screen, and of nothing else (DROP-09). */
export const sentByGuest = (m: Machine, item: ItemRef | undefined): boolean =>
  m.mode === "live" && m.pairing?.kind === "guest" && sentHere(m, item);

/** Whose pages the phone may see as its own: in a demo too, where any phone adds files and none has an original back. */
export const seesPages = (m: Machine, item: ItemRef): boolean =>
  sentByGuest(m, item) || (m.mode === "demo" && sentHere(m, item));

export const ok = (next: Machine, effects: Effect[] = []): Step => ({ ok: true, next, effects });
export const fail = (error: MachineError): Step => ({ ok: false, error });
export const closeAtFor = (sockets: number, now: number, cfg: MachineConfig): number | null =>
  sockets === 0 ? now + cfg.closeAfterSeconds * SECOND : null;

/** A session nothing has happened in yet: not approved, nothing opened or shown. */
export const newSession = (items: ItemRef[], minted: number[]): Session => ({
  items,
  approvedAt: null,
  endsAt: null,
  openMode: null,
  firstOpenAt: null,
  minted,
  shown: null,
  seq: { phone: 0, screen: 0 },
});

/** The code a phone can use: one the Directory has not taken yet leaves the one before it in place. */
export const heldCode = ({ current, previous }: Machine["codes"]) => (current?.pending ? previous : current);

export function codeRemovals(codes: Machine["codes"]): Effect[] {
  return [codes.current, codes.previous].flatMap((c) =>
    c ? [{ fx: "directory.remove" as const, code: c.value }] : [],
  );
}

/**
 * Residue.server for a guest object: by key once the session holds the file, by session id while a file is staged (an
 * upload still going has no row in `staged` and is closed by the same purge). A session that never held a guest file
 * purges nothing.
 */
export function purgeEffects(m: Machine): Effect[] {
  if (m.pairing?.staged?.length) return [{ fx: "purge", file: null }];
  const guest = m.session?.items.find((i): i is FileItemRef => i.kind === "file" && i.source === "guest");
  if (!guest) return [];
  const { kind: _, id: __, ...file } = guest;
  return [{ fx: "purge", file }];
}

/** Terminal: both codes retired and storage deleted (`deleteAll` also releases a demo slot). No session, so no audit. */
export const close = (m: Machine): Step =>
  ok({ ...m, state: "closed", codes: { current: null, previous: null }, closeAt: null }, [
    ...codeRemovals(m.codes),
    { fx: "deleteAll" },
  ]);

/** Both sides hear of an end before any effect that waits for another service: the screen clears whatever D1 or R2 do. */
export const TOLD: Effect = { fx: "push", to: "both" };

export function endSession(m: Machine, now: number, cfg: MachineConfig, reason: EndReason, actor: Actor): Step {
  if (!m.pairing) return fail("wrong_state");
  const next: Machine = {
    ...m,
    state: "ended",
    codes: { current: null, previous: null },
    pairing: { ...m.pairing, listed: [], staged: [], userId: null, phoneSession: null, passHash: null },
    session: null,
    endedAt: now,
    endReason: reason,
    closeAt: closeAtFor(m.sockets, now, cfg),
  };
  const effects: Effect[] = m.session?.approvedAt != null ? [{ fx: "revokeLinks" }] : [];
  effects.push(TOLD, ...codeRemovals(m.codes), ...purgeEffects(m), { fx: "audit", type: "ended", actor });
  if (m.session?.approvedAt != null) {
    effects.push({ fx: "metric", name: "session_minutes", ms: now - m.session.approvedAt });
  }
  // Still awaited at the end: a failed start as well, so every approved session writes exactly one point.
  if (m.session?.startBy != null) {
    const cause = m.session.startCause ?? (now < m.session.startBy ? "ended_early" : "timeout");
    effects.push({ fx: "start", ok: false, cause });
  }
  return ok(next, effects);
}
