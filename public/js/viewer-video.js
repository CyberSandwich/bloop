// A guest video on the stage; every choice here is design.md section 7, Video.
/** @import {Shot, Tune} from "./viewer-media.js" */
import { el } from "./core/ui.js";
import { filmClock } from "./viewer-clock.js";

export const METADATA_MS = 15_000;
/** A film told to start this long before its page asked for it, or later, ms, was waited for: it starts there, not further on. */
const LEAD_MS = 5000;

/**
 * Ready at the metadata, not canplay: iOS may buffer nothing before Play.
 * @param {Shot} shot
 * @param {string} url
 * @param {(shot: Shot) => void} onChange never after stop
 */
export function roll(shot, url, onChange) {
  const video = el("video", {
    src: url,
    controls: "",
    playsinline: "",
    preload: "auto",
    controlslist: "nodownload nofullscreen noremoteplayback noplaybackrate",
    disablepictureinpicture: "",
    disableremoteplayback: "",
  });
  let live = true;
  const asked = Date.now();
  let begun = false;
  const clock = filmClock(() => video.currentTime);
  shot.place = clock.place;
  shot.over = () => video.ended;
  shot.rest = () => {
    video.onplay = video.onpause = video.onvolumechange = null;
    video.pause();
  };
  shot.sound = () => {
    video.muted = false;
    if (video.paused) video.play().catch(() => {});
  };
  /** The command it was last set to: an answer to one before says nothing. @type {Tune | null} */
  let latest = null;
  const fail = () => {
    shot.ready = false;
    shot.failed = true;
  };
  const late = setTimeout(() => {
    if (!live) return;
    fail();
    onChange(shot);
  }, METADATA_MS);
  const on = (/** @type {string} */ type, /** @type {() => void} */ then) =>
    video.addEventListener(
      type,
      () => {
        if (!live) return;
        clearTimeout(late);
        then();
        onChange(shot);
      },
      { once: true },
    );
  on("loadedmetadata", () => {
    // No picture: audio alone, or a codec this engine cannot draw.
    if (!video.videoWidth || !video.videoHeight) return fail();
    shot.ratio = video.videoWidth / video.videoHeight;
    shot.ready = true;
  });
  on("error", fail);
  shot.node = video;
  /**
   * Sound first; where the browser holds it (no tap on the page yet) muted, so it reports blocked, and refused even
   * muted (a policy that blocks all autoplay) paused, so it reports blocked and not playing. Only the screen's own
   * hand (user activation, the end) reports a change: a command's play() and pause() have no activation. With no
   * UserActivation API every event counts, as in screen.js; a command's own events repeat its state, reporting nothing.
   * It goes to the place the phone or the server's clock has (VID-06); its own place is told only when it knows more: a
   * length, a drag on its own line, a start or a wait that took long. Never by a timer.
   * @param {Tune} want @param {(next: Tune) => void} retune @param {() => number} now the server's clock
   */
  shot.tune = (want, retune, now) => {
    const long = () => (Number.isFinite(video.duration) ? video.duration : undefined);
    latest = want;
    const { held, spot, there } = clock.follow(want, now);
    const tell = (/** @type {Tune} */ next) => {
      retune({ play: next.play, sound: next.sound, time: clock.place(next.play), length: long() });
    };
    video.onplay =
      video.onpause =
      video.onvolumechange =
        () => {
          const sound = !video.muted ? "on" : want.sound === "on" ? "off" : want.sound;
          if (!video.ended && !(navigator.userActivation?.isActive ?? true)) return;
          if (!video.paused !== want.play || sound !== want.sound) tell({ play: !video.paused, sound });
        };
    // Once off the stage (`rest`) it says nothing of its place either.
    const check = () => {
      if (video.onplay && long() && (held || want.length !== long() || !there())) tell(want);
    };
    video.onseeked = video.onplaying = video.ondurationchange = check;
    const waited = !begun && (want.since ?? 0) > now() - (Date.now() - asked) - LEAD_MS;
    begun = true;
    const to = spot();
    if (to !== undefined && !there()) video.currentTime = (waited ? want.time : to) ?? 0;
    video.muted = want.sound !== "on";
    if (!want.play) {
      video.pause();
      return check();
    }
    // An interrupted play() (a pause, the end) is no refusal.
    video
      .play()
      .catch(
        (e) =>
          e.name === "NotAllowedError" &&
          latest === want &&
          tell(video.muted ? { play: false, sound: "blocked" } : { ...want, sound: "blocked" }),
      );
    check();
  };
  // Emptied, it stops reading and frees the decoder.
  shot.stop = () => {
    live = false;
    clearTimeout(late);
    video.removeAttribute("src");
    video.load();
  };
}
