// The phone page's actions, in the dock while choosing or the top row in a session (css/live.css): the state's buttons,
// what each does (approve, cancel, end, retry, disconnect) and the "Ends in" button with its countdown.
/** @import {ErrorCode, PhoneView} from "../../../src/shared/protocol.ts" */
import { refusal } from "../core/channel.js";
import { didntLoad } from "../core/did-not-load.js";
import { countdown } from "../core/format.js";
import { holdButton, setBusy } from "../core/loader.js";
import { toast } from "../core/toast.js";
import { ariaFlag, byId, el } from "../core/ui.js";
import { api, c, drop, home } from "./page.js";
import { isOver, leave, liveClaim, retryStep } from "./states.js";

const SOON_MS = 300_000;
const io = {
  post: api.post,
  drop,
  assign: (/** @type {string} */ to) => location.assign(to),
};

/**
 * @param {{render: () => void, fail: (code: ErrorCode, retry?: (() => void) | null) => void, setView: (view: PhoneView) => void}} page
 * @param {{drop: {pickFile: () => void, stop: () => void}, list: {isStaged: (id: string) => boolean, holding: () => number, heldShare: () => number, listFiles: () => void}, letGo: () => void}} parts
 */
export function createActions({ render, fail, setView }, { drop: files, list, letGo }) {
  const back = byId("back");
  const ends = byId("ends");
  const endsText = byId("ends-text");
  const actionsEl = byId("actions");
  const panel = /** @type {HTMLElement} */ (actionsEl.parentElement);
  const dock = byId("dock");
  const dockBar = byId("dock-bar");
  /** The buttons as last built, in order; the remote may move one (See the Screen, beside Present). @type {HTMLElement[]} */
  let built = [];
  /** The last minutes' toast (phone/soon.js). @type {Promise<(at: number | null) => void> | null} */
  let soon = null;
  /** The open End question, so a second tap adds none and an end pushed meanwhile can close it. @type {AbortController | null} */
  let asking = null;
  let offline = false;
  /** Whether this panel has put its loader up; a render that changes nothing leaves another's alone. */
  let loaderUp = false;

  /** A button's classes: the panel's pill roles, or in the dock the library's framed buttons, the primary ink. @param {import("../types.js").PhoneAction} a @param {boolean} docked */
  const classOf = (a, docked) =>
    docked ? `framed${a.kind === "primary" ? " fm-ink" : a.kind === "rose" ? " rose" : ""}` : `btn ${a.kind}`;

  /**
   * Rebuilds the action buttons only when the set changes, so a button keeps focus while it shows progress. `docked`:
   * the chooser's states (the number step to approving) hold theirs in the dock, the library's bar; a session's stand
   * beside "Ends in".
   */
  function renderActions(
    /** @type {import("../types.js").PhoneAction[]} */ actions,
    /** @type {boolean} */ loading,
    /** @type {boolean} */ docked,
  ) {
    const holder = docked ? dockBar : panel;
    const ids = `${docked}:${actions.map((a) => a.id).join()}`;
    if (ids !== c.actionIds) {
      c.actionIds = ids;
      // "Ends in" (a.html) leads the row and is never detached, so it keeps focus too; the remote's Stop stands after it.
      for (const node of built) node.remove();
      const nodes = actions.map((a) => {
        const attrs = {
          class: classOf(a, docked),
          "data-action": a.id,
          ...(a.waitlist ? { "data-waitlist": "" } : {}),
        };
        return a.href ? el("a", { ...attrs, href: a.href }) : el("button", { ...attrs, type: "button" });
      });
      built = nodes;
      dockBar.replaceChildren(...(docked ? nodes : []));
      if (!docked) actionsEl.append(...nodes);
      // A row of none takes no gap in the panel, and an empty dock does not show.
      actionsEl.hidden = docked || !actions.length;
      dock.hidden = !docked || !actions.length;
      setBusy(docked ? panel : dockBar, false, "");
      loaderUp = !!holder.querySelector(":scope > .loader");
    }
    if (loading !== loaderUp) {
      loaderUp = loading;
      setBusy(holder, loading, "Approval");
    }
    for (const [i, a] of actions.entries()) {
      const node = built[i];
      if (!node) continue;
      const busy = loading && a.id === "approve";
      // Approve waiting on its uploads stays in reach, its fill how far they are; anything else is its words.
      const held = a.id === "approve" && !loading && list.holding() > 0;
      if (held) holdButton(node, a.label, list.heldShare());
      else {
        node.textContent = a.label;
        node.classList.remove("is-held");
        node.removeAttribute("aria-disabled");
      }
      if (node instanceof HTMLButtonElement) node.disabled = !held && (loading || !!a.disabled);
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
    if (!at) return;
    const words = el("span", {}, ["Ends in"]);
    const time = el("span", {}, [`${countdown(left)}${offline ? " · " : ""}`]);
    endsText.replaceChildren(words, " ", time, offline ? "Reconnecting" : "");
    // Named outright: a name built from the words' span and the time runs them together wherever whitespace collapses.
    ends.ariaLabel = `${endsText.textContent}. Change End Time`;
    // Where the words overflow what the row leaves them, "Ends in" gives way first; offline the time does next, so the
    // state is never color alone. Both stay in the name.
    const overflows = () => ends.scrollWidth > ends.clientWidth;
    if (overflows()) words.className = "sr";
    if (offline && overflows()) time.className = "sr";
    ends.classList.toggle("soon", left <= SOON_MS);
    ends.classList.toggle("offline", offline);
  }

  function retry() {
    const run = retryStep(c);
    render();
    run?.();
  }

  async function approve() {
    if (c.selected.length === 0 || c.approving || list.holding()) return;
    c.approving = true;
    render();
    const res = await api.post(
      "/api/approve",
      {
        ids: c.selected.filter((id) => !list.isStaged(id)),
        staged: c.selected.filter(list.isStaged),
      },
      c.pid,
    );
    c.approving = false;
    if (!res.ok) return fail(res.error, approve);
    files.stop();
    if (home()) return location.assign("/s?mode=demo");
    setView(res.value);
  }

  /** Cancel ends the pairing (the server deletes what was staged, D11). `canceling` keeps the server's own `pairing_invalid` push, which arrives first, from showing as expired. */
  async function cancelPairing() {
    files.stop();
    c.canceling = true;
    const res = await api.post("/api/cancel", {}, c.pid);
    c.canceling = false;
    if (!res.ok) return fail(res.error);
    c.canceled = true;
    letGo();
  }

  async function endSession() {
    // Timed: while an answer hangs, the files may still be on the screen, and the phone has to say so.
    const res = await api.post("/api/end", {}, c.pid, true);
    if (!res.ok) {
      if (!isOver(c)) fail(res.error, endSession);
      // Already over on the server: nothing is left to follow or to keep.
      if (refusal(res.error) === "dead") letGo();
      return;
    }
    setView(res.value);
  }

  /** End asks first: the screen's own End Session question (core/ask.js), all loaded on the tap. */
  async function askEnd() {
    if (asking) return;
    const stop = new AbortController();
    asking = stop;
    const parts = await Promise.all([
      import("../core/ask.js"),
      import("../core/copy-screen.js"),
      import("../core/copy-live.js"),
    ]).catch(() => null);
    // On the phone the screen is the other one, as on the account page.
    const answer = parts
      ? await parts[0].ask({ ...parts[1].END_QUESTION, line: parts[2].LIVE.endLine, rose: true, signal: stop.signal })
      : null;
    asking = null;
    if (!parts) toast(didntLoad("End"));
    else if (answer !== null) await endSession();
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

  // Otherwise Back is a plain link (a modified click opens a tab) that keeps the pid.
  back.addEventListener("click", (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (!liveClaim(c)) return;
    e.preventDefault();
    void leave(c, io, back.getAttribute("href") ?? "/");
  });

  ends.addEventListener("click", () =>
    import("../core/length.js").then(
      (m) => m.openLength(c, setView),
      () => toast(didntLoad("Length")),
    ),
  );

  /** @param {Event} e */
  const act = (e) => {
    const target = e.target instanceof Element ? e.target.closest("[data-action]") : null;
    const id = target?.getAttribute("data-action");
    if (id === "approve") approve();
    else if (id === "cancel") void cancelPairing();
    else if (id === "end") void askEnd();
    else if (id === "done") void leave(c, io, "/", true);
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
    /** An end pushed meanwhile closes End's question. */
    closeEnd: () => asking?.abort(),
    /** The channel's link: offline until it is ok again. */
    link: (/** @type {string} */ state) => {
      offline = state !== "ok";
      countDown();
    },
  };
}
