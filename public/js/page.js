// /page, where a member arranges their public page: the name first, then the page's own card, its headings with what stands
// under each, and what visitors see beside it (a frame of the server's own drawing). Every change is sent at once and what
// is drawn is what the server answered; an order is drawn first and sent once the last move has come to rest.
/** @import {ItemView, PageView} from "./page/parts.js" */
import { action, chip, redraw, row } from "./auth/cards.js";
import { PAGE as T } from "./core/copy-page.js";
import { fileRow, stubRow } from "./core/file-rows.js";
import { ICONS } from "./core/icons.js";
import { styled } from "./core/sheet.js";
import { rowOf } from "./core/toast.js";
import { byId, el, focusTitle, icon, setText } from "./core/ui.js";
import { busy, given, held, hold, listed, opens, page, put, read, setPage, start, under } from "./page/desk.js";
import { opensPart } from "./page/opens.js";
import { button, copy, frame, isDead, menuOf, moreButton, refused, say, tileOf } from "./page/parts.js";
import { dateLabel } from "./shared/date.js";
import { HELD, OFFLINE_LINE, OFFLINE_TITLE, TRY_LATER, UNPREPARED } from "./shared/errors.js";

const [main, title, view, side] = [byId("main"), byId("title"), byId("view"), byId("side")];

/** The page's palette, in the order the server counts `color` in (public.ts `ownerMark`), as the visitors' page has it. */
const MARK = ["docx", "pptx", "xlsx", "image", "video", "link"];
/** The preview is drawn again once the changes rest this long. */
const PREVIEW_MS = 500;

const SHEETS = "/css/page-sheets.css";
/** What a tap opens, fetched once the page stands; a tap before that waits for it. */
const later = () =>
  Promise.all([import("./page/edits.js"), styled("/css/library-menus.css"), styled(SHEETS)]).then(([m]) => m);
/** @param {(edits: Awaited<ReturnType<typeof later>>) => unknown} run */
const open = (run) => later().then(run, () => refused("offline"));

// ---- The preview --------------------------------------------------------------------------------------------------------

/** As page.css has it: where this holds, the preview stands beside the page. */
const beside = matchMedia("(min-width: 1100px) and (min-height: 600px)");
let resting = 0;
function refresh() {
  clearTimeout(resting);
  resting = window.setTimeout(
    () => {
      if (!beside.matches || page.name === null) return;
      // Not a stop for Tab: its links would stand between the last row and the dock.
      side.replaceChildren(frame({ tabindex: "-1" }));
    },
    side.childElementCount ? PREVIEW_MS : 0,
  );
}
beside.addEventListener("change", () => page && refresh());

// ---- An item ------------------------------------------------------------------------------------------------------------

/** The state an item's chip names, and the words after it. @param {ItemView} it @returns {[state: string, line: string]} */
function saidOf(it) {
  if (it.state === "private" && it.visibility !== "me")
    return [it.visibility, page.publishing === "on" ? T.pageOff : T.shut];
  if (it.state === "private" && it.replaced) return ["me", T.replaced];
  if (it.state === "private") return ["me", it.again ? (it.again === "page" ? T.wasPage : T.wasLink) : ""];
  if (it.state === "live") return [it.visibility, T.text[it.textState ?? ""] ?? T.pdf[it.pdfState ?? ""] ?? ""];
  if (isDead(it)) return ["cannot", T.neutral];
  if (it.state === "trying") return ["trying", T.meanwhile[it.meanwhile ?? ""] ?? ""];
  if (it.reason === "unprepared") return ["cannot", UNPREPARED];
  if (it.reason === "uncheckable") return ["cannot", T.uncheckable];
  return [it.state, it.reason === "held" ? HELD : ""];
}

