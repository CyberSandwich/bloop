// An approved session: what the screen shows, its length, the launch and first fetch, and its end.
import { inPlayer } from "../../../public/js/shared/links.js";
import { IN_SESSION, LIVE_CLAIM } from "../../../public/js/shared/session.js";
import { staged } from "../../../public/js/shared/stage.js";
import { DAY_MS, MINUTE_MS, secToMs } from "../../../public/js/shared/units.js";
import type { EndReason, Shown } from "../../shared/protocol.ts";
import { fileAt, type ItemRef, isFilm, launchIndex, sameShown, shownFault, showOf } from "../items.ts";
import type { Effect, EventOf, Machine, MachineConfig, StartCause, Step } from "../machine.ts";
import { withClock } from "./film.ts";
import { latestEnd } from "./idle.ts";
import { close, endSession, fail, ok, type Session, unconfirmed, withStart } from "./step.ts";

/**
 * A live session takes a command from its confirmed phone, whose approval alone brought every item in, or the screen's own
 * report (a reload resuming its page), and never for a link but one with a player (PAIR-13, LINK-01). A file that cannot
 * stand (shared/stage.js) is a card there, or a window.
 */
function liveRefusal(m: Machine, ev: EventOf<"control">, items: readonly ItemRef[]): "wrong_state" | null {
  const item = items.find((i) => i.id === ev.shown.item);
  if (item?.kind === "link" && !inPlayer(item)) return "wrong_state";
  return ev.from === "phone" && unconfirmed(m) ? "wrong_state" : null;
}

/**
 * `shown` without a text's place and size where the item is no text, a film's clock where it is no film, and play and
 * sound for a link whose player takes neither: nothing there may keep or send them.
 */
function placed(items: readonly ItemRef[], shown: Shown): Shown {
  const item = items.find((i) => i.id === shown.item);
  const { at: _at, zoom: _zoom, ...film } = shown;
  if (isFilm(item)) return film;
  const { time: _time, since: _since, length: _length, ...text } = shown;
  if (item?.kind === "file" && showOf(item) === "text") return text;
  const { at: _a, zoom: _z, ...rest } = text;
  if (item?.kind !== "link") return rest;
  const { play: _play, sound: _sound, ...bare } = rest;
  return bare;
}

/** Whether the phone's latest turn is not on the screen yet. */
export const awaits = (session: Session | null): boolean => (session?.phoneV ?? 0) > (session?.screenV ?? 0);

/** `step`, by which something stands on the screen: it starts an approved session, in one write and one word to both. */
function starting(step: Step, now: number): Step {
  const start = step.ok && step.next.state === "approved" ? fetched(step.next, { e: "fetched", now }) : null;
  if (!step.ok || !start?.ok) return step;
  return ok(start.next, [...step.effects.filter(({ fx }) => fx !== "push"), ...start.effects]);
}

/**
 * The screen drew the phone's latest turn: the phone is told, since it says so while it waits. It starts the session,
 * but not on the file that leads: its card may stand while its link is still awaited, and its own fetch or launch does.
 */
export function seen(m: Machine, ev: EventOf<"seen">): Step {
  if (!IN_SESSION.includes(m.state) || !m.session) return fail("wrong_state");
  const drew = awaits(m.session) && ev.base >= (m.session.phoneV ?? 0);
  const session = drew ? { ...m.session, screenV: Math.min(ev.base, m.v) } : m.session;
  const step = drew ? ok({ ...m, session }, [{ fx: "push", to: "phone" }]) : ok(m);
  const { items, shown } = session;
  const leads = fileAt(items, launchIndex(items))?.id;
  return shown && !awaits(session) && shown.item !== leads ? starting(step, ev.now) : step;
}

/** A seq is a clock in ms: one far ahead would refuse every later command from this sender. */
export const tooFar = (ev: { seq: number; now: number }): boolean => ev.seq > ev.now + DAY_MS;

/** Why the phone may not act in module `item`, or null: asked before the act, since its game is not the machine's. */
export function moduleRefusal(m: Machine, ev: Omit<EventOf<"module">, "e" | "changed">) {
  if (!IN_SESSION.includes(m.state) || !m.session) return "wrong_state";
  if (m.pairing?.kind !== "owner" || unconfirmed(m)) return "wrong_state";
  if (m.session.items.find((i) => i.id === ev.item)?.kind !== "module") return "file_not_found";
  return tooFar(ev) ? "bad_request" : null;
}

