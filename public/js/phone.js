// The phone page (/a): claims the QR's code (it leaves the address bar first, core/boot-code.js); taps the screen's
// number (phone/numbers.js); lists the items to select and approves them; then the items, the time left and
// End. This file draws the state; its jobs are in phone/: the chooser, the session's list, the actions (the dock's or
// the session's top row), the claim and the pairing, and the files that reach the page.

import { addedRows, allIn } from "./core/add-rows.js";
/** @import {ErrorCode, PhoneStateKey, PhoneView} from "../../src/shared/protocol.ts" */
import { phoneCopy, plainEnd } from "./core/copy-phone.js";
import { didntLoad } from "./core/did-not-load.js";
import { settleDock } from "./core/dock.js";
import { styled } from "./core/sheet.js";
import { firstFile } from "./core/states.js";
import { toast } from "./core/toast.js";
import { byId, focusTitle, isFramed, reloadOnRestore, setText, show, within } from "./core/ui.js";
import { createActions } from "./phone/actions.js";
import { createClaim } from "./phone/claim.js";
import { createDrop } from "./phone/drop.js";
import { createList } from "./phone/list.js";
import { c, drop, home } from "./phone/page.js";
import { adopt, linked, phoneKey, remoteable } from "./phone/states.js";
import { ERRORS } from "./shared/errors.js";
import { IN_SESSION, LIVE_CLAIM } from "./shared/session.js";

const EXITS = ["done", "code", "end"];

const back = byId("back");
const title = byId("title");
const skelTitle = byId("skel-title");
const body = byId("body");
const fileName = byId("file-name");
const warn = byId("warn");
const warnText = byId("warn-text");
const fileList = byId("file-list");
const scope = byId("scope");
const endsIn = byId("ends");
const actionsEl = byId("actions");
const polite = byId("polite");
const pickEl = byId("pick");
const dock = byId("dock");
/** The number step's module (phone/numbers.js), asked for once. */
let picker = false;
/** The chooser (phone/choose.js, lazy), asked for once the claim is in, so it is ready when the list is. @type {((on: boolean, add: boolean) => void) | null} */
let chooser = null;
let chooserAsked = false;
/**
 * The dead ends (phone/ends.js), asked for as the page starts, beside the claim: one that shows before they are in reads as
 * still checking, for ENDS_WAIT_MS at most (`endsDue`), then in plain words. @type {typeof import("./phone/ends.js") | null}
 */
let ends = null;
let endsDue = false;
const ENDS_WAIT_MS = 2000;
const CHECKING = /** @type {import("./types.js").PhoneCopy} */ (phoneCopy("checking", { file: null }));
/** The session's own layout (css/live.css) is in; until then it stands in the plain panel. */
let dressed = false;
/** The session's rows (phone/items.js, lazy), asked for with the chooser. @type {ReturnType<typeof import("./phone/items.js").mount> | null} */
let items = null;
/** @type {((on: boolean) => void) | null} */
let remote = null;
let remoteAsked = false;
let remoteLost = false;
let reloadTapped = false;
// One object, so a view while it shows changes nothing (core/toast.js); another toast in its place gives way to it.
const RELOAD = { ...didntLoad("Remote"), tappedAway: () => (reloadTapped = true) };
/** Where the remote would show, until a tap dismisses it; the next view brings it back after another toast. */
const remoteFailed = () => remoteLost && !reloadTapped && remoteOn() && toast(RELOAD);

/** Failed calls become the state key the shared error table names; offline and generic errors can retry. */
function fail(/** @type {ErrorCode} */ code, /** @type {(() => void) | null} */ retry = null) {
  const key = ERRORS[code].phone ?? "error";
  c.error = key === "typed_wrong" ? "expired" : key;
  c.fault = code;
  c.retry = ["offline", "error", "service_down", "network_blocked"].includes(key) ? retry : null;
  // What dropped the call may have dropped the words too.
  if (endsDue && !ends) loadEnds();
  render();
}

function setView(/** @type {PhoneView} */ view, pid = c.pid) {
  // An answer that comes after a newer push: `v` only rises on one screen, and an equal one is the same moment.
  if (c.view && view.v < c.view.v) return;
  const matched = view.confirmed && !c.view?.confirmed && LIVE_CLAIM.includes(view.state);
  adopt(c, view, drop, pid);
  render();
  // The push may be all that says so: the answer to the tap can be lost.
  if (matched) list.listOwn(view.kind);
  remoteFailed();
}

