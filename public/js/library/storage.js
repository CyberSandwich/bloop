// The top bar's storage meter: what the account has used, or while files upload how far they are, or in Trash what Trash
// holds. The nodes are made once and set in place; the bar reads the quota the library answered (the share counts
// what an upload has reserved, so a failed upload never moves it backward). Beside it, an admin's way to Admin.
/** @import {State} from "./state.js" */
import { C } from "../core/copy-library-chrome.js";
import { still } from "../core/still.js";
import { byId, el } from "../core/ui.js";
import { GIB, shortNumber, sizeLabel } from "../shared/units.js";

/** The bar's share: used plus reserved, so a failed upload never moves it backward. @param {{used: number, reserved: number, limit: number}} q */
const quotaShare = (q) => (q.limit > 0 ? (q.used + q.reserved) / q.limit : 1);

/** From this share of the quota the bar warns. */
const NEAR_FULL = 0.7;

/** The way to Admin, hidden in the page until the library's answer says this member is an admin. @param {ReturnType<typeof import("./state.js").createStore>} state */
export function mountAdmin(state) {
  const paint = (/** @type {State} */ s) => {
    byId("fm-admin").hidden = !s.answer?.account.admin;
  };
  state.on(["answer"], paint);
  paint(state.get());
}

/** @param {ReturnType<typeof import("./state.js").createStore>} state */
export function mountStorage(state) {
  const box = byId("store");
  const pct = el("span", { class: "fm-q-pct" });
  const lead = document.createTextNode("");
  const full = el("span", { class: "fm-q-full" }, [pct]);
  full.prepend(lead);
  const left = el("span", { class: "fm-q-left" });
  const least = el("span", { class: "fm-q-least" });
  const words = el("span", { class: "fm-quota" }, [full, left, least]);
  const used = el("span", { class: "fm-used" });
  const meter = el("span", { class: "fm-meter", role: "progressbar", "aria-label": C.storage.used }, [used]);
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", C.storage.label);
  box.replaceChildren(words, meter);

  /** `figure` stands alone where `short` does not fit (library-chrome.css). @param {string} text @param {string} extra @param {string} short @param {string} figure @param {number} share @param {boolean} busy */
  function show(text, extra, short, figure, share, busy) {
    lead.data = text;
    pct.textContent = extra;
    left.textContent = short;
    least.textContent = figure;
    words.title = `${text}${extra}`;
    meter.setAttribute("aria-label", busy ? C.storage.progress : C.storage.used);
    meter.setAttribute("aria-valuenow", String(Math.round(share * 100)));
    used.style.setProperty("--w", String(Math.min(1, share)));
  }

  /** @param {State} s */
  function paint(s) {
    const quota = s.answer?.quota;
    if (!quota || !s.tree) return;
    const limit = sizeLabel(quota.limit);
    // A paused file is not moving; one the server is checking has all its bytes there.
    const uploading = s.tree.all.filter((i) => i.status === "uploading" && !i.paused);
    if (settling) return;
    box.classList.remove("is-upload", "is-near", "is-trash");
    if (uploading.length) {
      const total = uploading.reduce((n, i) => n + i.bytes, 0);
      const share = total ? uploading.reduce((n, i) => n + i.bytes * (s.sent?.[i.id] ?? 1), 0) / total : 0;
      const p = Math.round(share * 100);
      box.classList.add("is-upload");
      show(C.storage.uploading(uploading.length), ` (${p}%)`, C.storage.uploadingPct(p), `${p}%`, share, true);
      ending = uploading.length;
    } else if (ending) {
      // The last upload ended: the meter fills to 100% and settles there, then shows the account again.
      box.classList.add("is-upload");
      const full = used.style.getPropertyValue("--w") === "1";
      show(C.storage.uploading(ending), " (100%)", C.storage.uploadingPct(100), "100%", 1, true);
      ending = 0;
      if (full || still()) return paint(s);
      settling = true;
      const done = () => {
        settling = false;
        paint(state.get());
      };
      used.addEventListener("transitionend", done, { once: true });
      used.addEventListener("transitioncancel", done, { once: true });
    } else if (s.view === "trash") {
      const bytes = s.answer.trash.bytes;
      box.classList.add("is-trash");
      show(
        C.storage.trashUses(sizeLabel(bytes), limit),
        "",
        C.storage.trashShort(sizeLabel(bytes)),
        sizeLabel(bytes),
        bytes / quota.limit,
        false,
      );
    } else {
      const share = quotaShare(quota);
      const p = Math.round(share * 100);
      box.classList.toggle("is-near", share >= NEAR_FULL);
      show(
        C.storage.usedOf(shortNumber(quota.used / GIB), limit),
        ` (${p}%)`,
        C.storage.usedPct(p),
        `${p}%`,
        share,
        false,
      );
    }
  }

  /** Files that were uploading at the last paint (0: none), and whether the meter is settling at 100%. */
  let ending = 0;
  let settling = false;
  state.on(["answer", "tree", "view", "sent"], paint);
  paint(state.get());
}
