// A link to a film on the big screen, in its site's own player, as one of the viewer's Shots (viewer-media.js). Loaded with
// the first such link on the stage. It is worked as the phone and the Library work one (library/steer.js); TED's player
// takes no commands, so somebody presses Play here.
/** @import {Item} from "../../src/shared/protocol.ts" */
/** @import {Shot, Tune} from "./viewer-media.js" */
import { sitePlayer } from "./core/site-player.js";
import { el } from "./core/ui.js";
import { steer } from "./library/steer.js";
import { filmClock } from "./viewer-clock.js";

/** The players' shape. */
const RATIO = 16 / 9;
/** A command not carried out by then was refused, ms: longer than steer.js waits before it tries without sound. */
const SETTLE_MS = 8000;
/** The same for a player that says nothing yet, ms. */
const LOAD_MS = 30_000;
/** How often it is looked at meanwhile, ms: nothing calls as it starts to move. */
const LOOK_MS = 250;
/** This far on, it plays, s. */
const STARTED = 0.1;
/** Paused for this long, it stands still, ms. */
const STILL_MS = 1000;

/** @param {Extract<Item, {kind: "link"}>} item @returns {Shot & {draw: () => void}} */
export function playLink(item) {
  const nodes = sitePlayer({ url: item.url, name: item.title }, { title: item.title, full: false });
  const film = steer(nodes, () => heard());
  /** @type {Shot & {draw: () => void}} */
  const shot = {
    // It stays in the page while it is on the stage: a frame that is moved loads anew.
    node: el("div", { class: "stage-player", role: "group" }, nodes),
    ratio: RATIO,
    ready: true,
    failed: false,
    fraction: null,
    draw() {},
    stop() {
      clearInterval(settling);
      film?.end();
    },
  };
  /** The command it is on, and what to do with its answer; null: it rests. @type {{want: Tune, retune: (next: Tune) => void, line: ReturnType<ReturnType<typeof filmClock>["follow"]>} | null} */
  let on = null;
  /** It is on its way to what it was told: what it says meanwhile is of before. @type {ReturnType<typeof setInterval> | undefined} */
  let settling;
  /** Where it was to start. */
  let from = 0;
  /** Since when it says that it is paused, ms; 0: it plays. */
  let still = 0;
  const settled = () => {
    clearInterval(settling);
    settling = undefined;
  };
  /** @param {boolean} [late] it had its time to carry out the command */
  function heard(late = false) {
    if (!film || !on) return;
    const { want, retune, line } = on;
    const { play, sound: heard, blocked, length: long, time } = film.state();
    // Silent before anybody could have pressed anything (Vimeo's mutes itself): the browser holds its sound.
    const held = blocked || (settling && want.sound === "on" && !heard);
    const sound = held ? "blocked" : heard ? "on" : want.sound === "on" ? "off" : want.sound;
    // Its length is known once it has read the film: before, it has no place either.
    const there = !long || want.time === undefined || line.there();
    if (settling) {
      // YouTube's says that it plays, and then is refused: it plays once it has moved.
      // Nor does it stand still at once: after a seek it reads, and says that it plays.
      still = play ? 0 : still || Date.now();
      const sure = play ? time >= from + STARTED : Date.now() - still >= STILL_MS;
      if (!late && (play !== want.play || !(there || held) || !sure)) return;
      settled();
    }
    const length = long || undefined;
    if (play === want.play && sound === want.sound && (!long || (!line.held && length === want.length && line.there())))
      return;
    retune({ play, sound, time: clock.place(play), length });
  }
  if (!film) return shot;

  const clock = filmClock(() => film.state().time);
  shot.place = (playing) => (settling ? undefined : clock.place(playing));
  shot.tune = (want, retune, now) => {
    on = { want, retune, line: clock.follow(want, now) };
    settled();
    const to = on.line.spot();
    const goes = to !== undefined && !on.line.there();
    if (goes) film.seek(to);
    const { play, sound } = film.state();
    if (sound !== (want.sound === "on")) film.set({ sound: want.sound === "on" });
    if (goes || play !== want.play) {
      still = 0;
      from = goes ? to : film.state().time;
      film.set({ play: want.play });
      const told = Date.now();
      // Its page may still be loading: one that has not said its length has longer.
      settling = setInterval(() => heard(Date.now() - told > (film.state().length ? SETTLE_MS : LOAD_MS)), LOOK_MS);
    } else heard();
  };
  shot.rest = () => {
    on = null;
    settled();
    film.set({ play: false });
  };
  shot.sound = () => film.set({ sound: true, play: true });
  shot.over = () => {
    const { play, time, length } = film.state();
    return !play && length > 0 && time >= length - 1;
  };
  return shot;
}