/** A module's game moved, or did not: only that it did is the machine's, so both sides are told. */
export function moduleMoved(m: Machine, ev: EventOf<"module">): Step {
  const refused = moduleRefusal(m, ev);
  if (refused) return fail(refused);
  return ev.changed ? ok({ ...m }, [{ fx: "push", to: "both" }]) : ok(m);
}

/**
 * The code an audience joins by goes up or comes down; the phone hears that it moved, and asks for it (core/seats-bar.js).
 * The session has had an audience from the first one on.
 */
export function join(m: Machine, { shown }: EventOf<"join">): Step {
  if (!IN_SESSION.includes(m.state) || !m.session) return fail("wrong_state");
  if (m.session.join !== undefined && m.session.join?.code === shown?.code) return ok(m);
  return ok({ ...m, session: { ...m.session, join: shown } }, [{ fx: "push", to: "both" }]);
}

/** The screen's own report is the viewer showing the file: it starts a session no app was launched for. */
export const control = (m: Machine, ev: EventOf<"control">): Step =>
  ev.from === "screen" ? starting(show(m, ev), ev.now) : show(m, ev);

function show(m: Machine, ev: EventOf<"control">): Step {
  if (!IN_SESSION.includes(m.state) || !m.session || !m.pairing) return fail("wrong_state");
  const fault = shownFault(m.session.items, ev.shown, { mode: m.mode, kind: m.pairing.kind }, ev.from === "screen");
  if (fault) return fail(fault);
  const refused = m.mode === "live" ? liveRefusal(m, ev, m.session.items) : null;
  if (refused) return fail(refused);
  // Per sender, only a newer command applies: a replay, or an older one that arrives late, changes nothing.
  // Between the phone and the screen, the last one applied wins.
  if (tooFar(ev)) return fail("bad_request");
  const { seq } = m.session;
  if (ev.seq <= seq[ev.from]) return ok(m);
  // Seqs order one sender only. A screen report built on a view from before the phone's latest turn is older than
  // it, so it changes nothing (REL-13).
  if (ev.from === "screen" && ev.base < (m.session.phoneV ?? 0)) return ok(m);
  // A report on the phone's latest turn also says that the turn is on the screen.
  const drew = ev.from === "screen" ? { screenV: Math.min(ev.base, m.v) } : {};
  const withSeq = { ...m.session, seq: { ...seq, [ev.from]: ev.seq }, ...drew };
  // The screen's report is a sign the session started; the phone's command is not, since the screen may be dark.
  const { session, effects } = ev.from === "screen" ? withStart(withSeq, ev.now) : { session: withSeq, effects: [] };
  // `steps` is the screen's to report: a phone's is dropped (a phone that echoes its view still works), and on the
  // page already shown the screen's count stays, so the next tap walks builds before the screen's next report.
  const was = m.session.shown;
  const told = placed(m.session.items, ev.shown);
  const { steps: _echoed, ...bare } = told;
  const keep = was?.item === told.item && was.page === told.page ? was.steps : undefined;
  const counted: Shown = ev.from === "phone" ? { ...bare, ...(keep === undefined ? {} : { steps: keep }) } : told;
  const film = isFilm(m.session.items.find((i) => i.id === told.item));
  const shown = film ? withClock(counted, was, ev.from, ev.now) : counted;
  // Absolute: the same `shown` again is stored for its seq and pushes nothing, unless the phone waits for it.
  if (sameShown(was, shown)) {
    const push: Effect[] = awaits(m.session) && !awaits(session) ? [{ fx: "push", to: "phone" }] : [];
    return ok({ ...m, session }, [...effects, ...push]);
  }
  const firstShownAt = session.firstShownAt ?? ev.now;
  const phoneV = ev.from === "phone" ? { phoneV: m.v + 1 } : {};
  // The code is the module's it was shown for: with another item on the stage it is down (CROWD-06). The kind is asked
  // too, since a repair may have put the stage back to the first item with the code still up.
  const { items } = m.session;
  const now = staged(items, shown);
  const left = session.join && (now?.kind !== "module" || now.id !== staged(items, was)?.id) ? { join: null } : {};
  return ok({ ...m, session: { ...session, shown, firstShownAt, ...phoneV, ...left } }, [
    ...effects,
    { fx: "push", to: "both" },
  ]);
}

