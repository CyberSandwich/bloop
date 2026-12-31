// Add a File on the pairing (flow: Add a File and live present): a staged row exists from the upload's create until its
// file is deleted, ready once the bytes are whole and checked. Rows live in `pairing.staged`, which only the phone's
// view carries (DROP-17). Rows are added, readied and removed here; what turns them into items is the approval
// (machine/lists.ts) and, in a session that runs, the add (machine/add.ts). A row stays when its file is an item.
import { IN_SESSION, LIVE_CLAIM } from "../../../public/js/shared/session.js";
import { MAX_ITEMS } from "../items.ts";
import type { Effect, EventOf, Machine, MachineError, StagedRow, Step } from "../machine.ts";
import { fail, ok, unconfirmed } from "./step.ts";

/** A phone that adds files of its own to a session that runs: a guest's, or any on a demo screen. A member's adds from the library. */
export const sendsMore = (m: Machine): boolean =>
  IN_SESSION.includes(m.state) && !unconfirmed(m) && (m.pairing?.kind === "guest" || m.mode === "demo");

/**
 * The rows no session holds: all before the approval, then those sent since. One taken out is held for its Undo while it is
 * among the last `MAX_ITEMS` that went (machine/remove.ts); past them its row waits here again, and may be added anew.
 */
export function waiting(m: Machine): StagedRow[] {
  const { pairing, session } = m;
  if (!pairing || !(LIVE_CLAIM.includes(m.state) || sendsMore(m))) return [];
  const held = new Set(
    [...(session?.items ?? []), ...(session?.taken?.out ?? []).map((k) => k.item)].map((i) => i.ref),
  );
  return pairing.staged.filter((r) => !held.has(r.ref));
}

/** Why no file may join or leave at `now`, or null when one may. */
export function stageShut(m: Machine, now: number): MachineError | null {
  if (m.state === "ended") return "session_ended";
  if (LIVE_CLAIM.includes(m.state)) return null;
  if (!sendsMore(m) || !m.session) return "wrong_state";
  // The alarm that ends the session may come late.
  return m.session.endsAt !== null && now >= m.session.endsAt ? "session_ended" : null;
}

/** The big screen counts the files that wait before the approval; of those sent after it, it hears nothing. */
const told = (m: Machine): Effect => ({ fx: "push", to: m.session ? "phone" : "both" });

export function stageAdd(m: Machine, ev: EventOf<"stage.add">): Step {
  const { pairing, session } = m;
  if (!pairing) return fail(m.state === "ended" ? "session_ended" : "wrong_state");
  const shut = stageShut(m, ev.now);
  if (shut) return fail(shut);
  if (unconfirmed(m)) return fail("match_required");
  if (pairing.staged.some((r) => r.id === ev.row.id)) return ok(m);
  const all = (session?.items.length ?? 0) + waiting(m).length;
  if (Math.max(all, pairing.staged.length) >= MAX_ITEMS) return fail("session_full");
  return ok({ ...m, pairing: { ...pairing, staged: [...pairing.staged, ev.row] } }, [told(m)]);
}

/** The upload is whole and checked: the row takes the server's type and size and may be approved. */
export function stageReady(m: Machine, ev: EventOf<"stage.ready">): Step {
  const { pairing } = m;
  if (!pairing) return fail(m.state === "ended" ? "session_ended" : "wrong_state");
  const shut = stageShut(m, ev.now);
  if (shut) return fail(shut);
  const row = pairing.staged.find((r) => r.id === ev.id);
  if (!row) return fail("file_not_found");
  if (row.ready) return ok(m);
  const staged = pairing.staged.map((r) => (r === row ? { ...r, type: ev.type, size: ev.size, ready: true } : r));
  return ok({ ...m, pairing: { ...pairing, staged } }, [told(m)]);
}

/** A row the phone cancels: gone from the pairing and deleted from storage. An id the pairing does not hold changes nothing. */
export function stageRemove(m: Machine, ev: EventOf<"stage.remove">): Step {
  const { pairing } = m;
  if (!pairing) return fail("wrong_state");
  if (!pairing.staged.some((r) => r.id === ev.id)) return ok(m);
  const shut = stageShut(m, ev.now);
  if (shut) return fail(shut);
  // The row of an item of the session, or of one that is out, which a cancel never removes.
  if (!waiting(m).some((r) => r.id === ev.id)) return fail("wrong_state");
  return ok({ ...m, pairing: { ...pairing, staged: pairing.staged.filter((r) => r.id !== ev.id) } }, [
    { fx: "purge", file: null, items: [ev.id] },
    told(m),
  ]);
}