const page = { render: () => render(), fail, setView };
const files = createDrop(page);
const list = createList(page);
const actions = createActions(page, { drop: files, list, letGo });
const claim = createClaim(page, { list, link: actions.link });

/** The chooser's keys, owner or guest: a claim picks the screen's number before any of them. @type {PhoneStateKey[]} */
const CHOOSER = ["match", "empty", "choose", "approving", "approve", "approve_demo", "unregistered", "guest_add"];

/**
 * phone/states.js's key with the pick over it (seam: pairing). The tab that is its own demo screen has no other screen
 * to compare (phone/claim.js picks for it).
 */
const withPick = (/** @type {PhoneStateKey} */ key) =>
  c.info?.choices && !c.view?.confirmed && !home() && CHOOSER.includes(key) ? "pick" : key;

/** Where the remote shows (a demo, or a live deck the screen's viewer holds; opening or open), and so its Reload toast. */
const remoteOn = () => remoteable(c.view) && ["opening", "open"].includes(phoneKey(c));

/**
 * What the page says in a state: the key, the page's state and the two facts only the page knows. Null while a dead end's
 * words are on their way.
 * @param {PhoneStateKey} key @param {import("./types.js").PhonePage} state @param {{back: boolean, nocode: boolean}} page
 */
function wordsFor(key, state, page) {
  const v = state.view;
  const facts = {
    file: firstFile(v?.items ?? [])?.name ?? null,
    account: state.account,
    demo: state.info?.mode === "demo",
    back: page.back,
    nocode: page.nocode,
    live: !!v && IN_SESSION.includes(v.state),
    picked: state.selected.length > 0,
    again: !!state.retry && state.retry !== actions.endSession,
    revoking: state.retry === actions.endSession,
    holding: list.holding(),
    added: addedRows(state).length,
    ready: allIn(state),
    left: state.left,
    graph: state.graph,
    unregistered: state.info?.mode === "live" && state.info.registered === false,
    matched: v?.confirmed === true,
  };
  return (
    state.words?.(key) ?? phoneCopy(key, facts) ?? ends?.endCopy(key, facts) ?? (endsDue ? plainEnd(key, facts) : null)
  );
}

