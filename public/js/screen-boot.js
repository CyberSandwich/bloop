// The room screen's session: boot (resume or create), the channel and its views, renewing a dead screen, leaving,
// the buttons' actions, and the page's start.
/** @import {ErrorCode, ScreenView} from "../../src/shared/protocol.ts" */
/** @import {Booted, Minted, ScreenLauncher} from "./types.js" */
import { openChannel, retryIn } from "./core/channel.js";
import { END_QUESTION, endLine } from "./core/copy-screen.js";
import { nextSeq, reportBody } from "./core/demo.js";
import { opensByHand } from "./core/states.js";
import { CLAIM_KEY, FO_KEY, PID_KEY, refOf, SID_KEY, sameScreen } from "./core/store.js";
import { ENDED_HOLD_MS, ENDED_QR_RETURN_MS, OFFLINE_HOLD_MS } from "./core/timing.js";
import { isFramed, reloadOnRestore, wsUrl } from "./core/ui.js";
import { dropCode, wireCopy } from "./screen-code.js";
import { keyNow } from "./screen-paint.js";
import { watchRoom } from "./screen-qr.js";
import {
  after,
  api,
  buttons,
  cancel,
  DEMO,
  dom,
  ending,
  pids,
  s,
  serverNow,
  shownHere,
  store,
} from "./screen-state.js";
import { ERRORS } from "./shared/errors.js";
import { DRAWS, IN_SESSION, LIVE_CLAIM, SCREEN_STATE } from "./shared/session.js";

/** How long a Download click waits for the session to open, by the page's own report or the viewer's first fetch. */
const OPEN_WAIT_MS = 5000;
/** How often the hold looks at the clock: a PC that slept past its end is late by this much, no more. */
const HOLD_TICK_MS = 1000;
/** After an End the server did not take, how long until it is asked how the session stands. */
const END_AGAIN_MS = 5000;
/** The same for a Stop that goes back to this tab's files. */
const STOP_AGAIN_MS = 2000;
/** The answers of a line that is down. @type {ErrorCode[]} */
const AWAY = ["offline", "service_down", "network_blocked"];
/** How long the file host has to answer: well inside the time a phone takes to scan, pick and approve. */
const FILE_HOST_MS = 4000;

/**
 * @param {object} parts
 * @param {ReturnType<typeof import("./viewer-lazy.js").createLazyViewer>} parts.viewer
 * @param {ScreenLauncher} parts.launcher
 * @param {ReturnType<typeof import("./residue.js").createResidue>} parts.residue
 * @param {ReturnType<typeof import("./screen-paint.js").createPaint>} parts.paint
 */
