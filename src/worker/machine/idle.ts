// How long a session stays open: until nothing was done in it for `idleSeconds`, or for `apartSeconds` while a PDF or
// PowerPoint is open outside the page, where paging through it reaches nobody here. An act moves the end on; an open
// connection, a poll or an answer the pages give by themselves does not. Two bounds stand behind it: a demo's cap from its
// approval, and `aloneSeconds` from the phone's last press for all that keeps a session open without the phone.
import { IN_SESSION } from "../../../public/js/shared/session.js";
import { staged } from "../../../public/js/shared/stage.js";
import { samePicture } from "../items.ts";
import type { Event, EventOf, Machine, MachineConfig, Step } from "../machine.ts";
import { fail, ok, SECOND, type Session, TOLD } from "./step.ts";

/** `room`: the big screen's own keys, the audience, a player's move, a film or a clock that runs. */
type By = "phone" | "room";

const stagedId = ({ session }: Machine) => session && staged(session.items, session.shown)?.id;

/** Who acted by `ev`, which was applied; null: nobody did, or nothing came of it. */
function actor(ev: Event, was: Machine, next: Machine): By | null {
  switch (ev.e) {
    // The screen reports by itself too, first when it opens and after a reload, and where a film is: only one that moved
    // the stage was an act.
    case "control": {
      if (ev.from === "phone") return "phone";
      const [before, after] = [was.session?.shown, next.session?.shown];
      if (!after || before === after) return null;
      return (before ? !samePicture(before, after) : stagedId(was) !== stagedId(next)) ? "room" : null;
    }
    case "module":
      return ev.changed ? ev.by : null;
    case "join":
      return ev.shown ? "phone" : null;
    case "add":
    case "remove":
    case "stage.add":
    case "link.open":
    case "pressed":
      return "phone";
    case "launched":
    case "apart":
    case "closed":
      return "room";
    default:
      return null;
  }
}

/** The latest a demo may end; a live session has no such moment. */
export const latestEnd = (m: Machine, cfg: MachineConfig): number | null =>
  m.mode === "demo" && m.session?.approvedAt != null ? m.session.approvedAt + cfg.demoMaxSeconds * SECOND : null;

/** The end of a session approved at `now`. */
export const firstEnd = (m: Machine, now: number, cfg: MachineConfig): number =>
  now + Math.min(cfg.idleSeconds, m.mode === "demo" ? cfg.demoMaxSeconds : cfg.idleSeconds) * SECOND;

/** Whether the file open outside the page is the one shown. PowerPoint's counts no more once the viewer shows the deck. */
function standsApart({ apart, items, shown }: Session): boolean {
  if (!apart || staged(items, shown)?.id !== apart.item) return false;
  return !(apart.app && shown?.via === "viewer");
}

/**
 * A file opened in a window or an app of its own (Session `apart`). A demo has one length whatever is open. The same file
 * read again moves nothing: PowerPoint may read its link again by itself, which is nobody's act (security.md says so).
 */
export function openedApart(m: Machine, ev: EventOf<"apart">): Step {
  if (!IN_SESSION.includes(m.state) || m.session?.endsAt == null) return fail("wrong_state");
  const { apart, endsAt } = m.session;
  if (m.mode === "demo" || (apart?.item === ev.item && !!apart.app === ev.app)) return ok(m);
  const next = { item: ev.item, ...(ev.app ? { app: true as const } : {}), usual: apart?.usual ?? endsAt };
  return ok({ ...m, session: { ...m.session, apart: next } });
}

/** The PDF's window was closed. Of an app the page cannot know, so its close is never taken for one. */
export function closedApart(m: Machine): Step {
  if (!IN_SESSION.includes(m.state) || !m.session) return fail("wrong_state");
  const { apart, ...session } = m.session;
  return apart && !apart.app ? ok({ ...m, session: { ...session, endsAt: apart.usual } }) : ok(m);
}

/**
 * The ends that an act at `now` gives, never earlier than those held. Each moves a tenth of the idle time further than
 * asked, so that of many acts close together one writes: the end comes at its time, or up to that tenth later. A file
 * open apart has its own, longer time while it is the one shown; `usual` keeps the end the session has without it.
 */
function movedEnds(m: Machine, session: Session, now: number, by: By, cfg: MachineConfig) {
  const pressed = session.pressedAt ?? session.approvedAt ?? now;
  const latest = latestEnd(m, cfg) ?? (by === "phone" ? Number.POSITIVE_INFINITY : pressed + cfg.aloneSeconds * SECOND);
  const more = Math.round(cfg.idleSeconds * SECOND * 0.1);
  const moved = (held: number, seconds: number) => {
    const asked = now + seconds * SECOND;
    return Math.min(asked, latest) > held ? Math.min(asked + more, latest) : held;
  };
  const { apart } = session;
  const held = session.endsAt ?? now;
  const usual = moved(apart?.usual ?? held, cfg.idleSeconds);
  if (!apart) return { endsAt: usual };
  return { endsAt: standsApart(session) ? moved(held, cfg.apartSeconds) : usual, apart: { ...apart, usual } };
}

/** `step` of an event, with the end moved on where somebody acted. One past its end is not brought back: its alarm is due. */
export function kept(was: Machine, step: Step, ev: Event, cfg: MachineConfig): Step {
  if (!step.ok || (step.next === was && ev.e !== "pressed")) return step;
  const { next, effects } = step;
  const { session } = next;
  // The end before the event: closing a window sets back the usual one, which may be past while the session is not.
  const due = was.session?.endsAt;
  if (!session || session.endsAt === null || !IN_SESSION.includes(was.state) || due == null || ev.now >= due)
    return step;
  const by = actor(ev, was, next);
  if (!by) return step;
  const ends = movedEnds(next, session, ev.now, by, cfg);
  const moved = ends.endsAt !== due;
  const pressedAt = by === "phone" ? { pressedAt: ev.now } : {};
  const told = !moved || effects.some((fx) => fx.fx === "push" && fx.to === "both") ? effects : [...effects, TOLD];
  return ok({ ...next, session: { ...session, ...pressedAt, ...ends } }, told);
}

/** When to ask whether something runs by itself: before the pages warn of the end (5 of 30 minutes). Null: asked. */
export const lookAt = ({ endsAt, lookedEnd }: Session, cfg: MachineConfig): number | null =>
  endsAt === null || lookedEnd === endsAt ? null : endsAt - (cfg.idleSeconds * SECOND) / 5;

/** The alarm of a session with nobody acting: a film or a clock that runs moves the end on. Null: the session is over. */
export function idle(m: Machine, ev: EventOf<"timer">, cfg: MachineConfig): Step | null {
  const { session } = m;
  if (!session || session.endsAt === null) return null;
  const { endsAt } = session;
  const ends = ev.running ? movedEnds(m, session, ev.now, "room", cfg) : { endsAt };
  if (ends.endsAt !== endsAt) return ok({ ...m, session: { ...session, ...ends } }, [TOLD]);
  return ev.now < endsAt ? ok({ ...m, session: { ...session, lookedEnd: endsAt } }) : null;
}
