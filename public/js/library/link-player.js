// A video link's player (lazy region "player"): the site's own player in a frame, fetched only when Play is pressed or the
// large view opens on it, so no request goes to the site before. Also the one place a link's site is opened in a tab.
/** @import {Item} from "./tree.js" */
import { M } from "../core/copy-files-menus.js";
import { loader } from "../core/loader.js";
import { el } from "../core/ui.js";
import { playerOf } from "../shared/links.js";
import { register } from "./commands.js";
import { store } from "./files-state.js";

/** @typedef {ReturnType<typeof start>} Player */

/** @param {string} id */
const linkOf = (id) => {
  const it = store.get().tree?.byId.get(id);
  return it?.url ? it : undefined;
};

/**
 * The player in a box: the loader stands over it (a site's player is blank until its page loads, TED's takes seconds)
 * until the frame has loaded. Nothing for a link that has no player.
 * @param {Item} it @returns {Node[]}
 */
function frame(it) {
  const src = playerOf(it.url ?? "");
  if (!src) return [];
  const cover = loader(it.name, it.pic ?? null);
  const player = el("iframe", {
    src,
    title: M.link.play,
    allow: "fullscreen",
    allowfullscreen: "",
    // No allow-top-navigation: a hijacked player cannot send bloop's tab away.
    sandbox: "allow-scripts allow-same-origin allow-popups allow-presentation",
    referrerpolicy: "strict-origin-when-cross-origin",
  });
  player.addEventListener("load", () => cover.remove(), { once: true });
  return [cover, player];
}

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
        if (it && box) box.replaceChildren(...frame(it));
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
