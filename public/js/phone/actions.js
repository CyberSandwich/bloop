// The phone page's bottom panel: the state's buttons, what each does (approve, cancel, revoke, retry, disconnect), the
// "Ends in" button and its countdown, and the support mail link.
/** @import {ErrorCode, PhoneView} from "../../../src/shared/protocol.ts" */
import { MAIL_SUBJECT } from "../core/copy-phone.js";
import { countdown } from "../core/format.js";
import { setBusy } from "../core/loader.js";
import { didntLoad } from "../core/refusal.js";
import { leave, liveClaim, retryStep } from "../core/states.js";
import { toast } from "../core/toast.js";
import { ariaFlag, byId, el } from "../core/ui.js";
import { api, c, drop, home } from "./page.js";

const SOON_MS = 300_000;
const io = {
  post: api.post,
  drop,
  assign: (/** @type {string} */ to) => location.assign(to),
};

/**
 * @param {{render: () => void, fail: (code: ErrorCode, retry?: (() => void) | null) => void, setView: (view: PhoneView) => void}} page
 * @param {{drop: {pickFile: () => void, stop: () => void}, list: {isStaged: (id: string) => boolean, holding: () => number, listFiles: () => void}, letGo: () => void}} parts
 */
export function createActions({ render, fail, setView }, { drop: files, list, letGo }) {
  const back = byId("back");
  const ends = byId("ends");
  const endsText = byId("ends-text");
  const actionsEl = byId("actions");
  const panel = /** @type {HTMLElement} */ (actionsEl.parentElement);
  /** The open Revoke question, so a second tap adds none and an end pushed meanwhile can close it. @type {AbortController | null} */
  let asking = null;
  let offline = false;
  /** Whether this panel has put its loader up; a render that changes nothing leaves core/match.js's alone. */
  let loaderUp = false;

  /** Rebuilds the action buttons only when the set changes, so a button keeps focus while it shows progress. */
  function renderActions(/** @type {import("../types.js").PhoneAction[]} */ actions, /** @type {boolean} */ loading) {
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
    if (loading !== loaderUp) {
      loaderUp = loading;
      setBusy(panel, loading, "Approval");
    }
    for (const [i, a] of actions.entries()) {
      const node = actionsEl.children[i + 1];
      if (!node) continue;
      const busy = loading && a.id === "approve";
      node.textContent = a.label;
      if (node instanceof HTMLButtonElement) node.disabled = loading || !!a.disabled;
      ariaFlag(node, "aria-busy", busy);
    }
  }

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

  // Fills the support mail's facts (shared/support.js) as its link shows, and again on the way to it; if they cannot
  // load, the plain link stands.
  function fillMail() {
    const a = actionsEl.querySelector("[data-action='mail']");
    if (a)
      import("../shared/support.js").then(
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
    const res = await api.post("/api/end", {}, c.pid);
    if (!res.ok) return fail(res.error, endSession);
    setView(res.value);
  }

  /** Revoke asks first: the screen's own End Session question (core/ask.js), both loaded on the tap. */
  async function revoke() {
    if (asking) return;
    const stop = new AbortController();
    asking = stop;
    const parts = await Promise.all([import("../core/ask.js"), import("../core/copy-screen.js")]).catch(() => null);
    const answer = parts ? await parts[0].ask({ ...parts[1].END_QUESTION, rose: true, signal: stop.signal }) : null;
    asking = null;
    if (!parts) toast(didntLoad("Revoke"));
    else if (answer !== null) await endSession();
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

  actionsEl.addEventListener("click", (e) => {
    const target = e.target instanceof Element ? e.target.closest("[data-action]") : null;
    const id = target?.getAttribute("data-action");
    if (id === "approve") approve();
    else if (id === "cancel") void cancelPairing();
    else if (id === "end") void revoke();
    else if (id === "done") void leave(c, io, "/", true);
    else if (id === "retry") retry();
    else if (id === "connect") location.assign("/auth/start");
    else if (id === "disconnect") disconnect();
    else if (id === "send-file") files.pickFile();
  });
  for (const type of ["pointerdown", "focusin"]) actionsEl.addEventListener(type, fillMail);

  return {
    renderActions,
    countDown,
    endSession,
    /** An end pushed meanwhile closes Revoke's question. */
    closeRevoke: () => asking?.abort(),
    /** The channel's link: offline until it is ok again. */
    link: (/** @type {string} */ state) => {
      offline = state !== "ok";
      countDown();
    },
  };
}
