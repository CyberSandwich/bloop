// The card over Your Page: its picture, name and description, each changed where it stands. Leaving a field saves it, and
// Enter in the name; in the description Enter starts a line, Cmd or Ctrl Enter saves. Esc keeps what was there; a tap on the
// picture chooses another, which is cut to its square before it is sent.
/** @import {PageView} from "../page/parts.js" */
import { PAGE as T } from "../core/copy-page.js";
import { openMenu } from "../core/menu.js";
import { toast } from "../core/toast.js";
import { el, icon } from "../core/ui.js";
import { fitCard } from "../page/fit-card.js";
import { change, markOf, refused } from "../page/parts.js";
import { pickPicture } from "./adding.js";
import { CHROME_ICONS } from "./chrome-icons.js";
import { MENU_ICONS } from "./menu-icons.js";
import { store } from "./state.js";

/** As the server has them (contract/requests-public.ts `pageBody`). */
const MAX = { title: 120, about: 300 };

/** A name is one line; a description keeps its lines, with at most one empty line between two. @param {"title" | "about"} key @param {string} typed */
const tidy = (key, typed) =>
  key === "title"
    ? typed.replace(/\s+/g, " ").trim()
    : typed
        .replace(/[^\S\n]+/g, " ")
        .replace(/ ?\n ?/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();

/** Asks for the page's address, which it needs before anything else of it is saved. @param {PageView} page @param {(now: PageView) => void} done */
export const claimAddress = (page, done) =>
  import("../page/name.js").then(
    async (m) => {
      const got = await m.claimName(page);
      if (!got) return;
      done(got);
      // What comes next: the name people see.
      /** @type {HTMLElement | null} */ (document.querySelector(".fm-page-title"))?.focus();
    },
    () => refused("offline"),
  );

/** The picture cut to its square, without its metadata; null once a toast has said it cannot be read. @param {File} file */
async function square(file) {
  try {
    const { preparePhoto } = await import("../core/photo.js");
    const max = store.get().answer?.limits?.maxFileBytes ?? Number.MAX_SAFE_INTEGER;
    const done = await preparePhoto(file, max, undefined, true);
    if (done.ok) return done.file;
    toast({ title: T.pictureUnread, body: T.pictureUnreadLine, tone: "error" });
  } catch {
    refused("offline");
  }
  return null;
}

/** A picture on its way outlives a redraw of the card. */
let sending = false;

/** @param {PageView} page @param {(now: PageView) => void} done runs with the page after a change */
export function pageCard(page, done) {
  let now = page;
  const take = (/** @type {PageView} */ next) => {
    now = next;
    done(next);
  };

  const claim = () => claimAddress(now, take);

  /** Empty, a field shows what goes in it. @param {"title" | "about"} key @param {string} label */
  const field = (key, label) => {
    const input = el("textarea", {
      class: `fm-page-${key}`,
      rows: "1",
      maxlength: String(MAX[key]),
      "aria-label": label,
      placeholder: label,
      autocomplete: "off",
      spellcheck: String(key === "about"),
    });
    input.value = now[key];
    let was = input.value;
    if (now.name === null) {
      input.readOnly = true;
      input.addEventListener("click", () => void claim());
      return input;
    }
    input.addEventListener("keydown", (e) => {
      if (e.isComposing || (e.key !== "Enter" && e.key !== "Escape")) return;
      // The line is the field's own; the page's keys never see it.
      if (e.key === "Enter" && key === "about" && !e.metaKey && !e.ctrlKey) return e.stopPropagation();
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") input.value = was;
      input.blur();
    });
    input.addEventListener("blur", async () => {
      input.value = tidy(key, input.value);
      if (input.value === was) return;
      // What was typed stays when it is refused (a toast says why), and leaving the field again sends it again.
      const saved = await change("PATCH", "/api/page", { [key]: input.value });
      if (!saved) return;
      was = saved[key];
      // The card waits with its redraw while the next field is typed in; the initials do not.
      if (saved.title && !saved.picture) picture.firstElementChild?.replaceWith(markOf(saved));
      take(saved);
    });
    return input;
  };

  // The picture; without one the initials; before there is a name, a person.
  const thumb = now.picture?.thumb;
  const mark =
    thumb || now.title
      ? markOf(now)
      : el("span", { class: "mark is-new", "aria-hidden": "true" }, [icon(CHROME_ICONS["user-round"])]);
  if (thumb) {
    const img = el("img", { src: thumb, alt: "" });
    // An address too old or a network away: the initials stand until the next read.
    img.addEventListener("error", () => img.replaceWith(now.initials));
    mark.replaceChildren(img);
  }
  const canPicture = now.picture || now.name === null || now.kinds.includes("image");
  const picture = el("button", { class: "fm-page-pic", type: "button", "aria-label": T.changePicture }, [
    mark,
    el("span", { class: "fm-page-pen", "aria-hidden": "true" }, [icon(MENU_ICONS.pencil)]),
  ]);
  const busy = (/** @type {boolean} */ on) => {
    sending = on;
    // The card may have been drawn again meanwhile.
    for (const b of [picture, ...document.querySelectorAll(".fm-page-pic")]) b.setAttribute("aria-busy", String(on));
  };
  if (sending) picture.setAttribute("aria-busy", "true");
  const send = async (/** @type {string | null} */ file) => {
    const next = await change("PUT", "/api/page/picture", { file });
    if (next) take(next);
  };
  const choose = () =>
    pickPicture(
      async (file) => {
        if (file) await send(file);
        busy(false);
      },
      {
        parent: "picture",
        prepare: (file) => {
          busy(true);
          return square(file);
        },
      },
    );
  picture.addEventListener("click", () => {
    if (now.name === null) return void claim();
    if (sending) return;
    if (!now.picture) return choose();
    openMenu({
      opener: picture,
      label: T.picture,
      look: "fm-menu",
      items: [
        { label: `${T.change}…`, icon: MENU_ICONS.pencil, run: choose },
        "-",
        { label: T.remove, icon: CHROME_ICONS["trash-2"], danger: true, run: () => void send(null) },
      ],
    });
  });

  // What the owner should know that nothing else on the card shows: first what visitors get while the switch says Public.
  const state = now.picture?.state;
  const closed = T.visitors[now.visitors];
  const notes = [
    now.publishing !== "on" && `${now.publishing === "paused" ? T.paused : T.stopped}. ${T.adminLine}`,
    closed,
    // The look at the page is the look at its picture too.
    !closed && (state === "looking" || state === "checking") && T.pictureWaits,
    (state === "refused" || state === "hidden") && T.pictureRefused,
  ].filter((note) => typeof note === "string");
  const words = el("div", {}, [
    el("h2", {}, [field("title", T.shownName)]),
    field("about", T.aboutLabel),
    ...notes.map((note) => el("p", { class: "small", role: "status" }, [note])),
  ]);
  const card = el("header", { class: "fm-page" }, [canPicture ? picture : mark, words]);
  fitCard(card, words);
  return card;
}
