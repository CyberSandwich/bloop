// The Reports tab: triage of what visitors reported (OSA-01), and the entry of a report that came by mail. A reported file is
// never opened here, and the panel is shown no file name: it can disable the file (the server keeps an evidence copy first),
// enable it again, hold the person's files, record an NCA filing or dismiss the report.
import { action, card, chip, more, note, row } from "../auth/cards.js";
import { ago } from "../core/ago.js";
import { textField } from "../core/ask.js";
import { ADMIN as T } from "../core/copy-admin.js";
import { PUBLIC as P } from "../core/copy-public.js";
import { COPY as REPORT } from "../core/copy-report.js";
import { byId, el } from "../core/ui.js";
import { CHROME_ICONS } from "../library/chrome-icons.js";
import { MENU_ICONS } from "../library/menu-icons.js";
import { heldChip, holdWork } from "./hold.js";
import { change, listed, menu, sayUntold, titleOf } from "./kit.js";

const PATH = "/api/admin/reports";

/** @param {HTMLElement} host @returns {Promise<unknown>} */
export function mount(host) {
  const again = () => mount(host);
  const draw = (/** @type {any[]} */ all, /** @type {any} */ answer) => {
    const [open, done] = [true, false].map((is) =>
      all.filter((r) => (r.status === "open") === is).map((r) => face(r, again)),
    );
    const waiting = [
      card(
        "r-open",
        T.reportsOpen,
        [
          ...(answer.ordinaryCopiesFull ? [note(T.copiesFull)] : []),
          ...(open?.length ? open : [note(T.reportsNoOpen)]),
        ],
        action(T.enter, "admin-report-enter", async () => (await enter()) && again()),
      ),
    ];
    return done?.length ? [...waiting, card("r-done", T.reportsDone, done)] : waiting;
  };
  return listed(host, PATH, "reports", draw, "admin-reports-more", again);
}

/** What the report ended as; nothing while the file's own chip says it. @param {any} r */
const ending = (r) => {
  if (r.status === "open" || r.fileDisabled) return [];
  if (r.resolution === "dismissed") return [r.hasFile || r.page ? T.dismissed : T.reportClosed];
  return [r.resolution === "disabled" && r.hasFile ? T.enabledAgain : titleOf(r.resolution ?? "resolved")];
};

/** @param {any} r @param {() => Promise<unknown>} again */
function face(r, again) {
  const since = ago(Date.now(), r.createdAt);
  const name = REPORT.categories.find(([key]) => key === r.category)?.[1] ?? titleOf(r.category);
  return row({
    key: r.id,
    name,
    line: [
      ...ending(r),
      r.status === "open" ? since : T.received(since),
      ...(T.from[r.channel] ? [T.from[r.channel]] : []),
      ...(r.email ? [r.email] : []),
    ].join(" · "),
    chips: [
      r.fileDisabled && chip(T.fileDisabled, "rose"),
      heldChip(r.heldUntil),
      // The room for copies was full. Hold asks for one again.
      r.copyRefused && chip(T.noCopy, "rose"),
      r.copyMissing && chip(T.copyMissing, "rose"),
      r.copyGone && chip(T.copyGone, "rose"),
      r.ncaFiled && chip(T.ncaFiled, "mint"),
    ],
    detail: r.detail,
    end: acts(r, name, again),
  });
}

