// Choosing and approving items, the guest's Open, and the links a screen asks for after approval.
import { IN_SESSION } from "../../../public/js/shared/session.js";
import { MINUTE_MS } from "../../../public/js/shared/units.js";
import type { PhoneItemExtra } from "../../shared/protocol.ts";
import {
  effectivePurpose,
  fileAt,
  type ItemDraft,
  type ItemRef,
  launchIndex,
  MAX_ITEMS,
  orderItems,
  showOf,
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
  // A live library deck is shown in the screen's page (`liveViewable`, public/js/core/states.js), never launched in an
  // app: no protocol link is minted for it, and its first bundle read or report starts the session. The item's first
  // link stays free for the fallback.
  const launched = fileAt(ordered, launch);
  const viewed = m.mode === "live" && launched?.source === "library" && showOf(launched) === "deck";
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
        ordered.map((_, i) => (i === launch && !viewed ? 1 : 0)),
      ),
      extra: extraById,
      approvedAt: now,
      endsAt: now + minutes * MINUTE_MS,
      startedAt: null,
      // Links alone start nothing live: no fetch and no report comes, so none is waited for (REL-16).
      startBy: m.mode === "live" && launch < 0 ? null : now + START_SECONDS * SECOND,
      startCause: null,
    },
    uploadAt: null,
    offerAt: null,
  };
  // The push goes before the mint: the screen acts on the mint's `open` frame by the view it holds (`shownHere`), so
  // the approved view must have reached it first.
  return ok(next, [
    { fx: "push", to: "both" },
    ...(launch < 0 || viewed ? [] : [{ fx: "mint" as const, purpose: "protocol" as const, item: launch }]),
    { fx: "audit", type: "approved", actor },
  ]);
}

type Pairing = NonNullable<Machine["pairing"]>;

/**
 * Only the owner pairing whose match is confirmed approves its own staged files (DROP-06), and on a live screen only a
 * member (a signed-out owner cannot exist there). A guest's wait for the screen's tap. A demo screen has no account to ask.
 */
export const selfApproves = (m: Machine): boolean =>
  m.pairing?.kind === "owner" && !unconfirmed(m) && (m.pairing.userId !== null || m.mode === "demo");

/** The listed items and the staged ids together: one to MAX_ITEMS, the listed refs and the staged ids each distinct. */
const validItems = (items: readonly ItemDraft[], staged: readonly string[]): boolean =>
  items.length + staged.length >= 1 &&
  items.length + staged.length <= MAX_ITEMS &&
  new Set(items.map((i) => i.ref)).size === items.length &&
  new Set(staged).size === staged.length;

/**
 * The guest items the staged rows `ids` become, from the server's own findings. An id that names no row is
 * `file_not_found`; a row still uploading is `wrong_state`, so no set is approved half made (D10).
 */
function stagedDrafts(
  p: Pairing,
  ids: readonly string[],
): { ok: true; drafts: ItemDraft[] } | { ok: false; error: "file_not_found" | "wrong_state" } {
  const drafts: ItemDraft[] = [];
  for (const id of ids) {
    const row = p.staged.find((r) => r.id === id);
    if (!row) return { ok: false, error: "file_not_found" };
    if (!row.ready) return { ok: false, error: "wrong_state" };
    drafts.push({ kind: "file", source: "guest", ref: row.ref, name: row.name, type: row.type, size: row.size });
  }
  return { ok: true, drafts };
}

/**
 * approveItems with the pairing's staged rows: the named ones join the session as items and stay in `staged` (a retried
 * approve finds them there), every other row is deleted at once (D11). `listed` is emptied: nothing after approval
 * reads it (a retried approve compares the session's items), and it holds up to a whole library's refs, which every
 * later event would otherwise write back with the machine.
 */
function approveStaged(
  m: Machine,
  p: Pairing,
  a: { now: number; listed: readonly ItemDraft[]; ids: readonly string[]; minutes: number; actor: Actor },
  drafts: readonly ItemDraft[],
  extra?: Readonly<Record<string, PhoneItemExtra>>,
): Step {
  const step = approveItems(m, a.now, [...a.listed, ...drafts], a.minutes, a.actor, extra);
  if (!step.ok) return step;
  const dropped = p.staged.filter((r) => !a.ids.includes(r.id)).map((r) => r.id);
  const next = { ...step.next, pairing: { ...p, listed: [], staged: p.staged.filter((r) => a.ids.includes(r.id)) } };
  return ok(next, dropped.length === 0 ? step.effects : [...step.effects, { fx: "purge", file: null, items: dropped }]);
}

export function listed(m: Machine, ev: EventOf<"listed">): Step {
  if ((m.state !== "claimed" && m.state !== "choosing") || m.pairing?.kind !== "owner") return fail("wrong_state");
  if (unconfirmed(m)) return fail("match_required");
  return ok({ ...m, state: "choosing", pairing: { ...m.pairing, listed: ev.ids } }, [{ fx: "push", to: "both" }]);
}

