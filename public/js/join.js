// Joining a session (/j/<code>): opening the page only looks; Join takes the seat (CROWD-07), under a nickname that may be
// left empty. The seat and what the server is asked are join/seat.js, the words core/copy-join.js. The live half
// (join/live.js), what is on the stage (join/stage.js), a refused nickname (join/nickname.js), the dead ends (join/ends.js)
// and how the cards give way (join/dress.js) load after the first paint, so a hall's phones are asked for little at first.
import { createApi } from "./core/api.js";
import { GAME, NAME_REFUSED, PLAIN_END, playingAs, READY, RECONNECTING, SEATED } from "./core/copy-join.js";
import { byId, focusTitle, isFramed, reloadOnRestore, setText, show, within } from "./core/dom.js";
import { pidStore } from "./core/store.js";
import { joinSeat } from "./join/seat.js";
import { joinCode, joinLink } from "./shared/join.js";

/** @import {JoinStage, JoinView} from "../../src/shared/contract/join.ts" */
/** @import {JoinWords} from "./core/copy-join.js" */
/** @import {Way} from "./join/seat.js" */

/** Phones the server told to wait ask again spread over this long, and as much later each time, up to six times it. */
const SPREAD_MS = 5000;
/** What is said waits this long for the part that says it well. */
const PART_WAIT_MS = 2000;

// Refusals the table of codes does not hold, named so that each keeps its own words.
const api = createApi({ extra: { join_limited: true, join_paused: true } });
const seat = joinSeat({ api, store: pidStore() });

const card = byId("card");
const head = byId("head");
const title = byId("title");
const line = byId("line");
const terms = byId("terms");
const go = /** @type {HTMLButtonElement} */ (byId("go"));
const scan = byId("scan");
const form = byId("named");
const field = /** @type {HTMLInputElement} */ (byId("nickname"));
const enters = /** @type {HTMLButtonElement} */ (byId("join"));

/** What stands after `/j/`: a join code however it was typed, or a link's tail. */
const typed = location.pathname.split("/")[2];
const code = joinCode(typed ?? "") ?? joinLink(typed ?? "");

const words = import("./join/ends.js").then(async (m) => {
  await m.ready;
  return m;
});
/** What draws a dead end and its words; null, and one shows in plain words, while they did not come in time. */
const ends = within(words, PART_WAIT_MS);
/** Stands the cards as the window allows, once that part is in. */
let arrange = () => {};
import("./join/dress.js")
  .then((m) => {
    arrange = m.arrange;
    arrange();
  })
  .catch(() => {});
/** @type {Promise<typeof import("./join/live.js") | null> | null} */
let half = null;
/** The state drawn last: a dead end that waited for its words gives way to a later one. */
let turn = 0;
/** The live half; one that did not load is asked for again the next time. */
const live = () =>
  (half ??= import("./join/live.js").catch(() => {
    half = null;
    return null;
  }));

/** @type {ReturnType<typeof import("./join/live.js").follow> | null} */
let channel = null;
/** The credential the channel is for, also while it still loads. @type {string | null} */
let followed = null;
/** The seat shows: the display stays on. */
let seated = false;
/** The nickname's field shows, and the line says what one joins. */
let named = false;
/** What one joins, in words; "" for nothing on the stage. */
let joins = "";
/** What the last view had on the stage. @type {JoinStage | undefined} */
let stage;
/** This page led to a friend's game, whose link never opens again once the seat is taken. */
let friend = false;
/** What stands under the title while the network is there. */
let steady = "";
/** What the button does in the state that shows. */
let act = () => {};
/** A question is on its way, and a view that comes meanwhile is older than its answer. */
let busy = false;
/** Such a view came, and none since. */
let missed = false;
/** Refusals in a row that said to wait. */
let waits = 0;
/** What asks again by itself after one; a card that is back takes its place. @type {ReturnType<typeof setTimeout> | undefined} */
let later;

byId("no-script").remove();

/** What stands under the title. @param {string} text @param {boolean} [long] a name of any length: cut to its row, whole in its title */
function write(text, long = false) {
  setText(line, text);
  line.classList.toggle("is-name", long);
  line.title = long ? text : "";
}

/** @param {boolean} on */
function hold(on) {
  busy = go.disabled = enters.disabled = on;
}

/** @param {JoinWords} words @param {() => void} [next] what the button does */
function draw(words, next = () => {}) {
  const changed = title.textContent !== words.title;
  // Whoever types goes on typing: the field and what it holds are never touched here.
  const typing = !!words.named && document.activeElement === field;
  named = !!words.named;
  // A card's head, or a dead end's words: the same title and line in both.
  head.className = words.face ? "head msg-face" : "head";
  setText(title, words.title);
  steady = named ? joins : words.line;
  write(steady, named || words.long);
  show(form, named);
  show(terms, named);
  show(go, !!words.go);
  show(scan, !!words.scan);
  setText(go, words.go ?? "");
  hold(busy);
  act = next;
  seated = words.title === SEATED.title;
  if (seated || half) void live().then((m) => m?.display.hold(seated));
  arrange();
  if (changed && !typing) focusTitle(title);
}

/** The words and the icon of what one joins: they come, go and lose a title while people wait. @param {JoinStage | undefined} next */
function wear(next) {
  // Nothing before and nothing now: the page's own icon stands.
  if (!stage && !next) return;
  stage = next;
  import("./join/stage.js").then(
    (m) => {
      if (stage !== next) return;
      joins = m.wear(next);
      if (!named) return;
      steady = joins;
      write(steady, true);
    },
    // The next view asks for it again.
    () => {},
  );
}