/** What a report waits for, then the rest in the row's menu. @param {any} r @param {string} name @param {() => Promise<unknown>} again */
function acts(r, name, again) {
  const open = r.status === "open";
  /** @param {string} what @param {Omit<Parameters<typeof change>[0], "path">} words */
  const write = (what, words) => async () => {
    const done = await change({ ...words, path: `${PATH}/${encodeURIComponent(r.id)}/${what}` });
    if (!done) return;
    sayUntold(done);
    await again();
  };
  const disable = write("resolve", {
    title: T.disableAsk,
    line: r.category === "child_safety" ? T.disableQuiet : T.disableLine,
    action: T.disable,
    rose: true,
    body: () => ({ action: "disable" }),
  });
  const enable = write("enable", {
    title: T.enableAsk,
    line: r.category === "child_safety" ? T.enableHeld : T.enableLine,
    action: T.enable,
    fails: { forbidden: T.enableLaw },
  });
  // With no file here, what it is about may be up or down: the report closes, and nothing is said of the rest.
  const [leave, leaveAsk] = r.hasFile ? [T.dismiss, T.dismissAsk] : [T.reportClose, T.reportCloseAsk];
  const dismiss = write("resolve", {
    title: leaveAsk,
    line: T.dismissLine,
    action: leave,
    body: () => ({ action: "dismiss" }),
  });
  const file = write("nca", {
    title: T.ncaAsk,
    line: T.ncaLine,
    action: T.ncaFile,
    key: "reference",
    label: T.ncaLabel,
    max: 64,
  });
  // What the row says is missing, and what the law asks for once a child safety file is off, stand on the row; else both
  // are in its menu. A page's report that was put back, or whose finding was undone, has nothing off.
  const holds = holdWork("reports", r, again);
  const hold = (r.copyRefused || r.copyMissing) && holds.find((a) => a.feature === "admin-hold");
  const pageOff =
    !open && !!r.page && !["kept", "dismissed"].includes(r.resolution) && (r.finding || r.resolution !== "child_abuse");
  const due = r.category === "child_safety" && !r.ncaFiled && (r.fileDisabled || pageOff);
  const shown = [
    hold && action(hold.label, hold.feature, hold.run),
    due && action(T.ncaFile, "admin-report-nca", file),
  ];
  const kept = [
    ...holds.filter((a) => a !== hold),
    !r.ncaFiled && !due && { label: T.ncaFile, feature: "admin-report-nca", icon: "shield-check", run: file },
  ];
  // One about a public page is decided where the page can be looked at; its confirmed finding is undone here alone.
  if (r.page) {
    const [of, id] = r.item ? ["items", r.item] : ["pages", r.page];
    const undo = async () => {
      const done = await change({
        title: P.undoAsk,
        line: P.undoLine,
        action: P.undo,
        mark: CHROME_ICONS["undo-2"],
        path: `/api/admin/public/${of}/${encodeURIComponent(id)}`,
        body: () => ({ action: r.item ? "put_back" : "on", rev: r.rev, reverses: r.id }),
        fails: { wrong_state: [P.changed, P.changedLine] },
        ends: ["wrong_state", "not_found"],
        done: P.undone,
      });
      if (done !== false) await again();
    };
    return [
      open && action(P.decide, "admin-report-public", async () => location.assign("#public")),
      ...shown,
      more(T.more, name, [
        !!r.finding && { label: P.undo, feature: "admin-report-undo", icon: "undo-2", run: undo },
        ...kept,
      ]),
    ];
  }
  const closing = { label: leave, feature: "admin-report-dismiss", icon: "check", run: dismiss };
  return [
    // What an open report waits for stands on the row: the file off, or, with none here, its end.
    open && r.hasFile && action(T.disable, "admin-report-disable", disable),
    open && !r.hasFile && action(closing.label, closing.feature, closing.run),
    ...shown,
    more(T.more, name, [
      // A filing keeps its file off; an open report on a file that is off already still needs an answer of its own.
      !open &&
        r.fileDisabled &&
        !r.ncaFiled && { label: T.enable, feature: "admin-report-enable", icon: "rotate-ccw", run: enable },
      ...kept,
      open && r.hasFile && closing,
    ]),
  ];
}

/** A report that came by mail: what /report asks, and the reason every admin write takes. */
function enter() {
  const reason = menu(T.category, [["", T.category], ...REPORT.categories], { required: "" });
  const detail = el("textarea", {
    class: "field area",
    required: "",
    maxlength: "1000",
    "aria-label": T.detail,
    placeholder: T.detail,
  });
  const email = textField({ label: T.email, email: true, max: 320 }, false);
  return change({
    title: T.enterAsk,
    line: T.enterLine,
    action: T.enter,
    mark: MENU_ICONS.mail,
    path: PATH,
    fields: [reason.node, detail, email],
    body: () => ({
      category: reason.pick.value,
      detail: detail.value.trim(),
      ...(email.value.trim() ? { email: email.value.trim() } : {}),
    }),
    done: T.entered,
  });
}
