// A question to everybody, on the join page: the module's view for an audience in the card's place, and this phone's answer
// on its way, whose "Sending" and "Received" the view's own card says. Loaded with the first question (join/live.js).
/** @import {JoinView} from "../../../src/shared/contract/join.ts" */
/** @import {ErrorCode} from "../../../src/shared/protocol.ts" */
/** @import {Api} from "../core/api.js" */
import { RECONNECTING } from "../core/copy-join.js";
import { openGame } from "../core/open-game.js";
import { styled } from "../core/sheet.js";
import { el, setText } from "../core/ui.js";

await Promise.all(["/css/module-box.css", "/css/play.css"].map(styled));

/** A live socket that did not confirm an answer within this, or was lost meanwhile: it goes by a request too. */
const CONFIRM_MS = 3000;
/** Between two tries of a request: a little later each time, and never all phones of a hall at once. */
const AGAIN_MS = 2000;
const AGAIN_MOST = 5;
/** Phones that do not know whether they answered ask within this, not all at once. */
const ASK_MS = 3000;
/** Refusals that pass: the network, a server that is down, too many at once. */
const PASSING = /** @type {readonly string[]} */ (["offline", "service_down", "internal", "rate_limited"]);

/** @typedef {NonNullable<Extract<JoinView, {paused: false}>["asked"]>} Asked */
/** @typedef {number[] | string} Answer */

const pause = (/** @type {number} */ ms) => new Promise((done) => setTimeout(done, ms));

/**
 * @param {{main: HTMLElement, api: Api, credential: string, send: (frame: {t: string, act: object}) => boolean, live: () => boolean,
 *   adopt: (view: JoinView) => void, refused: (code: ErrorCode) => void, refresh: () => void}} page
 *   `send`: by the live socket; false: there is none
 */
export function asking({ main, api, credential, send, live, adopt, refused, refresh }) {
  /** @type {Asked | null} */
  let asked = null;
  let skew = 0;
  /** This phone's answer and its number as the server last said it, for one round; undefined: it has not said. @type {{round: string, mine: Answer | null | undefined, seq: number}} */
  let known = { round: "", mine: undefined, seq: 0 };
  /** The answer on its way. @type {{round: string, answer: Answer} | null} */
  let sending = null;
  /** A try to send it got no answer. */
  let failed = false;
  /** What came of the last one: too late, or refused. */
  let word = "";
  let away = false;
  let slow = false;
  /** @type {{item: string, on: ReturnType<typeof openGame>} | null} */
  let shown = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const area = el("div", { class: "module-area" });
  const line = el("p", { class: "play-line", role: "status" });
  const bar = el("div", { class: "module-bar" });
  const node = el("div", { class: "play" }, [area, line, bar]);

  function words() {
    if (shown?.on.failed) return "The question didn't load, reload this page";
    if (sending) return away || failed ? "Not sent yet, trying again" : "";
    if (word) return word;
    if (away) return RECONNECTING;
    return slow && !asked?.open ? "Slow network, a question can take 15 seconds" : "";
  }
  const say = () => setText(line, words());
  function draw() {
    say();
    shown?.on.draw();
  }

  /**
   * Tried until the server's answer to it says what became of it, or another vote stands here: a view alone may be older
   * than an answer that still counted. @param {NonNullable<typeof sending>} mine
   */
  async function deliver(mine) {
    // Sent again it has the same number, unless this phone's other tab has used that one meanwhile.
    const act = () => ({ ...mine, seq: known.seq + 1 });
    if (send({ t: "act", act: { key: credential, ...act() } }))
      for (let ms = 0; ms < CONFIRM_MS && live(); ms += 100) await pause(100);
    for (let tries = 1; sending === mine; tries += 1) {
      const res = await api.post("/j/answer", act(), credential, true);
      if (sending !== mine) return;
      if (res.ok) {
        adopt(res.value);
        // It holds another answer than this one: closed before it came.
        if (sending === mine && !asked?.open) ended("Too late, voting is closed");
        continue;
      }
      if (!PASSING.includes(res.error)) {
        ended("Not sent, try again");
        refused(res.error);
        return refresh();
      }
      failed = true;
      say();
      await pause(AGAIN_MS * Math.min(tries, AGAIN_MOST) * (0.5 + Math.random()));
    }
  }
  /** @param {string} what */
  function ended(what) {
    sending = null;
    word = what;
    draw();
  }

  /** @param {Asked} first */
  function start({ item, module }) {
    const held = /** @type {const} */ ({ kind: "module", id: item, title: module, module });
    const on = openGame(held, "audience", area, {
      view: () => ({
        items: [held],
        shown: null,
        ...(asked && {
          game: {
            item: asked.item,
            version: asked.version,
            state: { ...asked.state, mine: known.mine ?? null, sending: !!sending },
          },
        }),
      }),
      act(answer) {
        if (!asked || sending) return;
        sending = { round: asked.round, answer: /** @type {Answer} */ (answer) };
        word = "";
        failed = false;
        void deliver(sending);
        draw();
      },
      now: () => Date.now() + skew,
      who: { role: "audience", seat: 0 },
      changed() {
        bar.replaceChildren(...(on.failed ? [] : area.querySelectorAll("[data-often]")));
        say();
      },
    });
    return { item, on };
  }

  function close() {
    clearTimeout(timer);
    shown?.on.stop();
    shown = null;
    sending = asked = null;
    word = "";
    bar.replaceChildren();
    node.remove();
    document.body.classList.remove("is-asked");
  }

  /** @param {Asked} next */
  function hear(next) {
    const other = next.round !== known.round;
    // An answer older than what is on the page still says what is stored.
    if (asked && next.v < asked.v && other) return;
    const { round, mine, seq = 0 } = next;
    if (other || (mine !== undefined && seq >= known.seq)) known = { round, mine, seq };
    if (other) {
      // Whether it counted in the vote it was for is not known here.
      word = sending ? "Voting has moved on" : "";
      sending = null;
    }
    if (!asked || next.v >= asked.v) asked = next;
    if (sending && JSON.stringify(known.mine) === JSON.stringify(sending.answer)) sending = null;
    clearTimeout(timer);
    // Somebody answered already, and it may have been this phone, before a reload.
    if (known.mine === undefined && next.begun) timer = setTimeout(refresh, Math.random() * ASK_MS);
  }

  return {
    /** @param {JoinView} view */
    show(view) {
      if (view.state !== "open" || view.paused || !view.asked) return close();
      skew = view.now - Date.now();
      hear(view.asked);
      if (!asked) return;
      if (shown?.item !== asked.item) {
        shown?.on.stop();
        main.append(node);
        document.body.classList.add("is-asked");
        shown = start(asked);
      }
      draw();
    },
    /** @param {string} now @param {boolean} polls the socket is down, and new questions come by a slow poll */
    link(now, polls) {
      away = now !== "ok";
      slow = polls;
      say();
    },
    stop: close,
  };
}
