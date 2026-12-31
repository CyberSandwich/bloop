// Adding to a session that runs (lazy: the Add button in phone/items.js asks for it). The chooser comes back over the session,
// with the owner's list or with what a guest's or a demo's phone sends itself, and what is ticked goes behind the items
// there. The session stays as it is meanwhile.
/** @import {ErrorCode, PhoneStateKey, PhoneView} from "../../../src/shared/protocol.ts" */
/** @import {PhoneAction, PhoneCopy} from "../types.js" */
import { itemsFull, noRoom } from "../core/copy-add.js";
import { BLANK } from "../core/copy-phone.js";
import { refusedToast } from "../core/lazy.js";
import { keepThumbs } from "../core/own-thumbs.js";
import { toast } from "../core/toast.js";
import { byId, focusTitle } from "../core/ui.js";
import { IN_SESSION, MAX_ITEMS } from "../shared/session.js";
import { ticked } from "./list.js";
import { api, c } from "./page.js";
import { keeper } from "./pairing-list.js";

/** As long as an approve may take: a slow one lands. */
const SEND_MS = 30_000;
/** The session went meanwhile: its own words come by the socket. @type {readonly ErrorCode[]} */
const OVER = ["session_ended", "pairing_invalid", "screen_gone"];

/** Why nothing was added. @param {unknown} code @param {number} n how many were ticked @returns {import("../core/toast.js").Toast} */
function why(code, n) {
  if (code === "screen_outdated") return { title: "Reload the Screen", body: "", tone: "warning" };
  // More than a session holds is refused as a bad request, before it is asked how many are there.
  if (code === "session_full" || n > MAX_ITEMS) return { title: noRoom, body: itemsFull, tone: "warning" };
  if (code === "wrong_state")
    return {
      title: "Already in This Session",
      body: n > 1 ? "Untick what is there" : "Tap it in the list",
      tone: "warning",
    };
  return refusedToast("Not Added", /** @type {ErrorCode} */ (code));
}

/**
 * @param {{render: () => void, setView: (view: PhoneView) => void}} page
 * @param {{listFiles: (lost?: (code: ErrorCode) => void) => void, holding: () => number}} list
 * @returns {() => void} opens the list
 */
export function mount({ render, setView }, list) {
  const back = byId("back");

  /** The page's words while the list is open; a failure's or an end's are its own. @type {(key: PhoneStateKey) => PhoneCopy | null} */
  function words() {
    if (!c.view || !IN_SESSION.includes(c.view.state)) c.words = null;
    if (!c.words || c.error) return null;
    // Back closes it.
    /** @type {PhoneAction[]} */
    const actions = [
      {
        id: "add-items",
        label: list.holding() ? "Uploading" : c.sending ? "Adding…" : "Add to Session",
        kind: "primary",
        disabled: c.sending || c.making || c.selected.length === 0,
      },
    ];
    const files = c.files ? "list" : "skeleton";
    return { ...BLANK, title: "Add Items", quiet: true, files, add: !!c.files && keeper(), ends: true, actions };
  }

  function close() {
    if (c.words !== words) return;
    c.words = null;
    c.addOpen = false;
    render();
    // Where it was opened: phone/items.js shows one Add Items at a time.
    /** @type {HTMLElement | null} */ (document.querySelector("[data-add]"))?.focus();
  }

  async function send() {
    if (c.sending || !c.selected.length || list.holding()) return;
    c.sending = true;
    render();
    // A name typed last is what the session shows. The choice is read once that is saved, and may be another by then.
    await c.settled?.();
    const ids = c.selected;
    if (!ids.length || list.holding() || c.words !== words || !c.view || !IN_SESSION.includes(c.view.state)) {
      c.sending = false;
      return render();
    }
    const had = new Set(c.view.items.map((x) => x.id));
    const res = await api.post("/api/session/items", ticked(), c.pid, SEND_MS);
    c.sending = false;
    if (!res.ok) {
      render();
      if (OVER.includes(res.error)) return;
      // The server's own code first: not every one is in the pages' table.
      return toast(why(res.code ?? res.error, ids.length));
    }
    // Its rows are the session's now, with the pictures made here. One still on its way, unticked, goes on.
    const went = c.adds.filter((a) => a.fileId && ids.includes(a.fileId));
    keepThumbs(went);
    c.adds = c.adds.filter((a) => !went.includes(a));
    close();
    setView(res.value);
    // The first new row comes into view, ready for the tap that shows it: a folded list opens first.
    c.list?.added(c.view?.items.find((x) => !had.has(x.id))?.id);
  }

  byId("dock-bar").addEventListener("click", (e) => {
    if (e.target instanceof Element && e.target.closest('[data-action="add-items"]')) void send();
  });
  back.addEventListener("click", (e) => {
    if (c.words !== words || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    close();
  });
  // It stands over the session (choose.css): a press on what is left of that closes it, and Escape where the list has no use for it.
  const over = byId("over");
  document.addEventListener("click", (e) => {
    if (c.words === words && (e.target === document.body || e.target === document.documentElement)) close();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.defaultPrevented || c.words !== words) return;
    if (e.target instanceof Element && e.target !== document.body && !over.contains(e.target)) return;
    if (!document.querySelector("dialog[open], [role='menu']:popover-open")) close();
  });

  return () => {
    c.words = words;
    c.addOpen = true;
    // What this phone sent before is in the session, or gone, but for what still waits to be added.
    c.adds = c.adds.filter((a) => keeper() && (!a.fileId || c.view?.staged.some((r) => r.id === a.fileId)));
    list.listFiles((code) => {
      if (c.words !== words) return;
      close();
      if (!OVER.includes(code)) toast(refusedToast("Files Didn't Load", code));
    });
    focusTitle(byId("title"));
  };
}
