// The owner's part of a game from their own phone to a friend's, with no Screen: the code in the board's place while the
// other seat is free, and behind More what only the owner may do. Loaded with such a game (join/play.js).
/** @import {JoinView} from "../../../src/shared/contract/join.ts" */
/** @import {Api} from "../core/api.js" */
import { ask } from "../core/ask.js";
import { copyText } from "../core/copy-text.js";
import { refusedToast } from "../core/lazy.js";
import { openSheetMenu } from "../core/menu-sheet.js";
import { MODULE_MENU_ICONS as icons } from "../core/module-menu.js";
import { styled } from "../core/sheet.js";
import { toast } from "../core/toast.js";
import { el, icon, show } from "../core/ui.js";
import { joinCard } from "../join-card.js";
import { MENU_ICONS } from "../library/menu-icons.js";

await styled("/css/library-menus.css");

/**
 * @param {{area: HTMLElement, name: string, api: Api, credential: string, adopt: (view: JoinView) => void}} page `name`: the
 *   module's own, never the file's
 */
export function hosting({ area, name, api, credential, adopt }) {
  const card = joinCard(area);
  /** The link while the seat is free. */
  let url = "";
  /** @type {boolean | null} */
  let free = null;
  let busy = false;
  let over = false;
  /** @type {{close: () => void} | undefined} */
  let menu;

  const button = (/** @type {string} */ label, /** @type {string} */ look, /** @type {() => void} */ run) => {
    const b = el("button", { class: `btn ${look}`, type: "button" }, [label]);
    b.addEventListener("click", run);
    return b;
  };

  async function copy() {
    const said = { title: "Link Copied", body: "Send it to one friend" };
    const sheet = await copyText("Link", url, said, () => !over);
    if (sheet) menu = sheet;
  }
  /** In the tap itself, since a browser shares for a tap alone. */
  function send() {
    if (!navigator.share) return void copy();
    navigator.share({ url }).catch((error) => {
      // Put away is an answer.
      if (error?.name !== "AbortError") void copy();
    });
  }

  /** @param {"code" | "empty" | "end"} act */
  async function run(act) {
    if (busy) return;
    busy = true;
    const res = await api.post("/j/duel", { act }, credential, true);
    busy = false;
    // The socket may have said so before the answer came.
    if (res.ok && act === "end") location.assign("/library");
    // For a free seat, and the friend has just sat down: the view says so.
    if (over || (!res.ok && res.error === "session_full")) return;
    if (!res.ok) return void toast(refusedToast(act === "end" ? "Game Not Ended" : "Seat Not Emptied", res.error));
    adopt(res.value);
  }
  async function end() {
    const line = "It goes for both of you. Save it first to keep it";
    if (await ask({ title: "End This Game?", line, action: "End Game", rose: true })) void run("end");
  }
  async function save() {
    if (busy) return;
    busy = true;
    const moved = (/** @type {string} */ fileId) => api.post("/j/duel", { act: "saved", fileId }, credential, true);
    const part = import("../core/save-game.js");
    const done = await part.then((m) => m.saveGame("/j/duel/file", name, credential, moved)).catch(() => null);
    busy = false;
    const body = done === "beside" ? "As a new file in your Library" : name;
    toast(done ? { title: "Saved", body } : { title: "Couldn't Save", body, tone: "error" });
  }

  const link = button("Send Link", "primary", send);
  const more = button("More", "secondary", () => {
    menu = openSheetMenu({
      label: name,
      titled: true,
      done: "Done",
      items: [
        { label: "Save", icon: icons.save, run: save },
        // Either way the link of before opens nothing more.
        free
          ? { label: "New Code", icon: icons.code, run: () => void run("code") }
          : { label: "Empty Seat", icon: icons.seats, run: () => void run("empty") },
        "-",
        { label: "End Game", icon: icons.end, danger: true, run: () => void end() },
      ],
    });
  });
  more.setAttribute("aria-haspopup", "menu");
  /** To the Library, in the page's bar while the code stands (play.css): the game waits there. */
  const back = el("a", { class: "framed", id: "back", href: "/library" }, [
    icon(MENU_ICONS["arrow-left"], true),
    "Back",
  ]);

  return {
    /** For the row under the board. */
    buttons: [link, more],
    /** @param {Extract<JoinView, {paused: false}>} view */
    draw(view) {
      const { shown = null } = view.duel ?? {};
      if (free && !view.free) {
        // It offers what is for a free seat.
        menu?.close();
        toast({ title: "Friend Joined", body: "Both of you can play now" });
      }
      free = view.free;
      url = shown?.url ?? "";
      card.draw(shown ?? undefined);
      show(link, !!shown);
      if (shown) document.querySelector(".bar")?.prepend(back);
      else back.remove();
    },
    stop() {
      over = true;
      card.draw(undefined);
      back.remove();
      menu?.close();
    },
  };
}
