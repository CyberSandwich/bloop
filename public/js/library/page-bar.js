// The top bar while Your Page is in view: between the library's storage meter and Settings (your-page.css `.is-page`)
// stand Download QR, the page's address, which a tap copies, and Private or Public; before it has one, only the way to claim it.
/** @import {PageView} from "../page/parts.js" */
import { PAGE as T } from "../core/copy-page.js";
import { press } from "../core/switch.js";
import { byId, el, icon } from "../core/ui.js";
import { change, copy, refused, say } from "../page/parts.js";
import { fitSteps } from "./bar-button.js";
import { CHROME_ICONS } from "./chrome-icons.js";
import { MENU_ICONS } from "./menu-icons.js";
import { store } from "./state.js";

/** What the bar lets go of when it is short of room, the least needed first (your-page.css `data-fit`). */
const STEPS = ["settings", "qr", "link", "home", "store", "code"];

/** The page's address as the server gives it. @param {PageView} page */
const urlOf = (page) => page.address ?? `${location.origin}/${page.name}`;

/** @param {{take: (now: PageView) => void, claim: () => void}} on `claim`: a page without an address asks for one */
export function pageBar({ take, claim }) {
  const bar = /** @type {HTMLElement} */ (document.querySelector(".fm-top"));
  // Where files are chosen the row has parts of its own, and a ladder it steps down (bar-button.js `fitSteps`): these stand
  // before its switch, and where both do not fit whole, in a second top bar over the list.
  const apart = store.get().chooser;
  const row = el("div", { class: "bar fm-top fm-page-row" });
  const step = (/** @type {number} */ n) => (apart ? ` fm-s${n}` : "");
  /** @type {PageView | null} */
  let page = null;

  const words = el("span", { class: "fm-lbl" });
  const link = el("button", { class: `framed fm-page-link${step(3)}`, type: "button" }, [icon(MENU_ICONS.copy), words]);
  link.addEventListener("click", () => (page?.name ? void copy(urlOf(page)) : claim()));
  const qr = el("button", { class: `framed fm-page-qr${step(2)}`, type: "button", "aria-label": T.downloadQr }, [
    icon(CHROME_ICONS["qr-code"]),
    el("span", { class: "fm-lbl" }, [T.downloadQr]),
  ]);
  qr.addEventListener("click", () => {
    const at = page;
    if (!at?.name) return;
    import("../core/qr-save.js").then(
      (m) => {
        m.saveQr(urlOf(at), `bloop-${at.name}.png`);
        say(T.qrSaved);
      },
      () => refused("offline"),
    );
  });

  const side = (/** @type {boolean} */ on) => {
    const b = el("button", { class: "tab", type: "button" }, [on ? T.public : T.private]);
    b.addEventListener("click", async () => {
      if (!page || page.on === on) return;
      if (page.name === null) return claim();
      press(who, b);
      const now = await change("PATCH", "/api/page", { on });
      // Refused (a toast says why): it slides back.
      if (!now) return press(who, /** @type {HTMLElement} */ (sides[on ? 0 : 1]));
      take(now);
      // What visitors get, not what was asked for.
      const waits = T.visitors[now.visitors];
      if (waits) say(waits, "", { tone: now.visitors === "looking" ? "success" : "warning" });
      else say(on ? T.nowPublic : T.nowPrivate);
    });
    return b;
  };
  const sides = [side(false), side(true)];
  const who = el("div", { class: "tabs glass", role: "group", "aria-label": T.whoSees }, sides);

  /** Lets go of as little as the bar's width asks, in the order of `STEPS`: measured, since an address can be long or short. */
  function refit() {
    if (apart) return stand();
    if (!page) return void delete bar.dataset.fit;
    for (let n = 0; n <= STEPS.length; n++) {
      bar.dataset.fit = STEPS.slice(0, n).join(" ");
      if (bar.scrollWidth <= bar.clientWidth) return;
    }
  }
  new ResizeObserver(refit).observe(bar);

  /** In the page's own top row while only the usage has to go for them (its first step), else in the row over the list. */
  function stand() {
    if (page && store.get().layout !== "phone") {
      row.remove();
      bar.querySelector(".fm-mode")?.before(qr, link, who);
      fitSteps(bar);
      if (!bar.classList.contains("fm-fit2")) return;
    }
    if (page) {
      row.replaceChildren(qr, link, who);
      byId("files").prepend(row);
      fitSteps(row);
    }
    fitSteps(bar);
  }
  if (apart) store.on(["layout"], stand);

  /** @param {PageView | null} now null: another view, the library's own bar @param {boolean} [intro] the card under the list asks for the claim */
  return function paint(now, intro = false) {
    page = now;
    if (!apart) bar.classList.toggle("is-page", now !== null);
    if (!now) {
      link.remove();
      qr.remove();
      who.remove();
      row.remove();
      return refit();
    }
    // Nothing to copy or to show before the claim.
    link.hidden = intro;
    qr.hidden = who.hidden = now.name === null;
    const says = now.name ? urlOf(now).replace(/^https?:\/\//, "") : T.claimTitle;
    if (!link.isConnected || words.textContent !== says) {
      words.textContent = says;
      // Settings keeps the end of the bar, where every other view has it.
      if (apart) stand();
      else if (!link.isConnected) byId("fm-account").before(qr, link, who);
    }
    refit();
    link.setAttribute("aria-label", now.name ? T.copyLink : T.claimTitle);
    press(who, /** @type {HTMLElement} */ (sides[now.on ? 1 : 0]));
    for (const b of sides) b.disabled = now.publishing !== "on";
  };
}
