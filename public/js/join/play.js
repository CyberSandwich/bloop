// A player's seat on the join page: the module on the stage, from this seat, in the card's place, and what the player does
// in it. With no module for a seat on the stage the card is back. Loaded with the first game (join/live.js).
/** @import {JoinView} from "../../../src/shared/contract/join.ts" */
/** @import {ErrorCode} from "../../../src/shared/protocol.ts" */
/** @import {Api} from "../core/api.js" */
import { createActs } from "../core/acts.js";
import { RECONNECTING } from "../core/copy-join.js";
import { openGame } from "../core/open-game.js";
import { styled } from "../core/sheet.js";
import { el, setText } from "../core/ui.js";
import { MODULES } from "../modules/index.js";

await Promise.all(["/css/module-box.css", "/css/play.css"].map(styled));

const NOT_SENT = "Not sent, try again";
/** A live socket that did not say what came of an act within this: it goes by a request too, and counts once. */
const CONFIRM_MS = 1500;

/** Null: the network lost it, and the next tap asks for it again. */
const question = () => import("../core/ask.js").catch(() => null);

/** @typedef {{ok: true, value: JoinView} | {ok: false, error: ErrorCode}} Acted */

/**
 * @param {{main: HTMLElement, api: Api, credential: string, send: (frame: {t: string, act: object}) => boolean,
 *   adopt: (view: JoinView) => void, refused: (code: ErrorCode) => void, refresh: () => void}} page
 *   `send`: by the live socket; false: there is none
 */
