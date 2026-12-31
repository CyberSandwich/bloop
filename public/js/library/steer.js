// What plays in the large view's box, worked from outside it: a film, or a video site's player by the messages that site
// takes (YouTube's and Vimeo's player APIs, and player.js, which Loom speaks, without their scripts). TED's takes none. Its own controls keep working: what they do is read back.

/** @typedef {{play: boolean, sound: boolean, blocked?: boolean, time: number, length: number}} Playing `blocked`: the browser holds its sound until a press; `time`: where it is, `length`: how long, s; 0: not known yet */
/** @typedef {{node: HTMLElement, state: () => Playing, set: (want: {play?: boolean, sound?: boolean}) => void, seek: (seconds: number) => void, end: () => void}} Film */

/** @param {string} method @param {unknown} [value] */
const loom = (method, value) => ({
  context: "player.js",
  version: "0.0.11",
  method,
  value,
  listener: method,
});
const command = (/** @type {string} */ func, /** @type {unknown[]} */ args = []) => ({ event: "command", func, args });

/**
 * By the player's origin: what asks it to report, what works it, and what one of its messages says.
 * @type {Record<string, {hello: object[], play: (on: boolean) => object, sound: (on: boolean) => object, seek: (seconds: number) => object, read: (said: any) => Partial<Playing>, length?: object, ask?: object}>} `length`: asked until it knows; `ask`: what it does not report by itself, asked with each time it does
 */
const SITES = {
  "https://www.youtube-nocookie.com": {
    hello: [{ event: "listening", id: 1, channel: "widget" }],
    play: (on) => command(on ? "playVideo" : "pauseVideo"),
    sound: (on) => command(on ? "unMute" : "mute"),
    seek: (seconds) => command("seekTo", [seconds, true]),
    read: ({ info }) => ({
      // 1 plays, 3 fetches what it is about to play.
      ...(typeof info?.playerState === "number" && { play: info.playerState === 1 || info.playerState === 3 }),
      ...(typeof info?.muted === "boolean" && { sound: !info.muted }),
      ...(typeof info?.currentTime === "number" && { time: info.currentTime }),
      ...(info?.duration > 0 && { length: info.duration }),
    }),
  },
  "https://player.vimeo.com": {
    hello: [
      ...["play", "pause", "ended", "volumechange", "timeupdate"].map((value) => ({
        method: "addEventListener",
        value,
      })),
    ],
    length: { method: "getDuration" },
    play: (on) => ({ method: on ? "play" : "pause" }),
    sound: (on) => ({ method: "setMuted", value: !on }),
    seek: (value) => ({ method: "setCurrentTime", value }),
    read: ({ event, data, method, value }) => ({
      ...(event === "play" && { play: true }),
      ...((event === "pause" || event === "ended") && { play: false }),
      ...(typeof data?.muted === "boolean" && { sound: !data.muted }),
      ...(typeof data?.seconds === "number" && { time: data.seconds }),
      ...(method === "getDuration" && value > 0 && { length: value }),
    }),
  },
  "https://www.loom.com": {
    hello: [
      ...["play", "pause", "ended", "timeupdate"].map((value) => loom("addEventListener", value)),
      loom("getMuted"),
    ],
    length: loom("getDuration"),
    play: (on) => loom(on ? "play" : "pause"),
    sound: (on) => loom(on ? "unmute" : "mute"),
    seek: (seconds) => loom("setCurrentTime", seconds),
    ask: loom("getMuted"),
    read: ({ event, value }) => ({
      ...(event === "play" && { play: true }),
      ...((event === "pause" || event === "ended") && { play: false }),
      ...(event === "getMuted" && { sound: !value }),
      ...(event === "timeupdate" && typeof value?.seconds === "number" && { time: value.seconds }),
      ...(event === "getDuration" && value > 0 && { length: value }),
    }),
  },
};

/** How often a player is asked to report until it does, ms, and how many times. */
const ASK = { every: 250, times: 60 };
/** A player that has not started by then was refused by the browser and is not merely slow, ms: with sound it wants a press inside it. */
const REFUSED = 4000;
/** This far from where playing on would have brought it, a player is somewhere else, s. */
const MOVED = 1;