export function approve(m: Machine, ev: EventOf<"approve">): Step {
  const ids = ev.staged ?? [];
  if (!validItems(ev.items, ids)) return fail("bad_request");
  if (IN_SESSION.includes(m.state)) {
    const replay = m.pairing && stagedDrafts(m.pairing, ids);
    return m.session && replay?.ok && sameRefs(m.session.items, orderItems([...ev.items, ...replay.drafts]))
      ? ok(m)
      : fail("wrong_state");
  }
  if (m.state === "ended") return fail("session_ended");
  // Only an owner's phone approves (DROP-06): a guest's staged files wait for the screen's tap.
  const p = m.pairing;
  if ((m.state !== "claimed" && m.state !== "choosing") || p?.kind !== "owner") return fail("wrong_state");
  if (ids.length > 0 && !selfApproves(m)) return fail("wrong_state");
  if (unconfirmed(m)) return fail("match_required");
  if (ev.extra && !Object.values(ev.extra).every(validExtra)) return fail("bad_request");
  const staged = stagedDrafts(p, ids);
  if (!staged.ok) return fail(staged.error);
  // A live list is what the phone was just shown: the route checked each against the source's serving predicate, and
  // the machine, which holds no library, checks they are the ones it was told. This lifts the one-item rule for mock
  // too: harmless, since every item still has to be one the source just listed.
  if (m.mode === "live") {
    const { listed } = p;
    if (!ev.items.every((i) => listed.includes(i.ref))) return fail("file_not_found");
    const owned = ev.items.filter((i) => i.kind === "link" || i.source === "library");
    // A library file or a saved link is read as the pinned user: with none pinned, no one may read it.
    if (owned.length > 0 && p.userId === null) return fail("auth_required");
    if (!owned.every((i) => i.kind === "link" || validLibraryRef(i.ref))) return fail("bad_request");
  }
  const approval = { now: ev.now, listed: ev.items, ids, minutes: ev.minutes, actor: "phone" } as const;
  return approveStaged(m, p, approval, staged.drafts, ev.extra);
}

export function openClick(m: Machine, ev: EventOf<"open.click">): Step {
  const p = m.pairing;
  // A guest's added files, with no owner paired: the screen's tap approves the ones that are ready (D7), and a file
  // still uploading is deleted with the rest of the unchosen (D11).
  if (m.state === "claimed" && p && !unconfirmed(m) && !selfApproves(m) && p.staged.length > 0) {
    const ids = p.staged.filter((r) => r.ready).map((r) => r.id);
    const staged = stagedDrafts(p, ids);
    if (ids.length === 0 || !staged.ok) return fail("wrong_state");
    const approval = { now: ev.now, listed: [], ids, minutes: ev.minutes, actor: "screen" } as const;
    return approveStaged(m, p, approval, staged.drafts);
  }
  if (m.state !== "offered" || !m.session) {
    if (IN_SESSION.includes(m.state)) return ok(m);
    return fail(m.state === "ended" ? "session_ended" : "wrong_state");
  }
  // An offer holds a guest's file.
  return approveItems(m, ev.now, m.session.items as ItemDraft[], ev.minutes, "screen");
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
  // budget here, so a reload never costs the item its download or PDF link (the route's rate limit bounds it).
  if (mode !== "bundle" && (m.session.minted[item] ?? 0) >= 1 + ev.maxMints) return fail("mint_limit");
  const minted = m.session.minted.map((n, i) => (i === item && mode !== "bundle" ? n + 1 : n));
  // openMode is how the launched item is served: another item's fallback leaves it, and it records what the
  // link serves for the type (a deck's view is its PDF), not what was asked. A bundle launches no app.
  const served =
    relaunch || mode === "bundle" || item !== launch ? m.session.openMode : effectivePurpose(file.type, mode);
  const session = { ...m.session, minted, openMode: served };
  // Kept on the pairing, which outlives the session: the ended view still has to name any item's download.
  const pairing = mode === "download" && m.pairing ? { ...m.pairing, downloaded: true } : m.pairing;
  return ok({ ...m, pairing, session }, [
    { fx: "mint", purpose: mode, item },
    ...(relaunch || mode === "bundle" ? [] : [{ fx: "metric" as const, name: "fallback" as const }]),
    { fx: "push", to: "both" },
  ]);
}

/** The conversion of the file with `ref` ended with no result: it stays the original, and the pages say why. */
export function derivedHeld(m: Machine, ev: EventOf<"derivedHeld">): Step {
  const { session } = m;
  if ((!IN_SESSION.includes(m.state) && m.state !== "offered") || !session) return fail("wrong_state");
  const item = session.items.find((i) => i.kind === "file" && i.ref === ev.ref);
  if (!item) return ok(m);
  const items = session.items.map((i) => (i === item ? { ...i, held: ev.held } : i));
  return ok({ ...m, session: { ...session, items } }, [{ fx: "push", to: "both" }]);
}

/** A held file's conversion started again: it is no longer held, so the pages say "Preparing". */
export function derivedQueued(m: Machine, ev: EventOf<"derivedQueued">): Step {
  const { session } = m;
  if ((!IN_SESSION.includes(m.state) && m.state !== "offered") || !session) return fail("wrong_state");
  const item = session.items.find((i) => i.kind === "file" && i.ref === ev.ref);
  if (!item) return ok(m);
  const items = session.items.map((i) => {
    if (i !== item || i.kind !== "file") return i;
    const { held: _held, ...rest } = i;
    return rest;
  });
  return ok({ ...m, session: { ...session, items } }, [{ fx: "push", to: "both" }]);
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
  // A file a restart finished is no longer held.
  const items = session.items.map((i) => {
    if (i !== item || i.kind !== "file") return i;
    const { held: _held, ...rest } = i;
    return { ...rest, derived: ev.derived };
  });
  const extra = { ...session.extra, [item.id]: ev.extra };
  return ok({ ...m, session: { ...session, items, extra } }, [{ fx: "push", to: "both" }]);
}
