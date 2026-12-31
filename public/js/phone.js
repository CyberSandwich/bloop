// The phone page (/a): claims the QR's code (it leaves the address bar first, core/boot-code.js); lists the items to
// select and approves them; then the items, the time left and End. This file draws the state; its jobs are in phone/: the chooser, the session's list, the actions (the dock's or
// the session's top row), the claim and the pairing, and the files that reach the page.

import { addedRows } from "./core/add-rows.js";
/** @import {ErrorCode, PhoneStateKey, PhoneView} from "../../src/shared/protocol.ts" */
import { phoneCopy, plainEnd } from "./core/copy-phone.js";
import { didntLoad } from "./core/did-not-load.js";
import { styled } from "./core/sheet.js";
import { firstFile, liveViewable } from "./core/states.js";
import { toast } from "./core/toast.js";
import { byId, focusTitle, isFramed, reloadOnRestore, setText, show, within } from "./core/ui.js";
import { createActions } from "./phone/actions.js";
import { createClaim } from "./phone/claim.js";
import { createDrop } from "./phone/drop.js";
import { createList } from "./phone/list.js";
import { c, drop, home, OWN_SCREEN } from "./phone/page.js";
import { adopt, linked, phoneKey, remoteable } from "./phone/states.js";
import { ERRORS } from "./shared/errors.js";
import { IN_SESSION, LIVE_CLAIM } from "./shared/session.js";

const EXITS = ["code", "scan-stop", "end"];

const back = byId("back");
const title = byId("title");
const skelTitle = byId("skel-title");
const body = byId("body");
const fileName = byId("file-name");
const endsIn = byId("ends");
const actionsEl = byId("actions");
const polite = byId("polite");
const pickEl = byId("pick");
const dock = byId("dock");
/** The number step's module (phone/numbers.js), asked for once, and whether its head's sheet is in. */
let picker = false;
let headed = false;
/**
 * The one list, of files to choose and of a session's items (phone/choose.js, lazy), asked for beside the claim: a scanned code
 * is checked under its skeleton; on a page that comes back to what it drives, once that is on show.
 * @type {Awaited<ReturnType<typeof import("./phone/choose.js").mount>> | null}
 */
let chooser = null;
let chooserAsked = false;
let chooserLost = false;
/** The page has been idle since the remote was in. */
let rested = false;
const idle = globalThis.requestIdleCallback ?? ((/** @type {() => void} */ f) => setTimeout(f, 200));
/**
 * The dead ends (phone/ends.js), asked for as the page starts, beside the claim: one that shows before they are in reads as
 * still checking, for ENDS_WAIT_MS at most (`endsDue`), then in plain words. @type {typeof import("./phone/ends.js") | null}
 */
let ends = null;
let endsDue = false;
const ENDS_WAIT_MS = 2000;
const CHECKING = /** @type {import("./types.js").PhoneCopy} */ (phoneCopy("checking", { file: null }));
/** A code just scanned: the list it leads to, on its way. @type {import("./types.js").PhoneCopy} */
const SCANNED = { ...CHECKING, body: "", files: "skeleton" };
/** The session's own layout (css/live.css) is in; until then it stands in the plain panel. */
let dressed = false;
/**
 * A resumed session is drawn whole, so nothing on it moves: it reads as still checking until its layout and its
 * remote, or where it has none its list, are in, for SESSION_WAIT_MS at most (`waited`).
 */
let waiting = false;
let waited = false;
const SESSION_WAIT_MS = 4000;
let itemsAsked = false;
/** What goes with a session's items (phone/items.js, lazy), asked for once the claim is in. @type {ReturnType<typeof import("./phone/items.js").mount> | null} */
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
  if (matched) list.listOwn();
  remoteFailed();
}

const page = { render: () => render(), fail, setView };
const files = createDrop(page);
const list = createList(page);
const actions = createActions(page, { drop: files, list, letGo });
/** The session's sheet. */
const dress = () => styled("/css/live.css");
const claim = createClaim(page, { list, files, link: actions.link, dress });

