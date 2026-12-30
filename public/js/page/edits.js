// What a tap on /page opens: the menus of an item and of a heading, the questions they ask, the sheets that add something, and
// the preview of a phone. Loaded once the page stands (page.js `open`).
/** @import {ItemView, PageView} from "./parts.js" */
/** @import {Thing} from "./show.js" */
import { ask, messageCard, textField } from "../core/ask.js";
import { PAGE as T } from "../core/copy-page.js";
import { openModal } from "../core/modal.js";
import { styled } from "../core/sheet.js";
import { el } from "../core/ui.js";
import { TRY_LATER } from "../shared/errors.js";
import { given, listed, next, opens, page, patch, put, read, ref, setPage, shift, under, write } from "./desk.js";
import { askName } from "./name.js";
import { opensPart } from "./opens.js";
import { call, change, copy, frame, isDead, menuOf, PAGED, say } from "./parts.js";
import { I, labeled, menu } from "./sheet-parts.js";
import { askHarm, askOnlyMe, newLink, showSheet } from "./show.js";

const TITLE_MAX = 120;
const ABOUT_MAX = 300;
const ITEM_ABOUT_MAX = 500;

// ---- An item ------------------------------------------------------------------------------------------------------------

/** @param {ItemView} it @param {"me" | "link" | "page"} to */
async function seen(it, to) {
  if (to === it.visibility) return;
  // Only this change cannot be taken back: the address is dead for good.
  if (to === "me" && (await askOnlyMe()) === null) return;
  // A file is asked about each time it becomes public, as the sheet asks.
  const asks = it.visibility === "me" && it.kind !== "link";
  if (asks && !(await askHarm())) return;
  await patch(it, { visibility: to, ...(asks ? { violence: false } : {}) });
}

/** A PDF holds more than the pictures do: turning it on says so, turning it off is one tap. @param {ItemView} it */
async function flipPdf(it) {
  if (!it.pdf && (await ask({ title: T.pdfOnAsk, line: T.pdfOnLine, action: T.turnOn })) === null) return;
  await patch(it, { pdf: !it.pdf });
}

/** @param {ItemView} it */
export async function readText(it) {
  const at = `/api/page/items/${ref(it.id)}/text`;
  const { textSheet } = await import("./text.js");
  const first = it.textState === "read";
  await textSheet({
    title: it.title,
    kind: it.kind,
    line: first ? T.textLine : it.textState === "waiting" ? (T.text.waiting ?? "") : T.textOnLine,
    read: () => call("GET", at),
    ...(first
      ? {
          agree: (/** @type {string} */ hash) =>
            void next(() => call("PUT", at, { hash })).then(async (res) => {
              if (res.ok) say(T.textWaits, T.lookingLine);
              else if (res.error === "wrong_state") say(T.textNew, T.textNewLine, { tone: "warning" });
              else say(T.notSaved, TRY_LATER, { tone: "error" });
              await read();
            }),
        }
      : {}),
  });
}

/** @param {ItemView} it */
async function describe(it) {
  const field = el("textarea", { class: "field area", rows: "4", maxlength: String(ITEM_ABOUT_MAX) });
  field.value = it.about ?? "";
  const fields = [labeled(T.describeAsk, field)];
  const yes = await ask({ title: T.describe, line: T.describeLine, action: T.save, fields });
  if (yes !== null) await patch(it, { about: field.value.trim() || null });
}

/** @param {string} title @param {string} label @param {string} [value] */
const askText = (title, label, value = "") =>
  ask({ title, action: value ? T.save : title, field: { label, value, max: TITLE_MAX } });

/** @param {ItemView} it */
async function takeOff(it) {
  const yes = await ask({ title: T.takeOffAsk, line: T.takeOffLine, action: T.takeOff, rose: true });
  if (yes === null) return;
  const items = under(it.id)?.items ?? [];
  const at = items.findIndex((i) => i.id === it.id);
  const beside = items[at + 1] ?? items[at - 1];
  await write(() => change("DELETE", `/api/page/items/${ref(it.id)}`), beside?.id ?? "");
}

/** @param {string} title @param {(number | null)[]} days */
const opensSheet = (title, days) =>
  openModal(
    el("dialog", { class: "fm-dialog glass", "aria-labelledby": "ask-title" }, [
      messageCard({ title }),
      el("div", { class: "owner-opens" }, opensPart(days)),
      el("form", { class: "fm-btns", method: "dialog" }, [el("button", { class: "framed fm-ink" }, [T.done])]),
    ]),
  );

