// The room screen's session: boot (resume or create), the channel and its views, renewing a dead screen, leaving,
// the buttons' actions, and the page's start.
/** @import {ErrorCode, ScreenView} from "../../src/shared/protocol.ts" */
/** @import {Booted, Minted, ScreenLauncher} from "./types.js" */
import { openChannel } from "./core/channel.js";
import { END_QUESTION, endLine } from "./core/copy-screen.js";
import { nextSeq, reportBody } from "./core/demo.js";
import { PID_KEY, refOf, SID_KEY, sameScreen } from "./core/store.js";
import { ENDED_HOLD_MS, ENDED_QR_RETURN_MS } from "./core/timing.js";
import { ariaFlag, frameThrottle, isFramed, reloadOnRestore, setText, wsUrl } from "./core/ui.js";
import { updateCount, wireCopy } from "./screen-code.js";
import { keyNow } from "./screen-paint.js";
import { fitQr } from "./screen-qr.js";
import { api, buttons, DEMO, dom, ending, pids, s, shownHere, store } from "./screen-state.js";
import { ERRORS } from "./shared/errors.js";

/** How long a Download click waits for the viewer's first fetch to open the session. */
const OPEN_WAIT_MS = 5000;

/**
 * @param {object} parts
 * @param {ReturnType<typeof import("./viewer.js").createViewer>} parts.viewer
 * @param {ScreenLauncher} parts.launcher
 * @param {ReturnType<typeof import("./residue.js").createResidue>} parts.residue
 * @param {ReturnType<typeof import("./screen-paint.js").createPaint>} parts.paint
 */