export function playing({ main, api, credential, send, adopt, refused, refresh }) {
  /** @type {NonNullable<Extract<JoinView, {paused: false}>["play"]> | null} */
  let play = null;
  let skew = 0;
  const now = () => Date.now() + skew;
  /** What stands on the page. @type {{item: string, name: string, on: ReturnType<typeof openGame>, acts: ReturnType<typeof createActs>} | null} */
  let shown = null;
  /** The owner's own part, in a game with no Screen, and the view it draws. @type {ReturnType<typeof import("./host.js").hosting> | null} */
  let host = null;
  /** @type {Extract<JoinView, {paused: false}> | null} */
  let latest = null;
  let away = false;
  /** The other side is free, and no move counts before somebody takes it. */
  let waits = false;
  /** The last act was given up. */
  let unsent = false;
  /** The act on its way by the socket: they go one at a time. @type {{seq: number, done: (acted: Acted) => void} | null} */
  let onWay = null;
  const area = el("div", { class: "module-area" });
  const line = el("p", { class: "play-line", role: "status" });
  /** What the module marks `data-often`, as on the owner's phone (core/remote-module.js). */
  const bar = el("div", { class: "module-bar" });
  /** The question on show, and the button it is about. @type {{about: HTMLButtonElement, stop: AbortController} | null} */
  let asking = null;
  /** The button whose question got its yes, while it is pressed. @type {HTMLButtonElement | null} */
  let sure = null;
  /** Before the button itself hears of it, a tap on one that carries a question (modules/view.d.ts, `player`). @param {Event} e */
  async function askFirst(e) {
    const about = /** @type {HTMLButtonElement | null} */ (/** @type {Element} */ (e.target).closest("[data-asks]"));
    if (!about || about === sure) return;
    e.stopPropagation();
    if (asking) return;
    asking = { about, stop: new AbortController() };
    const { signal } = asking.stop;
    const words = { title: about.dataset.asks ?? "", action: about.textContent ?? "", rose: true, signal };
    const m = await question();
    const yes = m && !signal.aborted && (await m.ask(words));
    asking = null;
    if (!m) {
      unsent = true;
      return say();
    }
    if (!yes || about.disabled || about.hidden) return;
    sure = about;
    about.click();
    sure = null;
  }
  bar.addEventListener("click", askFirst, true);
  /** The question goes with what it asks about. */
  function settled() {
    if (!shown || asking?.about.disabled || asking?.about.hidden) asking?.stop.abort();
  }
  const node = el("div", { class: "play" }, [area, line, bar]);
  const say = () => {
    const coded = host && latest?.duel?.shown;
    // By the board, where the module has a place for it (modules/view.d.ts, `player`); the code stands over the board.
    const place = coded || shown?.on.failed ? null : area.querySelector("[data-line]");
    if (place && line.parentNode !== place) place.prepend(line);
    else if (!place && line.parentNode !== node) area.after(line);
    const now = away ? RECONNECTING : unsent ? NOT_SENT : waits ? "Waiting for the other player" : "";
    setText(line, shown?.on.failed ? "The game didn't load, reload this page" : now);
  };

  /**
   * By the live socket, which no flood of requests from the same network stops; else, or with no word of it, by a request.
   * @param {{item: string, seq: number, act: unknown}} act @returns {Promise<Acted>}
   */
  async function deliver(act) {
    /** @type {Acted | null} */
    const acted = await new Promise((done) => {
      onWay = { seq: act.seq, done };
      if (send({ t: "act", act: { key: credential, ...act } })) setTimeout(done, CONFIRM_MS, null);
      else done(null);
    });
    onWay = null;
    return acted ?? api.post("/j/game", act, credential, true);
  }

  /** @param {{item: string, module: string}} game @param {number} seat */
  function start({ item, module }, seat) {
    const held = /** @type {const} */ ({ kind: "module", id: item, title: module, module });
    const acts = createActs({
      send: ({ seq, act }) => deliver({ item, seq, act }),
      game: () => play?.game ?? null,
      adopt,
      refused(code) {
        refused(code);
        if (!shown) return;
        // What stands is asked for: joining may be paused, or another item on the stage.
        refresh();
        unsent = true;
        say();
      },
      draw: () => on.draw(),
      now,
    });
    const on = openGame(held, "player", area, {
      view: () => ({ items: [held], shown: null, ...(play?.game && { game: play.game }) }),
      act: (act, done) => {
        unsent = false;
        say();
        acts.push({ do: "act", act }, done);
      },
      now,
      who: { role: "player", seat },
      changed() {
        const often = on.failed ? [] : area.querySelectorAll("[data-often]");
        bar.replaceChildren(...often, ...(host?.buttons ?? []));
        say();
      },
    });
    return { item, name: MODULES[module]?.name ?? module, on, acts };
  }

  async function own() {
    const at = shown;
    // The network lost the part: the next view asks for it again.
    const m = await import("./host.js").catch(() => null);
    if (!m || !at || at !== shown || host || !latest) return;
    host = m.hosting({ area, name: at.name, api, credential, adopt });
    bar.append(...host.buttons);
    host.draw(latest);
    say();
  }

  function close() {
    host?.stop();
    host = latest = null;
    shown?.acts.drop();
    shown?.on.stop();
    shown = null;
    unsent = false;
    settled();
    bar.replaceChildren();
    node.remove();
    document.body.classList.remove("is-playing");
  }

  return {
    /** @param {JoinView} view */
    show(view) {
      if (view.state !== "open" || view.paused) return close();
      waits = view.free;
      say();
      // A view without it says nothing of the game: the Screen did not answer.
      if (!view.play) return;
      // An answer older than what is on the page.
      if (play && view.play.v < play.v) return;
      play = view.play;
      skew = view.now - Date.now();
      const { game, seat } = play;
      if (!game) return close();
      if (shown?.item !== game.item) {
        close();
        main.append(node);
        document.body.classList.add("is-playing");
        shown = start(game, seat);
        // It comes with the game, so a tap with the line down still asks.
        void question();
      }
      shown.on.draw();
      settled();
      if (!view.duel?.host) return;
      latest = view;
      if (host) host.draw(view);
      else void own();
      say();
    },
    /** @param {string} now */
    link(now) {
      away = now !== "ok";
      say();
    },
    /** What came of an act by the socket. @param {{seq: number, view?: JoinView, code: ErrorCode}} frame */
    acted({ seq, view, code }) {
      if (onWay?.seq === seq) onWay.done(view ? { ok: true, value: view } : { ok: false, error: code });
    },
    stop: close,
  };
}