function render() {
  const at = withPick(phoneKey(c));
  const v = c.view;
  const demo = c.info?.mode === "demo";
  const nocode = claim.typed();
  const words = wordsFor(at, c, { back: home(), nocode });
  const key = words ? at : "checking";
  const copy = words ?? CHECKING;

  // A link's row asks the screen, so it shows whatever the first file opened as.
  if (!c.error && linked(v)) copy.files = "items";

  files.allow(copy.add || copy.actions.some((a) => a.id === "send-file"));
  back.setAttribute("href", home() ? "/s?mode=demo" : "/");
  // One way out: a result has Done, a dead code Enter Code, a session End. A typed /a was never a code, and a tab that
  // is its own screen goes back to it for the next one.
  const exit = copy.actions.some((a) => EXITS.includes(a.id) && !(a.id === "code" && home()));
  show(back, nocode || (!exit && key !== "pick"));
  show(skelTitle, key === "checking");
  show(title, key !== "checking" && copy.title !== "");
  setText(title, copy.title);
  title.classList.toggle("sr", copy.quiet);
  show(fileName, copy.name !== "");
  setText(fileName, copy.name);
  setText(body, copy.body);
  ends?.draw(copy, c);

  show(warn, copy.warn !== "");
  setText(warnText, copy.warn);

  // The files to tick are the chooser's, the session's items those of phone/items.js.
  if (c.info && !chooserAsked) {
    chooserAsked = true;
    const lost = () => toast(didntLoad("Files"));
    void styled("/css/live.css").then(() => {
      dressed = true;
      render();
    });
    import("./phone/items.js").then((m) => {
      items = m.mount(setView);
      render();
    }, lost);
    import("./phone/choose.js")
      .then((m) => m.mount({ render, list, drop: files }))
      .then((sync) => {
        chooser = sync;
        render();
      }, lost);
  }
  chooser?.(copy.files === "list" || copy.files === "skeleton", copy.add);
  show(fileList, copy.files === "items" && !!items);
  items?.(copy.files === "items" ? v : null, !!remote);

  show(scope, copy.scope !== "");
  setText(scope, copy.scope);
  show(endsIn, copy.ends && !!v?.endsAt);
  actions.renderActions(copy.actions, copy.loading, key === "pick" || CHOOSER.includes(key));
  const ending = copy.actions.some((a) => a.id === "end");
  if (!ending) actions.closeEnd();
  // A session is one window with End in its corner; a failure in it is a dead end's card.
  document.body.classList.toggle("is-live", dressed && ending && !copy.face && !copy.plain);
  // The remote (core/remote-ui.js, lazy): fetched on a demo claim, so it is ready at the approval; a live phone asks
  // when its deck is up.
  const on = remoteOn();
  if ((demo || on) && !remoteAsked) {
    remoteAsked = true;
    import("./core/remote-ui.js").then(
      (m) => {
        remote = m.mount(c, setView);
        render();
      },
      () => {
        remoteLost = true;
        remoteFailed();
      },
    );
  }
  remote?.(on);
  // After the row is whole: the words give way to the buttons beside them.
  actions.countDown();
  // The number step (phone/numbers.js, lazy) on a claim with choices; a.html's skeleton tiles hold its boxes until it
  // lands.
  show(pickEl, key === "pick");
  if (key === "pick" && !picker) {
    picker = true;
    // A module that loads but fails to draw lands here too.
    import("./phone/numbers.js")
      .then((m) => m.mount(c, { picked, wrong, fail }))
      .catch(() => toast(didntLoad("Match")));
  }

  // The number step's own sending state writes here too (phone/numbers.js), so a render mid-pick leaves it.
  if (key !== "pick") setText(polite, key === "approving" ? "Approving" : "");
  // A page with no list and no face of its own (core/early.js, or a dead end in plain words) centers as one group.
  document.body.classList.toggle("is-ended", !copy.face && (!!c.words || copy.plain === true || key === "first_use"));
  if (key !== c.key) {
    c.key = key;
    if (key !== "checking" && key !== "approving") focusTitle(title);
    // This step has no title to land on, so the reader hears its legend.
    if (key === "pick") setText(polite, pickEl.querySelector("legend")?.textContent ?? "");
  }
}

function loadEnds() {
  // Its parts and its sheet by name, so all come in one round trip, the claim's own.
  const load = Promise.all([
    import("./phone/ends.js"),
    styled("/css/message.css"),
    import("./core/copy-ends.js"),
    import("./core/message.js"),
    import("./core/message-icons.js"),
    import("./shared/support.js"),
  ]).then(([m]) => {
    ends = m;
    render();
  });
  void within(load, ENDS_WAIT_MS).then(() => {
    endsDue = true;
    if (!ends) render();
  });
}

/** The pairing is over on the server: its channel and its pid go. */
function letGo() {
  c.channel?.stop();
  c.channel = null;
  drop(c.pid);
  render();
}

/** A wrong pick canceled the claim server side (PAIR-14); no second guess on this code. */
function wrong() {
  c.error = "match_wrong";
  letGo();
}

/** A right pick: the chooser follows. */
function picked(/** @type {PhoneView} */ view) {
  setView(view);
  list.listOwn(view.kind);
}

function start() {
  // The floating panel's height, so the toast sits just above it (components.css --toast-lift).
  const panel = /** @type {HTMLElement} */ (actionsEl.parentElement);
  // A new width refits Ends in at once, not at the next second.
  new ResizeObserver(() => {
    actions.countDown();
    document.documentElement.style.setProperty("--panel", `${panel.offsetHeight}px`);
  }).observe(panel);
  // The dock's room under the list and over the toast follows its height; a hidden dock hands the toast back to the panel.
  new ResizeObserver(() => {
    if (!dock.hidden) settleDock(dock, document.documentElement);
    else {
      document.documentElement.style.removeProperty("--dock-h");
      document.body.style.removeProperty("--toast-lift");
    }
  }).observe(dock);
  if (isFramed()) {
    c.error = "framed";
    loadEnds();
    render();
    return;
  }
  render();
  reloadOnRestore();
  setInterval(actions.countDown, 1000);
  // The claim before the words: over HTTP/1.1 their files take every connection, and it would wait for one.
  void claim.begin();
  loadEnds();
}

start();
