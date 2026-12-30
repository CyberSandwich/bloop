// The one sheet that makes something public or changes who can see it: from Add on /page and from Share in the library. It
// asks who, under which heading, whether a file shows serious violence (a yes keeps it private), whether the words and a PDF go out (no answer chosen in advance), and what is in it; it
// stays open until the server has taken the answer.
import { ask, messageCard } from "../core/ask.js";
import { PAGE as T } from "../core/copy-page.js";
import { fileRow } from "../core/file-rows.js";
import { openModal } from "../core/modal.js";
import { el, icon } from "../core/ui.js";
import { button, change, copy, itemsOf, PAGED, say } from "./parts.js";
import { I, labeled, verdict } from "./sheet-parts.js";

/** @import {ItemView, Kind, PageView} from "./parts.js" */
/** @typedef {"yes" | "text" | "no"} Answer */
/** @typedef {{source: string, kind: Kind, title: string, url?: string}} Thing `source`: its id in the library; "" for a link that is not in it yet, whose `url` is then its address */

const ABOUT_MAX = 500;

/**
 * One question's answers, each a row to pick.
 * @param {string} name @param {[value: string, words: [string, string], glyph: import("../types.js").IconPart[]][]} options
 * @param {string | null} value
 */
function choices(name, options, value) {
  return el(
    "div",
    { class: "list owner-choices", role: "radiogroup", "aria-label": name },
    options.map(([v, [label, line], glyph]) => {
      const input = el("input", { type: "radio", name, value: v });
      input.checked = v === value;
      return fileRow({
        tag: "label",
        lead: [input],
        picture: [el("span", { class: "thumb fm-add-tile" }, [icon(glyph)])],
        name: label,
        line: el("span", { class: "small" }, [line]),
      });
    }),
  );
}
/** @param {Element} group */
const picked = (group) => /** @type {HTMLInputElement | null} */ (group.querySelector("input:checked"))?.value ?? null;

/** The address goes for good, so a new one is asked about first. @param {ItemView} item @returns {Promise<ItemView | null>} */
export async function newLink(item) {
  const yes = await ask({ title: T.newLinkAsk, line: T.newLinkLine, action: T.newLink, rose: true });
  if (yes === null) return null;
  const made = await change("POST", `/api/page/items/${item.id}/link`, {});
  // Copied by a tap of its own: a browser gives the clipboard to a tap, not to an answer that came later.
  if (made?.address) {
    const { address } = made;
    say(T.newLinkMade, made.title, { named: true, action: { label: T.copyLink, run: () => void copy(address) } });
  }
  return made;
}

/** The question of a file with no sheet, the page's picture. False when it stays private or was not answered. */
export async function askHarm() {
  const said = await ask({ title: T.harmAsk, action: T.no, other: T.yes });
  if (said === T.yes) say(T.harmKept, T.harmKeptLine, { tone: "warning" });
  return said === T.no;
}

export const askOnlyMe = () => ask({ title: T.onlyAsk, line: T.onlyLine, action: T.only, rose: true });

/** What the server is sent for an answer about the words. @param {Answer | null} answer */
const wordsOf = (answer) => (answer === null ? {} : { pdf: answer === "yes", text: answer !== "no" });

/**
 * @param {object} o
 * @param {PageView} o.page
 * @param {Thing[]} o.things
 * @param {ItemView} [o.shared] the one thing, public already
 * @returns {Promise<{see: "page" | "link" | "me", items: ItemView[]} | null>} null when nothing changed
 */
