// For a module that people join from their own phones, on its owner's: the code on the Screen shown and hidden, how many are
// in, and every seat emptied, of a game its sides alone. Loaded with the first such module (core/remote-module.js), whose row and More they stand in.
/** @import {JoinTally} from "../../../src/shared/contract/join.ts" */
/** @import {Api} from "./api.js" */
import { MINUTE_MS } from "../shared/units.js";
import { refusedToast } from "./lazy.js";
import { toast, untoast } from "./toast.js";
import { el, setText, show } from "./ui.js";

/** While people may still come in, the count is read again this often. */
const READ_MS = 3000;

/**
 * @param {Api} api @param {string | null} pid
 * @param {{area: HTMLElement, bar: HTMLElement, undo: HTMLButtonElement, stays?: (() => boolean) | undefined}} page `area`: a `data-rare`
 *   button in it is a row of More; `bar`: the row in view, with `undo` in it; `stays`: people come at any time, and the
 *   module has a button of its own in the row all along: the code stands there too while this says there is room, else
 *   behind More, and Undo gives way to both
 */
export function seatsBar(api, pid, { area, bar, undo, stays }) {
  /** Null: this session has no audience (a guest's), or it is not known yet. @type {JoinTally | null} */
  let tally = null;
  /** The server has answered: until then each draw asks. */
  let known = false;
  /** One act at a time: the answer to the one before says what the next one means. */
  let busy = false;
  let over = false;
  /** A hidden code lets people in for a minute more. */
  let until = 0;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;

  /** Emptying a hall throws everybody out: it asks first, and the end of this view closes the question. */
  const gone = new AbortController();

  const button = (/** @type {() => void} */ press) => {
    const b = el("button", { class: "btn secondary", type: "button", "data-rare": "" });
    b.addEventListener("click", press);
    return b;
  };
  const code = button(() => void run(tally?.shown ? "hide" : "show"));
  const empty = button(() => void (tally?.players ? run("players") : askEmpty()));
  code.setAttribute("data-icon", "code");
  empty.setAttribute("data-icon", "seats");
  area.append(code, empty);

  function draw() {
    const { shown = null, seats = 0, taken = 0, open = false, players = false } = tally ?? {};
    setText(code, shown ? "Hide Code" : "Show Code");
    show(code, !!shown || (open && taken < seats));
    setText(empty, players ? "New Players" : `Empty All (${taken} of ${seats})`);
    show(empty, taken > 0);
    // Emptying a hall throws everybody out; a game's sides only change hands.
    empty.setAttribute("data-danger", String(!players));
    code.disabled = empty.disabled = busy;
    // Before the first step there is nothing to undo, and people are still to come: the code has Undo's place in the row.
    // Not beside a button of the module's own (Resume in a saved game): on a phone of 320 px its words would not fit.
    const room = stays?.();
    const first = room ?? (undo.disabled && !bar.querySelector("[data-often]:not([hidden])"));
    if (first !== (code.parentNode === bar)) first ? bar.prepend(code) : empty.before(code);
    show(undo, room === undefined ? !first || !!code.hidden : room && !!code.hidden);
  }

  /** @param {Awaited<ReturnType<typeof read>>} res */
  function heard(res) {
    if (over) return;
    if (res.ok || res.error === "wrong_state" || res.error === "unauthorized") {
      known = true;
      tally = res.ok ? res.value : null;
    }
    if (tally?.shown) until = Date.now() + MINUTE_MS;
    draw();
    clearTimeout(timer);
    if (tally && Date.now() < until) timer = setTimeout(again, READ_MS);
  }
  const read = () => api.get("/api/join", pid);
  /** The read on its way. @type {Promise<void> | null} */
  let asking = null;
  /** Asked for again while an answer was on its way, which may be older. */
  let more = false;
  /** @returns {Promise<void> | undefined} until the answer is as new as this call */
  function again() {
    more = !!asking;
    if (busy) return;
    asking ??= reads().finally(() => {
      asking = null;
    });
    return asking;
  }
  async function reads() {
    let res = await read();
    while (more && !over) {
      more = false;
      res = await read();
    }
    if (!busy) heard(res);
  }

  async function askEmpty() {
    // As many as sit now: the count stands still once the code is hidden.
    const [parts] = await Promise.all([import("./ask.js").catch(() => null), again()]);
    if (!parts) return toast({ title: "Nobody Left", body: "Tap it again", tone: "error" });
    const { taken = 0 } = tally ?? {};
    if (over || !taken || tally?.players) return;
    const action = "Empty All";
    const line = `${taken} ${taken === 1 ? "person leaves" : "people leave"}, and can come back with the code`;
    const said = await parts.ask({ title: "Empty All?", line, action, rose: true, signal: gone.signal });
    if (said) await run("empty");
  }

  /** The last refusal: it stands until the next act, here or in the module. @type {object} */
  let told = {};
  /** @param {"show" | "hide" | "empty" | "players"} act */
  async function run(act) {
    if (busy) return;
    busy = true;
    untoast(told);
    draw();
    const res = await api.post("/api/join", { act }, pid, true);
    busy = false;
    if (!res.ok && !over) {
      const t = refusedToast(res.code === "join_paused" ? "Joining Is Paused" : "Code Unchanged", res.error);
      told = t;
      toast(t);
    }
    // After a refusal, what stands is asked for: half of the act may have been done.
    heard(res.ok ? res : await read());
  }

  return {
    /** From when the module is on the stage by the server's word too: before, there are no seats to ask for. */
    draw() {
      draw();
      // While nobody is in, a vote that opens brings the code up by itself.
      if (!known || (stays && tally && !tally.shown && !tally.taken)) void again();
    },
    /** More has opened: who sat down since the last count is told by nobody else. Resolves once the buttons are right. */
    fresh: async () => void (await (tally ? again() : asking)),
    acted: () => untoast(told),
    stop() {
      over = true;
      untoast(told);
      gone.abort();
      clearTimeout(timer);
    },
  };
}
