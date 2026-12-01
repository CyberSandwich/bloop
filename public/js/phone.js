// The phone page (/a): claims the QR's code (it leaves the address bar first, core/boot-code.js); live, picks the
// screen's number (core/match.js); lists the items to select and approves them (a demo's match digits on the
// button); then the items, the time left and Revoke.

import { addedRows, addRow, paintAdds, sigOf } from "./core/add-rows.js";
/** @import {ClaimResponse, Entry, ErrorCode, Item, PhoneStateKey, PhoneView} from "../../src/shared/protocol.ts" */
import { createApi } from "./core/api.js";
import { bootCode, KEPT, takeClaim } from "./core/boot-code.js";
import { openChannel, refusal } from "./core/channel.js";
import { MAIL_SUBJECT, phoneCopy } from "./core/copy-phone.js";
import { thumbOf } from "./core/demo.js";
import { loadFiles } from "./core/files.js";
import { ago, countdown } from "./core/format.js";
import { ICONS } from "./core/icons.js";
import { bindModal } from "./core/modal.js";
import { linkRow, rowFace, splitAt, tickMark, tile } from "./core/rows.js";
import { adopt, firstFile, leave, liveClaim, onRefusal, phoneKey, remoteable, retryStep } from "./core/states.js";
import { dropPid, PID_KEY, pidStore, refOf, SID_KEY, sameScreen, sessionStore } from "./core/store.js";
import { toast } from "./core/toast.js";
import { ariaFlag, byId, el, focusTitle, isFramed, reloadOnRestore, setText, show, wsUrl } from "./core/ui.js";
import { VERIFIED } from "./core/verified.js";
import { ERRORS } from "./shared/errors.js";
import { IN_SESSION, LIVE_CLAIM, orderItems } from "./shared/session.js";

const api = createApi();
const store = sessionStore();
const pids = pidStore();
/** The page opened with no code and no pairing: someone typed /a. */
let nocode = false;
const EXITS = ["done", "code", "end"];
const drop = (/** @type {string | null} */ pid) => dropPid(pids, pid);
const io = {
  post: api.post,
  drop,
  assign: (/** @type {string} */ to) => location.assign(to),
};
/** The state offers a file picker (so a dropped file is welcome too). */
let canAdd = false;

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
const endsText = byId("ends-text");
const actionsEl = byId("actions");
const polite = byId("polite");
const filePick = /** @type {HTMLInputElement} */ (byId("file-pick"));
const revokeAsk = /** @type {HTMLDialogElement} */ (byId("revoke"));
const askRevoke = bindModal(revokeAsk, { keep: true, light: false });
const pickEl = byId("pick");
/** The match pick's module (core/match.js), asked for once. */
let picker = false;
let listing = false;
/** @type {((on: boolean) => void) | null} */
let remote = null;
let remoteAsked = false;
let remoteLost = false;
let reloadTapped = false;
// One object, so a view while it shows changes nothing (core/toast.js); another toast in its place gives way to it.
const RELOAD = {
  title: "Remote Didn't Load",
  body: "Reload to try again.",
  error: true,
  action: { label: "Reload", run: () => location.reload() },
  tappedAway: () => (reloadTapped = true),
};
/** Where the remote would show, until a tap dismisses it; the next view brings it back after another toast. */
const remoteFailed = () => remoteLost && !reloadTapped && remoteOn() && toast(RELOAD);

/** @type {import("./types.js").PhonePage} */
const c = {
  error: null,
  info: null,
  view: null,
  files: null,
  selected: [],
  approving: false,
  canceling: false,
  canceled: false,
  pid: null,
  channel: null,
  retry: null,
  key: null,
  rows: "",
  source: null,
  actionIds: "",
  account: false,
  skew: 0,
  maxBytes: 0,
  adds: [],
  leaving: false,
  fault: null,
  words: null,
};

/** Failed calls become the state key the shared error table names; offline and generic errors can retry. */
function fail(/** @type {ErrorCode} */ code, /** @type {(() => void) | null} */ retry = null) {
  const key = ERRORS[code].phone ?? "error";
  c.error = key === "typed_wrong" ? "expired" : key;
  c.fault = code;
  c.retry = ["offline", "error", "service_down", "network_blocked"].includes(key) ? retry : null;
  render();
}

const look = () => ({
  mode: c.info?.mode ?? "live",
  kind: c.info?.kind ?? "owner",
});

