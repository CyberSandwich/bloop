// The viewer's message card (css/message-wall.css): what stands on the stage for an item with nothing to show there.
/** @import {Item} from "../../src/shared/protocol.ts" */
import { CANT_PLAY, PREPARING } from "./core/copy-screen.js";
import { hostOf, isVideo, itemIcon, itemLine, itemName } from "./core/format.js";
import { linkTo } from "./core/link-to.js";
import { reloadButton } from "./core/reload.js";
import { converting } from "./core/states.js";
import { byId, el, icon } from "./core/ui.js";

/** With the item's own icon. @param {Item} item */
export function card(item, failed = false) {
  const host = item.kind === "link" ? hostOf(item.url) : "";
  const unplayable = failed && isVideo(item);
  const lost = failed && item.kind === "module";
  const line = lost ? "Didn't Load" : unplayable ? CANT_PLAY.line : itemLine(item);
  const name = unplayable ? CANT_PLAY.title : host || itemName(item);
  // The title is the whole host, right over the button that opens it.
  const ways =
    item.kind === "link"
      ? [linkTo(item.url, { class: "btn primary" }, ["Open", el("span", { class: "sr" }, [" in a New Tab"])])]
      : lost
        ? [reloadButton()]
        : [];
  if (unplayable || converting(item)) {
    // The page's own, whose place it takes while the card stands (viewer.css): one Download, right under what it is for.
    const get = el("button", { type: "button", class: "btn primary", "data-download": "" }, ["Download"]);
    get.addEventListener("click", () => byId("b-download").click());
    ways.push(get);
  }
  return el(
    "div",
    { class: `item-card msg${name.length > 40 ? " is-long" : ""}`, ...(unplayable && { role: "alert" }) },
    [
      el("div", { class: "head msg-face" }, [
        el("span", { class: "thumb" }, [icon(itemIcon(item))]),
        el("p", { class: "title" }, [name]),
        el("p", { class: "line" }, [item.kind === "link" ? item.title : converting(item) ? PREPARING : line]),
      ]),
      el("div", { class: "actions-row" }, ways),
    ],
  );
}
