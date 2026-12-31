// The Public tab: what waits for a look before visitors get it, what a check or a report stopped, and what was taken down. A
// look is the page as the server draws it, or a file's pictures one by one; both are logged there. Every decision asks why,
// carries the `rev` it was made on, and leads back to the lists as they are then.
/** @import {Decision} from "../core/copy-public.js" */
import { action, card, chip, more, note, redraw } from "../auth/cards.js";
import { ago } from "../core/ago.js";
import { textField } from "../core/ask.js";
import { PAGE } from "../core/copy-page.js";
import { PUBLIC as T } from "../core/copy-public.js";
import { COPY as REPORT } from "../core/copy-report.js";
import { fileRow } from "../core/file-rows.js";
import { styled } from "../core/sheet.js";
import { rowOf, toast } from "../core/toast.js";
import { byId, el, icon, setText } from "../core/ui.js";
import { button, tileOf } from "../page/parts.js";
import { I, menu } from "../page/sheet-parts.js";
import { textSheet } from "../page/text.js";
import { dateLabel } from "../shared/date.js";
import { nameOf, PAGE_NAME_MAX } from "../shared/page-name.js";
import { HOUR_MS } from "../shared/units.js";
import { change, fault, read, rowLine } from "./kit.js";

/** @typedef {import("zod").infer<typeof import("../../../src/shared/contract/public.ts").publicQueue>} Queue */
/** @typedef {import("zod").infer<typeof import("../../../src/shared/contract/public.ts").takenList>} Taken */
/** @typedef {import("zod").infer<typeof import("../../../src/shared/contract/public.ts").foundPage>} Found */
/** @typedef {Queue["waiting"][number]["items"][number]} Item */
/** @typedef {keyof typeof T.decisions} What */
/**
 * What a decision is about.
 * @typedef {{of: "items" | "pages", id: string, name: string, page?: string, rev: number, report?: string}} Target
 *   `name`: the item's title or the page's name; `page`: the name of the page an item is on; `report`: the one it answers
 */

const PATH = "/api/admin/public";
const SHEETS = ["files", "library-tokens", "library-menus", "page", "page-sheets"].map((name) => `/css/${name}.css`);

/** @type {HTMLElement} */
let host;
/** @type {Queue} */
let queue;
/** @type {Taken} */
let taken;

// ---- Decisions ----------------------------------------------------------------------------------------------------------

/** What each of these leaves out. @type {Record<string, "words" | "pdf" | "both">} */
const LEAVE = { refuse_words: "words", refuse_pdf: "pdf", refuse_both: "both" };

/**
 * Asks why, sends it, and says how it went. `again` draws what stands then.
 * @param {What} what @param {Target} t @param {() => Promise<unknown>} again @param {{line?: string | undefined, value?: string | undefined}} [o] `value`: a reason to start from
 */
async function decide(what, t, again, { line, value } = {}) {
  /** @type {Decision} */
  const d = T.decisions[what];
  // Leaving a page up and putting one back are both "publishing is on"; for an item each has its own word.
  const leave = LEAVE[what];
  const on = t.of === "pages" && (what === "keep" || what === "put_back");
  const sent = on ? "on" : what === "keep" ? "approve" : leave ? "refuse_words" : what;
  const res = await change({
    title: d.ask(t.name),
    line: line ?? d.line ?? (d.told ? T.told : T.why),
    action: d.label,
    rose: d.told === true || what === "child_abuse",
    path: `${PATH}/${t.of}/${encodeURIComponent(t.id)}`,
    body: () => ({ action: sent, rev: t.rev, ...(leave && { leave }), ...(t.report && { report: t.report }) }),
    value,
    fails: { wrong_state: [T.changed, T.changedLine], forbidden: [T.isAdmin, T.isAdminLine] },
    ends: ["wrong_state", "not_found"],
  });
  if (res === false) return;
  if (res !== null) {
    const down = d.told === true || what === "child_abuse";
    const { copying } = res;
    /** @param {string} text */
    const withCopy = (text) => (copying ? `${text}. ${T.copying}` : text);
    if (res.projected)
      toast({ title: d.done, body: withCopy(d.after ?? t.name), named: !d.after && !copying, tone: "success" });
    else if (down) toast({ title: T.notHidden, body: withCopy(T.notHiddenLine), tone: "error", ms: 0 });
    else toast({ title: T.notShown, body: T.notShownLine, tone: "warning" });
  }
  await again();
}