/** @param {ItemView} it */
function lineOf(it) {
  const [state, line] = saidOf(it);
  const [label, tone] = T.state[state] ?? ["", ""];
  const mark = chip(label, tone === "plain" ? "" : tone);
  // Private is the resting state: its chip has no color, wherever it was shown before.
  if (tone === "plain" || it.state === "private") mark.className = "chip plain";
  return el("span", { class: `small owner-line${line ? " is-whole" : ""}` }, [
    mark,
    el("span", {}, [line || (T.kind[it.kind] ?? "")]),
  ]);
}

/** Moved by hand; the menu's Move Up and Move Down are the way for keys and touch. @param {HTMLElement} node @param {ItemView} it */
function dragged(node, it) {
  node.draggable = true;
  node.addEventListener("dragstart", (e) => {
    hold(it.id);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
    node.classList.add("is-moving");
  });
  node.addEventListener("dragend", () => {
    hold(null);
    node.classList.remove("is-moving");
  });
  node.addEventListener("dragover", (e) => {
    if (held && held !== it.id) e.preventDefault();
  });
  node.addEventListener("drop", (e) => {
    e.preventDefault();
    const [id, to] = [held, under(it.id)];
    hold(null);
    if (!id || !to) return;
    const r = node.getBoundingClientRect();
    const at = to.items.filter((i) => i.id !== id).findIndex((i) => i.id === it.id);
    put(id, to.id, at + (e.clientY > r.top + r.height / 2 ? 1 : 0));
  });
}

/** @param {ItemView} it */
function itemRow(it) {
  const toRead = it.textState === "read" && it.state === "live";
  const text = toRead ? action(T.read, "page-text", () => open((m) => m.readText(it))) : null;
  text?.setAttribute("aria-label", `${T.textRead}, ${it.title}`);
  const node = fileRow({
    attrs: { "data-key": it.id },
    picture: [tileOf(it.kind)],
    name: it.title,
    line: lineOf(it),
    tick: false,
    end: [
      ...(text ? [text] : []),
      moreButton(it.title, (b) => open((m) => m.itemMenu(it, b)), { "data-feature": "page-item" }),
    ],
  });
  dragged(node, it);
  return el("li", {}, [node]);
}

// ---- A heading ----------------------------------------------------------------------------------------------------------

/** @param {PageView["sections"][number]} s @param {number} i */
function sectionCard(s, i) {
  const bare = s.id === null;
  if (bare && s.items.length === 0 && listed().length > 0) return null;
  const rows = s.items.map(itemRow);
  if (rows.length === 0) {
    const empty = bare
      ? stubRow({
          tag: "button",
          attrs: { type: "button", "data-feature": "page-first" },
          glyph: icon(ICONS.plus),
          label: T.emptyList,
          line: T.emptyLine,
        })
      : el("p", { class: "small owner-none" }, [T.emptyHeading]);
    if (bare) empty.addEventListener("click", () => open((m) => m.addLink()));
    rows.push(el("li", {}, [empty]));
  }
  const list = el("ul", { class: "items" }, rows);
  if (bare) return el("section", { class: "card", "aria-label": T.noHeading }, [list]);
  const id = `h${i}`;
  return el("section", { class: "card", "aria-labelledby": id }, [
    el("div", { class: "owner-head", "data-id": s.id ?? "" }, [
      el("h2", { id }, [s.title ?? ""]),
      moreButton(s.title ?? "", (b) => open((m) => m.headingMenu(s, b))),
    ]),
    list,
  ]);
}

// ---- The page's own card --------------------------------------------------------------------------------------------------

async function flip() {
  const on = !page.on;
  if (!(await setPage({ on }))) return;
  say(on ? T.on : T.off, on ? "" : page.openByLink ? T.offOpen(page.openByLink) : T.offLine, {
    ...(on ? {} : { action: { label: T.undo, run: () => void setPage({ on: true }) } }),
  });
}