/** An added file's staged id: the ids ticked besides the list's own. */
const isStaged = (/** @type {string} */ id) => !!c.view?.staged.some((r) => r.id === id);

/** The listed entries in the owner's Up Next, in its order: ticked when the list opens. */
let upNext = /** @type {string[]} */ ([]);

/** The entries a live list shows: Up Next first in its order, then the rest as the source listed them. */
function liveRows(/** @type {Entry[]} */ all) {
  const files = all.filter((e) => e.kind === "file");
  return upNext.length
    ? [
        ...files.filter((e) => upNext.includes(e.id)).sort((a, b) => upNext.indexOf(a.id) - upNext.indexOf(b.id)),
        ...files.filter((e) => !upNext.includes(e.id)),
      ]
    : orderItems(files);
}

/** Demo: any items; live: one file (radios), or, with an Up Next, those files (ticks), as a live screen shows them. */
function buildRows(
  /** @type {Entry[]} */ all,
  /** @type {boolean} */ add,
  /** @type {import("./types.js").AddRec[]} */ adds,
) {
  const demo = c.info?.mode === "demo";
  const many = demo || upNext.length > 0;
  const entries = /** @type {Entry[]} */ (demo ? orderItems(all) : liveRows(all));
  fileList.replaceChildren(
    ...entries.map((entry) => {
      const input = el("input", {
        type: many ? "checkbox" : "radio",
        name: "item",
        value: entry.id,
      });
      input.addEventListener("change", () => {
        // Added files stay as they were: a radio only chooses among the list's own.
        const on = new Set(many ? c.selected.filter((id) => !isStaged(id)) : []);
        if (input.checked) on.add(entry.id);
        else on.delete(entry.id);
        c.selected = [...entries.filter((e) => on.has(e.id)).map((e) => e.id), ...c.selected.filter(isStaged)];
        render();
      });
      // A demo entry's date is made up by the catalog, so it shows none (design.md section 6).
      const date = entry.kind === "file" && !demo ? `Edited ${ago(Date.now(), entry.modifiedAt)}` : null;
      return el("li", {}, [
        el("label", { class: "row" }, [input, ...rowFace(entry, thumbOf(entry, look()), date), tickMark()]),
      ]);
    }),
    ...adds.map((a) =>
      addRow(a, c.info?.kind === "guest", (id, on) => {
        c.selected = on ? [...c.selected, id] : c.selected.filter((x) => x !== id);
        render();
      }),
    ),
    ...(add
      ? [
          el("li", {}, [
            el("button", { type: "button", class: "row", "data-action": "send-file" }, [
              tile(ICONS.plus),
              el("span", { class: "row-text row-name" }, ["Add a File"]),
            ]),
          ]),
        ]
      : []),
  );
}

/** With the remote, a file's row is a button that puts it on the screen. */
function buildItems(/** @type {Item[]} */ items) {
  const had = document.activeElement?.getAttribute("data-id");
  const split = splitAt(items);
  fileList.replaceChildren(
    ...items.map((item, i) => {
      const face = rowFace(item, thumbOf(item, look()));
      // A link opens here, in a new tab: never a `shown` command (LINK-01), never marked as on the screen. With the
      // remote, its tap asks the screen to open it instead (LINK-02, core/link-ask.js).
      if (item.kind === "link")
        return el("li", { "data-link": item.id, ...(i === split ? { class: "split" } : {}) }, [
          linkRow(item.url, "row", face),
        ]);
      const tap = remote && item.kind === "file";
      /** @type {Record<string, string>} */
      const attrs = tap ? { type: "button", class: "row", "data-id": item.id } : { class: "row" };
      return el("li", {}, [el(tap ? "button" : "div", attrs, face)]);
    }),
  );
  if (had) /** @type {HTMLElement | null} */ (fileList.querySelector(`[data-id="${had}"]`))?.focus();
}

function setView(/** @type {PhoneView} */ view, pid = c.pid) {
  adopt(c, view, drop, pid);
  tickStaged();
  render();
  remoteFailed();
}

function buildSkeleton() {
  fileList.replaceChildren(...Array.from({ length: 5 }, () => el("li", { class: "skel" })));
}

/** The staged ids this page has met, so one the owner unticked is never ticked again. */
const met = new Set();

