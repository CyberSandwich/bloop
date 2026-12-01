// The room screen (/s): the QR and typed code, the session through its Screen object, the fallbacks; the viewer.
/** @import {ScreenView} from "../../src/shared/protocol.ts" */
import { createApi } from "./core/api.js";
import { openChannel } from "./core/channel.js";
import { endLine, REPORT, screenCopy } from "./core/copy-screen.js";
import { nextSeq, reportBody } from "./core/demo.js";
import { clock, itemName, qrLabel } from "./core/format.js";
import { qrMatrix, qrPath, qrSize } from "./core/qr.js";
import { firstFile, hasPdf, liveViewable, screenKey } from "./core/states.js";
import { PID_KEY, pidStore, refOf, SID_KEY, sameScreen, sessionStore } from "./core/store.js";
import {
  CODE_GRACE_MS,
  CODE_TTL_MS,
  ENDED_HOLD_MS,
  ENDED_QR_RETURN_MS,
  ENDED_SKIP_GRACE_MS,
  ERROR_RECOVER_MS,
} from "./core/timing.js";
import {
  ariaFlag,
  byId,
  el,
  focusTitle,
  frameThrottle,
  isFramed,
  lostFocus,
  reloadOnRestore,
  setText,
  show,
  wsUrl,
} from "./core/ui.js";
import { createLauncher } from "./launcher.js";
import { createResidue } from "./residue.js";
import { format } from "./shared/codes.js";
import { ERRORS } from "./shared/errors.js";
import { IN_SESSION } from "./shared/session.js";
import { createViewer, fetchOpen } from "./viewer.js";

const api = createApi();
const store = sessionStore();
const pids = pidStore();
const DEMO = new URLSearchParams(location.search).get("mode") === "demo";

const main = byId("main");
const pane = byId("pane");
const ring = byId("ring");
const ringRect = byId("ring-rect");
const stage = byId("stage");
const heading = byId("heading");
const line = byId("line");
const qrPanel = byId("qr-panel");
const qrSvg = byId("qr");
const qrPathEl = byId("qr-path");
const matchEl = byId("match");
const awaiting = byId("awaiting");
const typedHost = byId("typed-host");
const typedCode = byId("typed-code");
const polite = byId("polite");
const dlNote = byId("dl-note");
const controls = byId("controls");
const buttons = {
  back: byId("b-back"),
  start_over: byId("b-start-over"),
  home: byId("b-home"),
  here: byId("b-here"),
  phone: byId("b-phone"),
  continue: byId("b-continue"),
  waitlist: byId("b-waitlist"),
  copy: byId("b-copy"),
  renew: byId("b-new"),
  end: byId("b-end"),
  present: byId("b-present"),
  open: byId("b-open"),
  download: byId("b-download"),
  pdf: byId("b-pdf"),
};

/** Where a live file on stage can be reported: the screen's non-secret ref names the session (the page never sees a file). */
const reportLink = el(
  "a",
  {
    class: "btn text",
    target: "_blank",
    rel: "noopener",
    "data-feature": "report-link",
  },
  [REPORT],
);
reportLink.hidden = true;
controls.append(reportLink);

/** @type {import("./types.js").ScreenPage} */
const s = {
  view: null,
  skew: 0,
  link: "ok",
  errored: false,
  limited: false,
  sid: null,
  channel: null,
  shown: null,
  scene: null,
  timers: {},
};

let seq = 0;
let reporting = 0;
/** A live session takes the report of a deck only (PAIR-13): a photo's or a video's tap stays here. */
const reportable = () => {
  const item = viewer.item();
  return DEMO || (item?.kind === "file" && item.show === "deck");
};

/** A tap here, so the phone's mark stays true (PAIR-13). */
async function report() {
  const shown = viewer.shown();
  const { view } = s;
  // A report names the view it was made on (REL-13), so none goes before the first view.
  if (!shown || !view || !reportable()) return;
  reporting += 1;
  seq = nextSeq(Math.max(seq, view.seq));
  const res = await api.post("/api/screen/shown", reportBody(shown, seq, view), s.sid, true);
  reporting -= 1;
  if (res.ok && res.value.v > (s.view?.v ?? -1)) onView(res.value);
  else render();
}

/** The file on stage is shown in this page, not launched in an app. */
const shownHere = () => liveViewable(s.view);

const viewer = createViewer({
  relink: (item) => launcher.relink(item),
  bundle: (item) => launcher.bundle(item),
  onChange: () => render(),
  tapped: report,
  busy: () => reporting > 0,
});