/** What the picture's row says: its name once visitors get it, else where it stands and what shows meanwhile. */
function pictureLine() {
  const it = page.picture;
  if (!it) return T.pictureNone;
  if (it.state === "live") return it.title;
  if (it.replaced) return T.replaced;
  const [label] = T.state[saidOf(it)[0]] ?? [""];
  return `${label}, ${T.pictureNone.charAt(0).toLowerCase()}${T.pictureNone.slice(1)}`;
}

/** The page's address as people type it: it leads to the public one. */
const addressOf = () => `${location.origin}/${page.name}`;

function pageCard() {
  const stopped = page.publishing !== "on";
  const mark = el("span", { class: `mark fm-k fm-k-${MARK[page.color] ?? "docx"}`, "aria-hidden": "true" }, [
    page.initials,
  ]);
  const you = row({
    name: page.title || (page.name ?? ""),
    line: page.about || T.noAbout,
    key: "you",
    end: [action(T.edit, "page-edit", () => open((m) => m.editWords()))],
  });
  you.classList.add("owner-you");
  you.prepend(mark);
  const at = row({
    name: `bloop.here/${page.name}`,
    line: page.newName
      ? T.newName(page.newName)
      : page.renameAt
        ? (T.name.wait?.("", dateLabel(page.renameAt)) ?? "")
        : "",
    key: "name",
    end: [
      page.on && !stopped && action(T.copyLink, "page-copy", () => copy(addressOf())),
      action(T.change, "page-name", () => open((m) => m.rename())),
    ],
  });
  at.classList.add("owner-at");
  const flipped = (/** @type {boolean} */ is) => (is ? T.turnOff : T.turnOn);
  return el("section", { class: "card", "aria-label": T.page }, [
    you,
    at,
    ...(stopped
      ? []
      : [
          row({
            name: page.on ? T.on : T.off,
            line: page.on ? T.onLine : page.openByLink ? T.offOpen(page.openByLink) : T.offLine,
            key: "on",
            end: [action(flipped(page.on), "page-on", flip, page.on ? undefined : "primary")],
          }),
        ]),
    ...(page.kinds.includes("image") || page.picture
      ? [
          row({
            name: T.picture,
            line: pictureLine(),
            end: [
              !!page.picture?.replaced &&
                action(T.showAgain, "page-picture-again", () => open((m) => m.pictureAgain())),
              action(page.picture ? T.remove : T.choose, "page-picture", () => open((m) => m.changePicture())),
            ],
          }),
        ]
      : []),
    row({
      name: T.search,
      line: page.searchable ? T.searchOn : T.searchOff,
      end: [action(flipped(page.searchable), "page-search", () => setPage({ searchable: !page.searchable }))],
    }),
    ...(opens ? opensPart(opens.page) : []),
  ]);
}

// ---- The dock ------------------------------------------------------------------------------------------------------------

function dock() {
  const files = page.kinds.some((k) => k !== "link");
  const more = button(T.add, () => open((m) => m.addMenu(more, files)), "framed fm-ink owner-add", {
    "aria-haspopup": "menu",
    "data-feature": "page-add",
  });
  return el("div", { class: "fm-dock", id: "dock" }, [
    el("div", { class: "fm-bars" }, [
      el("div", { class: "fm-bar glass", role: "toolbar", "aria-label": T.page }, [
        button(T.preview, () => open((m) => m.preview()), "framed owner-peek", { "data-feature": "page-preview" }),
        button(T.addHeading, () => open((m) => m.addHeading()), "framed owner-adds", {
          "data-feature": "page-heading",
        }),
        button(T.addLink, () => open((m) => m.addLink()), `framed owner-adds${files ? "" : " fm-ink"}`, {
          "data-feature": "page-link",
        }),
        ...(files
          ? [
              button(T.addFiles, () => open((m) => m.addFiles()), "framed fm-ink owner-adds", {
                "data-feature": "page-files",
              }),
            ]
          : []),
        more,
      ]),
    ]),
  ]);
}

// ---- Drawing ------------------------------------------------------------------------------------------------------------

