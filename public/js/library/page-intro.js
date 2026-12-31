// What Your Page is, under its list until its link is claimed: the dialog's own card, standing in the page, with Dismiss and
// Claim. Dismissed, it stays away (a preference of the account), and the top bar's Claim Your Link leads on.
/** @import {State} from "./state.js" */
import { createApi } from "../core/api.js";
import { messageCard } from "../core/ask.js";
import { PAGE as T } from "../core/copy-page.js";
import { ICONS } from "../core/icons.js";
import { el } from "../core/ui.js";

const api = createApi();

/** @param {{claim: () => void, dismissed: () => void}} on */
export function pageIntro({ claim, dismissed }) {
  const dismiss = el("button", { class: "framed", type: "button" }, [T.dismiss]);
  const go = el("button", { class: "framed fm-ink", type: "button" }, [T.claim]);
  const words = messageCard({ title: T.claimTitle, mark: ICONS.link, id: "page-intro" });
  words.append(
    el("p", {}, [T.introPublic, el("span", { class: "fm-blank" }, [T.namePlaceholder])]),
    el("p", {}, [T.introFiles]),
  );
  // Open, not shown: it takes no focus, and the page under it stays in use.
  const card = el("dialog", { class: "fm-dialog glass fm-page-intro", open: "", "aria-labelledby": "page-intro" }, [
    words,
    el("div", { class: "fm-btns" }, [dismiss, go]),
  ]);
  go.addEventListener("click", claim);
  let gone = false;
  dismiss.addEventListener("click", () => {
    gone = true;
    dismissed();
    // Refused or offline, the card is only back at the next load.
    void api.call("PUT", "/api/me/prefs", { body: { pageIntro: "dismissed" } });
  });

  /** @param {State} s @param {boolean} unclaimed Your Page is in view and has no link yet @returns {boolean} whether the card shows */
  return function paint(s, unclaimed) {
    const prefs = /** @type {{prefs?: {pageIntro?: string}} | null} */ (s.answer);
    const on = unclaimed && !gone && prefs?.prefs?.pageIntro !== "dismissed";
    if (!on) card.remove();
    else if (!card.isConnected) document.getElementById("list")?.after(card);
    return on;
  };
}
