// Your Page in the Library: a space of files of its own, public where All Files is private. It is listed, sorted, searched and
// dropped into as any folder is; what is its own is the card over the list (page-card.js), the top bar (page-bar.js), what
// makes its changes public (page-confirm.js) and the card that says what it is (page-intro.js). Its draft is the server's (GET /api/page),
// and so is what visitors get of it (`visitors`, each item's `state`); it is read again after every change of the library. Its settings are on the account page (page/settings.js).
/** @import {State} from "./state.js" */
/** @import {Host} from "./commands.js" */
/** @import {Item} from "./tree.js" */
/** @import {PageView} from "../page/parts.js" */
import { fault } from "../auth/cards.js";
import { F } from "../core/copy-library.js";
import { PAGE as T } from "../core/copy-page.js";
import { messagePart } from "../core/message-part.js";
import { byId, el } from "../core/ui.js";
import { call } from "../page/parts.js";
import { FORMATS, isFormat } from "../shared/formats.js";
import { MINUTE_MS } from "../shared/units.js";
import { pageBar } from "./page-bar.js";
import { claimAddress, pageCard } from "./page-card.js";
import { pageConfirm } from "./page-confirm.js";
import { pageIntro } from "./page-intro.js";
import { atPage } from "./places.js";

/** A change of the library is followed by a read of the page once it rests this long, so a burst costs one. */
const REST_MS = 300;
/** While something is being prepared or looked at, the page is read again, less often the longer that takes. */
const POLL_FIRST_MS = 5000;
const POLL_MAX_MS = MINUTE_MS;
const UNSETTLED = new Set(["checking", "updating", "trying"]);

/** @param {PageView} page */
const unsettled = (page) =>
  page.visitors === "trying" ||
  page.items.some((i) => UNSETTLED.has(i.state)) ||
  (page.picture !== null && (UNSETTLED.has(page.picture.state) || !page.picture.thumb));

/** What visitors read a file as, by the server's rule (src/worker/public/rows.ts `kindOf`). @param {Item} it @returns {string} */
const kindOf = ({ ext, glyph }) =>
  glyph === "link" || glyph === "sheet" ? glyph : isFormat(ext) ? FORMATS[ext].kind : "text";

/**
 * What rows of the page wait for: a file of a kind visitors cannot have yet says so, and a confirmed one what the server
 * says of it. One that visitors have says nothing, nor does one on a page that is closed as a whole: the card says that.
 * @param {Item[]} items @param {PageView} page
 */
function waitsOf(items, page) {
  const is = new Map(page.items.map((i) => [i.source, T.row[i.reason ?? ""] ?? T.row[i.state]]));
  /** @type {Map<string, string>} */
  const waits = new Map();
  for (const it of items) {
    if (it.isFolder || it.status === "failed") continue;
    const says = page.kinds.some((kind) => kind === kindOf(it)) ? is.get(it.id) : T.unseen;
    if (says) waits.set(it.id, says);
  }
  return waits;
}