const launcher = createLauncher({
  api,
  sid: () => s.sid,
  assign: (url) => (DEMO ? fetchOpen(url) : location.assign(url)),
  openWindow: (url, item, mode) => (DEMO || shownHere() ? viewer.take(url, item, mode) : window.open(url, "bloop-pdf")),
  startDownload(url) {
    const a = el("a", { href: url, download: "" });
    document.body.append(a);
    a.click();
    a.remove();
  },
  hasGesture: () => DEMO || (navigator.userActivation?.isActive ?? true),
  report: (mode) => DEMO || (s.channel?.send({ t: "launched", mode }) ?? false),
  onChange: () => render(),
});

const residue = createResidue({
  store,
  launcher,
  storage: (() => {
    try {
      return globalThis.sessionStorage;
    } catch {
      return null;
    }
  })(),
  cleanUrl: () => history.replaceState(null, "", location.pathname + location.search),
});

const serverNow = () => Date.now() + s.skew;
/** Bumped by every renew: a boot or a channel of an older screen stops acting. */
let gen = 0;
/** The line under Session Ended, fixed when the session ends (the launcher forgets at once). */
let ended = "";
// Session Ended's countdown, from when this page saw the end (never before the server's), and its one request per floor.
let endedSince = 0;
let endedHold = 0;
let endedAsked = 0;

/** One named timer: setting it again replaces the old one. */
function after(/** @type {string} */ name, /** @type {number} */ ms, /** @type {() => void} */ fn) {
  clearTimeout(s.timers[name]);
  s.timers[name] = setTimeout(fn, ms);
}
const cancel = (/** @type {string} */ name) => clearTimeout(s.timers[name]);

/** The card's size, its QR's and the ring's: the card is the QR. */
const sizeQr = (/** @type {number} */ n) => ["width", "height"].map((k) => qrSvg.setAttribute(k, String(n)));

/**
 * The layout from the room each one leaves the QR, a slot check as the viewer's pill takes (placeControls), never a
 * viewport media query: beside the text where that holds it as large as stacking would (a tie goes beside), else
 * stacked under the title. Each is measured with the card at 0, inside main's padding; beside, the block is centered,
 * so twice the card's left is the width the text leaves it. No card on the page, no layout. The ring is the card's
 * edge (radius 28, as app.css): its dash starts at the top center and runs clockwise.
 */
function fitQr() {
  if (!qrPanel.offsetParent) return main.classList.remove("is-beside");
  sizeQr(0);
  main.classList.add("is-beside");
  const side = 2 * qrPanel.offsetLeft;
  main.classList.remove("is-beside");
  const room = innerHeight - 2 * parseFloat(getComputedStyle(main).paddingTop);
  // Half the height, and at least 205 (5 px a module, about 5.4 cm: a camera reads it from arm's length) where it fits.
  const want = Math.max(205, innerHeight / 2);
  const under = Math.min(want, pane.clientWidth, room - pane.offsetHeight);
  const beside = Math.min(want, side, room);
  main.classList.toggle("is-beside", beside >= under);
  const size = qrSize(Math.max(beside, under), devicePixelRatio);
  sizeQr(size);
  pane.style.setProperty("--qr", `${size}px`);
  const r = 28;
  const perimeter = 4 * (size - 2 * r) + 2 * Math.PI * r;
  ringRect.setAttribute("stroke-dashoffset", String((-100 * (size / 2 - r)) / perimeter));
}

function uncopied() {
  buttons.copy.classList.remove("is-copied");
  setText(polite, "");
}

function drawCode(/** @type {import("../../src/shared/protocol.ts").CodeView} */ code) {
  if (code.code === s.shown) return;
  const first = s.shown === null;
  s.shown = code.code;
  // A check beside a code it never copied would lie.
  cancel("copied");
  uncopied();
  const paint = () => {
    qrPathEl.setAttribute("d", qrPath(qrMatrix(code.qrUrl)));
    qrSvg.setAttribute("aria-label", qrLabel(code.code, location.host));
    setText(typedCode, format(code.code));
    ring.classList.add("snap");
    updateRing();
    void ring.getBoundingClientRect();
    ring.classList.remove("snap");
    qrPanel.classList.remove("is-swapping");
  };
  if (first) paint();
  else {
    qrPanel.classList.add("is-swapping");
    setTimeout(paint, 150);
  }
}

