// The phone page (/a): claims the QR's code (it leaves the address bar first, core/boot-code.js); live, picks the
// screen's number (core/match.js); lists the items to select and approves them (a demo's match digits on the
// button); then the items, the time left and Revoke. This file draws the state; its jobs are in phone/: the list,
// the bottom panel's actions, the claim and the pairing, and the files that reach the page.

import { addedRows, paintAdds, sigOf } from "./core/add-rows.js";
/** @import {ErrorCode, PhoneStateKey, PhoneView} from "../../src/shared/protocol.ts" */
import { phoneCopy } from "./core/copy-phone.js";
import { adopt, firstFile, phoneKey, remoteable } from "./core/states.js";
import { toast } from "./core/toast.js";
import { byId, focusTitle, isFramed, reloadOnRestore, setText, show } from "./core/ui.js";
import { VERIFIED } from "./core/verified.js";
import { createActions } from "./phone/actions.js";
import { createClaim } from "./phone/claim.js";
import { createDrop } from "./phone/drop.js";
import { createList } from "./phone/list.js";
import { c, drop, home, reloadToast } from "./phone/page.js";
import { ERRORS } from "./shared/errors.js";
import { IN_SESSION } from "./shared/session.js";

const EXITS = ["done", "code", "end"];

const back = byId("back");
const title = byId("title");
const skelTitle = byId("skel-title");
const body = byId("body");
const fileName = byId("file-name");
const roomSub = byId("room-sub");
const warn = byId("warn");
const warnText = byId("warn-text");
const fileList = byId("file-list");
const scope = byId("scope");
const ends = byId("ends");
const actionsEl = byId("actions");
const polite = byId("polite");
const pickEl = byId("pick");
/** The match pick's module (core/match.js), asked for once. */
let picker = false;
/** @type {((on: boolean) => void) | null} */
let remote = null;
let remoteAsked = false;
let remoteLost = false;
let reloadTapped = false;
// One object, so a view while it shows changes nothing (core/toast.js); another toast in its place gives way to it.
const RELOAD = { ...reloadToast("Remote Didn't Load"), tappedAway: () => (reloadTapped = true) };
/** Where the remote would show, until a tap dismisses it; the next view brings it back after another toast. */
const remoteFailed = () => remoteLost && !reloadTapped && remoteOn() && toast(RELOAD);

/** Failed calls become the state key the shared error table names; offline and generic errors can retry. */
function fail(/** @type {ErrorCode} */ code, /** @type {(() => void) | null} */ retry = null) {
  const key = ERRORS[code].phone ?? "error";
  c.error = key === "typed_wrong" ? "expired" : key;
  c.fault = code;
  c.retry = ["offline", "error", "service_down", "network_blocked"].includes(key) ? retry : null;
  render();
}

function setView(/** @type {PhoneView} */ view, pid = c.pid) {
  adopt(c, view, drop, pid);
  list.tickStaged();
  render();
  remoteFailed();
}

const page = { render: () => render(), fail, setView };
const files = createDrop(page);
const list = createList(page, files);
const actions = createActions(page, { drop: files, list, letGo });
const claim = createClaim(page, { list, link: actions.link });

/** The chooser's keys, owner or guest: a live claim picks the screen's number before any of them. @type {PhoneStateKey[]} */
const CHOOSER = ["match", "empty", "choose", "approving", "approve", "approve_demo", "unregistered", "guest_add"];

/**
 * core/states.js's key with the live pick over it (seam: pairing): here, so the room screen's first load never carries
 * the pick.
 */
const withPick = (/** @type {PhoneStateKey} */ key) =>
  c.info?.choices && !c.view?.confirmed && CHOOSER.includes(key) ? "pick" : key;

/** Where the remote shows (a demo, or a live deck the screen's viewer holds; opening or open), and so its Reload toast. */
const remoteOn = () => remoteable(c.view) && ["opening", "open"].includes(phoneKey(c));

/**
 * What the page says in a state: the key, the page's state and the two facts only the page knows.
 * @param {PhoneStateKey} key @param {import("./types.js").PhonePage} state @param {{back: boolean, nocode: boolean}} page
 */