/** A typo in a page's name put right: the old name forwards for a year. It answers no report. @param {Target} t @param {() => Promise<unknown>} again */
async function setName(t, again) {
  const name = textField({ label: T.nameLabel, value: t.name, max: PAGE_NAME_MAX });
  const d = T.decisions.set_name;
  const res = await change({
    title: d.ask(t.name),
    line: d.line,
    action: d.label,
    mark: I.pencil,
    path: `${PATH}/pages/${encodeURIComponent(t.id)}`,
    fields: [name],
    body: () => ({ action: "set_name", rev: t.rev, name: nameOf(name.value) }),
    fails: { bad_request: [T.badName, T.badNameLine], wrong_state: [T.nameKept, T.nameKeptLine] },
    ends: ["wrong_state", "not_found"],
  });
  if (res === false) return;
  if (res !== null)
    toast(
      res.projected
        ? { title: d.done, body: nameOf(name.value), tone: "success" }
        : { title: T.notShown, body: T.notShownLine, tone: "warning" },
    );
  await again();
}

/** @type {Partial<Record<What, string>>} */
const ICON_OF = {
  approve: "check",
  keep: "check",
  put_back: "undo-2",
  check_again: "rotate-ccw",
  on: "globe",
  pause: "clock",
  child_abuse: "triangle-alert",
};
/**
 * A decision in a row's menu.
 * @param {What} what @param {Target} t @param {() => Promise<unknown>} again @param {string} [value] @returns {import("../auth/cards.js").Act}
 */
const choice = (what, t, again, value) => ({
  label: T.decisions[what].label,
  feature: `admin-public-${what}`,
  icon: ICON_OF[what] ?? "circle-x",
  danger: T.decisions[what].told === true || what === "child_abuse",
  run: () => decide(what, t, again, { value }),
});
/** The one a row waits for, as its button, which says what it acts on. @param {What} what @param {Target} t @param {() => Promise<unknown>} again */
function deciding(what, t, again) {
  const { label, feature, run } = choice(what, t, again);
  const b = action(label, feature, run);
  b.setAttribute("aria-label", [`${label} ${t.name}`, t.page].filter(Boolean).join(", "));
  return b;
}

// ---- The lists ----------------------------------------------------------------------------------------------------------

/** @param {string} key @param {string} name @param {(Node | null | false)[]} lines @param {(Node | null | false)[]} end */
const entry = (key, name, lines, end) =>
  el("div", { class: "row owner-at", "data-key": key }, [
    el("div", { class: "row-text" }, [
      el("span", { class: "row-name" }, [name]),
      .../** @type {Node[]} */ (lines.filter(Boolean)),
    ]),
    .../** @type {Node[]} */ (end.filter(Boolean)),
  ]);
/** What an admin must read whole. @param {string} text */
const said = (text) => el("span", { class: "owner-words" }, [text]);
/** An item's state, and what it is: a link's address is text here, never something to press. @param {Item} it */
const whatOf = (it) =>
  rowLine(
    [
      it.state === "hidden" && chip(T.hidden, "rose"),
      it.unanswered && chip(T.unanswered),
      extra(T.words, it.words),
      extra(T.pdf, it.pdf),
    ],
    // A file called what it is, "Slides", says it by its name.
    it.url ?? (PAGE.kind[it.kind] === it.title ? "" : (PAGE.kind[it.kind] ?? "")),
  );
/** @param {Record<string, string>} names @param {string | null} state */
const extra = (names, state) => !!state && !!names[state] && chip(names[state], state === "refused" ? "rose" : "");

const waits = (/** @type {Item} */ it) => it.state === "looking" || it.words === "waiting" || it.pdf === "waiting";
/** Its pictures open one by one: hidden or stopped, it stands on no page to look at. @param {Item} it */
const opensAlone = (it) => it.state === "hidden" && it.pages !== null;
/** @param {string} what @param {() => Promise<unknown>} run */
function lookButton(what, run) {
  const b = action(T.look, "admin-public-look", run);
  b.setAttribute("aria-label", T.lookAt(what));
  return b;
}
/** @param {{page: string, name: string | null, rev: number}} w @param {Item} it @param {string} [report] @returns {Target} */
const itemOf = (w, it, report) => ({
  of: "items",
  id: it.id,
  name: it.title,
  rev: w.rev,
  ...(w.name ? { page: w.name } : {}),
  ...(report ? { report } : {}),
});
/** @param {{page: string, name: string | null, rev: number}} w @param {string} [report] @returns {Target} */
const pageOf = (w, report) => ({
  of: "pages",
  id: w.page,
  name: w.name ?? T.nameless,
  rev: w.rev,
  ...(report ? { report } : {}),
});

