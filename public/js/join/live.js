// What the join page needs once a code let it look: the live channel, the game of a player's seat (join/play.js), the
// question to everybody (join/ask.js), and the display kept on in a seat. Lazy (join.js).
/** @import {JoinView} from "../../../src/shared/contract/join.ts" */
/** @import {ErrorCode} from "../../../src/shared/protocol.ts" */
/** @import {ChannelOptions} from "../types.js" */
import { keepAwake } from "../core/awake.js";
import { openChannel } from "../core/channel.js";
import { reloadButton } from "../core/reload.js";
import { refOf } from "../core/store.js";
import { byId, el, wsUrl } from "../core/ui.js";
import { noteEnd } from "./old-seat.js";

/** A hall that lost its sockets in one moment comes back over this long. */
const HALL_SPREAD_MS = 5000;

/** An audience without sockets asks this often: hundreds of phones, and `RL_SEAT` leaves a second tab and a reload room. */
const POLL_MS = 15_000;
/** A player without sockets waits for the other's move, and has a limit of their own (`RL_PLAY`). */
const PLAY_POLL_MS = 3000;

export const display = keepAwake(navigator.wakeLock, document);

/**
 * What stands in the card's place. `polls`: the socket is down, and what is new comes by a poll.
 * `acted`: what came of an act by the socket.
 * @typedef {{show: (view: JoinView) => void, link: (now: string, polls: boolean) => void, stop: () => void,
 *   acted?: (frame: {seq: number, view?: JoinView, code: ErrorCode}) => void}} Part
 */

/** @param {string} credential the pass, or the seat's key @param {Pick<ChannelOptions, "api" | "onView" | "onError" | "onLink">} page */
export function follow(credential, page) {
  /** This seat played once: its views come from the player's own address from then on. */
  let player = false;
  let over = false;
  let link = "ok";
  /** @type {JoinView | null} */
  let last = null;
  const io = {
    main: byId("main"),
    api: page.api,
    credential,
    send: (/** @type {{t: string, act: object}} */ frame) => channel.send(frame),
    live: () => channel.live(),
    adopt: show,
    refused: page.onError,
    refresh: () => void channel.refresh(),
  };

  /**
   * Loaded with the first view that has something for it.
   * @param {"play" | "asked"} what @param {string} name @param {() => Promise<Part>} load
   */
  function part(what, name, load) {
    /** @type {Part | null} */
    let on = null;
    let loading = false;
    /** The last view with something for it: what comes while it loads may say nothing of it. @type {JoinView | null} */
    let held = null;
    /** Its words while it has not loaded, under the card. @type {HTMLElement[]} */
    let lost = [];
    const wanted = (/** @type {JoinView | null} */ view) => view?.state === "open" && !view.paused && !!view[what];
    function clear() {
      for (const node of lost) node.remove();
      lost = [];
    }
    function sayLost() {
      // Offline the card says so, and a reload would lose the page.
      if (over || lost.length || !wanted(last) || navigator.onLine === false) return;
      lost = [
        el("p", { class: "body", role: "alert" }, [`The ${name} didn't load`]),
        el("div", { class: "actions" }, [reloadButton()]),
      ];
      byId("step").append(...lost);
    }
    return {
      /** @param {JoinView} view */
      show(view) {
        if (on) return on.show(view);
        if (!wanted(view)) return clear();
        held = view;
        if (loading) return;
        loading = true;
        load().then(
          (made) => {
            clear();
            if (over) return;
            on = made;
            on.link(link, !channel.live());
            if (held) on.show(held);
            if (last && last !== held) on.show(last);
          },
          // The network lost the part, or a release replaced it: the next view asks for it again.
          () => {
            loading = false;
            sayLost();
          },
        );
      },
      link: () => on?.link(link, !channel.live()),
      acted: (/** @type {Parameters<NonNullable<Part["acted"]>>[0]} */ frame) => on?.acted?.(frame),
      stop() {
        clear();
        on?.stop();
      },
    };
  }
  const parts = [
    part("play", "game", () => import("./play.js").then((m) => m.playing(io))),
    part("asked", "question", () => import("./ask.js").then((m) => m.asking(io))),
  ];

  /** @param {JoinView} view */
  function show(view) {
    last = view;
    if (view.state === "open" && !view.paused) noteEnd(credential, view.endsAt);
    page.onView(view);
    if (over) return;
    player ||= view.state === "open" && !view.paused && !!view.play;
    for (const one of parts) one.show(view);
  }

  const channel = openChannel({
    ...page,
    url: wsUrl(`/j/ws?ref=${refOf(credential)}`),
    get statePath() {
      return player ? "/j/game" : "/j/state";
    },
    credential,
    helloKey: "key",
    spread: HALL_SPREAD_MS,
    get pollMs() {
      return player ? PLAY_POLL_MS : POLL_MS;
    },
    connect: (url) => new WebSocket(url),
    onView: show,
    onFrame(frame) {
      if (frame.t === "acted") for (const one of parts) one.acted(frame);
    },
    onLink(now) {
      link = now;
      page.onLink(now);
      for (const one of parts) one.link();
    },
  });
  // A page kept for Back would hold its socket; back on show, it loads anew (join.js, `reloadOnRestore`).
  addEventListener("pagehide", channel.stop);
  return {
    ...channel,
    stop() {
      over = true;
      channel.stop();
      for (const one of parts) one.stop();
    },
  };
}
