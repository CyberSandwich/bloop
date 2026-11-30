// Choosing and approving items, the guest's Open, and the links a screen asks for after approval.
import { IN_SESSION } from "../../../public/js/shared/session.js";
import { MINUTE_MS } from "../../../public/js/shared/units.js";
import type { PhoneItemExtra } from "../../shared/protocol.ts";
import {
  effectivePurpose,
  fileAt,
  type ItemDraft,
  type ItemRef,
  isUpNext,
  launchIndex,
  MAX_ITEMS,
  orderItems,
  validDerived,
  validExtra,
  validLibraryRef,
  withIds,
} from "../items.ts";
import type { EventOf, Machine, Step } from "../machine.ts";
import { type Actor, fail, newSession, ok, SECOND, START_SECONDS, unconfirmed } from "./step.ts";

const sameRefs = (a: readonly ItemRef[], b: readonly ItemDraft[]): boolean =>
  a.length === b.length && a.every((item, i) => item.ref === b[i]?.ref);

/** The pairing's user is the claim's and never changes here: a pinned user is final (ADR 0015). */
function approveItems(
  m: Machine,
  now: number,
  items: readonly ItemDraft[],
  minutes: number,
  actor: Actor,
  extra: Readonly<Record<string, PhoneItemExtra>> = {},
): Step {
  const ordered = withIds(orderItems(items));
  const launch = launchIndex(ordered);
  const extraById: Record<string, PhoneItemExtra> = {};
  for (const i of ordered) {
    const found = i.kind === "file" && Object.hasOwn(extra, i.ref) ? extra[i.ref] : undefined;
    if (found) extraById[i.id] = found;
  }
  const next: Machine = {
    ...m,
    state: "approved",
    session: {
      ...newSession(
        ordered,
        ordered.map((_, i) => (i === launch ? 1 : 0)),
      ),
      extra: extraById,
      approvedAt: now,
      endsAt: now + minutes * MINUTE_MS,
      startedAt: null,
      startBy: now + START_SECONDS * SECOND,
      startCause: null,
    },
    uploadAt: null,
    offerAt: null,
  };
  return ok(next, [
    ...(launch < 0 ? [] : [{ fx: "mint" as const, purpose: "protocol" as const, item: launch }]),
    { fx: "audit", type: "approved", actor },
    { fx: "push", to: "both" },
  ]);
}

/** One to MAX_ITEMS items with distinct refs. */
const validItems = (items: readonly ItemDraft[]): boolean =>
  items.length >= 1 && items.length <= MAX_ITEMS && new Set(items.map((i) => i.ref)).size === items.length;

export function listed(m: Machine, ev: EventOf<"listed">): Step {
  if ((m.state !== "claimed" && m.state !== "choosing") || m.pairing?.kind !== "owner") return fail("wrong_state");
  if (unconfirmed(m)) return fail("match_required");
  return ok({ ...m, state: "choosing", pairing: { ...m.pairing, listed: ev.ids } }, [{ fx: "push", to: "both" }]);
}

export function approve(m: Machine, ev: EventOf<"approve">): Step {
  if (!validItems(ev.items)) return fail("bad_request");
  if (IN_SESSION.includes(m.state)) {
    return m.session && sameRefs(m.session.items, orderItems(ev.items)) ? ok(m) : fail("wrong_state");
  }
  if (m.state === "ended") return fail("session_ended");
  if ((m.state !== "claimed" && m.state !== "choosing") || m.pairing?.kind !== "owner") return fail("wrong_state");
  if (unconfirmed(m)) return fail("match_required");
  if (ev.extra && !Object.values(ev.extra).every(validExtra)) return fail("bad_request");
  // A live list is files the phone was just shown: the route checked each against the source's serving predicate, and
  // the machine, which holds no library, checks they are the ones it was told. This lifts the one-item rule for mock
  // too: harmless, since every item still has to be one the source just listed.
  if (m.mode === "live") {
    const { listed } = m.pairing;
    if (ev.items.some((i) => i.kind !== "file")) return fail("bad_request");
    if (!ev.items.every((i) => listed.includes(i.ref))) return fail("file_not_found");
    if (isUpNext(ev.items)) {
      // A library file is read as the pinned user: with none pinned, no one may read it.
      if (m.pairing.userId === null) return fail("auth_required");
      if (!ev.items.every((i) => validLibraryRef(i.ref))) return fail("bad_request");
    }
  }
  return approveItems(m, ev.now, ev.items, ev.minutes, "phone", ev.extra);
}

