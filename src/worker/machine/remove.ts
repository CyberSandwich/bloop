// Items taken out of a session that runs, and put back, several at once or none of them. What is out is kept with its
// place, id and count of links, and a module's game with it (do/modules.ts), until the session ends: nothing serves,
// shows or lists it meanwhile.
import { IN_SESSION } from "../../../public/js/shared/session.js";
import { staged } from "../../../public/js/shared/stage.js";
import type { Shown } from "../../shared/protocol.ts";
import { type ItemRef, MAX_ITEMS } from "../items.ts";
import type { Effect, EventOf, Machine, Step } from "../machine.ts";
import { selfApproves } from "./lists.ts";
import { fail, ok, type Session } from "./step.ts";

type Ids = ReadonlySet<string>;

/** What stands on the stage once `gone` are: the next after `items[at]` that can, else one before it, shown to nobody yet. */
function nextShown(items: readonly ItemRef[], at: number, gone: Ids): Shown | null {
  const next = [...items.slice(at + 1), ...items.slice(0, at).reverse()].find(
    (i) => !gone.has(i.id) && (i.kind === "file" || i.kind === "module"),
  );
  return next ? { item: next.id, page: 1, present: false } : null;
}

/** Every item with its count of links, as they stand. */
const counted = ({ items, minted }: Session) => items.map((item, i) => ({ item, minted: minted[i] ?? 0 }));

/**
 * A session's audited moves, out, back and added (machine/add.ts) together: past them the phone goes on moving items and
 * no row is written. The end's row names every item then in the session or out of it all the same.
 */
const AUDITED_MOVES = 50;

/** The count after one more move, and that move's audit while it is within the bound. */
export function audited(
  taken: Session["taken"],
  type: "item.removed" | "item.added",
): { moves: number; audit: Effect[] } {
  const moves = taken?.moves ?? 0;
  return moves < AUDITED_MOVES
    ? { moves: moves + 1, audit: [{ fx: "audit", type, actor: "phone" }] }
    : { moves, audit: [] };
}

function takeOut(m: Machine, session: Session, gone: Ids): Step {
  const { items } = session;
  const all = counted(session);
  const left = all.filter((k) => !gone.has(k.item.id));
  if (left.length === 0) return fail("wrong_state");
  const { order, given, out } = session.taken ?? { order: items.map((i) => i.id), given: items.length, out: [] };
  // No more is kept than a session holds: what went first is gone for good.
  const kept = [...out, ...all.filter((k) => gone.has(k.item.id))].slice(-MAX_ITEMS);
  const here = new Set([...items, ...kept.map((k) => k.item)].map((i) => i.id));
  const stage = staged(items, session.shown);
  // A report on a view from before this would bring the item back (REL-13); a code belongs to the module it was shown for.
  const onStage = !!stage && gone.has(stage.id);
  const shown = onStage ? nextShown(items, items.indexOf(stage), gone) : null;
  const turn = shown ? { phoneV: m.v + 1 } : {};
  const moved = onStage ? { shown, ...turn, ...(session.join ? { join: null } : {}) } : {};
  const { moves, audit } = audited(session.taken, "item.removed");
  const next = {
    ...session,
    ...moved,
    // How the file that led was opened; the next to lead is not.
    ...(left[0] !== all[0] ? { openMode: null } : {}),
    items: left.map((k) => k.item),
    minted: left.map((k) => k.minted),
    ...(session.linkOpen && gone.has(session.linkOpen.item) ? { linkOpen: null } : {}),
    taken: { order: order.filter((id) => here.has(id)), given, moves, out: kept },
  };
  return ok({ ...m, session: next }, [{ fx: "push", to: "both" }, ...audit]);
}

function putBack(m: Machine, session: Session, back: Ids): Step {
  const { taken, items } = session;
  const held = taken?.out.filter((k) => back.has(k.item.id)) ?? [];
  if (!taken || held.length < back.size) return fail("file_not_found");
  // Added anew meanwhile.
  if (held.some((k) => k.item.ref !== undefined && items.some((i) => i.ref === k.item.ref))) return fail("wrong_state");
  if (items.length + held.length > MAX_ITEMS) return fail("session_full");
  const place = (i: string) => taken.order.indexOf(i);
  const all = [...counted(session), ...held].sort((a, b) => place(a.item.id) - place(b.item.id));
  const { moves, audit } = audited(taken, "item.added");
  const next = {
    ...session,
    items: all.map((k) => k.item),
    minted: all.map((k) => k.minted),
    ...(all[0]?.item !== items[0] ? { openMode: null } : {}),
    taken: { ...taken, moves, out: taken.out.filter((k) => !held.includes(k)) },
  };
  return ok({ ...m, session: next }, [{ fx: "push", to: "both" }, ...audit]);
}

/** Absolute: an item that is out already, or back, changes nothing. */
export function remove(m: Machine, { now, items: ids, undo }: EventOf<"remove">): Step {
  const { session } = m;
  if (m.state === "ended") return fail("session_ended");
  if (!IN_SESSION.includes(m.state) || !session || m.mode !== "live" || !selfApproves(m)) return fail("wrong_state");
  // The alarm that ends the session may come late.
  if (session.endsAt !== null && now >= session.endsAt) return fail("session_ended");
  if (ids.length === 0) return fail("bad_request");
  const here = new Set(session.items.map((i) => i.id));
  const out = new Set(session.taken?.out.map((k) => k.item.id));
  if (!ids.every((id) => here.has(id) || out.has(id))) return fail("file_not_found");
  const moved = new Set(ids.filter((id) => (undo ? out : here).has(id)));
  if (moved.size === 0) return ok(m);
  return undo ? putBack(m, session, moved) : takeOut(m, session, moved);
}