/** @param {string} text @param {string} line @param {"info" | "warning" | "error"} tone */
const notice = (text, line, tone) =>
  el("div", { class: "owner-note", role: "status" }, [rowOf({ title: text, body: line, tone })]);

/** What stands over the page: one thing at most, the one that says most. */
function noticeOf() {
  if (page.publishing === "paused") return [notice(T.paused, T.adminLine, "warning")];
  if (page.publishing === "off") return [notice(T.stopped, T.adminLine, "error")];
  // Every new file waits for a look and its row says so: the page says it only while nothing else is out.
  const items = listed();
  if (items.some((i) => i.state === "looking") && !items.some((i) => i.state === "live"))
    return [notice(T.looking, T.lookingLine, "info")];
  return page.room === 0 ? [notice(T.full, T.fullLine, "warning")] : [];
}

/** @param {string} [focus] as desk.js `start` has it */
function draw(focus) {
  if (page.name === null) return void claim();
  const files = page.kinds.some((k) => k !== "link");
  main.className = "column account owner";
  side.hidden = false;
  setText(title, T.page);
  // A heading is no row of cards.js, so its focus is kept here.
  const at = focus ?? document.activeElement?.closest("[data-id]")?.getAttribute("data-id") ?? undefined;
  redraw(
    view,
    [...noticeOf(), pageCard(), ...page.sections.map(sectionCard)].filter((n) => n !== null),
  );
  const bar = document.getElementById("dock");
  // The dock changes only when files open; drawn again it would take the focus from the button just pressed.
  if (bar?.dataset.files !== String(files)) {
    const fresh = dock();
    fresh.dataset.files = String(files);
    if (bar) bar.replaceWith(fresh);
    else document.body.append(fresh);
  }
  if (at !== undefined) (menuOf(at) ?? title).focus();
}

async function claim() {
  if (main.classList.contains("owner-claim")) return;
  main.className = "column auth owner-claim";
  side.hidden = true;
  setText(title, T.claimTitle);
  view.replaceChildren();
  const parts = await Promise.all([import("./page/name.js"), styled(SHEETS)]).catch(() => null);
  if (!parts) return dead("offline");
  const { form, input } = parts[0].nameForm({
    page,
    go: T.claim,
    done: (now) => given(now, ""),
  });
  view.replaceChildren(
    el("p", { class: "body" }, [T.claimLine]),
    el("p", { class: "owner-address", "aria-hidden": "true" }, ["bloop.here/"]),
    form,
  );
  input.focus();
}

/** The page could not be read: the message part and its one way on. @param {string} error */
async function dead(error) {
  /** @type {[title: string, line: string, face: import("./types.js").Face]} */
  const [name, line, face] =
    error === "offline"
      ? [OFFLINE_TITLE, OFFLINE_LINE, ["wifi-off", "warning"]]
      : error === "not_found"
        ? [T.away, T.awayLine, ["file-x", "plain"]]
        : [T.loadFail, TRY_LATER, ["cloud-off", "warning"]];
  const part = await Promise.all([import("./core/message.js"), styled("/css/message.css")]).catch(() => null);
  const way =
    error === "not_found"
      ? el("a", { class: "btn primary", href: "/library" }, [T.toLibrary])
      : el("a", { class: "btn primary", href: location.pathname }, [T.tryAgain]);
  main.className = "column";
  const words = el("div", { class: "msg-face" }, [
    el("h1", { class: "title", tabindex: "-1" }, [name]),
    el("p", { class: "body" }, [line]),
  ]);
  main.replaceChildren(words, el("div", { class: "actions" }, [way]));
  part?.[0].message(main, face);
}

const res = await start({ draw, refresh });
if (res.ok) {
  if (page.name !== null) focusTitle(title);
  (globalThis.requestIdleCallback ?? setTimeout)(() => void later().catch(() => {}));
} else if (res.status !== 401) await dead(res.error);

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && page?.name && !busy()) void read();
});