/** @param {Queue["waiting"][number]} w */
function waitingRow(w) {
  const late = w.items.filter((it) => it.unanswered).length;
  const some = (/** @type {"words" | "pdf"} */ key) => w.items.some((it) => it[key] === "waiting");
  const waiting = w.items.filter(waits).length;
  const count = [waiting > 0 && T.items(waiting), ago(Date.now(), w.since)].filter(Boolean).join(" · ");
  const chips = [
    late > 0 && chip(T.unansweredAll(late)),
    some("words") && extra(T.words, "waiting"),
    some("pdf") && extra(T.pdf, "waiting"),
  ];
  const name = w.name ?? T.nameless;
  return entry(w.page, name, [rowLine(chips, count)], [lookButton(name, () => lookAgain(w.page))]);
}

/** @param {Queue["paused"][number]} w */
const pausedRow = (w) =>
  entry(
    w.page,
    w.name ?? T.nameless,
    [rowLine([], T.pausedAt(ago(Date.now(), w.since)))],
    [deciding("on", pageOf(w), lists), more(T.others, w.name ?? T.nameless, [choice("off", pageOf(w), lists)])],
  );

/**
 * A weak match is looked at, then put back or hidden; a file enabled again is looked at, then approved or hidden; a listed
 * address is asked about once more.
 * @param {Queue["stopped"][number]} w
 */
function stoppedRow(w) {
  const name = T.on(w.item.title, w.name ?? T.nameless);
  const target = itemOf(w, w.item);
  const hide = more(T.others, name, [choice("hide", target, lists)]);
  if (w.by === "waits" || w.by === "slow") {
    const line = T.kept[w.by](ago(Date.now(), w.since));
    return entry(w.item.id, name, [whatOf(w.item), said(line)], [hide]);
  }
  return entry(
    w.item.id,
    name,
    [whatOf(w.item), said(T.stoppedAt(T.by[w.by], ago(Date.now(), w.since)))],
    [
      w.by === "link"
        ? deciding("check_again", target, lists)
        : w.item.pages === null
          ? w.by === "enabled" && deciding("approve", target, lists)
          : lookButton(name, async () =>
              pictures(
                w.by === "match"
                  ? { of: w, item: w.item, line: T.matched, title: T.wasStopped, what: "hide" }
                  : { of: w, item: w.item, line: T.enabledLine, title: T.wasStopped, what: "approve" },
              ),
            ),
      hide,
    ],
  );
}

/** @param {Queue["reports"][number]} r */
function reportRow(r) {
  const category = REPORT.categories.find(([key]) => key === r.category)?.[1] ?? r.category;
  const child = r.category === "child_safety";
  const { item } = r;
  const hours = Math.round((r.dueAt - Date.now()) / HOUR_MS);
  const target = item ? itemOf(r, item, r.report) : pageOf(r, r.report);
  const named = item ? [item.title, r.name].filter(Boolean).join(", ") : target.name;
  const start = T.hideReasons[r.category];
  const about = [item?.title ?? T.wholePage, r.earlier > 0 && T.earlier(r.earlier)].filter(Boolean).join(" · ");
  // Hidden by the report itself: Hide confirms it and Put Back undoes it, "Leave It Up" would say what is not so.
  const rest = (/** @type {import("../auth/cards.js").Act[]} */ ...acts) => more(T.others, named, acts);
  // Neither answer to a child abuse report stands before the other: both wait on the row, one look and one width.
  const acts = child
    ? [
        el("div", { class: "owner-either" }, [
          deciding("put_back", target, lists),
          deciding("child_abuse", target, lists),
        ]),
      ]
    : item?.state === "hidden"
      ? [
          opensAlone(item) &&
            lookButton(named, async () =>
              pictures({ of: r, item, line: T.isHidden, title: T.isTaken, report: r.report }),
            ),
          rest(choice("put_back", target, lists), choice("hide", target, lists, start)),
        ]
      : [
          !item?.unanswered && lookButton(named, () => lookAgain(r.page, r.report)),
          rest(
            choice("keep", target, lists),
            // Of a whole page only a pause takes everything down.
            item ? choice("hide", target, lists, start) : choice("pause", target, lists),
          ),
        ];
  return entry(
    r.report,
    `${category}, ${r.name ? `on ${r.name}` : T.byLink}`,
    [
      rowLine([chip(T.due(hours), hours < 1 ? "rose" : "")], about),
      item && whatOf(item),
      said(r.detail),
      child && said(T.child),
    ],
    acts,
  );
}