/** @param {ItemView} it @param {HTMLElement} opener */
export function itemMenu(it, opener) {
  const home = under(it.id);
  if (!home) return;
  const at = home.items.findIndex((i) => i.id === it.id);
  const dead = isDead(it);
  const paged = PAGED.has(it.kind) && !dead;
  const others = page.sections.filter((s) => s !== home);
  const move = () =>
    menu(
      /** @type {HTMLElement} */ (menuOf(it.id) ?? opener),
      T.moveTo,
      others.map((s) => ({
        label: s.title ?? T.noHeading,
        icon: I["arrow-right"],
        run: () => put(it.id, s.id, s.items.length),
      })),
    );
  /** @type {(import("../core/menu.js").MenuItem | "-")[]} */
  const items = [
    ...(it.again ? [{ label: T.showAgain, icon: I["rotate-ccw"], run: () => void seen(it, it.again ?? "me") }] : []),
    "-",
    ...(dead
      ? []
      : /** @type {const} */ (["page", "link", "me"]).map((v) => ({
          label: T.see[v][0],
          checked: v === it.visibility,
          icon: I.check,
          run: () => void seen(it, v),
        }))),
    "-",
    ...(it.address && !dead
      ? [
          { label: T.copyLink, icon: I.copy, run: () => void copy(it.address ?? "") },
          { label: T.newLink, icon: I.link, run: () => void newLink(it).then(read) },
        ]
      : []),
    ...(paged
      ? [{ label: T.pdfOn, checked: it.pdf === true, toggle: true, icon: I.check, run: () => void flipPdf(it) }]
      : []),
    ...(paged && !it.pdf && it.textState !== "refused"
      ? [
          {
            label: T.textOn,
            checked: it.text === true,
            toggle: true,
            icon: I.check,
            run: () => void patch(it, { pdf: false, text: !it.text }),
          },
        ]
      : []),
    ...(["read", "on", "waiting"].includes(it.textState ?? "")
      ? [{ label: T.textRead, icon: I["file-text"], run: () => void readText(it) }]
      : []),
    ...((it.kind === "image" && !dead) || (paged && !it.pdf)
      ? [{ label: T.describe, icon: I.pencil, run: () => void describe(it) }]
      : []),
    ...(it.state === "live" && opens
      ? [
          {
            label: T.itemOpens,
            icon: I.eye,
            run: () =>
              opensSheet(
                it.title,
                opens?.items.find((o) => o.id === it.id)?.opens ?? opens?.days.map(() => null) ?? [],
              ),
          },
        ]
      : []),
    "-",
    {
      label: T.rename,
      icon: I.pencil,
      run: async () => {
        const to = await askText(T.rename, T.nameLabel, it.title);
        if (to) await patch(it, { title: to });
      },
    },
    ...(at > 0 ? [{ label: T.up, icon: I.up, run: () => put(it.id, home.id, at - 1) }] : []),
    ...(at < home.items.length - 1 ? [{ label: T.down, icon: I.down, run: () => put(it.id, home.id, at + 1) }] : []),
    ...(others.length ? [{ label: `${T.moveTo}…`, icon: I["folder-input"], run: move }] : []),
    "-",
    { label: T.takeOff, icon: I["trash-2"], danger: true, run: () => void takeOff(it) },
  ];
  menu(opener, it.title, items);
}

// ---- A heading ----------------------------------------------------------------------------------------------------------

/** @param {PageView["sections"][number]} s @param {HTMLElement} opener */
export function headingMenu(s, opener) {
  const id = s.id ?? "";
  const path = `/api/page/sections/${ref(id)}`;
  const at = page.sections.findIndex((x) => x.id === id);
  const remove = async () => {
    const before = page.sections;
    const beside = before[at + 1] ?? before[at - 1];
    if (!(await write(() => change("DELETE", path), beside?.id ?? ""))) return;
    // A heading that comes back is a new one: it takes the place and the items of the one that went.
    const undo = () =>
      write(async () => {
        const made = await change("POST", "/api/page/sections", { title: s.title ?? "" });
        const fresh = made?.sections.at(-1)?.id;
        if (!fresh) return null;
        const sections = before.map((x) => ({ id: x.id === id ? fresh : x.id, items: x.items.map((i) => i.id) }));
        return change("PUT", "/api/page/order", { sections });
      });
    say(T.headingGone, T.headingLine, { action: { label: T.undo, run: () => void undo() } });
  };
  menu(opener, s.title ?? "", [
    {
      label: T.rename,
      icon: I.pencil,
      run: async () => {
        const to = await askText(T.rename, T.heading, s.title ?? "");
        if (to) await write(() => change("PATCH", path, { title: to }), id);
      },
    },
    // The items under no heading always come first.
    ...(at > 1 ? [{ label: T.up, icon: I.up, run: () => shift(s, -1) }] : []),
    ...(at < page.sections.length - 1 ? [{ label: T.down, icon: I.down, run: () => shift(s, 1) }] : []),
    "-",
    { label: T.removeHeading, icon: I["trash-2"], danger: true, run: () => void remove() },
  ]);
}

