// Choosing and approving items, and the links a screen asks for after approval.
import { IN_SESSION, LIVE_CLAIM } from "../../../public/js/shared/session.js";
import { stands } from "../../../public/js/shared/stage.js";
import type { PhoneItemExtra } from "../../shared/protocol.ts";
import {
  effectivePurpose,
  type FileItemRef,
  fileAt,
  type ItemDraft,
  type ItemRef,
  itemView,
  launchIndex,
  MAX_ITEMS,
  ofLibrary,
  orderItems,
  showOf,
  validDerived,
  validExtra,
  validLibraryRef,
  withIds,
} from "../items.ts";
import type { EventOf, Machine, MachineConfig, StagedRow, Step } from "../machine.ts";
import { foldersOf } from "../session-folders.ts";
import { firstEnd } from "./idle.ts";
import { waiting } from "./stage.ts";
import { fail, newSession, ok, SECOND, type Session, START_SECONDS, unconfirmed } from "./step.ts";

/** In any order: the folders, which order a list, may have moved between a call and its retry. No list holds a ref twice. */
const sameRefs = (a: readonly ItemRef[], b: readonly ItemDraft[]): boolean =>
  a.length === b.length && a.every((item) => b.some(({ ref }) => ref === item.ref));

const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The phone-only data of `items`, which comes by ref, by item id. */
export function extraById(items: readonly ItemRef[], extra: Readonly<Record<string, PhoneItemExtra>>) {
  const byId: Record<string, PhoneItemExtra> = {};
  for (const i of items) {
    const found = i.kind === "file" && Object.hasOwn(extra, i.ref) ? extra[i.ref] : undefined;
    if (found) byId[i.id] = found;
  }
  return byId;
}

/** What an approval of library items knows of them for the phone alone. */
type ForPhone = Pick<EventOf<"approve">, "extra" | "folders">;

/**
 * The first item is the one on stage from the approval on, if it can stand there, and waits for a Present: until then
 * it stands on the screen's page. Never a later one: the first may open a window of its own.
 */
function firstShown([first]: readonly ItemRef[], v: number): Partial<Session> {
  if (!first || !stands(itemView(first))) return {};
  return { shown: { item: first.id, page: 1, present: false }, phoneV: v };
}

/** The pairing's user is the claim's and never changes here: a pinned user is final (ADR 0015). */
function approveItems(
  m: Machine,
  now: number,
  items: readonly ItemDraft[],
  cfg: MachineConfig,
  { extra = {}, folders = [] }: ForPhone,
): Step {
  const ordered = withIds(orderItems(items, folders));
  const filed = foldersOf(ordered, folders);
  const launch = launchIndex(ordered);
  // A live deck is shown in the screen's page (`liveViewable`, public/js/core/states.js), never launched in an app: no
  // protocol link is minted for it, and its first bundle read or report starts the session. The item's first link stays
  // free for the fallback.
  const launched = fileAt(ordered, launch);
  const viewed = m.mode === "live" && !!launched && showOf(launched) === "deck";
  const next: Machine = {
    ...m,
    state: "approved",
    session: {
      ...newSession(
        ordered,
        ordered.map((_, i) => (i === launch && !viewed ? 1 : 0)),
      ),
      ...firstShown(ordered, m.v + 1),
      extra: extraById(ordered, extra),
      ...(filed.length ? { folders: filed } : {}),
      approvedAt: now,
      endsAt: firstEnd(m, now, cfg),
      startedAt: null,
      // Links alone, or a module first, start nothing live: no fetch comes, so none is waited for (REL-16).
      startBy: m.mode === "live" && launch < 0 ? null : now + START_SECONDS * SECOND,
      startCause: null,
    },
  };
  // The push goes before the mint: the screen acts on the mint's `open` frame by the view it holds (`shownHere`), so
  // the approved view must have reached it first.
  return ok(next, [
    { fx: "push", to: "both" },
    ...(launch < 0 || viewed ? [] : [{ fx: "mint" as const, purpose: "protocol" as const, item: launch }]),
    { fx: "audit", type: "approved", actor: "phone" },
  ]);
}

type Pairing = NonNullable<Machine["pairing"]>;

/**
 * The confirmed phone that holds the pairing presents the files it added itself and takes items out (DROP-06): a guest's,
 * a member's, or any on a demo screen, which has no account to ask. A live owner with no account is neither.
 */
export const selfApproves = (m: Machine): boolean =>
  !!m.pairing && !unconfirmed(m) && (m.pairing.kind === "guest" || m.pairing.userId !== null || m.mode === "demo");