/** The ring's length is the code's life left; the transition glides between the 1 s steps. */
function updateRing() {
  if (!s.view?.code) return;
  const from = s.view.code.expiresAt - CODE_TTL_MS;
  const left = 100 - 100 * Math.min(1, Math.max(0, (serverNow() - from) / (CODE_TTL_MS - CODE_GRACE_MS)));
  ringRect.setAttribute("stroke-dasharray", `${left} ${100 - left}`);
  // A round cap would leave a dot on an empty ring.
  ring.classList.toggle("is-out", left <= 0);
}

const MODE = {
  waiting: "waiting",
  scanned: "scanned",
  choosing: "scanned",
  files_waiting: "scanned",
  demo_open: "viewer",
  ended: "ended",
};

/** The failure rules, loaded by the first refused boot. @type {typeof import("./core/poll.js") | null} */
let failed = null;
/** The network failures' words, loaded by the first one. @type {typeof import("./core/net-states.js") | null} */
let net = null;
const keyNow = () =>
  screenKey({
    view: s.view,
    link: s.link,
    errored: s.errored,
    limited: s.limited,
  });

function render() {
  const key = keyNow();
  const mode = MODE[/** @type {keyof typeof MODE} */ (key)] ?? key;
  // A claim keeps the waiting layout in place (design.md section 7), so waiting and scanned are one scene.
  const scene = mode === "scanned" ? "waiting" : mode;
  const changed = s.scene !== null && scene !== s.scene;
  s.scene = scene;
  paint(read(key));
  if (!changed) return;
  pane.classList.remove("enter");
  void pane.offsetWidth;
  pane.classList.add("enter");
}

/**
 * Everything paint reads of the page's state, taken once, so paint itself reads no module state but the code drawn.
 * The viewer is brought up to date first: it holds the item on the stage.
 * @param {import("../../src/shared/protocol.ts").ScreenStateKey} key
 */
function read(key) {
  const view = s.view;
  const parks = key !== "demo_open" && !!view && IN_SESSION.includes(view.state);
  if (key === "demo_open") viewer.render(view);
  else if (!parks) viewer.render(null);
  return {
    key,
    view,
    parks,
    item: viewer.item() ?? firstFile(view?.items ?? []),
    demo: DEMO,
    mine: sameScreen(s.sid, pids.get(PID_KEY)),
    click: launcher.needsClick(),
    endLine: ended,
    host: location.host,
    // A spent mint budget hides the item's fallbacks: another click could only be refused.
    mintable: !launcher.spent(target()),
    presentable: viewer.presentable(),
    arriving: viewer.arriving(),
    net,
  };
}

