// A video link's player (lazy region "player"): the site's own player in a frame, fetched only when Play is pressed or the
// large view opens on it, so no request goes to the site before. Also the one place a link's site is opened in a tab.
/** @import {Item} from "./tree.js" */
import { M } from "../core/copy-library-menus.js";
import { sitePlayer } from "../core/site-player.js";
import { el } from "../core/ui.js";
import { register } from "./commands.js";
import { store } from "./state.js";

/** @typedef {ReturnType<typeof start>} Player */

/** @param {string} id */
const linkOf = (id) => {
  const it = store.get().tree?.byId.get(id);
  return it?.url ? it : undefined;
};

/** The player in a box. @param {Item} it @param {boolean} [pressed] Play was pressed on its picture @returns {Node[]} */
const frame = (it, pressed = false) => sitePlayer({ ...it, url: it.url ?? "" }, { title: M.link.play, pressed });

/** Opens a link's site in a tab: a link clicked, never `window.open`. @param {string} href */
function openTab(href) {
  const a = el("a", { href, target: "_blank", rel: "noopener noreferrer" });
  document.body.append(a);
  a.click();
  a.remove();
}

/** Wires the commands once; the region answers the player a media box asks for. */
export function start() {
  register([
    {
      id: "play",
      label: M.link.play,
      keys: [],
      when: (_s, arg) => arg !== undefined,
      run(arg) {
        const it = linkOf(arg ?? "");
        const box = document.querySelector(`.fm-yt-play[data-arg="${CSS.escape(arg ?? "")}"]`)?.closest(".fm-media");
        if (it && box) box.replaceChildren(...frame(it, true));
      },
    },
    {
      id: "open-tab",
      label: M.cmd.openTab,
      keys: [],
      when: (_s, arg) => arg !== undefined,
      run(arg) {
        const it = linkOf(arg ?? "");
        if (it?.url) openTab(it.url);
      },
    },
  ]);
  return { frame };
}