/** Where an appeal is answered. @param {Taken["taken"][number]} w */
function takenRow(w) {
  const { item } = w;
  const page = w.name ?? T.nameless;
  const name = item ? T.on(item.title, page) : page;
  /** @returns {(Node | null | false)[]} */
  const back = () => {
    if (w.closed) return [];
    if (!item) return [more(T.others, name, [choice("on", pageOf(w), lists)])];
    if (w.what === "words")
      return [more(T.others, name, [...extrasOf(item), "-", choice("approve", itemOf(w, item), lists)])];
    return [
      opensAlone(item) &&
        lookButton(name, async () => pictures({ of: w, item, line: T.isHidden, title: T.isTaken, taken: true })),
      more(T.others, name, [choice("put_back", itemOf(w, item), lists)]),
    ];
  };
  return entry(
    item?.id ?? w.page,
    name,
    [
      item ? whatOf(item) : rowLine([chip(T.pageOff, "rose")], T.wholePage),
      said(`${dateLabel(w.at)}: ${w.reason ?? T.byCheck}`),
      w.closed && said(T.closed),
    ],
    back(),
  );
}

/** The next part joins the list, and the focus goes to the first row that is new. */
async function nextPart() {
  const res = await read(`${PATH}/taken?after=${encodeURIComponent(taken.next ?? "")}`);
  if (!res.ok) return fault(host, res, lists, T.short);
  const at = taken.taken.length;
  taken = { taken: [...taken.taken, ...res.value.taken], next: res.value.next };
  drawLists();
  const first = taken.taken[at];
  focusRow(first?.item?.id ?? first?.page ?? "");
}

/** @param {string} key */
function focusRow(key) {
  const row = [...host.querySelectorAll("[data-key]")].find((r) => r.getAttribute("data-key") === key);
  /** @type {HTMLElement} */ (row?.querySelector("input, button, a") ?? byId("title")).focus();
}

/** What was looked for last: it stands in the field again after the look. */
let sought = "";
function findCard() {
  const input = el("input", {
    class: "field",
    autocomplete: "off",
    autocapitalize: "none",
    spellcheck: "false",
    maxlength: "300",
    placeholder: T.findLabel,
    "aria-label": T.findLabel,
  });
  input.value = sought;
  const go = el("button", { class: "btn secondary", type: "submit", "data-feature": "admin-public-find" }, [T.findGo]);
  const form = el("form", { class: "field-row", "data-key": "find" }, [input, go]);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (go.disabled || input.value.trim() === "") return input.focus();
    go.disabled = true;
    await find(input.value.trim());
    go.disabled = false;
  });
  return card("w-find", T.find, [form]);
}

/** The look at the page of an address, whatever the lists have. @param {string} address @param {boolean} [decided] as in `lookAgain` */
async function find(address, decided = false) {
  sought = address;
  const res = await read(`${PATH}/find?address=${encodeURIComponent(address)}`);
  const none = !res.ok && ["not_found", "bad_request"].includes(res.error);
  if (!res.ok && !none) {
    leave();
    return fault(host, res, lists, T.short);
  }
  if (none && !decided) return void toast({ title: T.foundNone, body: T.foundNoneLine, tone: "warning" });
  if (!(await load())) return;
  if (!res.ok) {
    leave();
    return drawLists();
  }
  /** @type {Found} */
  const page = res.value;
  const waiting = queue.waiting.find((w) => w.page === page.page);
  // One that waits is looked at as from its list, unless the address is of one item of several.
  if (waiting && waiting.items.length === page.items.length) look(waiting, waiting.items);
  else look(page, page.items, undefined, page.publishing);
}