export function length(m: Machine, ev: EventOf<"length">, cfg: MachineConfig): Step {
  const { now } = ev;
  const session = m.session;
  if (!IN_SESSION.includes(m.state) || session?.approvedAt == null) return fail("wrong_state");
  // A late alarm leaves a session open past its end: end it as the timer would, never bring it back.
  if (session.endsAt != null && now >= session.endsAt) return endSession(m, now, cfg, "auto", "system");
  // Absolute, never a delta: a replay sets about the same end again instead of adding to it. A demo's never passes its
  // cap; a live one is as long as the route lets the phone ask, and the next act may only move it on.
  const endsAt = Math.min(now + secToMs(ev.seconds), latestEnd(m, cfg) ?? Number.POSITIVE_INFINITY);
  if (endsAt === session.endsAt) return ok(m);
  const effects: Effect[] = [{ fx: "push", to: "both" }];
  // Measured from the end last audited (the approved end until then), so a run of small moves cannot stay unlogged.
  const base = session.auditedEndsAt ?? session.endsAt;
  const audited = base == null || Math.abs(endsAt - base) >= MINUTE_MS;
  if (audited) effects.push({ fx: "audit", type: "session.length", actor: "phone" });
  const apart = session.apart && { apart: { ...session.apart, usual: endsAt } };
  const set = { ...session, ...apart, endsAt, pressedAt: now, auditedEndsAt: audited ? endsAt : base };
  return ok({ ...m, session: set }, effects);
}

/**
 * A launch hands the file to an app, which has started nothing until it fetches: the cause if none comes. It may arrive
 * after the fetch, or after a HEAD or the viewer already opened the session, which stays open.
 */
export function launched(m: Machine, ev: EventOf<"launched">): Step {
  if (!IN_SESSION.includes(m.state) || !m.session) return fail("wrong_state");
  const state = m.state === "approved" ? "opening" : m.state;
  if (state === m.state && m.session.openMode === ev.mode) return ok(m);
  const session = { ...m.session, openMode: ev.mode, ...withCause(m.session, "launch_no_fetch") };
  // Kept on the pairing, as a download is: a phone that slept through the session still has to say what to close.
  const pairing = ev.mode === "protocol" && m.pairing ? { ...m.pairing, launched: true } : m.pairing;
  return ok({ ...m, state, pairing, session }, [{ fx: "push", to: "both" }]);
}

export function fetched(m: Machine, ev: EventOf<"fetched">): Step {
  const { now } = ev;
  if (m.state === "open") return ok(m);
  if ((m.state !== "approved" && m.state !== "opening") || !m.session || !m.pairing) return fail("wrong_state");
  const { approvedAt } = m.session;
  const start = withStart(m.session, now);
  const effects: Effect[] = [
    ...start.effects,
    { fx: "metric", name: "scan_to_open_ms", ms: now - m.pairing.claimedAt },
  ];
  if (approvedAt !== null) effects.push({ fx: "metric", name: "approve_to_open_ms", ms: now - approvedAt });
  effects.push({ fx: "push", to: "both" });
  return ok({ ...m, state: "open", session: { ...start.session, firstOpenAt: now } }, effects);
}

/** The cause hint, kept only while the start is still awaited. */
const withCause = (session: Session, cause: StartCause): Pick<Session, "startCause"> =>
  session.startBy != null && session.startedAt == null ? { startCause: cause } : {};

/** What the Screen object saw that the machine cannot (a refused link, links on the main origin): the latest wins. */
export function started(m: Machine, ev: EventOf<"started">): Step {
  if (!IN_SESSION.includes(m.state) || !m.session) return fail("wrong_state");
  const hint = withCause(m.session, ev.cause);
  if (hint.startCause === undefined || hint.startCause === m.session.startCause) return ok(m);
  return ok({ ...m, session: { ...m.session, ...hint } });
}

export function end(m: Machine, ev: EventOf<"end">, cfg: MachineConfig): Step {
  if (m.state === "ended") return ok(m);
  // A waiting screen has no session to end: its own End closes it, so a demo slot is free at once.
  if (m.state === "waiting" && ev.by === "screen") return close(m);
  if (!LIVE_CLAIM.includes(m.state) && !IN_SESSION.includes(m.state)) return fail("wrong_state");
  const reason: EndReason = ev.by === "system" ? "auto" : ev.by;
  return endSession(m, ev.now, cfg, reason, ev.by === "account" ? "system" : ev.by);
}