export function createBoot({ viewer, launcher, residue, paint }) {
  /** Bumped by every renew: a boot or a channel of an older screen stops acting. */
  let gen = 0;
  let seq = 0;
  let reporting = 0;
  /** A session has run: its watch (screen-watch.js) is told of every view from then on, its end too. */
  let watching = false;
  /** The failure rules, loaded by the first refused boot. @type {typeof import("./core/poll.js") | null} */
  let failed = null;
  /** The next try of a failed start, while one waits. @type {(() => void) | null} */
  let retry = null;
  /** Offline, and the session's slide still stands (OFFLINE_HOLD_MS). */
  let holding = false;
  /**
   * The hold of the last view: gaps with no view between them share one. It ends at `until`, or with `left` used up
   * where the clock was set back.
   */
  let hold = { view: /** @type {ScreenView | null} */ (null), left: 0, until: 0 };
  /** When the session that End was pressed on here was approved: this page never shows it again. @type {number | null} */
  let over = null;
  let telling = false;
  /** End's open question; a session that ends meanwhile closes it. @type {AbortController | null} */
  let asking = null;
  /** Clicks waiting for the session to open: the server refuses a download mint until then. @type {(() => void)[]} */
  const opened = [];

  /** A tap here, so the phone's mark stays true (PAIR-13). */
  async function report() {
    const shown = viewer.shown();
    const { view } = s;
    // A report names the view it was made on (REL-13), so none goes before the first view.
    if (!shown || !view) return;
    const stopped = view.shown?.present && !shown.present;
    reporting += 1;
    seq = nextSeq(Math.max(seq, view.seq), serverNow());
    const res = await api.post("/api/screen/shown", reportBody(shown, seq, { v: viewer.base() }), s.sid, true);
    reporting -= 1;
    // Presented from this very tab: its files are the page to go back to, with no other device to choose the next. A
    // refused Stop goes there too; with the line down there is no page to go to, so it is told again until there is.
    if (stopped && DEMO && tabClaimed()) {
      if (res.ok || !AWAY.includes(res.error)) return location.assign("/a");
      after("stopped", STOP_AGAIN_MS, report);
    }
    if (res.ok && res.value.v > (s.view?.v ?? -1)) onView(res.value);
    else paint.render();
  }

  /** This tab claimed its own screen (Present Here), and holds that pairing still. */
  function tabClaimed() {
    const claim = store.get(CLAIM_KEY);
    return sameScreen(s.sid, claim) && claim === pids.get(PID_KEY);
  }

  /** The last view the server was told is on the stage; the same turn again, after a lost socket, is another view. */
  let drew = /** @type {ScreenView | null} */ (null);
  /** The phone's turn is on the stage (REMOTE_RULES, `awaits`); with no socket a report says the same. */
  function drawn(/** @type {ScreenView} */ view) {
    if (view === drew) return;
    drew = view;
    if (!s.channel?.send({ t: "seen", base: view.v })) void report();
  }

  function onView(/** @type {ScreenView} */ view) {
    cancel("end");
    if (view.approvedAt === over && IN_SESSION.includes(view.state)) {
      void tellEnd();
      view = { ...view, state: "ended", endReason: "screen", items: [] };
    }
    if (view.kind) viewer.warm();
    if (view.state === "ended" && s.view?.state !== "ended") {
      const left = DEMO ? { ppt: false, downloads: [] } : launcher.left();
      ending.line = endLine(view.endReason, left);
      ending.left = left.ppt || left.downloads.length > 0;
      ending.since = Date.now();
      ending.asked = 0;
      ending.hold = ending.line || DEMO ? ENDED_HOLD_MS : ENDED_QR_RETURN_MS;
      // The listeners come with the first Session Ended; without them the hold runs its length.
      void import("./core/skip-ended.js").then((m) => m.listen(paint.skipEnded));
    }
    if (view.state === "ended" || view.state === "closed") dropMine(s.sid);
    s.view = view;
    if (!IN_SESSION.includes(view.state)) asking?.abort();
    if (view.state !== "approved") for (const open of opened.splice(0)) open();
    s.skew = view.now - Date.now();
    if (view.state === "ended" || view.state === "closed") residue.clear();
    // The credential is the screen's own, not the session's: it comes back so a reload resumes the waiting screen.
    else if (view.state === "waiting" && s.sid && store.get(SID_KEY) !== s.sid) store.set(SID_KEY, s.sid);
    launcher.onView(view);
    // Lazy until the first session: the PC kept awake, and the word before the end.
    watching ||= !!view.endsAt;
    if (watching) {
      import("./screen-watch.js").then((m) => m.watch(view, s.skew)).catch(() => {});
      // Now, so End can ask with the line down too.
      import("./core/ask.js").catch(() => {});
    }
    // Lazy until the phone's first Open; if it never loads, the phone's own wait ends with its words (link-ask.js).
    if (view.linkOpen) void import("./core/link-open.js").then((m) => m.follow(view, api, s.sid ?? ""));
    paint.render();
  }

  /** Any news but `offline` ends the hold, so what the phone did meanwhile shows as soon as the link is back. */
  function onLink(/** @type {"ok" | "offline" | "down" | "blocked"} */ link) {
    if (link === "offline" && holding) return;
    const { view } = s;
    if (link !== "offline" || s.link !== "ok" || !view || !IN_SESSION.includes(view.state)) return setLink(link);
    if (hold.view !== view) {
      const left = Math.min(OFFLINE_HOLD_MS, (view.endsAt ?? 0) - serverNow());
      hold = { view, left, until: Date.now() + left };
    }
    holding = true;
    holdOn();
  }

  function holdOn() {
    if (hold.left <= 0 || Date.now() >= hold.until) return setLink("offline");
    const wait = Math.min(HOLD_TICK_MS, hold.left);
    hold.left -= wait;
    after("offline", wait, holdOn);
  }

  function setLink(/** @type {typeof s.link} */ link) {
    dropHold();
    s.link = link;
    paint.render();
  }

  function dropHold() {
    holding = false;
    cancel("offline");
  }

  function onError(/** @type {ErrorCode} */ code) {
    const target = ERRORS[code].screen;
    if (code === "unauthorized" || code === "screen_gone") return renew();
    if (target === "error" || target === "service_down") flagError("other");
  }

  /** `act` is what failed, so the words can tell a refused open from the rest. */
  function flagError(/** @type {import("./types.js").FailedAct} */ act) {
    s.errored = act;
    paint.render();
  }

  /** Stops the socket; a pending boot of an older gen drops out. */
  function stopSocket() {
    gen += 1;
    retry = null;
    dropHold();
    for (const name of ["boot", "end"]) cancel(name);
    s.channel?.stop();
    s.channel = null;
  }

  /** The credential is dead: forget it and open a new screen. */
  function renew() {
    stopSocket();
    store.remove(SID_KEY);
    s.sid = null;
    s.view = null;
    dropCode();
    boot();
  }

  async function restart() {
    const res = await api.post("/api/screen/restart", {}, s.sid, true);
    if (res.ok) onView(res.value);
    else if (res.error === "unauthorized" || res.error === "screen_gone") renew();
    else flagError("restart");
  }

  /** End asks first, as on the phone. Its question came with the session; not loaded, End ends: nothing stands before it. */
  async function askEnd() {
    if (asking) return;
    asking = new AbortController();
    const { signal } = asking;
    const said = await import("./core/ask.js").then(
      // Aborted: the session ended meanwhile, and there is nothing left to ask.
      ({ ask }) => (signal.aborted ? null : ask({ ...END_QUESTION, rose: true, signal })),
      () => "",
    );
    asking = null;
    if (said !== null) end();
  }

  /** End takes the files off this wall by itself, whatever the link; the server hears it as soon as it can. */
  function end() {
    const { view } = s;
    if (!view) return;
    over = view.approvedAt;
    onView({ ...view, now: serverNow() });
    if (holding) setLink("offline");
  }

  /** Tells the server of an End pressed here. Not taken, the next view of that session tells it again (onView). */
  async function tellEnd() {
    if (telling) return;
    telling = true;
    const g = gen;
    const res = await api.post("/api/screen/end", {}, s.sid, true);
    telling = false;
    if (g !== gen) return;
    if (res.ok) onView(res.value);
    else if (res.error === "unauthorized" || res.error === "screen_gone") renew();
    else askAgain();
  }

  function askAgain() {
    after("end", END_AGAIN_MS, async () => {
      if (!(await s.channel?.refresh())) askAgain();
    });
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
      url: `${wsUrl("/api/screen/ws")}?ref=${refOf(sid)}&${DRAWS}`,
      statePath: SCREEN_STATE,
      credential: sid,
      helloKey: "sid",
      api,
      connect: (url) => new WebSocket(url),
      onView: (view) => ch === s.channel && onView(view),
      onError: (code) => ch === s.channel && onError(code),
      onFrame: (frame) => {
        // A deck the page shows itself is never launched in PowerPoint: the approval's protocol link goes unused.
        if (ch === s.channel && frame.t === "open")
          launcher.launch(
            shownHere(frame.item) ? { ...frame.links, protocol: null } : frame.links,
            frame.item,
            frame.id,
          );
      },
      onLink: (link) => ch === s.channel && onLink(link),
    });
    s.channel = ch;
  }

  /**
   * The browser's Back from Approve Here cancels the claim, as that page's own Back does. A claim from another tab or
   * phone stays: `pid` is this tab's own, and the server refuses it where the claim is a later one or approved by now.
   * @param {string} sid @param {string | null} pid @param {ScreenView} view
   */
  async function cameBack(sid, pid, view) {
    if (!DEMO || !LIVE_CLAIM.includes(view.state) || !sameScreen(sid, pid)) return view;
    if (!(await api.post("/api/cancel", {}, pid)).ok) return view;
    dropMine(sid);
    const res = await api.get(SCREEN_STATE, sid);
    return res.ok ? res.value : view;
  }

  /** The stored screen of this page's mode, or null; only the tab that created it holds its sid. */
  async function resume() {
    const sid = store.get(SID_KEY);
    if (!sid) return null;
    const res = await api.get(SCREEN_STATE, sid);
    if (!res.ok && AWAY.includes(res.error)) {
      return /** @type {Booted} */ ({ ok: false, error: res.error });
    }
    const mine = store.get(CLAIM_KEY);
    // Back before the claim's answer: it may have landed, or land yet, and nobody holds its pid. Only the screen's end
    // kills the code while it still waits.
    const lost = DEMO && mine === refOf(sid) && res.ok && !IN_SESSION.includes(res.value.state);
    if (res.ok && res.value.mode === (DEMO ? "demo" : "live") && !lost)
      return /** @type {Booted} */ ({
        ok: true,
        sid,
        view: await cameBack(sid, mine, res.value),
        // Still stored: a reload came before the file host answered, and it is asked again.
        fo: store.get(FO_KEY) ?? undefined,
      });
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
    return { ok: true, ...res.value };
  }

  /**
   * Asks the file host once for each new screen, beside its start: nothing waits. Only its own 204 in time counts. Without
   * it the screen's hello names the main host for its files, which the server takes until approval (FO-01).
   * @param {string} host
   */
  async function askFileHost(host) {
    const g = gen;
    const res = await api.call("GET", `${host}/fo/ping`, { file: true, timeout: FILE_HOST_MS });
    if (res.ok && res.status === 204) return store.remove(FO_KEY);
    if (g !== gen || !s.view || IN_SESSION.includes(s.view.state)) return;
    s.channel?.rehello({ fo: "main" });
  }

  /** Resumes or creates the screen, with backoff while offline or refused. */
  async function boot(attempt = 0) {
    const g = gen;
    const booted = (await resume()) ?? (await create());
    if (g !== gen) return;
    // Only a demo is refused as not found: its switch is off.
    s.limited = !booted.ok && ["rate_limited", "not_found"].includes(booted.error);
    if (!booted.ok) {
      // The rules may not load while the network is away: the next try never waits for them.
      failed ??= await import("./core/poll.js").catch(() => null);
      if (g !== gen) return;
      s.link = failed?.bootFailed(booted.error, s.link, !!s.view) ?? "offline";
      paint.render();
      const next = () => {
        retry = null;
        cancel("boot");
        void boot(attempt + 1);
      };
      // A limit is waited out: the line's return says nothing of it.
      retry = s.limited ? null : next;
      after("boot", retryIn(attempt + 3), next);
      return;
    }
    failed?.bootGate(false);
    s.link = "ok";
    // The sid first: the first view can already ask for a link. Stored only now, so a boot that a later gen dropped
    // leaves nothing to resume.
    s.sid = booted.sid;
    store.set(SID_KEY, booted.sid);
    onView(booted.view);
    connect(booted.sid);
    if (booted.fo) {
      store.set(FO_KEY, booted.fo);
      void askFileHost(booted.fo);
    } else store.remove(FO_KEY);
  }

  /**
   * Resolves once the session is open; if nothing opens it, the mint is refused and flags its error. A deck still without
   * slides fetches nothing: the page's report opens it. Not beside a file that opened apart: the viewer holds another.
   */
  const sessionOpen = () =>
    s.view?.state === "approved"
      ? new Promise((done) => {
          opened.push(() => done(undefined));
          setTimeout(done, OPEN_WAIT_MS);
          if (keyNow() === "demo_open") void report();
        })
      : Promise.resolve();

  const fallback = (/** @type {() => Promise<Minted>} */ run) => async () => {
    if ((await run()) === "failed") flagError("open");
  };

  function wire() {
    buttons.start_over.addEventListener("click", restart);
    buttons.end.addEventListener("click", askEnd);
    // Back ends a waiting screen, so its code and demo slot go at once.
    buttons.back.addEventListener("click", () => leave(s.view?.state === "waiting"));
    wireCopy();
    const openPdf = fallback(async () => {
      await sessionOpen();
      return launcher.showPdf(paint.target());
    });
    buttons.open.addEventListener("click", () => {
      if (keyNow() === "demo_open" && !launcher.needsClick() && opensByHand(s.view, viewer.item())) void openPdf();
      else launcher.click();
    });
    buttons.download.addEventListener(
      "click",
      fallback(async () => {
        await sessionOpen();
        return launcher.download(paint.target());
      }),
    );
    buttons.pdf.addEventListener("click", fallback(launcher.showPdf));
    // As from the phone, which is told of each: this page drives the session too.
    buttons.present.addEventListener("click", () => viewer.present());
  }

  function start() {
    if (isFramed()) return;
    if (DEMO) document.body.classList.add("is-demo");
    // The bar and footer wait for the first paint only once the script runs (screen.css is-booting).
    document.body.classList.add("is-booting");
    dom.main.dataset.mode = "idle";
    dom.typedSite.textContent = `${location.host}/code`;
    wire();
    paint.warm();
    // Now, not when a release comes: by then the server may no longer hold this build's files.
    import("./screen-renew.js")
      .then((m) =>
        m.renewAfterRelease({
          api,
          waiting: () => s.link === "ok" && s.view?.state === "waiting",
          refresh: async () => (await s.channel?.refresh()) ?? false,
          reload: () => location.reload(),
        }),
      )
      .catch(() => {});
    watchRoom();
    // Back, or on another network: a failed start is tried at once, an open socket asked whether it still lives.
    const wake = () => (retry ? retry() : s.channel?.wake());
    addEventListener("online", wake);
    /** @type {{ connection?: EventTarget }} */ (navigator).connection?.addEventListener("change", wake);
    addEventListener("pagehide", () => launcher.closePdf());
    reloadOnRestore();
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) wake();
    });
    boot();
  }

  return { start, report, drawn, reporting: () => reporting > 0 };
}