/** @param {ReturnType<typeof read>} f */
function paint(f) {
  const { key, view: v, item } = f;
  const facts = {
    room: v?.room.name ?? "",
    match: v?.match ?? null,
    file: item ? itemName(item) : null,
    endsAt: v?.endsAt ? clock(v.endsAt) : null,
    guest: v?.kind === "guest",
    waiting: v?.state === "offered" ? v.items.length : (v?.stagedCount ?? 0),
    demo: f.demo,
    openMode: v?.openMode ?? null,
    mine: f.mine,
    click: f.click,
    endLine: f.endLine,
    inSession: !!v?.endsAt && v.state !== "ended",
    host: f.host,
  };
  const copy = screenCopy(key, facts);
  if (key === "service_down" || key === "network_blocked") {
    if (f.net) Object.assign(copy, f.net.screenNet(key, facts));
    else
      void import("./core/net-states.js").then((m) => {
        net = m;
        render();
      });
  }

  if (f.parks) viewer.park(copy.heading);
  const changed = heading.textContent !== copy.heading;
  setText(heading, copy.heading);
  // An unregistered room has no name: no empty heading for assistive tech to meet.
  show(heading, !!copy.heading);
  setText(line, copy.line);
  stage.setAttribute("role", copy.alert ? "alert" : "status");
  stage.setAttribute("aria-live", copy.alert ? "assertive" : "polite");

  const mode = MODE[/** @type {keyof typeof MODE} */ (key)] ?? "busy";
  main.dataset.mode = mode;
  controls.classList.toggle("glass", mode === "viewer");
  qrPanel.classList.toggle("is-scanned", mode === "scanned");
  const code = v?.code && mode === "waiting" ? v.code : null;
  if (code) drawCode(code);
  qrPanel.classList.toggle("is-empty", s.shown === null);
  setText(matchEl, v?.match ?? "");
  show(matchEl, mode === "scanned");
  // A claim's status only: files waiting say how many.
  const claimed = key === "scanned" || key === "choosing";
  main.classList.toggle("is-claimed", claimed);

  const has = (/** @type {import("./types.js").ScreenControl} */ c) => copy.controls.includes(c);
  // Another phone's claim shows the title and the number alone; this browser's own shows its line and Continue.
  main.classList.toggle("is-pending", claimed && !has("continue"));
  // Waiting or refreshing is all a busy room screen can do: Back would leave the lectern on the home page.
  show(
    buttons.back,
    !has("start_over") &&
      !has("end") &&
      !["ended", "offline", "service_down", "network_blocked", "rate_limited"].includes(key),
  );
  show(buttons.start_over, has("start_over"));
  show(buttons.home, has("end"));
  show(buttons.end, has("end"));
  // The logo's question and the item sheet open only in a session. Failed, a popover still closes; the tap can land.
  // The module installs itself once (a module runs once); a later paint asks again.
  if (has("end")) import("./core/dismiss.js").catch(() => {});
  show(buttons.here, has("here") && !!code);
  show(buttons.phone, has("here") && !!code);
  if (code) for (const b of [buttons.here, buttons.phone]) b.setAttribute("href", `/a?c=${code.code}`);
  show(buttons.continue, has("continue"));
  show(buttons.waitlist, has("waitlist"));
  setText(awaiting, copy.line);
  show(awaiting, claimed && has("continue"));
  document.body.classList.add("is-ready");
  show(buttons.open, has("open") || f.click);
  setText(buttons.open, key === "files_waiting" ? "Show" : "Open");
  const viewing = key === "demo_open";
  // The viewer's Download is the item's; `approved` refuses a download mint until the first fetch opens the session.
  const download = viewing ? item?.kind === "file" && v?.state !== "approved" : has("download");
  show(buttons.download, f.mintable && download);
  show(dlNote, !f.demo && f.mintable && download);
  // Until PowerPoint has failed, Download is the way out beside the launch: secondary to Open.
  const instead = !viewing && key !== "open_fallback";
  setText(buttons.download, instead ? "Download It Instead" : "Download");
  buttons.download.classList.toggle("secondary", instead);
  buttons.download.classList.toggle("primary", !instead);
  show(buttons.pdf, f.mintable && has("pdf") && hasPdf(v));
  // Only where a report can name the file on stage: a live viewer, never the demo; the pill is hidden while presenting.
  show(reportLink, viewing && !f.demo && !!s.sid && item?.kind === "file");
  if (s.sid) reportLink.setAttribute("href", `/report?s=${refOf(s.sid)}`);
  // A photo on its way holds Present's place, disabled, so the pill keeps one shape.
  show(buttons.present, viewing && (f.presentable || f.arriving));
  buttons.present.toggleAttribute("disabled", !f.presentable);
  // With the sidebar showing, the h1 is visually hidden: focus lands on the selected row instead. With no heading
  // (an unregistered room) there is no title to land on; the stage's live region announces the line.
  const row = document.querySelector("#items [aria-current]");
  const title = row instanceof HTMLElement && row.offsetParent ? row : copy.heading ? heading : null;
  if (changed && title && lostFocus()) focusTitle(title);
  fitQr();
  if (mode === "waiting") updateRing();
  schedule(key);
}

function schedule(/** @type {import("../../src/shared/protocol.ts").ScreenStateKey} */ key) {
  const v = s.view;
  if (key === "waiting" && v) {
    if (!v.code) after("rotate", 0, requestCode);
    else after("rotate", Math.max(0, v.code.expiresAt - CODE_GRACE_MS - serverNow()), requestCode);
  } else cancel("rotate");

  if (key === "ended") after("ended", Math.max(0, endedHold - (Date.now() - endedSince)), leaveEnded);
  else cancel("ended");

  if (key === "error") after("error", ERROR_RECOVER_MS, recover);
  else cancel("error");
}

function requestCode() {
  s.channel?.send({ t: "code.next" });
}

// A refusal (rate_limited) changes no view, so the timer asks again after each floor until the screen leaves ended.
function leaveEnded() {
  const since = Date.now() - endedAsked;
  if (since < ENDED_QR_RETURN_MS) return after("ended", ENDED_QR_RETURN_MS - since, leaveEnded);
  endedAsked = Date.now();
  requestCode();
  after("ended", ENDED_QR_RETURN_MS, leaveEnded);
}