/** The chooser's keys, owner or guest: a pick still open comes before any of them. @type {PhoneStateKey[]} */
const CHOOSER = ["match", "empty", "choose", "approving", "approve"];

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
 * @param {PhoneStateKey} key @param {import("./types.js").PhonePage} state @param {{own: boolean, nocode: boolean}} page
 */
function wordsFor(key, state, page) {
  const v = state.view;
  const facts = {
    file: firstFile(v?.items ?? [])?.name ?? null,
    account: state.account,
    demo: state.info?.mode === "demo",
    own: page.own,
    back: page.own && !!v?.shown?.present,
    nocode: page.nocode,
    camera: state.camera,
    live: !!v && IN_SESSION.includes(v.state),
    apart: !remoteable(v) && !liveViewable(v),
    picked: state.selected.length > 0,
    again: !!state.retry && state.retry !== actions.endSession,
    revoking: state.retry === actions.endSession,
    holding: list.holding(),
    added: addedRows(state).length,
    left: state.left,
    graph: state.graph,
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
  const words = wordsFor(at, c, { own: home(), nocode });
  const held = hold(words);
  const key = words && !held ? at : "checking";
  const waits = !held && headed && claim.claiming() ? SCANNED : CHECKING;
  const copy = key === "checking" ? waits : /** @type {import("./types.js").PhoneCopy} */ (words);

  // A link's row asks the screen, so it shows whatever the first file opened as; not over the chooser (phone/add.js).
  if (!held && !c.error && !c.words && linked(v)) copy.files = "items";
  const choosing = copy.files === "list" || copy.files === "skeleton";

  files.allow(copy.add || copy.actions.some((a) => a.id === "send-file"));
  back.setAttribute("href", home() ? OWN_SCREEN : "/about");
  // One way out: a dead code has Enter Code, a session End, all else Back. A typed /a was never a code, and a tab that
  // is its own screen goes back to it for the next one.
  const exit = copy.actions.some((a) => EXITS.includes(a.id) && !(a.id === "code" && home()));
  // One card says that the code is checked, until the list or the session can stand in its place.
  const step = key === "pick" || (headed && !nocode && (choosing ? !chooser : key === "checking"));
  pickEl.classList.toggle("is-checking", key !== "pick");
  // A pairing already made only comes back.
  if (key === "checking" && c.pid)
    setText(/** @type {HTMLElement} */ (pickEl.querySelector("strong")), "Opening the Session");
  show(back, nocode || !exit);
  show(skelTitle, key === "checking" && !choosing);
  show(title, key !== "checking" && copy.title !== "");
  setText(title, copy.title);
  title.classList.toggle("sr", copy.quiet);
  show(fileName, copy.name !== "");
  setText(fileName, copy.name);
  // An ellipsis may take its end (phone-ends.css).
  fileName.title = copy.name;
  setText(body, copy.body);
  ends?.draw(copy, c, step);

  if (c.info && !itemsAsked) {
    itemsAsked = true;
    void dress().then(() => {
      dressed = true;
      render();
    });
    // Without it a session still runs: its files, its time and End.
    import("./phone/items.js").then(
      (m) => {
        items = m.mount(page, list);
        render();
      },
      () => {},
    );
  }
  const listed = choosing || (c.info && (!remoteOn() || rested || remoteLost || c.listAsked));
  if (listed && !chooserAsked) {
    chooserAsked = true;
    import("./phone/choose.js")
      .then((m) => m.mount({ render, setView, list, drop: files }))
      .then(
        (sync) => {
          chooser = sync;
          render();
        },
        () => {
          chooserLost = true;
          toast(didntLoad("Files"));
          render();
        },
      );
  }
  // Files are added over the session (phone/over.js).
  const over = choosing && !!c.words && !!chooser;
  const session = copy.files === "items" ? v : null;
  chooser?.(choosing, copy.add, session, over);
  items?.(session);

  show(endsIn, copy.ends && !!v?.endsAt);
  actions.renderActions(copy.actions, copy.loading, key === "pick" || choosing, over);
  const ending = copy.actions.some((a) => a.id === "end");
  if (ending) actions.readyEnd();
  else actions.closeEnd();
  // A session is one window with End in its corner; a failure in it is a dead end's card.
  const live = over || (dressed && ending && (copy.ends || !copy.face) && !copy.plain);
  document.body.classList.toggle("is-live", live);
  actionsEl.classList.toggle("file-bar", live);
  // The remote (core/remote-ui.js, lazy): fetched on a demo claim, so it is ready at the approval; a live phone asks
  // when its deck is up.
  const on = remoteOn();
  if ((demo || on) && !remoteAsked) {
    remoteAsked = true;
    import("./core/remote-ui.js").then(
      (m) => {
        remote = m.mount(c, setView, render);
        render();
        // The list comes once the slide is on show, before its name is pressed.
        idle(() => {
          rested = true;
          render();
        });
      },
      () => {
        remoteLost = true;
        render();
        remoteFailed();
      },
    );
  }
  remote?.(on && !held);
  // After the row is whole: the words give way to the buttons beside them.
  actions.countDown();
  // The number step (phone/numbers.js, lazy) on a claim of the build before this one; a.html's skeleton tiles hold its
  // boxes until it lands.
  show(pickEl, step);
  if (key === "pick" && !picker) {
    picker = true;
    // A module that loads but fails to draw lands here too.
    import("./phone/numbers.js")
      .then((m) => m.mount(c, { picked, wrong, fail }))
      .catch(() => toast(didntLoad("Match")));
  }

  // The number step's own sending state writes here too (phone/numbers.js), so a render mid-pick leaves it.
  if (key !== "pick") setText(polite, key === "approving" ? "Approving" : actions.ending() ? "Ending" : "");
  // A page with no list and no face of its own (core/early.js, or a dead end in plain words) centers as one group.
  const alone = !!c.words && !choosing;
  document.body.classList.toggle("is-ended", !copy.face && (alone || copy.plain === true || key === "first_use"));
  if (key !== c.key) {
    c.key = key;
    if (key !== "checking" && key !== "approving") focusTitle(title);
  }
}

/** Whether the session's first draw waits for its parts. A page that has shown anything else never goes back to waiting. */
function hold(/** @type {import("./types.js").PhoneCopy | null} */ words) {
  const first = !c.key || c.key === "checking";
  if (waited || !first || c.error || !words?.actions.some((a) => a.id === "end")) return false;
  if (dressed && (remoteOn() ? remote || remoteLost : chooser || chooserLost)) return false;
  if (!waiting) {
    waiting = true;
    setTimeout(() => {
      waited = true;
      render();
    }, SESSION_WAIT_MS);
  }
  return true;
}

function loadEnds() {
  // Its parts and its sheets by name, so all come in one round trip, the claim's own.
  const load = Promise.all([
    import("./phone/ends.js"),
    ...["head", "message", "mark", "phone-ends"].map((name) => styled(`/css/${name}.css`)),
    import("./core/copy-ends.js"),
    import("./core/message.js"),
    import("./core/message-icons.js"),
    import("./shared/support.js"),
  ]).then(([m]) => {
    ends = m;
    m.offerScan(c, { render, scanned: claim.scanned });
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
  list.listOwn();
}

function start() {
  // The floating panel's height, so the toast sits just above it (components.css --toast-lift).
  const panel = /** @type {HTMLElement} */ (actionsEl.parentElement);
  // A new width refits Ends in at once, not at the next second.
  new ResizeObserver(() => {
    actions.countDown();
    document.documentElement.style.setProperty("--panel", `${panel.offsetHeight}px`);
  }).observe(panel);
  // The dock sets the toast over itself (library/dock.js); hidden, it hands it back to the panel.
  new ResizeObserver(() => {
    if (dock.hidden) document.body.style.removeProperty("--toast-lift");
  }).observe(dock);
  if (isFramed()) {
    c.error = "framed";
    loadEnds();
    render();
    return;
  }
  render();
  reloadOnRestore();
  // The claim before the words: over HTTP/1.1 their files take every connection, and it would wait for one.
  void claim.begin();
  void styled("/css/head.css").then(() => {
    headed = true;
    render();
  });
  loadEnds();
}

start();