function drawLists() {
  // What has a time to be answered by stands first.
  const due = [
    findCard(),
    card("w-reports", T.reports, queue.reports.length ? queue.reports.map(reportRow) : [note(T.reportsNone)]),
  ];
  const rest = [
    card("w-list", T.waiting, queue.waiting.length ? queue.waiting.map(waitingRow) : [note(T.waitingNone)]),
    ...(queue.paused.length ? [card("w-paused", T.paused, [note(T.pausedLine), ...queue.paused.map(pausedRow)])] : []),
    ...(queue.stopped.length ? [card("w-stopped", T.stopped, queue.stopped.map(stoppedRow))] : []),
    ...(taken.taken.length
      ? [
          card("w-taken", T.taken, [
            ...taken.taken.map(takenRow),
            ...(taken.next ? [action(T.more, "admin-public-more", nextPart)] : []),
          ]),
        ]
      : []),
  ];
  redraw(host, [...due, ...rest]);
}

/** Reads both lists; false once a failure stands in their place. */
async function load() {
  // One after the other: where the proof is due, it is asked for once.
  const now = await read(PATH);
  const gone = now.ok ? await read(`${PATH}/taken`) : now;
  if (now.ok && gone.ok) {
    queue = now.value;
    taken = gone.value;
    return true;
  }
  const bad = /** @type {{ok: false, error: string}} */ (gone);
  leave();
  if (bad.error === "not_found") redraw(host, [card("w-off", T.off, [note(T.offLine)])]);
  else await fault(host, bad, lists, T.short);
  return false;
}

/** The lists as they are now. */
async function lists() {
  if (!(await load())) return;
  leave();
  drawLists();
}

// ---- A look -------------------------------------------------------------------------------------------------------------

/** The header's way back while a look stands in the tab's place, and the title it took. @type {{way: HTMLElement, title: string} | null} */
let out = null;
/** The look has the page to itself: its name is the title, the header's button leads back to the row it came from. @param {string} name @param {string} from */
function enter(name, from) {
  leave();
  const back = button(T.back, () => {
    leave();
    drawLists();
    focusRow(from);
  });
  back.prepend(icon(I["arrow-left"], true));
  const way = /** @type {HTMLElement} */ (document.querySelector(".bar > .framed"));
  way.hidden = true;
  way.after(back);
  out = { way: back, title: byId("title").textContent ?? "" };
  document.body.classList.add("is-looking");
  setText(byId("title"), name);
}
function leave() {
  if (!out) return;
  out.way.remove();
  /** @type {HTMLElement} */ (document.querySelector(".bar > .framed")).hidden = false;
  document.body.classList.remove("is-looking");
  setText(byId("title"), out.title);
  out = null;
}

/** The PDF and the words of an item, to be read beside the look. @param {Item} it @returns {import("../auth/cards.js").Act[]} */
function extrasOf(it) {
  const at = `${PATH}/items/${encodeURIComponent(it.id)}`;
  const text = () => textSheet({ title: it.title, kind: it.kind, line: T.textLine, read: () => read(`${at}/words`) });
  // In a tab of its own, so the look stays as it is.
  const pdf = async () => el("a", { href: `${at}/pdf`, target: "_blank", rel: "noopener" }).click();
  return [
    ...(it.pdf ? [{ label: T.openPdf, feature: "admin-public-pdf", icon: "file", run: pdf }] : []),
    ...(it.words ? [{ label: T.text, feature: "admin-public-text", icon: "file-text", run: text }] : []),
  ];
}

/** @param {string} title @param {string} body @param {"info" | "warning"} tone */
const notice = (title, body, tone) =>
  el("div", { class: "owner-note", role: "status" }, [rowOf({ title, body, tone })]);

/** Every picture of an item, whole, in a list that scrolls. The first begins the look: where it does not open, there is none. @param {Item} it */
function picturesOf(it) {
  const unit = it.kind === "deck" ? "Slide" : "Page";
  const box = el(
    "div",
    { class: "owner-pictures", role: "region", tabindex: "0", "aria-label": T.picturesOf(it.title) },
    Array.from({ length: it.pages ?? 0 }, (_, i) =>
      el("img", {
        src: `${PATH}/items/${encodeURIComponent(it.id)}/p/${i + 1}`,
        alt: `${unit} ${i + 1}`,
        loading: i === 0 ? "eager" : "lazy",
      }),
    ),
  );
  box.firstElementChild?.addEventListener("error", () => box.replaceWith(notice(T.nothing, T.nothingLine, "info")));
  return box;
}