function recover() {
  s.errored = false;
  render();
  s.channel?.refresh();
}

function onView(/** @type {ScreenView} */ view) {
  if (view.state === "ended" && s.view?.state !== "ended") {
    ended = endLine(view.endReason, DEMO ? { ppt: false, download: null } : launcher.left());
    endedSince = Date.now();
    endedAsked = 0;
    endedHold = ended || DEMO ? ENDED_HOLD_MS : ENDED_QR_RETURN_MS;
    // The listeners come with the first Session Ended; without them the hold runs its length.
    void import("./core/skip-ended.js").then((m) => m.listen(skipEnded));
  }
  if (view.state === "ended" || view.state === "closed") dropMine(s.sid);
  s.view = view;
  s.skew = view.now - Date.now();
  if (view.state === "ended" || view.state === "closed") residue.clear();
  // The credential is the screen's own, not the session's: it comes back so a reload resumes the waiting screen.
  else if (view.state === "waiting" && s.sid && store.get(SID_KEY) !== s.sid) store.set(SID_KEY, s.sid);
  launcher.onView(view);
  // Lazy until the phone's first Open; if it never loads, the phone's own wait ends with its words (link-ask.js).
  if (view.linkOpen) void import("./core/link-open.js").then((m) => m.follow(view, api, s.sid ?? ""));
  render();
}

function onLink(/** @type {"ok" | "offline" | "down" | "blocked"} */ link) {
  s.link = link;
  render();
}

function onError(/** @type {import("../../src/shared/protocol.ts").ErrorCode} */ code) {
  const target = ERRORS[code].screen;
  if (code === "unauthorized" || code === "screen_gone") return renew();
  if (target === "error" || target === "service_down") flagError();
}

function flagError() {
  s.errored = true;
  render();
}

/** Stops the socket; a pending boot of an older gen drops out. */
function letGo() {
  gen += 1;
  s.channel?.stop();
  s.channel = null;
}

/** The credential is dead: forget it and open a new screen. */
function renew() {
  letGo();
  store.remove(SID_KEY);
  s.sid = null;
  s.view = null;
  s.shown = null;
  setText(typedCode, "");
  qrPanel.classList.add("is-empty");
  boot();
}

async function act(/** @type {string} */ path) {
  const res = await api.post(path, {}, s.sid);
  if (res.ok) onView(res.value);
  else if (res.error === "unauthorized" || res.error === "screen_gone") renew();
  else flagError();
}

buttons.start_over.addEventListener("click", () => act("/api/screen/restart"));
buttons.end.addEventListener("click", () => act("/api/screen/end"));
/** Leaving: the end outlives the navigation (keepalive, home even if it fails), and the page forgets the screen. */
function leave(/** @type {boolean} */ end) {
  const sid = s.sid;
  letGo();
  if (sid && end) void api.leave("/api/screen/end", sid);
  residue.clear();
  dropMine(sid);
}

/** The one-device pid is in localStorage, beyond residue's sweep. */
function dropMine(/** @type {string | null} */ sid) {
  if (sameScreen(sid, pids.get(PID_KEY))) pids.remove(PID_KEY);
}
byId("b-leave").addEventListener("click", () => {
  leave(true);
  location.assign("/");
});
// Back ends a waiting screen, so its code and demo slot go at once.
buttons.back.addEventListener("click", () => leave(s.view?.state === "waiting"));
buttons.present.addEventListener("click", () => viewer.present(true));
// A tap anywhere but a link, or Enter, cuts Session Ended to the server's floor (design.md section 7, Ended).
function skipEnded() {
  if (keyNow() !== "ended" || Date.now() - endedSince < ENDED_SKIP_GRACE_MS) return;
  // The line under the title stays what the end set: a tap only shortens the hold.
  endedHold = ENDED_QR_RETURN_MS;
  render();
}
buttons.copy.addEventListener("click", () => {
  if (!s.shown) return;
  navigator.clipboard?.writeText(format(s.shown)).then(
    () => {
      buttons.copy.classList.add("is-copied");
      setText(polite, "Copied");
      after("copied", 1500, uncopied);
    },
    () => {},
  );
});
buttons.renew.addEventListener("click", async () => {
  // aria-disabled, not disabled: the button keeps focus while the new screen loads.
  if (buttons.renew.getAttribute("aria-disabled")) return;
  ariaFlag(buttons.renew, "aria-disabled", true);
  letGo();
  await api.post("/api/screen/end", {}, s.sid);
  renew();
});
buttons.open.addEventListener("click", () => {
  if (keyNow() !== "files_waiting") return launcher.click();
  if (!s.channel?.send({ t: "open.click" })) flagError();
});
const target = () => (viewer.item() ? viewer.at() : undefined);