/** @param {HTMLIFrameElement} node @param {() => void} changed @returns {Film | null} null: this site takes no messages */
function steerFrame(node, changed) {
  const { origin } = new URL(node.src);
  const site = SITES[origin];
  if (!site) return null;
  /** @type {Playing} */
  const state = { play: false, sound: true, time: 0, length: 0 };
  /** Where it starts once it is played: a player that has not started would start at a seek. @type {number | null} */
  let cue = null;
  let started = false;
  /** What was asked before the player answered. @type {object[]} */
  let early = [];
  let ready = false;
  let asked = 0;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let refused;
  const post = (/** @type {object} */ said) => node.contentWindow?.postMessage(JSON.stringify(said), origin);
  const send = (/** @type {object} */ said) => (ready ? post(said) : early.push(said));
  /** It was last told to play. */
  let told = false;
  /** When it said where it is, by this page's clock, ms. */
  let at = Date.now();
  /** Told to play, one that hears it and does not start was refused: it starts without sound then, and Sound says so. */
  const watch = () => {
    clearTimeout(refused);
    if (!told || !ready) return;
    refused = setTimeout(() => {
      if (state.play) return;
      state.blocked = state.sound;
      send(site.sound(false));
      send(site.play(true));
    }, REFUSED);
  };
  const asking = setInterval(() => {
    if (++asked > ASK.times || (ready && (state.length || !site.length))) return clearInterval(asking);
    if (!node.isConnected) return;
    for (const said of ready && site.length ? [site.length] : site.hello) post(said);
  }, ASK.every);
  const heard = (/** @type {MessageEvent} */ e) => {
    if (e.origin !== origin || e.source !== node.contentWindow) return;
    /** @type {unknown} */
    let said = e.data;
    try {
      if (typeof said === "string") said = JSON.parse(said);
    } catch {
      return;
    }
    if (!said || typeof said !== "object") return;
    if (!ready) {
      ready = true;
      // Its first word may be its own "ready", before it was asked anything.
      for (const one of [...site.hello, ...early]) post(one);
      early = [];
      watch();
    }
    const was = { ...state };
    const news = site.read(said);
    Object.assign(state, news);
    if (site.ask && news.time !== undefined) post(site.ask);
    started ||= state.play;
    if (state.sound) state.blocked = false;
    // Elsewhere than playing on would have brought it: a drag on its own line, or a wait for the network.
    let moved = false;
    if (news.time !== undefined) {
      const [before, now] = [at, Date.now()];
      at = now;
      moved = Math.abs(news.time - was.time - (was.play ? (now - before) / 1000 : 0)) > MOVED;
    }
    if (moved || was.play !== state.play || was.sound !== state.sound || was.length !== state.length) changed();
  };
  addEventListener("message", heard);
  return {
    node,
    state: () => (cue === null ? state : { ...state, time: cue }),
    set({ play, sound }) {
      // Silent first: a browser may refuse to start one that is heard.
      if (sound !== undefined) send(site.sound(sound));
      if (play === undefined) return;
      if (play && cue !== null) {
        send(site.seek(cue));
        cue = null;
      }
      send(site.play(play));
      told = play;
      watch();
    },
    seek(seconds) {
      if (started) send(site.seek(seconds));
      else cue = seconds || null;
    },
    end() {
      clearInterval(asking);
      clearTimeout(refused);
      removeEventListener("message", heard);
    },
  };
}

/** @param {HTMLVideoElement} node @param {() => void} changed @returns {Film} */
function steerVideo(node, changed) {
  const over = new AbortController();
  for (const type of ["play", "pause", "volumechange", "durationchange"])
    node.addEventListener(type, changed, { signal: over.signal });
  return {
    node,
    state: () => ({
      play: !node.paused,
      sound: !node.muted,
      time: node.currentTime,
      length: Number.isFinite(node.duration) ? node.duration : 0,
    }),
    set({ play, sound }) {
      if (sound !== undefined) node.muted = !sound;
      if (play === false) node.pause();
      // Refused or interrupted, it stays as it is, and the button says so.
      else if (play) node.play().catch(() => {});
    },
    seek(seconds) {
      node.currentTime = seconds;
    },
    end: () => over.abort(),
  };
}

/** What works the film among a box's nodes; null where there is none, or none that can be worked. @param {Node[]} nodes @param {() => void} changed it plays, pauses, its sound does, or it went somewhere else */
export function steer(nodes, changed) {
  for (const node of nodes) {
    if (node instanceof HTMLVideoElement) return steerVideo(node, changed);
    if (node instanceof HTMLIFrameElement) return steerFrame(node, changed);
  }
  return null;
}