/** The items with a ref and the staged ids together: one to MAX_ITEMS, the refs and the staged ids each distinct. */
export const validItems = (items: readonly ItemDraft[], staged: readonly string[]): boolean =>
  items.length + staged.length >= 1 &&
  items.length + staged.length <= MAX_ITEMS &&
  new Set(items.map((i) => i.ref)).size === items.length &&
  new Set(staged).size === staged.length;

/** The item an added file becomes, from the server's own findings, with what its conversion has given so far. */
export const draftOf = ({ ref, name, type, size, derived, held }: StagedRow): Omit<FileItemRef, "id"> => ({
  ...{ kind: "file", source: "guest", ref, name, type, size },
  ...(derived && { derived }),
  ...(held && { held }),
});

/**
 * The guest items the staged rows `ids` become, and by ref what only the phone hears of them. An id that names no row is
 * `file_not_found`; a row still uploading is `wrong_state`, so no set is approved half made (D10).
 */
export function stagedDrafts(
  p: Pairing,
  ids: readonly string[],
):
  | { ok: true; drafts: ItemDraft[]; extra: Record<string, PhoneItemExtra> }
  | { ok: false; error: "file_not_found" | "wrong_state" } {
  const drafts: ItemDraft[] = [];
  const extra: Record<string, PhoneItemExtra> = {};
  for (const id of ids) {
    const row = p.staged.find((r) => r.id === id);
    if (!row) return { ok: false, error: "file_not_found" };
    if (!row.ready) return { ok: false, error: "wrong_state" };
    drafts.push(draftOf(row));
    if (row.extra) extra[row.ref] = row.extra;
  }
  return { ok: true, drafts, extra };
}

export function listed(m: Machine, ev: EventOf<"listed">): Step {
  if (!LIVE_CLAIM.includes(m.state) || m.pairing?.kind !== "owner") return fail("wrong_state");
  if (unconfirmed(m)) return fail("match_required");
  if (m.state === "choosing" && sameValue(m.pairing.listed, ev.ids)) return ok(m);
  return ok({ ...m, state: "choosing", pairing: { ...m.pairing, listed: ev.ids } }, [{ fx: "push", to: "both" }]);
}

/**
 * The listed items and the staged rows together become the session. The named rows stay in `staged` (a retried approve
 * finds them there), every other one is deleted at once (D11). `listed` is emptied: nothing after approval reads it (a
 * retried approve compares the session's items), and it holds up to a whole library's refs, which every later event would
 * otherwise write back with the machine.
 */
export function approve(m: Machine, ev: EventOf<"approve">, cfg: MachineConfig): Step {
  const ids = ev.staged ?? [];
  const links = ev.links ?? [];
  const named = [...ev.items, ...links];
  if (!validItems(named, ids)) return fail("bad_request");
  if (IN_SESSION.includes(m.state)) {
    const replay = m.pairing && stagedDrafts(m.pairing, ids);
    return m.session && replay?.ok && sameRefs(m.session.items, [...named, ...replay.drafts])
      ? ok(m)
      : fail("wrong_state");
  }
  if (m.state === "ended") return fail("session_ended");
  const p = m.pairing;
  if (!LIVE_CLAIM.includes(m.state) || !p) return fail("wrong_state");
  if (ids.length > 0 && !selfApproves(m)) return fail("wrong_state");
  // A member's links are rows of the library, read as the pinned user below.
  if (links.length > 0 && m.mode === "live" && p.kind !== "guest") return fail("wrong_state");
  if (unconfirmed(m)) return fail("match_required");
  if (ev.extra && !Object.values(ev.extra).every(validExtra)) return fail("bad_request");
  const staged = stagedDrafts(p, ids);
  if (!staged.ok) return fail(staged.error);
  // A live list is what the phone was just shown: the route checked each against the source's serving predicate, and
  // the machine, which holds no library, checks they are the ones it was told. A guest's phone is told none (`listed`), so
  // it can name none. This lifts the one-item rule for mock too: harmless, since every item still has to be one the source
  // just listed.
  if (m.mode === "live") {
    const { listed } = p;
    if (!ev.items.every((i) => listed.includes(i.ref))) return fail("file_not_found");
    const owned = ev.items.filter((i) => i.kind === "link" || ofLibrary(i));
    // A library row or a saved link is read as the pinned user: with none pinned, no one may read it.
    if (owned.length > 0 && p.userId === null) return fail("auth_required");
    if (!owned.every((i) => i.kind === "link" || validLibraryRef(i.ref))) return fail("bad_request");
  }
  const forPhone = { ...ev, extra: { ...ev.extra, ...staged.extra } };
  const step = approveItems(m, ev.now, [...named, ...staged.drafts], cfg, forPhone);
  if (!step.ok) return step;
  const dropped = p.staged.filter((r) => !ids.includes(r.id)).map((r) => r.id);
  const next = { ...step.next, pairing: { ...p, listed: [], staged: p.staged.filter((r) => ids.includes(r.id)) } };
  return ok(next, dropped.length === 0 ? step.effects : [...step.effects, { fx: "purge", file: null, items: dropped }]);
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
  // A bundle exists once conversion has finished (the item's flags): until its `derivedReady` push it is not asked for,
  // and never for a text, which is read as it is.
  // It is the viewer's own read, which launches no app and has no budget here, so a reload never costs the item its
  // download or PDF link (the route's rate limit bounds it): nothing here changes, and nobody else is told.
  if (mode === "bundle") {
    const ready = file.derived && showOf(file) !== "text";
    return ready ? ok(m, [{ fx: "mint", purpose: mode, item }]) : fail("wrong_state");
  }
  // Every item's first link is free; `maxMints` counts the links after it.
  if ((m.session.minted[item] ?? 0) >= 1 + ev.maxMints) return fail("mint_limit");
  const minted = m.session.minted.map((n, i) => (i === item ? n + 1 : n));
  // openMode is how the launched item is served: another item's fallback leaves it, and it records what the
  // link serves for the type (a deck's view is its PDF), not what was asked.
  const served = relaunch || item !== launch ? m.session.openMode : effectivePurpose(file.type, mode);
  const session = { ...m.session, minted, openMode: served };
  // Kept on the pairing, which outlives the session: the ended view still has to name any item's download.
  const pairing = mode === "download" && m.pairing ? { ...m.pairing, downloaded: true } : m.pairing;
  return ok({ ...m, pairing, session }, [
    { fx: "mint", purpose: mode, item },
    ...(relaunch ? [] : [{ fx: "metric" as const, name: "fallback" as const }]),
    { fx: "push", to: "both" },
  ]);
}

