// How the film on the viewer's stage plays (design.md section 7, Video): what is asked of it, what it was last set to,
// and what it reports back. The items and the stage are viewer.js's.
/** @import {Shot, Tune} from "./viewer-media.js" */
import { show } from "./core/ui.js";
import { TUNE } from "./shared/session.js";

/**
 * @param {{view: HTMLElement, frame: HTMLElement, tapSound: HTMLElement, shots: Map<string, Shot>, key: () => string, parked: () => boolean, fitSound: () => void, tapped: () => void, now: () => number}} deps
 * shots: by the item's id; key: the id of the item on the stage; tapped: the film changed what it does by itself
 */
export function createTuner({ view, frame, tapSound, shots, key: onStage, parked, fitSound, tapped, now }) {
  /** @type {Tune} */
  let tune = { ...TUNE };
  /** What the film on stage was last set to. */
  let tuned = "";

  /** The current item's video when it is the one in the frame: never another video still showing in its place. */
  const staged = () => {
    const shot = parked() ? undefined : shots.get(onStage());
    return shot?.tune && shot.node && frame.contains(shot.node) ? shot : undefined;
  };

  /** Off the stage or parked, a film stops and reports nothing: its events would retune the item after it. @param {HTMLElement[]} [kept] */
  const hush = (kept = []) => {
    for (const { node, rest } of shots.values()) if (node && frame.contains(node) && !kept.includes(node)) rest?.();
  };

  /** The film on stage stands still from here: its clock must not run on. */
  function hold() {
    const time = staged()?.place?.(false);
    if (time !== undefined) tune = { ...tune, time, since: undefined };
  }

  /** A clip that played to its end is back at its start when presented, from either entry, and waits for Play; one paused mid-way keeps its place. */
  function restartEnded() {
    if (!staged()?.over?.()) return;
    tune = { play: false, sound: tune.sound, time: 0 };
    play();
    tapped();
  }

  /** Sets the video on stage to `tune`, once per change (viewer-video.js); what it reports back is reported on. */
  function play() {
    if (view.classList.contains("is-black")) return;
    // A film that cannot play is not one that plays: the session would wait for its end.
    const shot = shots.get(onStage());
    if (!parked() && shot?.failed && shot.tune && tune.play) {
      tune = { ...tune, play: false };
      tapped();
    }
    const set = staged()?.tune;
    show(tapSound, !!set && tune.sound === "blocked");
    fitSound();
    const key = set ? onStage() + tune.play + tune.sound + tune.since : "";
    if (key === tuned) return;
    tuned = key;
    const mine = onStage();
    const heard = (/** @type {Tune} */ next) => {
      // A late answer for an item no longer on stage, or while parked, is not this one's.
      if (parked() || onStage() !== mine) return;
      tune = next;
      tuned = "";
      play();
      tapped();
    };
    set?.(tune, heard, now);
  }

  // The gesture sound, and a play refused even muted, need; the video's own events then report it.
  tapSound.addEventListener("click", () => staged()?.sound?.());

  return {
    tune: () => tune,
    /** What the next `play` asks for; an item starts waiting for Play, its sound tried again. @param {Tune} [to] */
    ask(to = { ...TUNE }) {
      tune = to;
    },
    /** The next `play` sets the film even where nothing changed: it was moved, replaced or stilled. */
    forget() {
      tuned = "";
    },
    staged,
    hush,
    hold,
    restartEnded,
    play,
  };
}
