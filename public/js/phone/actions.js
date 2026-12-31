// The phone page's actions, in the dock while choosing or the top row in a session (css/live.css): the state's buttons,
// what each does (approve, end, retry, disconnect), Back's leaving, and the "Ends in" button with its countdown.
/** @import {ErrorCode, PhoneView} from "../../../src/shared/protocol.ts" */
import { afterPaint } from "../core/after-paint.js";
import { refusal } from "../core/channel.js";
import { didntLoad } from "../core/did-not-load.js";
import { ICONS } from "../core/icons.js";
import { holdButton, setBusy } from "../core/loader.js";
import { styled } from "../core/sheet.js";
import { toast } from "../core/toast.js";
import { ariaFlag, byId, el, icon } from "../core/ui.js";
import { WAIT } from "../core/wait.js";
import { countdown } from "../shared/duration.js";
import { MAX_ITEMS, SHOWS_END_TIME } from "../shared/session.js";
import { MINUTE_MS } from "../shared/units.js";
import { api, c, drop, home } from "./page.js";
import { isOver, leave, liveClaim, retryStep } from "./states.js";

// A loader is only ever the answer to a tap.
afterPaint(() => styled("/css/loader.css"));

const SOON_MS = 300_000;
const END_NAME = "End Session";
const io = {
  // Limited: on a network that never answers, Back would do nothing.
  cancel: () => api.post("/api/cancel", {}, c.pid, true),
  drop,
  assign: (/** @type {string} */ to) => location.assign(to),
};

/**
 * @param {{render: () => void, fail: (code: ErrorCode, retry?: (() => void) | null) => void, setView: (view: PhoneView) => void}} page
 * @param {{drop: {pickFile: () => void, stop: () => void}, list: {isStaged: (id: string) => boolean, holding: () => number, heldShare: () => number, listFiles: () => void}, letGo: () => void}} parts
 */
