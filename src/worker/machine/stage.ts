// Add a File on the pairing (flow: Add a File and live present): a staged row exists from the upload's create until its
// file is deleted, ready once the bytes are whole and checked. Rows live in `pairing.staged`, which only the phone's
// view carries (DROP-17). Rows are added, readied and removed here; the approval that turns them into items is
// machine/lists.ts.
import { LIVE_CLAIM } from "../../../public/js/shared/session.js";
import { MAX_ITEMS } from "../items.ts";
import type { EventOf, Machine, Step } from "../machine.ts";
import { fail, ok, unconfirmed } from "./step.ts";

/** The pairing's pre-approval states: a file may join or leave only while nothing has been approved. */
const staging = (m: Machine): boolean => LIVE_CLAIM.includes(m.state);

export function stageAdd(m: Machine, ev: EventOf<"stage.add">): Step {
  const { pairing } = m;
  if (!pairing || !staging(m)) return fail(m.state === "ended" ? "session_ended" : "wrong_state");
  if (unconfirmed(m)) return fail("match_required");
  if (pairing.staged.some((r) => r.id === ev.row.id)) return ok(m);
  if (pairing.staged.length >= MAX_ITEMS) return fail("session_full");
  return ok({ ...m, pairing: { ...pairing, staged: [...pairing.staged, ev.row] } }, [{ fx: "push", to: "both" }]);
}

/** The upload is whole and checked: the row takes the server's type and size and may be approved. */
export function stageReady(m: Machine, ev: EventOf<"stage.ready">): Step {
  const { pairing } = m;
  if (!pairing || !staging(m)) return fail(m.state === "ended" ? "session_ended" : "wrong_state");
  const row = pairing.staged.find((r) => r.id === ev.id);
  if (!row) return fail("file_not_found");
  if (row.ready) return ok(m);
  const staged = pairing.staged.map((r) => (r === row ? { ...r, type: ev.type, size: ev.size, ready: true } : r));
  return ok({ ...m, pairing: { ...pairing, staged } }, [{ fx: "push", to: "both" }]);
}

/** A row the phone cancels: gone from the pairing and deleted from storage. An id the pairing does not hold changes nothing. */
export function stageRemove(m: Machine, ev: EventOf<"stage.remove">): Step {
  const { pairing } = m;
  if (!pairing) return fail("wrong_state");
  if (!pairing.staged.some((r) => r.id === ev.id)) return ok(m);
  // From approval on a row is an item of the session, which a cancel never removes.
  if (!staging(m)) return fail("wrong_state");
  return ok({ ...m, pairing: { ...pairing, staged: pairing.staged.filter((r) => r.id !== ev.id) } }, [
    { fx: "purge", file: null, items: [ev.id] },
    { fx: "push", to: "both" },
  ]);
}
