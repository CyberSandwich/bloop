// A change of Your Page is public at once, with the Library's own Undo: what the server's draft has over what was confirmed is
// confirmed here as soon as it is read. Only what cannot be waits: a page without a name, a change the server refused, one
// whose question was not answered, one left from an earlier visit, and all that is changed on top of that one. Then a bar with Undo All and Confirm stands at the window's
// foot (the dock's #dock-slot, so the other bar goes under it and a toast above), and leaving asks. It waits on the server,
// so Leave keeps it.
/** @import {PageView} from "../page/parts.js" */
import { ask } from "../core/ask.js";
import { choose } from "../core/choose.js";
import { PAGE as T } from "../core/copy-page.js";
import { ICONS } from "../core/icons.js";
import { byId, el } from "../core/ui.js";
import { call, refused, saves, say } from "../page/parts.js";
import { go, holdLeaving } from "./commands.js";
import { atPage } from "./places.js";
import { store } from "./state.js";
import { onPage, PAGE } from "./tree.js";

/**
 * @param {{take: (now: PageView) => void, load: () => unknown, read: () => Promise<void>}} on
 *   `load` reads the library again, `read` the page
 * @param {boolean} [clean] nothing waited before the change that opened this, so what the first read finds is no leftover
 */
export function pageConfirm({ take, load, read }, clean = false) {
  /** @type {PageView | null} */
  let page = null;
  let inView = false;
  let busy = false;
  /** The draft that was tried: it is not tried again by itself. @type {string | null} */
  let tried = null;
  /** The first read found a draft waiting. Confirm takes the whole draft, so while that one waits nothing is confirmed by itself. */
  let left = false;
  let known = clean;
  /** The browser's own question is not asked on top of this one. */
  let answered = false;

  const button = (/** @type {string} */ look, /** @type {string} */ words) =>
    el("button", { class: `framed fm-page-${look}`, type: "button" }, [words]);
  const undo = button("undo", T.undoAll);
  const confirm = button("confirm", T.confirm);
  const bar = el("div", { class: "fm-bar glass fm-page-waits", role: "toolbar", "aria-label": T.waits }, [
    undo,
    confirm,
  ]);

  /** Where Tab reaches the list: its row in front, or an empty one's Add. @returns {HTMLElement | null} */
  const listStop = () => document.querySelector('#list .fm-row[tabindex="0"], #list button.fm-add');
  /** Whether changes wait for the owner: `tried` in vain, on top of a `left` one, or on a page without a name. */
  const waits = () => page?.waits === true && (page.name === null || left || page.seen === tried);
  /** On /a the page may show a session over the list. */
  const inFront = () => inView && !store.get().away;
  const show = () => {
    if (!waits() || !inView) bar.remove();
    else if (!bar.isConnected) byId("dock-slot").append(bar);
    undo.disabled = confirm.disabled = busy;
  };

  /**
   * Confirm or Undo All, of the draft that is drawn (`seen`). True once done; else a toast has said why, and the page is
   * read again. While the server cannot tell whether a new file shows violence, the owner is asked, with no answer chosen.
   * @param {"confirm" | "undo"} what @param {boolean} [itself] nobody pressed: it says only what went wrong
   * @returns {Promise<boolean>}
   */
  async function send(what, itself = false) {
    const held = document.activeElement;
    const from = held instanceof HTMLElement && bar.contains(held) ? held : null;
    busy = true;
    show();
    try {
      // The press that left a field saves it: its answer is the draft this is about. Refused, there is nothing to go on with.
      if (!(await saves()) || !page) return false;
      const { seen, undoShows, on } = page;
      if (itself) tried = seen;
      // What was taken off stays off until its owner says otherwise; `seen` holds the answer to what was counted.
      const mark = ICONS["triangle-alert"];
      if (what === "undo" && undoShows > 0) {
        const title = T.backTitle(undoShows, on);
        if ((await ask({ title, line: T.backLine(undoShows), action: T.undoAll, mark })) === null) return false;
      }
      const path = `/api/page/${what}`;
      let res = await call("POST", path, { seen });
      if (!res.ok && res.code === "violence_unanswered") {
        const said = await ask({ title: T.harmTitle, line: T.harmAsk, action: T.no, other: T.yes, mark });
        if (said !== T.no) {
          if (said === T.yes) say(T.harmKept, T.harmKeptLine, { tone: "warning" });
          return false;
        }
        res = await call("POST", path, { seen, violence: false });
      }
      if (!res.ok) {
        // Overtaken by the next change: that one is read, and confirmed with it.
        if (res.status !== 401 && !(itself && res.error === "wrong_state")) refused(res.error, res.retryAfter);
        // Changed elsewhere: its files too are drawn as they are now, before `seen` stands for them. What a refusal for
        // the day's limit took away has happened.
        await Promise.all([res.error === "wrong_state" && load(), read()]);
        return false;
      }
      take(res.value);
      const listed = load();
      if (what === "undo") {
        // A folder put back may have a new id.
        await listed;
        say(T.undone);
      } else if (!itself) {
        const items = /** @type {PageView} */ (res.value).items;
        const looking = items.some((i) => i.state === "checking" || i.state === "looking");
        say(T.confirmed, looking ? T.lookingLine : "");
      }
      return true;
    } finally {
      busy = false;
      show();
      // The button lost the focus as it was held, and may be gone with its bar: then the list has it.
      if (from && document.activeElement === document.body) (from.isConnected ? from : listStop())?.focus();
      settle();
    }
  }

  /** Confirms a draft that changed since the last one tried. */
  function settle() {
    if (!page?.waits || page.name === null || busy || left || page.seen === tried) return;
    void send("confirm", true);
  }

  /** A page without a name is claimed first: the server confirms nothing of it. */
  async function doConfirm() {
    if (!page) return false;
    if (page.name !== null) return send("confirm");
    const { claimAddress } = await import("./page-card.js");
    // Confirm stays to be tapped once the name is there.
    await claimAddress(page, take);
    return false;
  }

  confirm.addEventListener("click", () => void doConfirm());
  undo.addEventListener("click", async () => {
    if (!(await send("undo"))) return;
    // The folder in view may be one that was added, and is gone with the rest.
    const s = store.get();
    if (atPage(s) && s.folder && !onPage(s.tree, s.folder)) go("files", PAGE);
  });

  /** Asks before `move` takes the user off the page. @param {() => void} move */
  async function leave(move) {
    const { value } = await choose({
      title: T.waiting,
      tone: "warn",
      mark: ICONS["triangle-alert"],
      buttons: [
        { value: "leave", label: T.leave, rose: true },
        { value: "confirm", label: T.confirm, primary: true },
        { value: "cancel", label: T.stay },
      ],
    });
    if (value === "cancel" || (value === "confirm" && !(await doConfirm()))) return;
    answered = true;
    move();
    answered = false;
  }
  holdLeaving((to, move) => {
    if (answered || busy || !waits() || !atPage(store.get())) return false;
    if (to.view === "files" && to.space === PAGE) return false;
    void leave(move);
    return true;
  });
  /** Asks at a link that leads off the page, then presses it again. @param {MouseEvent} e */
  function atLink(e) {
    const link = e.currentTarget;
    if (e.defaultPrevented || answered || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (!(link instanceof HTMLAnchorElement) || !inFront() || !waits()) return;
    e.preventDefault();
    e.stopPropagation();
    void leave(() => {
      // For this one going: Back may bring the page as it was.
      addEventListener("beforeunload", (going) => going.stopImmediatePropagation(), { capture: true, once: true });
      link.click();
    });
  }
  // The logo and Settings lead to other pages of the site, Back on /a gives up the claim. Heard on the link itself: after what
  // Back does of its own (phone/add.js), before the top row's (phone/actions.js).
  document.addEventListener(
    "click",
    (e) => {
      const link = e.target instanceof Element ? e.target.closest(".fm-top a") : null;
      if (link instanceof HTMLAnchorElement) link.addEventListener("click", atLink, { once: true });
    },
    { capture: true },
  );
  // Closing the tab can only be asked about in the browser's own words.
  addEventListener("beforeunload", (e) => {
    if (busy || (inFront() && page?.waits)) e.preventDefault();
  });

  /** @param {PageView | null} now null: not read yet @param {boolean} [shown] whether it is in view: a drop on its name in the sidebar changes it from elsewhere */
  return function paint(now, shown = now !== null) {
    page = now;
    inView = shown;
    if (now) {
      left = now.waits && (left || !known);
      known = true;
    }
    show();
    settle();
  };
}