/** A dead end, or a side to take from a seat. @param {string} why @param {() => void} [again] */
async function end(why, again) {
  // Nor does a second try go on behind another end: it would take a place there unasked.
  clearTimeout(later);
  // Nobody plays from a seat without the words for it, however late: that one is in meanwhile.
  const side = why === "side";
  if (side && !seated) on(SEATED);
  const mine = ++turn;
  /** @param {Awaited<typeof ends>} got */
  const say = (got) => {
    if (mine !== turn || (side && !got)) return;
    const said = got?.endWords(friend && why === "session_full" ? "code_unknown" : why) ?? PLAIN_END;
    // The line first: the part makes the address in it a link.
    setText(line, said.line);
    got?.message(card, said.face, head);
    draw(said, again);
  };
  const got = await ends;
  say(got);
  // Still on show once its own words are there: it says them.
  if (!got) words.then(say, () => {});
}

/** One of the working states. @param {JoinWords} said @param {() => void} [next] */
function on(said, next) {
  // The tap is the person's again: nothing sends a nickname half typed.
  clearTimeout(later);
  const mine = ++turn;
  draw(said, next);
  // A working state never waits for the drawing part.
  words.then(
    (m) => {
      if (mine !== turn) return;
      m.message(card, null, head);
      arrange();
    },
    () => {},
  );
}

function leave() {
  channel?.stop();
  channel = followed = null;
}

/** @param {string} error @param {() => void} again */
function refused(error, again) {
  // Nothing more comes for a pass whose code is gone, and a reload asks nothing of a dead one.
  if (error === "pairing_invalid" || error === "screen_gone" || error === "code_unknown") {
    leave();
    history.replaceState(null, "", "/j");
  }
  void end(error, again);
  if (error === "rate_limited") {
    later = setTimeout(again, (waits + Math.random()) * SPREAD_MS);
    waits = Math.min(waits + 1, 5);
  } else waits = 0;
}

/** The credential opens nothing any more. @param {string} credential @param {string} error */
function dead(credential, error) {
  seat.forget(credential);
  refused(error, enter);
}

/** No seat was taken and the pass still works: the card stays, or is back after a dead end, and asks for another nickname. */
async function renamed() {
  waits = 0;
  hold(false);
  if (!named) on(friend ? GAME : READY, join);
  // What came meanwhile was left to an answer with a view, and this one had none.
  if (missed) void channel?.refresh();
  const tried = field.value;
  const m = await within(import("./join/nickname.js"), PART_WAIT_MS);
  // Said too late: another nickname is on its way, or the card is gone.
  if (!named || busy || field.value !== tried) return;
  field.focus();
  if (!m) return write(NAME_REFUSED);
  m.refuse(tried);
}

/** @param {string} credential whose view it is @param {JoinView} view */
function onView(credential, view) {
  missed = busy;
  if (busy) return;
  if (view.state === "ended") return dead(credential, "screen_gone");
  if (view.paused) return void end("join_paused", look);
  wear(view.stage);
  friend ||= !!view.duel;
  // In a seat, and a side of the game on the stage is free too: one more tap.
  if (view.seated) view.side && code ? void end("side", play) : on(view.name ? playingAs(view.name) : SEATED);
  else if (view.free) on(friend ? GAME : READY, join);
  // Once a place is free the card is back, and asks for a nickname before it takes the place.
  else void end("session_full", look);
}

/** Lives on the credential from here: the pass, then the seat's key. @param {string} credential */
async function follow(credential) {
  leave();
  followed = credential;
  const m = await live();
  if (followed !== credential) return;
  if (!m) return end("offline", () => (navigator.onLine ? location.reload() : void follow(credential)));
  channel = m.follow(credential, {
    api,
    onView: (view) => onView(credential, view),
    // The rest are answers to one frame, and change nothing here.
    onError: (error) => {
      if (error === "pairing_invalid" || error === "screen_gone") dead(credential, error);
    },
    onLink: (link) => {
      if (seated) setText(line, link === "ok" ? steady : RECONNECTING);
    },
  });
}

/** One question at a time; its answer is followed or drawn. @param {() => Promise<Way>} question @param {() => void} again */
async function ask(question, again) {
  if (busy) return;
  hold(true);
  const way = await question();
  busy = false;
  if (!way.ok) return way.error === "name_refused" ? renamed() : refused(way.error, again);
  waits = 0;
  onView(way.credential, way.view);
  if (way.view.state === "open") void follow(way.credential);
}

const enter = () => void ask(() => seat.enter(code), enter);
const join = () => void (code && ask(() => seat.take(code, field.value), join));
/** A side of the game, for who sits: the seat has its nickname. */
const play = () => void (code && ask(() => seat.take(code), play));
/** Paused: is it still? A phone that never got in looks again from the start. */
function look() {
  if (channel) void channel.refresh();
  else enter();
}

go.addEventListener("click", () => act());
form.addEventListener("submit", (e) => {
  e.preventDefault();
  act();
});
const wake = () => channel?.wake();
addEventListener("online", wake);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) wake();
});
reloadOnRestore();

if (isFramed()) void end("framed");
else if (typed && !code) refused("code_unknown", enter);
else if (!code && !seat.kept()) location.replace("/code");
else enter();