export function openClick(m: Machine, ev: EventOf<"open.click">): Step {
  if (m.state !== "offered" || !m.session) {
    if (IN_SESSION.includes(m.state)) return ok(m);
    return fail(m.state === "ended" ? "session_ended" : "wrong_state");
  }
  return approveItems(m, ev.now, m.session.items, ev.minutes, "screen");
}

export function fallback(m: Machine, ev: EventOf<"fallback">): Step {
  // From `approved` the screen asks again for the protocol link it never received (a reload), or for the bundle of an
  // item its viewer shows before any fetch.
  const { mode } = ev;
  const relaunch = mode === "protocol";
  if (!IN_SESSION.includes(m.state) || !m.session || (m.state === "approved" && !relaunch && mode !== "bundle")) {
    return fail("wrong_state");
  }
  // A screen can mint only for a file it was approved to show (PAIR-11): never a link, never out of range.
  const launch = launchIndex(m.session.items);
  const item = ev.item ?? launch;
  const file = fileAt(m.session.items, item);
  if (!file) return fail("file_not_found");
  // A bundle exists once conversion has finished (the item's flags): until its `derivedReady` push it is not asked for.
  if (mode === "bundle" && !file.derived) return fail("wrong_state");
  // Every item's first link is free; `maxMints` counts the links after it. A bundle is the viewer's own read, with no
  // budget here, so a reload never costs the item its download or PDF link (the control routes' rate limit bounds it).
  if (mode !== "bundle" && (m.session.minted[item] ?? 0) >= 1 + ev.maxMints) return fail("mint_limit");
  const minted = m.session.minted.map((n, i) => (i === item && mode !== "bundle" ? n + 1 : n));
  // openMode is how the launched item is served: another item's fallback leaves it, and it records what the
  // link serves for the type (a deck's view is its PDF), not what was asked. A bundle launches no app.
  const served =
    relaunch || mode === "bundle" || item !== launch ? m.session.openMode : effectivePurpose(file.type, mode);
  const session = { ...m.session, minted, openMode: served };
  return ok({ ...m, session }, [
    { fx: "mint", purpose: mode, item },
    ...(relaunch || mode === "bundle" ? [] : [{ fx: "metric" as const, name: "fallback" as const }]),
    { fx: "push", to: "both" },
  ]);
}

/**
 * Conversion finished for the file with `ref`: its derived flags join the item, its phone-only extras join
 * `session.extra`. A ref no item holds is a stale call and changes nothing.
 */
export function derivedReady(m: Machine, ev: EventOf<"derivedReady">): Step {
  if (!validDerived(ev.derived) || !validExtra(ev.extra)) return fail("bad_request");
  const { session } = m;
  // A guest's offered file converts before the Open tap, so its flags may land first.
  if ((!IN_SESSION.includes(m.state) && m.state !== "offered") || !session) return fail("wrong_state");
  const item = session.items.find((i) => i.kind === "file" && i.ref === ev.ref);
  if (!item) return ok(m);
  const items = session.items.map((i) => (i === item ? { ...i, derived: ev.derived } : i));
  const extra = { ...session.extra, [item.id]: ev.extra };
  return ok({ ...m, session: { ...session, items, extra } }, [{ fx: "push", to: "both" }]);
}