export function createActions({ render, fail, setView }, { drop: files, list, letGo }) {
  const ends = byId("ends");
  const endsText = byId("ends-text");
  const endsBar = byId("ends-bar");
  const actionsEl = byId("actions");
  const panel = /** @type {HTMLElement} */ (actionsEl.parentElement);
  const dockBar = byId("dock-bar");
  /** The buttons as last built, in order; the remote may move one (See the Screen, beside Present). @type {HTMLElement[]} */
  let built = [];
  /** A session's own, left in their place while files are added over it. @type {HTMLElement[]} */
  let kept = [];
  /** The last minutes' toast (phone/soon.js). @type {Promise<(at: number | null) => void> | null} */
  let soon = null;
  /** Counts while an end is on the page; each render asks (phone.js). @type {ReturnType<typeof setInterval> | undefined} */
  let ticking;
  /** The open End question, so a second tap adds none and an end pushed meanwhile can close it. @type {AbortController | null} */
  let asking = null;
  let offline = false;
  /** The line is back, and has still to hold. @type {ReturnType<typeof setTimeout> | undefined} */
  let mending;
  /** Whether this panel has put its loader up; a render that changes nothing leaves another's alone. */
  let loaderUp = false;
  /** An End on its way: its button says so, and nothing in the row can be pressed. */
  let ending = false;
  /** Save and End saves: the same, and End may still not come. */
  let saving = false;

  /** A button's classes: the panel's pill roles, or in the dock the library's framed buttons, the primary ink. @param {import("../types.js").PhoneAction} a @param {boolean} docked */
  const classOf = (a, docked) =>
    docked ? `framed${a.kind === "primary" ? " fm-ink" : a.kind === "rose" ? " rose" : ""}` : `btn ${a.kind}`;

  /**
   * Rebuilds the action buttons only when the set changes, so a button keeps focus while it shows progress. `docked`:
   * the chooser's states hold theirs at the end of the top row; a session's stand beside "Ends in".
   */
  function renderActions(
    /** @type {import("../types.js").PhoneAction[]} */ actions,
    /** @type {boolean} */ loading,
    /** @type {boolean} */ docked,
    /** @type {boolean} */ over = false,
  ) {
    const holder = docked ? dockBar : panel;
    // A session closes as an item does in the Library: the round X, outside the bar. On a failure's card an X would only
    // close the card, so there End is its word.
    const round = !docked && !c.error;
    const ids = `${docked}:${round}:${actions.map((a) => a.id).join()}`;
    if (ids !== c.actionIds) {
      c.actionIds = ids;
      // "Ends in" (a.html) leads the row and is never detached, so it keeps focus too; the remote's Stop stands after it.
      if (over && !kept.length) kept = built;
      else for (const node of over ? built : [...built, ...kept]) node.remove();
      if (!over) kept = [];
      const nodes = actions.map((a) => {
        const attrs = { class: classOf(a, docked), "data-action": a.id };
        if (a.id === "end" && round)
          return el("button", { ...attrs, class: "close rose", type: "button", title: END_NAME }, [icon(ICONS.x)]);
        return a.href ? el("a", { ...attrs, href: a.href }) : el("button", { ...attrs, type: "button" });
      });
      built = nodes;
      if (docked) dockBar.append(...nodes);
      const end = nodes.find((node) => node.matches(".close"));
      if (end) endsBar.append(...nodes.filter((node) => node !== end));
      if (!docked) actionsEl.append(...(end ? [end] : nodes));
      // A row of none takes no gap in the panel, and an empty dock does not show.
      actionsEl.hidden = !over && (docked || !actions.length);
      setBusy(docked ? panel : dockBar, false, "");
      loaderUp = !!holder.querySelector(":scope > .loader");
    }
    const waiting = loading || ending || saving;
    if (waiting !== loaderUp) {
      loaderUp = waiting;
      setBusy(holder, waiting, saving ? "Save" : ending ? "End" : "Approval");
    }
    for (const [i, a] of actions.entries()) {
      const node = built[i];
      if (!node) continue;
      const busy = (loading && a.id === "approve") || ((ending || saving) && a.id === "end");
      // Approve waiting on its uploads stays in reach, its fill how far they are; anything else is its words.
      const held = (a.id === "approve" || a.id === "add-items") && !loading && list.holding() > 0;
      if (held) holdButton(node, a.label, list.heldShare());
      else if (node.matches(".close")) node.ariaLabel = saving ? "Saving…" : ending ? "Ending…" : END_NAME;
      else {
        node.textContent = a.id !== "end" ? a.label : saving ? "Saving…" : ending ? "Ending…" : a.label;
        node.classList.remove("is-held");
        node.removeAttribute("aria-disabled");
      }
      if (node instanceof HTMLButtonElement) node.disabled = !held && (waiting || !!a.disabled);
      ariaFlag(node, "aria-busy", busy);
    }
  }

  /** "Ends in 59:12": the server's end time on the server's clock, counted down here. */
  function countDown() {
    const at = ends.hidden ? null : c.view?.endsAt;
    const left = at ? at - (Date.now() + c.skew) : 0;
    const near = !!at && left > 0 && left <= SOON_MS;
    if (near) soon ??= import("./soon.js").then((m) => m.createSoon(c, setView));
    // Not loaded, the next second asks again; the time itself turns warm meanwhile.
    void soon?.then((tell) => tell(near ? at : null)).catch(() => (soon = null));
    if (!at) {
      clearInterval(ticking);
      ticking = undefined;
      return;
    }
    ticking ??= setInterval(countDown, 1000);
    // With no time to show, its place says only that the line is lost.
    ends.classList.toggle("is-off", !SHOWS_END_TIME && !offline);
    if (!SHOWS_END_TIME) {
      const lost = offline ? "Reconnecting" : "";
      if (endsText.textContent !== lost) endsText.textContent = ends.ariaLabel = lost;
      ends.classList.toggle("offline", offline);
      return;
    }
    const words = el("span", {}, ["Ends in"]);
    const time = el("span", {}, [`${countdown(left)}${offline ? " · " : ""}`]);
    const state = el("span", {}, [offline ? "Reconnecting" : ""]);
    endsText.replaceChildren(words, " ", time, state);
    // Before the measuring below: offline the plus beside it gives up its place (css/live.css).
    ends.classList.toggle("soon", left <= SOON_MS);
    ends.classList.toggle("offline", offline);
    // Named outright, to the minute: a reader would say a name that changes each second again and again.
    const minutes = Math.max(1, Math.ceil(left / MINUTE_MS));
    const spoken = `Ends in ${minutes} ${minutes === 1 ? "minute" : "minutes"}${offline ? ", Reconnecting" : ""}`;
    const name = `${spoken}. Change End Time`;
    if (ends.ariaLabel !== name) ends.ariaLabel = name;
    // Where the words overflow what the row leaves them, "Ends in" stands small over the time; offline it goes, then the
    // time, then the state's long word, so the state is never color alone. All three stay in the name.
    const overflows = () => ends.scrollWidth > ends.clientWidth;
    ends.classList.remove("is-tight");
    if (overflows()) {
      if (offline) words.className = "sr";
      else ends.classList.add("is-tight");
    }
    if (offline && overflows()) time.className = "sr";
    if (offline && overflows()) state.textContent = "Offline";
  }

  function retry() {
    const run = retryStep(c);
    render();
    run?.();
  }

  async function approve() {
    if (c.selected.length === 0 || c.approving || list.holding()) return;
    if (c.selected.length > MAX_ITEMS)
      return void import("../core/copy-add.js").then(
        ({ noRoom, itemsFull }) => toast({ title: noRoom, body: itemsFull, tone: "warning" }),
        () => toast(didntLoad("Present")),
      );
    c.approving = true;
    render();
    // A name typed last is what the screen shows. The choice is read once that is saved, and may be another by then.
    await c.settled?.();
    if (!c.selected.length || list.holding() || c.leaving || !liveClaim(c)) {
      c.approving = false;
      return render();
    }
    const { pid, sessionLibrary: kept } = c;
    // A guest's links go by their addresses: no list of the server's has them.
    const links = kept?.links(c.selected) ?? [];
    const res = await api.post(
      "/api/approve",
      {
        ids: c.selected.filter((id) => !list.isStaged(id) && !kept?.isLink(id)),
        staged: c.selected.filter(list.isStaged),
        ...(links.length && { links }),
      },
      pid,
      // Longer than any other write: a slow approve may land.
      30_000,
    );
    // Another code was scanned meanwhile: this answer is not its.
    if (c.pid !== pid) return;
    c.approving = false;
    // The screen's page is from before modules: the choice stands, and Approve again once it is reloaded.
    if (!res.ok && res.code === "screen_outdated") {
      render();
      return toast({ title: "Reload the Screen", body: "", tone: "warning" });
    }
    // Too many at once is over in a minute: the choice stands, and so does the button.
    if (!res.ok && res.error === "rate_limited") {
      render();
      return void import("../core/lazy.js").then(
        ({ refused }) => refused("Not Presented")("rate_limited"),
        () => {},
      );
    }
    // Trashed or changed since the list was read: the same call would fail again, so back to the list, read anew.
    if (!res.ok && res.error === "file_not_found" && c.reload) {
      render();
      void import("../core/copy-library-writes.js").then(
        ({ W }) => toast({ title: W.gone, body: "", tone: "warning" }),
        () => {},
      );
      return void c.reload();
    }
    if (!res.ok) return fail(res.error, approve);
    // Before the session is drawn: its files take the pictures the phone made of them (core/own-thumbs.js).
    await files.stop();
    // Present Here: this tab is the screen too, so its files stand open until one is presented (core/remote-ui.js).
    if (home()) c.listAsked = true;
    setView(res.value);
  }

  async function endSession() {
    if (ending) return;
    ending = true;
    render();
    // Timed: while an answer hangs, the files may still be on the screen, and the phone has to say so.
    const res = await api.post("/api/end", {}, c.pid, true);
    ending = false;
    if (!res.ok) {
      // A refusal after the end came in by push draws nothing below, so the row is put back here.
      render();
      if (!isOver(c)) fail(res.error, endSession);
      // The line is back and nothing else was tapped: the End that was asked for goes again.
      const again = () => {
        if (c.retry !== endSession) return;
        retryStep(c);
        void endSession();
      };
      if (refusal(res.error) === "offline") addEventListener("online", again, { once: true });
      // Already over on the server: nothing is left to follow or to keep.
      if (refusal(res.error) === "dead") letGo();
      return;
    }
    setView(res.value);
  }

  /** End's question and its words. */
  const question = () =>
    Promise.all([
      import("../core/ask.js"),
      import("../core/copy-screen.js"),
      import("../core/copy-live.js"),
      // Not loaded, End asks without it: nothing stands between the owner and an End.
      c.view?.items.some(({ kind }) => kind === "module") ? import("../core/unsaved.js").catch(() => null) : null,
    ]);

  /** Saves what is not saved, what is typed first; a session that ended meanwhile says so itself. @param {typeof import("../core/unsaved.js")} unsaved */
  async function savedFirst(unsaved) {
    saving = true;
    render();
    const heard = await unsaved.settled(c, unsaved.SAVE_MS);
    // The view as it is now: it tells of what was typed a moment ago.
    const failed = heard ? await unsaved.saveAll(c.view, c.pid) : unsaved.heldBack(c.view);
    saving = false;
    render();
    if (isOver(c)) return false;
    if (failed !== null) toast({ title: "Couldn't Save", body: failed, tone: "error" });
    return failed === null;
  }

  /**
   * Called while End is on the page: its question comes with the session, so a tap with the line down still asks, and
   * never ends at a toast whose Reload leads to the browser's error page. Not loaded, the tap asks for it again.
   */
  const readyEnd = () => void question().catch(() => {});

  /** End asks first: the screen's own End Session question (core/ask.js). */
  async function askEnd() {
    if (asking || saving) return;
    const stop = new AbortController();
    asking = stop;
    const parts = await question().catch(() => null);
    // On the phone the screen is the other one, as on the account page.
    if (!parts) {
      asking = null;
      return void toast(didntLoad("End"));
    }
    const [{ ask }, { END_QUESTION }, { LIVE }, unsaved] = parts;
    // Words typed a moment ago are part of what an End would lose. A line that is down does not hold End up.
    const heard = await unsaved?.settled(c);
    // With Save and End beside it the question keeps the triangle: End still loses what is not saved.
    const mark = ICONS["triangle-alert"];
    const words = { ...END_QUESTION, mark, line: LIVE.endLine(c.late), ...unsaved?.offer(c.view, !heard) };
    const { signal } = stop;
    // Aborted: the session ended meanwhile, and there is nothing left to ask.
    const answer = signal.aborted ? null : await ask({ ...words, rose: true, signal });
    asking = null;
    if (answer === null || (answer === unsaved?.SAVE_AND_END && !(await savedFirst(unsaved)))) return;
    await endSession();
  }

  /** `auth_required` lands here with any source; only OneDrive has a drive to connect. */
  async function connect() {
    const me = await api.get("/api/me");
    location.assign(me.ok && me.value?.source === "graph" ? "/auth/start" : "/signin?next=/a");
  }

  async function disconnect() {
    const res = await api.post("/api/me/disconnect", {});
    if (!res.ok) return fail(res.error, disconnect);
    c.account = false;
    list.listFiles();
  }

  // Back, and the demo beside Help, give up a claim not yet approved: the server deletes what was staged (D11). Otherwise it is a plain link (a
  // modified click opens a tab) that keeps the pid.
  byId("top").addEventListener("click", (e) => {
    const out = e.target instanceof Element ? e.target.closest("#back, #demo") : null;
    if (!out || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (!liveClaim(c)) return;
    e.preventDefault();
    files.stop();
    void leave(c, io, out.getAttribute("href") ?? "/about");
  });

  ends.addEventListener("click", () => {
    if (SHOWS_END_TIME)
      void import("../core/length.js").then(
        (m) => m.openLength(c, setView),
        () => toast(didntLoad("Length")),
      );
  });

  /** @param {Event} e */
  const act = (e) => {
    const target = e.target instanceof Element ? e.target.closest("[data-action]") : null;
    const id = target?.getAttribute("data-action");
    if (id === "approve") approve();
    else if (id === "end") void askEnd();
    else if (id === "retry") retry();
    else if (id === "connect") connect();
    else if (id === "disconnect") disconnect();
    else if (id === "send-file") files.pickFile();
  };
  for (const holder of [actionsEl, dockBar]) holder.addEventListener("click", act);

  return {
    renderActions,
    countDown,
    endSession,
    readyEnd,
    ending: () => ending,
    /** An end pushed meanwhile closes End's question. */
    closeEnd: () => asking?.abort(),
    /** The channel's link: offline until it is ok again, and has stayed so for a moment. */
    link: (/** @type {string} */ state) => {
      clearTimeout(mending);
      const lost = state !== "ok";
      const say = () => {
        offline = lost;
        countDown();
      };
      if (offline && !lost) mending = setTimeout(say, WAIT.line);
      else say();
    },
  };
}