export function showSheet({ page, things, shared }) {
  return new Promise((resolve) => {
    const paged = things.some((t) => PAGED.has(t.kind));
    const files = things.some((t) => t.kind !== "link");
    /** @type {Answer | null} */
    const was = shared?.pdf == null ? null : shared.pdf ? "yes" : shared.text ? "text" : "no";
    const seen = shared?.visibility ?? "page";
    const see = choices(
      T.who,
      [
        ["page", T.see.page, I.eye],
        ["link", T.see.link, I.link],
        ...(shared ? [/** @type {[string, [string, string], typeof I.lock]} */ (["me", T.see.me, I.lock])] : []),
      ],
      seen,
    );
    const select = el("select", { class: "field" }, [
      el("option", { value: "" }, [T.noHeading]),
      ...page.sections.flatMap((s) => (s.id === null ? [] : [el("option", { value: s.id }, [s.title ?? ""])])),
    ]);
    const under = labeled(T.heading, el("span", { class: "select" }, [select, icon(["m6 9 6 6 6-6"])]));
    under.hidden = select.options.length === 1 || !!shared;
    const headed = !under.hidden;
    // A page that is off shows nothing: with nothing else on it this turns it on, else its owner does.
    const alone = itemsOf(page).length === 0;
    const dark = el("p", { class: "small owner-q" }, [alone ? T.offTurns : T.offStill]);

    // Of a file on its way out for the first time: what is public already was asked then.
    const asksHarm = files && !shared;
    const harmAsk = things.length === 1 ? T.harmAsk : T.harmAskMany;
    const harm = choices(
      harmAsk,
      [
        ["calm", [T.no, ""], I.check],
        ["harm", [T.yes, ""], I.lock],
      ],
      null,
    );
    const kept = el("p", { class: "owner-says", role: "alert" });
    const words = choices(
      T.pdfAsk,
      [
        ["yes", T.answers.yes, I["file-text"]],
        ["text", T.answers.text, I.eye],
        ["no", T.answers.no, I.image],
      ],
      was,
    );
    const rest = /** @type {HTMLElement[]} */ ([...words.children].slice(1));
    const open = () => {
      for (const r of rest) r.hidden = false;
      others.hidden = true;
    };
    const others = button(
      T.otherAnswers,
      () => {
        open();
        rest[0]?.querySelector("input")?.focus();
      },
      "framed owner-more",
    );
    if (was === null || was === "yes") for (const r of rest) r.hidden = true;
    else others.hidden = true;

    // Of an image always; of a file with pages only without the PDF, whose own words are there to read.
    const told = things
      .filter((t) => t.kind !== "link")
      .map((thing) => {
        const field = el("textarea", { class: "field area", rows: "2", maxlength: String(ABOUT_MAX) });
        field.value = shared?.about ?? "";
        const label = things.length === 1 ? T.describeAsk : `${T.describeAsk} ${thing.title}`;
        return { thing, field, part: labeled(label, field) };
      });
    const tell = el("div", { class: "owner-tell" }, [
      ...told.map((t) => t.part),
      el("p", { class: "small owner-q" }, [T.describeLine]),
    ]);
    const look = el("p", { class: "small owner-q" }, [files ? T.fileLook : T.firstLook]);
    const first = !itemsOf(page).some((i) => i.state === "live" || i.state === "updating");
    const wrong = el("p", { class: "owner-says", role: "alert" });

    /** What stands in the sheet follows the answers. */
    const sync = () => {
      const [who, answer] = [picked(see), /** @type {Answer | null} */ (picked(words))];
      under.hidden = !headed || who !== "page";
      dark.hidden = page.on || who !== "page";
      for (const { thing, part } of told) part.hidden = thing.kind !== "image" && (answer === null || answer === "yes");
      tell.hidden = told.every((t) => t.part.hidden);
      // A file being shown is looked at; one shown already only when its PDF is let out; a link the first time.
      go.disabled = picked(harm) === "harm";
      look.hidden = who === "me" || !(shared ? files && answer === "yes" && was !== "yes" : files || first);
    };

    const go = el("button", { class: "framed fm-ink", type: "submit", "data-feature": "page-show" }, [
      shared ? T.save : T.show,
    ]);
    sync();
    const form = el("form", { class: "fm-btns" }, [button(T.cancel, () => dialog.close()), go]);
    const address = shared?.address;
    const dialog = el("dialog", { class: "fm-dialog glass owner-sheet", "aria-labelledby": "sheet-title" }, [
      el("div", { class: "owner-scroll" }, [
        messageCard({
          title: shared ? T.share : T.showTitle,
          line: things.length === 1 ? things[0]?.title : T.items(things.length),
          id: "sheet-title",
        }),
        ...(shared && address
          ? [
              el("div", { class: "fm-btns" }, [
                button(T.copyLink, () => void copy(address)),
                button(T.newLink, async () => {
                  const made = await newLink(shared);
                  if (!made) return;
                  result = { see: made.visibility, items: [made] };
                  dialog.close();
                }),
              ]),
            ]
          : []),
        see,
        under,
        dark,
        ...(asksHarm ? [el("p", { class: "owner-q" }, [harmAsk]), harm, kept] : []),
        ...(paged ? [el("p", { class: "owner-q" }, [T.pdfAsk]), words, others] : []),
        ...(told.length ? [tell] : []),
        look,
        wrong,
      ]),
      form,
    ]);
    see.addEventListener("change", sync);
    harm.addEventListener("change", () => {
      const line = things.length === 1 ? T.harmStays : T.harmKeptMany;
      kept.replaceChildren(...(picked(harm) === "harm" ? verdict(line) : []));
      sync();
    });
    words.addEventListener("change", () => {
      wrong.replaceChildren();
      sync();
    });

    /** @type {{see: "page" | "link" | "me", items: ItemView[]} | null} */
    let result = null;
    const about = (/** @type {typeof told[number]} */ t) => (t.part.hidden ? undefined : t.field.value.trim() || null);
    const put = (/** @type {string} */ id, /** @type {any} */ body) => change("PATCH", `/api/page/items/${id}`, body);

    /** Sends the answers. @param {"page" | "link" | "me"} who @returns {Promise<ItemView[] | null>} */
    async function save(who) {
      const answer = paged ? /** @type {Answer | null} */ (picked(words)) : null;
      if (shared) {
        if (who === "me") {
          const hidden = await put(shared.id, { visibility: "me" });
          return hidden && [hidden];
        }
        const said = told[0] && about(told[0]);
        const item = await put(shared.id, {
          ...(who === shared.visibility ? {} : { visibility: who }),
          ...(answer === was ? {} : wordsOf(answer)),
          ...(said === undefined ? {} : { about: said }),
        });
        return item && [item];
      }
      if (who === "me") return null;
      /** @type {{files: string[], links: string[]}} */
      const ids = { files: [], links: [] };
      for (const t of things) {
        if (t.url && !t.source) {
          // Kept from the first try: a second one after a refusal shows the same link, not another.
          const added = await change("POST", "/api/library/links", { url: t.url, folderId: null });
          if (!added) return null;
          t.source = added.id;
        }
        ids[t.kind === "link" ? "links" : "files"].push(t.source);
      }
      const [one, ...more] = told;
      const alike = one && more.length === 0 ? about(one) : undefined;
      const done = await change("POST", "/api/page/items", {
        ...ids,
        ...wordsOf(answer),
        ...(ids.files.length ? { violence: picked(harm) !== "calm" } : {}),
        ...(alike === undefined ? {} : { about: alike }),
        visibility: who,
        section: who === "page" && select.value ? select.value : null,
      });
      if (!done) return null;
      /** @type {ItemView[]} */
      let items = done.items;
      if (more.length)
        for (const t of told) {
          const [said, item] = [about(t), items.find((i) => i.source === t.thing.source)];
          const now = said && item ? await put(item.id, { about: said }) : null;
          if (now) items = items.map((i) => (i.id === now.id ? now : i));
        }
      if (alone && who === "page" && !page.on) await change("PATCH", "/api/page", { on: true });
      return items;
    }

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (go.disabled) return;
      const who = /** @type {"page" | "link" | "me"} */ (picked(see));
      if (asksHarm && !picked(harm)) {
        kept.replaceChildren(...verdict(T.harmFirst));
        kept.scrollIntoView({ block: "nearest" });
        return harm.querySelector("input")?.focus();
      }
      if (paged && !picked(words) && who !== "me") {
        wrong.replaceChildren(...verdict(T.answerFirst));
        wrong.scrollIntoView({ block: "nearest" });
        open();
        return words.querySelector("input")?.focus();
      }
      // Only Me asks here as it does in the row's menu; no leaves the sheet as it was.
      if (shared && shared.visibility !== "me" && who === "me" && (await askOnlyMe()) === null) return;
      go.disabled = true;
      const items = await save(who);
      go.disabled = false;
      if (!items) return;
      result = { see: who, items };
      dialog.close();
    });
    dialog.addEventListener("close", () => resolve(result));
    openModal(dialog, { light: false });
  });
}