/** Runs once, the first time the space is open (your-page.js). @param {import("./state.js").Keeper} state @param {Host} host @param {boolean} [clean] it was opened by a change of it, and nothing waited there before that */
export function startYourPage(state, host, clean = false) {
  /** @type {PageView | null} */
  let page = null;
  /** @type {HTMLElement | null} */
  let head = null;
  let drawn = "";
  /** Where the page's card stands while it can't be read: the message card with Try Again, asked for before it is needed, as offline it could not come. */
  const lost = el("div", { class: "fm-page-lost" });
  void messagePart();
  /** Numbers the reads, and the last one that counts: a read that a change or a later read overtook is dropped. */
  let asked = 0;
  let taken = 0;
  let wait = POLL_FIRST_MS;
  let rest = 0;
  let poll = 0;

  /** The library says `on` to whoever has a page, also while admins alone do. */
  const open = () => state.get().answer?.switches?.public === "on";

  /** @param {PageView} now a change's answer, or a read's with its number */
  const take = (now, at = asked) => {
    page = now;
    taken = at;
    tell();
    paint(state.get());
    follow();
  };
  /** The rows say what they wait for; told again only when that changed, as it draws them anew. */
  const tell = () => {
    if (!page) return;
    const { tree, waits } = state.get();
    const now = waitsOf(tree?.page?.all ?? [], page);
    if (JSON.stringify([...now]) !== JSON.stringify([...(waits ?? [])])) state.set({ waits: now });
  };
  const claim = () => page && void claimAddress(page, take);
  const paintBar = pageBar({ take, claim });
  const paintIntro = pageIntro({ claim, dismissed: () => paint(state.get()) });
  const paintWaits = pageConfirm({ take, load: host.load, read: () => read() }, clean);

  async function read() {
    const at = ++asked;
    const res = await call("GET", "/api/page");
    if (res.ok) {
      if (at > taken) take(res.value, at);
    } else if (!page && atPage(state.get()) && res.error !== "not_found" && res.status !== 401) {
      // Nothing of the page can be drawn: said while that is so. It is read again with the next change, or when the network is back.
      await fault(lost, res, read, F.ownPage);
      paint(state.get());
    }
  }

  /** A read nothing here asked for. A draft that moved was changed elsewhere: its files are read too, so what Confirm takes is what is drawn. */
  async function look() {
    const was = page?.seen;
    await read();
    if (was !== undefined && page?.seen !== was) host.load();
  }

  const soon = () => {
    clearTimeout(rest);
    rest = window.setTimeout(() => void read(), REST_MS);
  };

  function follow() {
    clearTimeout(poll);
    if (!page || !atPage(state.get()) || !unsettled(page)) {
      wait = POLL_FIRST_MS;
      return;
    }
    poll = window.setTimeout(() => {
      wait = Math.min(POLL_MAX_MS, wait * 2);
      // A hidden tab waits: showing it reads the page.
      if (!document.hidden) void look();
    }, wait);
  }

  /** @param {State} s */
  function paint(s) {
    const now = atPage(s) ? page : null;
    paintBar(now, paintIntro(s, now !== null && now.name === null));
    paintWaits(page, now !== null);
    if (page) lost.replaceChildren();
    if (page || !atPage(s) || !lost.childElementCount) lost.remove();
    else if (!lost.isConnected) byId("pull").before(lost);
    if (!now) {
      head?.remove();
      head = null;
      drawn = "";
      return;
    }
    // A thumb's address is signed anew at every read; its path says which picture it is.
    const picture = now.picture && [now.picture.thumb?.split("?")[0] ?? null, now.picture.state];
    const { title, name, about, initials, color, publishing, visitors } = now;
    const sig = JSON.stringify([title, name, about, initials, color, picture, publishing, visitors]);
    if (head?.isConnected && sig === drawn) return;
    // Never under the typing: leaving the field saves, and that draws it.
    if (head?.querySelector("textarea:focus")) return;
    const next = pageCard(now, take);
    // A redraw under the focus (its menu just closed, or a field was left for it) hands it on.
    const held = head?.querySelector(".fm-page-pic:focus");
    if (head) head.replaceWith(next);
    // Over the search field of a narrow window too (#pull), which belongs to the list.
    else byId("pull").before(next);
    if (held) /** @type {HTMLElement | null} */ (next.querySelector(".fm-page-pic"))?.focus();
    [head, drawn] = [next, sig];
  }

  state.on(["tree"], () => {
    if (!open()) return;
    tell();
    paint(state.get());
    soon();
  });
  state.on(["view", "folder", "space"], () => {
    paint(state.get());
    if (atPage(state.get()) && open()) soon();
  });
  const again = () => {
    if (!document.hidden && open() && atPage(state.get())) void look();
  };
  document.addEventListener("visibilitychange", again);
  addEventListener("online", again);
  paint(state.get());
  if (open()) void read();
}