/** From a report its pictures have no color until the admin asks for it. @param {HTMLElement} box */
function colorButton(box) {
  box.classList.add("is-gray");
  const b = button(T.inColor, () => setText(b, box.classList.toggle("is-gray") ? T.inColor : T.inGray));
  return b;
}

/** @param {string} title @param {Node[]} rows */
const itemsCard = (title, rows) => card("w-items", title, [el("ul", { class: "items" }, rows)]);
/** An item in a look: what opens what waits stands on the row, the rest is in its menu. @param {Item} it @param {(Node | null | false)[]} end */
const itemRow = (it, end) =>
  el("li", {}, [
    fileRow({
      attrs: { "data-key": it.id, title: it.title },
      picture: [tileOf(it.kind)],
      name: it.title,
      line: whatOf(it),
      tick: false,
      end: /** @type {Node[]} */ (end.filter(Boolean)),
    }),
  ]);
/** A look's own answer, the one filled button. @param {What} what @param {Target} t @param {string} [asked] a line in the usual one's place */
const answer = (what, t, asked) =>
  action(T.decisions[what].label, `admin-public-${what}`, () => decide(what, t, lists, { line: asked }), "primary");

/**
 * One item by itself, by its pictures: what a check or a report hid, or an admin took down.
 * @param {{of: {page: string, name: string | null, rev: number}, item: Item, line: string, title: string, report?: string,
 *   taken?: boolean, what?: "put_back" | "approve" | "hide"}} w `what`: the look's own answer
 */
function pictures({ of, item, line: words, title, report, taken: gone = false, what = "put_back" }) {
  const box = el("div", { class: "owner-looks" });
  const target = itemOf(of, item, report);
  const other = what === "hide" ? "put_back" : "hide";
  box.append(
    el("div", { class: "owner-see" }, [colorButton(box), picturesOf(item)]),
    el("div", {}, [
      itemsCard(title, [
        itemRow(item, [more(T.others, item.title, [...extrasOf(item), "-", !gone && choice(other, target, lists)])]),
      ]),
      el("div", { class: "actions owner-acts" }, [answer(what, target)]),
    ]),
  );
  enter(of.name ?? T.shared, report ?? item.id);
  host.replaceChildren(el("p", { class: "body" }, [words]), box);
  byId("title").focus();
}

/**
 * A page, or the item a report names: read again first, so the look and the `rev` of its decision are of one moment.
 * @param {string} id the page's @param {string} [report] @param {boolean} [decided] a decision made here may have been the last
 */
async function lookAgain(id, report, decided = false) {
  if (!(await load())) return;
  const found = report ? queue.reports.find((r) => r.report === report) : queue.waiting.find((w) => w.page === id);
  if (!found) {
    if (!decided) toast({ title: T.changed, body: T.changedLine, tone: "warning" });
    leave();
    return drawLists();
  }
  const items =
    "items" in found
      ? found.items
      : found.item
        ? [found.item]
        : (queue.waiting.find((w) => w.page === id)?.items ?? []);
  look(found, items, report);
}

/**
 * @param {{page: string, name: string | null, rev: number}} w @param {Item[]} items @param {string} [report]
 * @param {Found["publishing"]} [found] of a page found by its address, where nothing is to be approved or answered
 */