/** An added file is ticked once it exists (the list's own are ticked when it opens); one the server dropped is not. */
function tickStaged() {
  const live = new Set((c.view?.staged ?? []).map((r) => r.id));
  for (const id of live) {
    if (met.has(id)) continue;
    met.add(id);
    if (c.info?.kind !== "guest") c.selected.push(id);
  }
  c.selected = c.selected.filter((id) => !met.has(id) || live.has(id));
}

/** Add a File (core/add.js), asked for at the first tap so it loads while the picker is open; a failed load asks again. */
let adder = /** @type {Promise<ReturnType<typeof import("./core/add.js").mount>> | null} */ (null);
const loadAdd = () =>
  (adder ??= import("./core/add.js")
    .then((m) => m.mount(c, { render }))
    .catch((e) => {
      adder = null;
      throw e;
    }));
/** Rebuilds the action buttons only when the set changes, so a button keeps focus while it shows progress. */
function renderActions(/** @type {import("./types.js").PhoneAction[]} */ actions, /** @type {boolean} */ loading) {
  const ids = actions.map((a) => a.id).join();
  if (ids !== c.actionIds) {
    c.actionIds = ids;
    // "Ends in" (a.html) leads the row, left of Revoke, and is never detached, so it keeps focus too.
    while (ends.nextSibling) ends.nextSibling.remove();
    ends.after(
      ...actions.map((a) => {
        const attrs = {
          class: `btn ${a.kind}`,
          "data-action": a.id,
          ...(a.aria ? { "aria-label": a.aria } : {}),
          ...(a.waitlist ? { "data-waitlist": "" } : {}),
        };
        return a.href ? el("a", { ...attrs, href: a.href }) : el("button", { ...attrs, type: "button" });
      }),
    );
    // A row of none takes no gap in the panel (the pick's state has none).
    actionsEl.hidden = !actions.length;
    fillMail();
  }
  for (const [i, a] of actions.entries()) {
    const node = actionsEl.children[i + 1];
    if (!node) continue;
    const busy = loading && a.id === "approve";
    node.replaceChildren(...(busy ? [el("span", { class: "spinner", "aria-hidden": "true" }), a.label] : [a.label]));
    if (node instanceof HTMLButtonElement) node.disabled = loading || !!a.disabled;
    ariaFlag(node, "aria-busy", busy);
  }
}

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
      revoking: state.retry === endSession,
      holding: holding(),
      added: addedRows(state).length,
    })
  );
}

/** The files Approve waits for: ticked and still arriving, or just picked and not yet on the server (D10). */
const holding = () =>
  c.selected.filter((id) => c.view?.staged.some((r) => r.id === id && !r.ready)).length +
  c.adds.filter((a) => !a.fileId && (a.state === "preparing" || a.state === "uploading")).length;