function wordsFor(key, state, page) {
  const v = state.view;
  return (
    state.words?.(key) ??
    phoneCopy(key, {
      room: state.info?.roomName ?? v?.room.name ?? "",
      file: firstFile(v?.items ?? [])?.name ?? null,
      account: state.account,
      demo: state.info?.mode === "demo",
      match: state.info?.match ?? null,
      back: page.back,
      nocode: page.nocode,
      live: !!v && IN_SESSION.includes(v.state),
      revoking: state.retry === actions.endSession,
      holding: list.holding(),
      added: addedRows(state).length,
    })
  );
}

function render() {
  const key = withPick(phoneKey(c));
  const v = c.view;
  const demo = c.info?.mode === "demo";
  const nocode = claim.typed();
  const copy = wordsFor(key, c, { back: home(), nocode });

  files.allow(copy.add || copy.actions.some((a) => a.id === "send-file"));
  back.setAttribute("href", home() ? "/s?mode=demo" : "/");
  // One way out: a result has Done, a dead code Enter the Code, a session Revoke. A typed /a was never a code.
  const exit = copy.actions.some((a) => EXITS.includes(a.id));
  show(back, nocode || !exit);
  show(skelTitle, key === "checking");
  show(title, key !== "checking");
  setText(title, copy.title);
  title.classList.toggle("sr", copy.quiet);
  show(fileName, copy.name !== "");
  setText(fileName, copy.name);
  setText(body, copy.body);

  show(roomSub, copy.room && !!c.info?.registered && VERIFIED.roomRegistration);
  show(warn, copy.warn !== "");
  setText(warnText, copy.warn);

  show(fileList, copy.files !== "none");
  const source = copy.files === "list" ? c.files : copy.files === "items" ? (v?.items ?? null) : null;
  const adds = copy.files === "list" ? addedRows(c) : [];
  const rows = `${copy.files}:${copy.add}:${!!remote}:${adds.map(sigOf).join()}`;
  // By content: a rebuild loses focus.
  /** @type {unknown} */
  const same = copy.files === "items" ? JSON.stringify(source) : source;
  if (copy.files === "skeleton" && c.rows !== rows) list.buildSkeleton();
  else if (source && (c.rows !== rows || c.source !== same)) {
    if (copy.files === "list")
      list.buildRows(/** @type {import("../../src/shared/protocol.ts").Entry[]} */ (source), copy.add, adds);
    else list.buildItems(source, !!remote);
    c.source = same;
  }
  c.rows = rows;
  paintAdds(fileList, adds);
  for (const input of fileList.querySelectorAll("input")) input.checked = c.selected.includes(input.value);

  show(scope, copy.scope !== "");
  setText(scope, copy.scope);
  show(ends, copy.ends && !!v?.endsAt);
  actions.renderActions(copy.actions, copy.loading);
  // After the row is built: it measures Revoke beside it.
  actions.countDown();
  if (!copy.actions.some((a) => a.id === "end")) actions.closeRevoke();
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
  // The pick (core/match.js, lazy) on a claim with choices; a.html's skeleton pills hold its boxes until it lands.
  show(pickEl, key === "pick");
  if (key === "pick" && !picker) {
    picker = true;
    // A module that loads but fails to draw lands here too.
    import("./core/match.js")
      .then((m) => m.mount(c, { picked, wrong, fail }))
      .catch(() => toast(reloadToast("Match Didn't Load")));
  }

  // The pick's own sending state writes here too (core/match.js), so a render mid-pick leaves it.
  if (key !== "pick") setText(polite, key === "approving" ? "Approving" : "");
  // A dead end (Done or Enter the Code, no list) centers as one group; a session with Revoke alone does not.
  document.body.classList.toggle(
    "is-ended",
    copy.files === "none" && copy.actions.some((a) => a.id === "done" || a.id === "code"),
  );
  if (key !== c.key) {
    c.key = key;
    if (key !== "checking" && key !== "approving") focusTitle(title);
  }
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
  // The floating panel's height, so the toast sits just above it (app.css --toast-lift).
  const panel = /** @type {HTMLElement} */ (actionsEl.parentElement);
  // A new width refits Ends in at once, not at the next second.
  new ResizeObserver(() => {
    actions.countDown();
    document.documentElement.style.setProperty("--panel", `${panel.offsetHeight}px`);
  }).observe(panel);
  if (isFramed()) {
    c.error = "framed";
    render();
    return;
  }
  render();
  reloadOnRestore();
  setInterval(actions.countDown, 1000);
  void claim.begin();
}

start();