const fallback = (/** @type {() => Promise<import("./types.js").Minted>} */ run) => async () => {
  if ((await run()) === "failed") flagError();
};
buttons.download.addEventListener(
  "click",
  fallback(() => launcher.download(target())),
);
buttons.pdf.addEventListener("click", fallback(launcher.showPdf));

function connect(/** @type {string} */ sid) {
  s.sid = sid;
  // A channel that is no longer current (a renew replaced it) is ignored, whatever it still delivers.
  const ch = openChannel({
    url: `${wsUrl("/api/screen/ws")}?ref=${refOf(sid)}`,
    statePath: "/api/screen/state",
    credential: sid,
    helloKey: "sid",
    api,
    connect: (url) => new WebSocket(url),
    onView: (view) => ch === s.channel && onView(view),
    onError: (code) => ch === s.channel && onError(code),
    onFrame: (frame) => {
      // A deck the page shows itself is never launched in PowerPoint: the approval's protocol link goes unused.
      if (ch === s.channel && frame.t === "open")
        launcher.launch(shownHere() ? { ...frame.links, protocol: null } : frame.links, frame.item);
    },
    onLink: (link) => ch === s.channel && onLink(link),
  });
  s.channel = ch;
}

/** The stored screen of this page's mode, or null; only the tab that created it holds its sid. */
async function resume() {
  const sid = store.get(SID_KEY);
  if (!sid) return null;
  const res = await api.get("/api/screen/state", sid);
  if (!res.ok && (res.error === "offline" || res.error === "service_down" || res.error === "network_blocked")) {
    return /** @type {import("./types.js").Booted} */ ({
      ok: false,
      error: res.error,
    });
  }
  if (res.ok && res.value.mode === (DEMO ? "demo" : "live"))
    return /** @type {import("./types.js").Booted} */ ({
      ok: true,
      sid,
      view: res.value,
    });
  // A screen of the other mode would otherwise keep its session (and a demo slot) until it timed out.
  if (res.ok) await api.post("/api/screen/end", {}, sid);
  residue.forget();
  return null;
}

/** @returns {Promise<import("./types.js").Booted>} */
async function create() {
  const res = await api.call("POST", "/api/screens", {
    body: { mode: DEMO ? "demo" : "live" },
    timeout: true,
  });
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true, sid: res.value.sid, view: res.value.view };
}

/** Resumes or creates the screen, with backoff while offline or refused. */
async function boot(attempt = 0) {
  const g = gen;
  const booted = (await resume()) ?? (await create());
  if (g !== gen) return;
  s.limited = !booted.ok && booted.error === "rate_limited";
  if (!booted.ok) {
    failed ??= await import("./core/poll.js");
    if (g !== gen) return;
    const next = failed.bootFailed(booted.error, s.link, attempt + 1, !!s.view);
    s.link = next.link;
    render();
    setTimeout(() => g === gen && boot(attempt + 1), next.wait);
    return;
  }
  ariaFlag(buttons.renew, "aria-disabled", false);
  failed?.bootGate(false);
  s.link = "ok";
  // The sid first: the first view can already ask for a link. Stored only now, so a boot that a later gen dropped
  // leaves nothing to resume.
  s.sid = booted.sid;
  store.set(SID_KEY, booted.sid);
  onView(booted.view);
  connect(booted.sid);
}

function start() {
  if (isFramed()) return;
  // A phone may run the demo (it approves on itself); a live screen needs room for the pane, which app.css takes away
  // from a window too small for it.
  if (DEMO) document.body.classList.add("is-demo");
  else if (getComputedStyle(pane).display === "none") return;
  // The bar and footer wait for the first paint only once the script runs (app.css is-booting).
  document.body.classList.add("is-booting");
  main.dataset.mode = "idle";
  typedHost.textContent = location.host;
  addEventListener("resize", frameThrottle(fitQr));
  addEventListener("online", () => s.channel?.nudge());
  addEventListener("pagehide", () => launcher.closePdf());
  reloadOnRestore();
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) s.channel?.wake();
  });
  setInterval(() => (main.dataset.mode === "waiting" ? updateRing() : undefined), 1000);
  boot();
}

start();