function render() {
  const key = withPick(phoneKey(c));
  const v = c.view;
  const demo = c.info?.mode === "demo";
  const copy = wordsFor(key, c, { back: home(), nocode });

  canAdd = copy.add || copy.actions.some((a) => a.id === "send-file");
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
  if (copy.files === "skeleton" && c.rows !== rows) buildSkeleton();
  else if (source && (c.rows !== rows || c.source !== same)) {
    if (copy.files === "list") buildRows(/** @type {Entry[]} */ (source), copy.add, adds);
    else buildItems(source);
    c.source = same;
  }
  c.rows = rows;
  paintAdds(fileList, adds);
  for (const input of fileList.querySelectorAll("input")) input.checked = c.selected.includes(input.value);

  show(scope, copy.scope !== "");
  setText(scope, copy.scope);
  show(ends, copy.ends && !!v?.endsAt);
  renderActions(copy.actions, copy.loading);
  // After the row is built: it measures Revoke beside it.
  countDown();
  // An end pushed meanwhile closes Revoke's question.
  if (!copy.actions.some((a) => a.id === "end")) revokeAsk.close();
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
      .catch(() => toast({ ...RELOAD, title: "Match Didn't Load" }));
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

/** This tab is also the demo screen it claimed (the one-device round trip): its way back is that screen. */
const home = () => c.info?.mode === "demo" && sameScreen(store.get(SID_KEY), c.pid);

const SOON_MS = 300_000;
let offline = false;

/** "Ends in 59:12": the server's end time on the server's clock, counted down here. */
function countDown() {
  const at = c.view?.endsAt;
  if (ends.hidden || !at) return;
  const left = at - (Date.now() + c.skew);
  const words = el("span", {}, ["Ends in"]);
  const link = el("span", {}, [offline ? " · Reconnecting" : ""]);
  endsText.replaceChildren(words, ` ${countdown(left)}`, link);
  // Named outright: a name built from the words' span and the time runs them together wherever whitespace collapses.
  ends.ariaLabel = `${endsText.textContent}. Change the Session Expiry`;
  // Where Revoke (always next) wraps off the row, only the time shows: "Ends in" stays in the name, then "Reconnecting"
  // (the offline tone stays).
  const wraps = () => ends.offsetTop !== /** @type {HTMLElement} */ (ends.nextElementSibling).offsetTop;
  if (wraps()) words.className = "sr";
  if (wraps()) link.className = "sr";
  ends.classList.toggle("soon", left <= SOON_MS);
  ends.classList.toggle("offline", offline);
}

// Otherwise Back is a plain link (a modified click opens a tab) that keeps the pid.
back.addEventListener("click", (e) => {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  if (!liveClaim(c)) return;
  e.preventDefault();
  void leave(c, io, back.getAttribute("href") ?? "/");
});

ends.addEventListener("click", () =>
  import("./core/length.js").then(
    (m) => m.openLength(c, setView),
    () =>
      toast({
        title: "You're Offline",
        body: "Check your connection.",
        error: true,
      }),
  ),
);

fileList.addEventListener("click", (e) => {
  const hit = e.target instanceof Element ? e.target.closest("[data-action='send-file'], [data-act]") : null;
  if (!hit) return;
  const act = hit.getAttribute("data-act");
  if (act) rowAction(act, hit.getAttribute("data-key") ?? "");
  else pickFile();
});

actionsEl.addEventListener("click", (e) => {
  const target = e.target instanceof Element ? e.target.closest("[data-action]") : null;
  const id = target?.getAttribute("data-action");
  if (id === "approve") approve();
  else if (id === "cancel") void cancelPairing();
  else if (id === "end") askRevoke();
  else if (id === "done") void leave(c, io, "/", true);
  else if (id === "retry") retry();
  else if (id === "connect") location.assign("/auth/start");
  else if (id === "disconnect") disconnect();
  else if (id === "send-file") pickFile();
});

// Fills the support mail's facts (shared/support.js) as its link shows, and again on the way to it; if they cannot
// load, the plain link stands.
function fillMail() {
  const a = actionsEl.querySelector("[data-action='mail']");
  if (a)
    import("./shared/support.js").then(
      (m) =>
        a.setAttribute(
          "href",
          m.supportMail(MAIL_SUBJECT, {
            Page: "/a",
            State: String(c.error),
            Error: c.fault,
            Time: new Date().toISOString(),
            Browser: navigator.userAgent,
          }),
        ),
      () => {},
    );
}
for (const type of ["pointerdown", "focusin"]) actionsEl.addEventListener(type, fillMail);

filePick.addEventListener("change", () => {
  if (filePick.files?.length) choose(filePick.files);
});

// Its hint: core/drag.js, lazy.
const onDrag = (/** @type {DragEvent} */ e) => {
  if (!e.dataTransfer?.types.includes("Files")) return;
  e.preventDefault();
  if (e.type === "drop" && canAdd) choose(e.dataTransfer.files);
  import("./core/drag.js").then(
    (m) => m.hint(e.type, canAdd),
    () => {},
  );
};
addEventListener("dragenter", onDrag);
addEventListener("dragover", onDrag);
addEventListener("dragleave", onDrag);
addEventListener("drop", onDrag);

/** Picked or dropped files: each a row at once (core/add.js, lazy); if it cannot load, a toast with Reload. */
function choose(/** @type {ArrayLike<File>} */ files) {
  if (!files.length) return;
  c.error = null;
  c.retry = null;
  // Copied now: the next pick clears the input.
  const picks = Array.from(files);
  loadAdd().then(
    (add) => add.choose(picks),
    () => toast({ ...RELOAD, title: "That Didn't Load" }),
  );
}

/** A row's own buttons: Try Again, Choose File (to resume it), and Cancel or Remove. */
function rowAction(/** @type {string} */ act, /** @type {string} */ key) {
  if (act === "choose") return pickFile();
  const rec = c.adds.find((a) => a.key === key);
  loadAdd().then(
    (add) => {
      if (act === "retry" && rec) add.retry(rec);
      else if (rec) add.cancel(rec);
      // A staged file after a reload: this page holds no record of it.
      else void add.unstage(key);
    },
    () => toast({ ...RELOAD, title: "That Didn't Load" }),
  );
}

function retry() {
  const run = retryStep(c);
  render();
  run?.();
}

async function approve() {
  if (c.selected.length === 0 || c.approving || holding()) return;
  c.approving = true;
  render();
  const res = await api.post(
    "/api/approve",
    {
      ids: c.selected.filter((id) => !isStaged(id)),
      staged: c.selected.filter(isStaged),
    },
    c.pid,
  );
  c.approving = false;
  if (!res.ok) return fail(res.error, approve);
  void adder?.then((add) => add.stop());
  if (home()) return location.assign("/s?mode=demo");
  setView(res.value);
}

/** Opens the native picker; it needs this click as its user gesture. The add module loads while it is open. */
function pickFile() {
  c.error = null;
  c.retry = null;
  filePick.value = "";
  loadAdd().catch(() => {});
  render();
  filePick.click();
}

/** Cancel ends the pairing (the server deletes what was staged, D11). `canceling` keeps the server's own `pairing_invalid` push, which arrives first, from showing as expired. */
async function cancelPairing() {
  void adder?.then((add) => add.stop());
  c.canceling = true;
  const res = await api.post("/api/cancel", {}, c.pid);
  c.canceling = false;
  if (!res.ok) return fail(res.error);
  c.canceled = true;
  letGo();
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
  listOwn(view.kind);
}

/** The list is an owner's (a guest's is its Add a File row), and asked for once: a confirmed push can beat the answer. */
function listOwn(/** @type {PhoneView["kind"]} */ kind) {
  if (kind !== "guest" && !c.files && !listing) listFiles();
}

byId("revoke-end").addEventListener("click", endSession);

async function endSession() {
  const res = await api.post("/api/end", {}, c.pid);
  if (!res.ok) return fail(res.error, endSession);
  setView(res.value);
}

async function listFiles() {
  c.files = null;
  c.selected = c.selected.filter(isStaged);
  render();
  listing = true;
  const res = await loadFiles(api, /** @type {string} */ (c.pid));
  listing = false;
  if (!res.ok) return fail(res.error, listFiles);
  upNext = c.info?.mode === "live" ? await upNextOf(res.files) : [];
  c.files = res.files;
  // The demo ticks every item; a live list ticks its Up Next, else its first file.
  const first = c.info?.mode === "demo" ? res.files : res.files.slice(0, 1);
  c.selected = [...(upNext.length ? upNext : first.map((e) => e.id)), ...c.selected.filter(isStaged)];
  render();
  c.account = c.info?.mode === "live" && (await signedInToOneDrive());
  render();
}

/** The listed entries that are the library's Up Next, in its order; none where it cannot be read. @param {Entry[]} files */
async function upNextOf(files) {
  const res = await api.get("/api/library");
  const ids = res.ok && Array.isArray(res.value?.upNext) ? res.value.upNext : [];
  return ids.flatMap((/** @type {string} */ id) => files.filter((e) => e.id.split(":")[0] === id).map((e) => e.id));
}

/** Only the Graph source has an account to disconnect; the mock and demo sources answer `source: mock`. */
async function signedInToOneDrive() {
  const res = await api.get("/api/me");
  return res.ok && res.value?.source === "graph" && res.value?.signedIn === true;
}

async function disconnect() {
  const res = await api.post("/api/me/disconnect", {});
  if (!res.ok) return fail(res.error, disconnect);
  c.account = false;
  listFiles();
}

/** Follows the pairing live; a pushed error ends it (cancel elsewhere, Start Over, timeout). */
function attach(/** @type {string} */ pid) {
  c.pid = pid;
  c.channel = openChannel({
    url: `${wsUrl("/api/pair/ws")}?ref=${refOf(pid)}`,
    statePath: "/api/pair/state",
    credential: pid,
    helloKey: "pid",
    api,
    connect: (url) => new WebSocket(url),
    onView: (view) => setView(view),
    onError: (code) =>
      onRefusal(c, code, {
        drop: () => drop(pid),
        stop: () => c.channel?.stop(),
        fail,
      }),
    onLink: (link) => {
      offline = link !== "ok";
      countDown();
    },
  });
  addEventListener("online", () => c.channel?.nudge());
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) c.channel?.wake();
  });
}