/** The session with `change` made to its file of `ref`, in the list or taken out of it (machine/remove.ts); null: it has none. */
function onFile(session: Session, ref: string, change: (i: FileItemRef) => FileItemRef) {
  const { items, taken } = session;
  const is = (i: ItemRef): i is FileItemRef => i.kind === "file" && i.ref === ref;
  const found = [...items, ...(taken?.out ?? []).map((k) => k.item)].find(is);
  if (!found) return null;
  const to = (i: ItemRef) => (i.id === found.id && is(i) ? change(i) : i);
  const out = taken && { taken: { ...taken, out: taken.out.map((k) => ({ ...k, item: to(k.item) })) } };
  return { id: found.id, session: { ...session, items: items.map(to), ...out } };
}

/** Both pages hear of `session`, unless it is what the machine holds: a conversion's news may come twice. */
const toldOnce = (m: Machine, session: Session): Step =>
  sameValue(session, m.session) ? ok(m) : ok({ ...m, session }, [{ fx: "push", to: "both" }]);

type News = Pick<StagedRow, "derived" | "held" | "extra">;

/**
 * News of the conversion of the file with `ref`: on the session's item, or on a file the phone added that no session holds
 * yet, of which the phone alone hears (DROP-17). Any news ends what held it before. A ref nothing holds is a stale call and
 * changes nothing.
 */
function converted(m: Machine, ref: string, { extra, ...marks }: News): Step {
  const { session, pairing } = m;
  if (pairing && (LIVE_CLAIM.includes(m.state) || waiting(m).some((r) => r.ref === ref))) {
    const staged = pairing.staged.map((r) => {
      if (r.ref !== ref) return r;
      const { held: _held, ...rest } = r;
      return { ...rest, ...marks, ...(extra && { extra }) };
    });
    if (sameValue(staged, pairing.staged)) return ok(m);
    return ok({ ...m, pairing: { ...pairing, staged } }, [{ fx: "push", to: "phone" }]);
  }
  if (!IN_SESSION.includes(m.state) || !session) return fail("wrong_state");
  const on = onFile(session, ref, ({ held: _held, ...rest }) => ({ ...rest, ...marks }));
  if (!on) return ok(m);
  return toldOnce(m, extra ? { ...on.session, extra: { ...session.extra, [on.id]: extra } } : on.session);
}

/** The conversion ended with no result: the file stays the original, and the pages say why. */
export const derivedHeld = (m: Machine, ev: EventOf<"derivedHeld">): Step => converted(m, ev.ref, { held: ev.held });

/** A held file's conversion started again: the pages say "Preparing". */
export const derivedQueued = (m: Machine, ev: EventOf<"derivedQueued">): Step => converted(m, ev.ref, {});

/** Conversion finished: its flags join the file, and what is for the phone alone goes beside it. */
export const derivedReady = (m: Machine, { ref, derived, extra }: EventOf<"derivedReady">): Step =>
  validDerived(derived) && validExtra(extra) ? converted(m, ref, { derived, extra }) : fail("bad_request");