export function createBoot({ viewer, launcher, residue, paint }) {
  /** Bumped by every renew: a boot or a channel of an older screen stops acting. */
  let gen = 0;
  let seq = 0;
  let reporting = 0;
  /** The failure rules, loaded by the first refused boot. @type {typeof import("./core/poll.js") | null} */
  let failed = null;
  /** Clicks waiting for the first fetch to open the session: the server refuses a download mint until then. @type {(() => void)[]} */
  const opened = [];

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
    else paint.render();
  }

  function onView(/** @type {ScreenView} */ view) {
    if (view.state === "ended" && s.view?.state !== "ended") {
      ending.line = endLine(view.endReason, DEMO ? { ppt: false, download: null } : launcher.left());
      ending.since = Date.now();
      ending.asked = 0;
      ending.hold = ending.line || DEMO ? ENDED_HOLD_MS : ENDED_QR_RETURN_MS;
      // The listeners come with the first Session Ended; without them the hold runs its length.
      void import("./core/skip-ended.js").then((m) => m.listen(paint.skipEnded));
    }
    if (view.state === "ended" || view.state === "closed") dropMine(s.sid);
    s.view = view;
    if (view.state !== "approved") for (const open of opened.splice(0)) open();
    s.skew = view.now - Date.now();
    if (view.state === "ended" || view.state === "closed") residue.clear();
    // The credential is the screen's own, not the session's: it comes back so a reload resumes the waiting screen.
    else if (view.state === "waiting" && s.sid && store.get(SID_KEY) !== s.sid) store.set(SID_KEY, s.sid);
    launcher.onView(view);
    // Lazy until the phone's first Open; if it never loads, the phone's own wait ends with its words (link-ask.js).
    if (view.linkOpen) void import("./core/link-open.js").then((m) => m.follow(view, api, s.sid ?? ""));
    paint.render();
  }

  function onLink(/** @type {"ok" | "offline" | "down" | "blocked"} */ link) {
    s.link = link;
    paint.render();
  }

  function onError(/** @type {ErrorCode} */ code) {
    const target = ERRORS[code].screen;
    if (code === "unauthorized" || code === "screen_gone") return renew();
    if (target === "error" || target === "service_down") flagError();
  }

  function flagError() {
    s.errored = true;
    paint.render();
  }

  /** Stops the socket; a pending boot of an older gen drops out. */
  function stopSocket() {
    gen += 1;
    s.channel?.stop();
    s.channel = null;
  }

  /** The credential is dead: forget it and open a new screen. */
  function renew() {
    stopSocket();
    store.remove(SID_KEY);
    s.sid = null;
    s.view = null;
    s.shown = null;
    setText(dom.typedCode, "");
    dom.qrPanel.classList.add("is-empty");
    boot();
  }

  async function act(/** @type {string} */ path) {
    const res = await api.post(path, {}, s.sid);
    if (res.ok) onView(res.value);
    else if (res.error === "unauthorized" || res.error === "screen_gone") renew();
    else flagError();
  }

  /** Leaving: the end outlives the navigation (keepalive, home even if it fails), and the page forgets the screen. */
  function leave(/** @type {boolean} */ end) {
    const sid = s.sid;
    stopSocket();
    if (sid && end) void api.leave("/api/screen/end", sid);
    residue.clear();
    dropMine(sid);
  }

  /** The one-device pid is in localStorage, beyond residue's sweep. */
  function dropMine(/** @type {string | null} */ sid) {
    if (sameScreen(sid, pids.get(PID_KEY))) pids.remove(PID_KEY);
  }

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
      return /** @type {Booted} */ ({ ok: false, error: res.error });
    }
    if (res.ok && res.value.mode === (DEMO ? "demo" : "live"))
      return /** @type {Booted} */ ({ ok: true, sid, view: res.value });
    // A screen of the other mode would otherwise keep its session (and a demo slot) until it timed out.
    if (res.ok) await api.post("/api/screen/end", {}, sid);
    residue.forget();
    return null;
  }

  /** @returns {Promise<Booted>} */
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
      paint.render();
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

  /** Resolves once the session is open; a fetch that never comes lets the mint be refused and flag its error. */
  const sessionOpen = () =>
    s.view?.state === "approved"
      ? new Promise((done) => {
          opened.push(() => done(undefined));
          setTimeout(done, OPEN_WAIT_MS);
        })
      : Promise.resolve();

  const fallback = (/** @type {() => Promise<Minted>} */ run) => async () => {
    if ((await run()) === "failed") flagError();
  };

  function wire() {
    buttons.start_over.addEventListener("click", () => act("/api/screen/restart"));
    buttons.end.addEventListener("click", () => act("/api/screen/end"));
    // The logo's question is a modal, loaded on the tap; End beside it is the way out if it never loads.
    buttons.home.addEventListener("click", async () => {
      const { ask } = await import("./core/ask.js");
      if ((await ask({ ...END_QUESTION, rose: true })) === null) return;
      leave(true);
      location.assign("/");
    });
    // Back ends a waiting screen, so its code and demo slot go at once.
    buttons.back.addEventListener("click", () => leave(s.view?.state === "waiting"));
    buttons.present.addEventListener("click", () => viewer.present(true));
    wireCopy();
    buttons.renew.addEventListener("click", async () => {
      // aria-disabled, not disabled: the button keeps focus while the new screen loads.
      if (buttons.renew.getAttribute("aria-disabled")) return;
      ariaFlag(buttons.renew, "aria-disabled", true);
      stopSocket();
      await api.post("/api/screen/end", {}, s.sid);
      renew();
    });
    buttons.open.addEventListener("click", () => {
      if (keyNow() !== "files_waiting") return launcher.click();
      if (!s.channel?.send({ t: "open.click" })) flagError();
    });
    buttons.download.addEventListener(
      "click",
      fallback(async () => {
        await sessionOpen();
        return launcher.download(paint.target());
      }),
    );
    buttons.pdf.addEventListener("click", fallback(launcher.showPdf));
  }

  function start() {
    if (isFramed()) return;
    // A phone may run the demo (it approves on itself); a live screen needs room for the pane, which app.css takes away
    // from a window too small for it.
    if (DEMO) document.body.classList.add("is-demo");
    else if (getComputedStyle(dom.pane).display === "none") return;
    // The bar and footer wait for the first paint only once the script runs (app.css is-booting).
    document.body.classList.add("is-booting");
    dom.main.dataset.mode = "idle";
    dom.typedSite.textContent = `${location.host}/code`;
    wire();
    // The room is main's box, whatever the window does to it.
    new ResizeObserver(frameThrottle(fitQr)).observe(dom.main);
    // The steps' width is their words': the font arriving late changes it.
    void document.fonts.ready.then(fitQr);
    addEventListener("online", () => s.channel?.nudge());
    addEventListener("pagehide", () => launcher.closePdf());
    reloadOnRestore();
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) s.channel?.wake();
    });
    setInterval(() => (dom.main.dataset.mode === "waiting" ? updateCount() : undefined), 1000);
    boot();
  }

  return { start, report, reporting: () => reporting > 0 };
}