/** What a claim or a resumed view says about the room; a guest's list is just its Add a File row. */
function learn(/** @type {ClaimResponse | PhoneView} */ x) {
  c.info = {
    roomName: x.room.name,
    registered: x.room.registered,
    match: x.match,
    choices: x.choices,
    mode: x.mode,
    kind: x.kind,
  };
  c.maxBytes = x.dropMaxBytes;
  if (x.kind === "guest") c.files = [];
}

/** @param {ClaimResponse} claim */
function paired(claim) {
  pids.set(PID_KEY, claim.pid);
  learn(claim);
  attach(claim.pid);
  render();
  if (!claim.choices) listOwn(claim.kind);
}

/** The tab's X-Bloop-Nonce: 32 random bytes as unpadded base64url, the owner of a signed-out claim's key (REL-14). */
function nonce() {
  let n = store.get("bloop.nonce");
  if (!n) {
    const b64 = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    n = b64.replace(/\+/g, "-").replace(/\//g, "_").slice(0, 43);
    store.set("bloop.nonce", n);
  }
  return n;
}

/**
 * One claim attempt is one Idempotency-Key, sent again by Try Again, so a lost answer replays (REL-14); api.js stays
 * as the room screen loads it. A live code refused signed out, or a code gone (unknown or expired) after sign-in, is
 * core/early.js's, with `/api/me` asked beside its load; if it cannot load, a dead code reads as its error and a live
 * one goes the guest way, which needs no sign-in.
 * @param {string} code
 * @param {string} [key]
 * @returns {Promise<void>}
 */
async function claim(code, kind = "owner", key = crypto.randomUUID(), resumed = false) {
  const headers = { "Idempotency-Key": key, "X-Bloop-Nonce": nonce() };
  const res = await createApi({
    fetch: (url, init) => fetch(url, { ...init, headers: { ...init?.headers, ...headers } }),
  }).post("/api/claim", { code, kind });
  if (res.ok) return paired(res.value);
  const auth = res.error === "auth_required";
  if (auth || (resumed && (res.error === "code_unknown" || res.error === "code_expired"))) {
    const who = api.get("/api/me");
    return import("./core/early.js").then(
      (m) => m.refused(res.error, { c, render, code, key, who, store, claim }),
      () => (auth ? claim(code, "guest") : fail(res.error)),
    );
  }
  fail(res.error, () => claim(code, kind, key, resumed));
}

async function resume(/** @type {string} */ pid) {
  const res = await api.get("/api/pair/state", pid);
  if (!res.ok) {
    const kind = refusal(res.error);
    if (kind !== "dead") return fail(kind === "offline" ? "offline" : res.error, () => resume(pid));
    drop(pid);
    // A dead pid reads as no pairing ("Scan the Code").
    nocode = true;
    return fail("pairing_invalid");
  }
  const view = /** @type {PhoneView} */ (res.value);
  learn(view);
  setView(view, pid);
  attach(pid);
  if (view.confirmed && LIVE_CLAIM.includes(view.state)) listOwn(view.kind);
}

function start() {
  // The floating panel's height, so the toast sits just above it (app.css --toast-lift).
  const panel = /** @type {HTMLElement} */ (actionsEl.parentElement);
  // A new width refits Ends in at once, not at the next second.
  new ResizeObserver(() => {
    countDown();
    document.documentElement.style.setProperty("--panel", `${panel.offsetHeight}px`);
  }).observe(panel);
  if (isFramed()) {
    c.error = "framed";
    render();
    return;
  }
  render();
  reloadOnRestore();
  setInterval(countDown, 1000);
  const pid = pids.get(PID_KEY);
  const next = () => {
    if (pid) return resume(pid);
    nocode = true;
    fail("pairing_invalid");
  };
  // A code kept across sign-in is fresher than a kept pid: this tab left for sign-in a moment ago. A scan drops it.
  if (bootCode) {
    store.remove(KEPT);
    return claim(bootCode);
  }
  const kept = takeClaim(store);
  // The owner claim again with its key, so a lost answer still replays.
  if (kept) claim(kept.code, "owner", kept.key, true);
  else next();
}

start();
