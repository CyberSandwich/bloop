// A video site's own player in a frame, the one way a page of bloop holds one: the Library's large view, the phone and the
// big screen (LINK-01). Made only when it is to be seen, so no request goes to the site before.
import { playerOf } from "../shared/links.js";
import { loader } from "./loader.js";
import { el } from "./ui.js";

/**
 * The player, with the loader over it until its page is there (it is blank till then, TED's takes seconds). Nothing for a
 * link that has no player.
 * @param {{url: string, name: string, pic?: string | null | undefined}} link
 * @param {{title: string, pressed?: boolean, full?: boolean}} how `pressed`: Play was pressed on its picture, so it starts
 *   at once, else it waits for that; `full`: it may fill the display by itself
 * @returns {HTMLElement[]}
 */
export function sitePlayer({ url, name, pic }, { title, pressed = false, full = true }) {
  const plays = playerOf(url);
  if (!plays) return [];
  const at = new URL(plays);
  // It may be worked from outside (library/steer.js): YouTube takes messages only when told so, and from whom.
  if (at.hostname === "www.youtube-nocookie.com") {
    at.searchParams.set("enablejsapi", "1");
    at.searchParams.set("origin", location.origin);
  }
  if (!pressed) at.searchParams.delete("autoplay");
  const cover = loader(name, pic ?? null);
  const player = el("iframe", {
    src: at.href,
    title,
    // Where the page's own policy lets it: Play beside it starts it as its own does.
    allow: full ? "fullscreen; autoplay" : "autoplay",
    ...(full && { allowfullscreen: "" }),
    // No allow-top-navigation: a hijacked player cannot send bloop's tab away.
    sandbox: "allow-scripts allow-same-origin allow-popups allow-presentation",
    referrerpolicy: "strict-origin-when-cross-origin",
  });
  player.addEventListener("load", () => cover.remove(), { once: true });
  return [cover, player];
}