// ---- The page's own card --------------------------------------------------------------------------------------------------

export async function editWords() {
  const name = textField({ label: T.shownName, value: page.title, max: TITLE_MAX });
  const about = el("textarea", { class: "field area", maxlength: String(ABOUT_MAX), rows: "4" });
  about.value = page.about;
  const fields = [labeled(T.shownName, name), labeled(T.about, about)];
  if ((await ask({ title: T.page, action: T.save, fields })) === null) return;
  await setPage({ title: name.value.trim(), about: about.value.trim() });
}

export async function changePicture() {
  let file = null;
  if (!page.picture) {
    const { pickFiles } = await import("./pick.js");
    const [one] = (await pickFiles({ title: T.picture, kinds: ["image"], shown: new Set(), one: true })) ?? [];
    if (!one || !(await askHarm())) return;
    file = one.source;
  }
  await write(() => change("PUT", "/api/page/picture", file ? { file, violence: false } : { file }));
}

/** The library has another file in its place, which its owner has not answered for. */
export async function pictureAgain() {
  const file = page.picture?.source;
  if (file && (await askHarm())) await write(() => change("PUT", "/api/page/picture", { file, violence: false }));
}

export async function rename() {
  const now = await askName(page, { title: T.changeName, line: T.changeLine, go: T.change });
  if (!now) return;
  given(now);
  if (now.newName) say(T.looking, T.newNameLine);
}

export const preview = () =>
  openModal(
    el("dialog", { class: "sheet owner-preview", "aria-label": T.preview }, [
      el("div", { class: "sheet-card glass" }, [frame()]),
      el("div", { class: "sheet-foot glass" }, [
        el("button", { class: "btn primary", type: "button", "data-close": "" }, [T.done]),
      ]),
    ]),
  );

// ---- Adding -------------------------------------------------------------------------------------------------------------

/** @param {Thing[]} things */
async function add(things) {
  const done = await showSheet({ page, things });
  await read();
  if (done?.items[0]) menuOf(done.items[0].id)?.focus();
}

export async function addLink() {
  if (page.room === 0) return void say(T.full, T.fullLine, { tone: "warning" });
  const [{ askLink }, { cleanLink }] = await Promise.all([
    import("../library/ask-link.js"),
    import("../shared/links.js"),
    styled("/css/library-writes.css"),
  ]);
  const url = cleanLink((await askLink()) ?? "");
  if (url) await add([{ source: "", kind: "link", title: new URL(url).hostname, url }]);
}

export async function addFiles() {
  if (page.room === 0) return void say(T.full, T.fullLine, { tone: "warning" });
  const { pickFiles } = await import("./pick.js");
  const kinds = page.kinds.filter((k) => k !== "link");
  const shown = new Set(listed().map((i) => i.source));
  const things = await pickFiles({ title: T.addFiles, kinds, shown });
  if (!things?.length) return;
  if (things.length > page.room) return void say(T.full, T.fullLine, { tone: "warning" });
  await add(things);
}

export async function addHeading() {
  const name = await askText(T.addHeading, T.heading);
  if (!name) return;
  const was = new Set(page.sections.map((s) => s.id));
  await write(() => change("POST", "/api/page/sections", { title: name }));
  menuOf(page.sections.find((s) => !was.has(s.id))?.id ?? "")?.focus();
}

/** The dock's one button on a phone. @param {HTMLElement} opener @param {boolean} files */
export const addMenu = (opener, files) =>
  menu(opener, T.add, [
    { label: T.addLink, icon: I.link, run: () => void addLink() },
    ...(files ? [{ label: T.addFiles, icon: I["file-text"], run: () => void addFiles() }] : []),
    { label: T.addHeading, icon: I.plus, run: () => void addHeading() },
  ]);