function look(w, items, report, found) {
  const again = () => (found ? find(sought, true) : lookAgain(w.page, report, true));
  const late = items.filter((it) => it.unanswered);
  // The pictures are out already and only words or a PDF wait: Approve lets out all of it.
  const extrasOnly = !report && !found && items.some(waits) && !items.some((it) => it.state === "looking");
  const page = pageOf(w, report);
  const one = report && items.length === 1 ? items[0] : undefined;
  const box = el("div", { class: "owner-looks" });

  // It holds the page's words always, since Approve publishes them, and of its items those with a clear check.
  const frame = el("iframe", {
    class: "owner-frame",
    title: T.page,
    // No scripts; the app's own origin, or the font is refused to it.
    sandbox: "allow-same-origin",
    src: `${PATH}/pages/${encodeURIComponent(w.page)}/view`,
  });
  /** The page, or the word that there is none, which gives way to a file's pictures as the page does. @type {HTMLElement} */
  let whole = frame;
  // Anything but the page is the server's refusal: what it would show is gone, or may not be seen.
  frame.addEventListener("load", () => {
    if (frame.contentDocument?.contentType === "text/html") return;
    whole = notice(T.nothing, T.nothingLine, "info");
    whole.hidden = frame.hidden;
    frame.replaceWith(whole);
  });
  /** The pictures of one file in the page's place; the page stays loaded behind them, since its view is what opens them. @type {HTMLElement | null} */
  let open = null;
  const see = el("div", { class: "owner-see" }, [
    ...(late.length ? [notice(T.unanswered, T.notDrawn, "warning")] : []),
    ...(report ? [colorButton(box)] : []),
    frame,
  ]);
  const toPage = button(T.toPage, () => {
    open?.remove();
    open = null;
    toPage.remove();
    whole.hidden = false;
  });
  const show = (/** @type {Item} */ it) => {
    open?.remove();
    open = picturesOf(it);
    whole.hidden = true;
    see.append(toPage, open);
    open.focus();
  };

  const rows = items.map((it) => {
    const target = itemOf(w, it, one ? report : undefined);
    const opens = [
      ...(it.pages !== null && !it.unanswered
        ? [{ label: T.pictures, feature: "admin-public-pictures", icon: "image", run: async () => show(it) }]
        : []),
      ...extrasOf(it),
    ];
    // The pictures are out already where only the PDF, which has the words in it, or the words wait.
    const wanted =
      it.state === "looking" ? "pictures" : it.pdf === "waiting" ? "pdf" : it.words === "waiting" ? "text" : "";
    const first = opens.find((o) => o.feature === `admin-public-${wanted}`) ?? opens[0];
    const open = first && action(first.label, first.feature, first.run);
    open?.setAttribute("aria-label", `${first?.label}, ${it.title}`);
    return itemRow(it, [
      open ?? null,
      more(T.others, it.title, [
        ...opens.filter((o) => o !== first),
        "-",
        it.pdf === "waiting" && choice("refuse_pdf", target, again),
        it.words === "waiting" && choice(it.pdf === "waiting" ? "refuse_both" : "refuse_words", target, again),
        // What was hidden comes back from Taken Down or from its report, which say why it was.
        it.state !== "hidden"
          ? choice("hide", target, one ? lists : again)
          : !found && choice("put_back", target, again),
      ]),
    ]);
  });
  /** @param {What} what @param {"clock" | "lock" | "circle-x" | "triangle-alert"} glyph */
  const ofPage = (what, glyph) => ({
    label: T.decisions[what].label,
    icon: I[glyph],
    run: () => void decide(what, page, lists),
  });
  const others = button(
    T.others,
    () =>
      menu(others, page.name, [
        ...(found === "paused" || found === "off" ? [] : [ofPage("pause", "clock")]),
        // A page with no name has none to put right or take back.
        ...(w.name
          ? [
              { label: T.decisions.set_name.label, icon: I.pencil, run: () => void setName(page, again) },
              ofPage("take_name", "lock"),
            ]
          : []),
        "-",
        ...(found === "off" ? [] : [{ ...ofPage("off", "circle-x"), danger: true }]),
        { ...ofPage("child_abuse", "triangle-alert"), danger: true },
      ]),
    "btn secondary",
    { "aria-haspopup": "menu", "data-feature": "admin-public-others" },
  );
  box.append(
    see,
    el("div", {}, [
      ...(rows.length ? [itemsCard(found ? T.onIt : report || !items.some(waits) ? T.isPublic : T.wouldBe, rows)] : []),
      el(
        "div",
        { class: "actions owner-acts" },
        /** @type {Node[]} */ (
          [
            report
              ? answer("keep", one ? itemOf(w, one, report) : page)
              : found
                ? found === "paused" && answer("on", page)
                : answer("approve", page, late.length ? T.late : undefined),
            others,
          ].filter(Boolean)
        ),
      ),
    ]),
  );
  const words = found
    ? { on: T.found, paused: T.foundPaused, off: T.foundOff }[found]
    : report
      ? T.reported
      : !extrasOnly
        ? T.limits
        : items.some((it) => it.pdf === "waiting")
          ? T.pdfLine
          : T.wordsLine;
  enter(w.name ?? T.shared, found ? "find" : (report ?? w.page));
  host.replaceChildren(el("p", { class: "body" }, [words]), box);
  byId("title").focus();
}

/** @param {HTMLElement} into */
export async function mount(into) {
  host = into;
  await Promise.all(SHEETS.map(styled));
  await lists();
}
