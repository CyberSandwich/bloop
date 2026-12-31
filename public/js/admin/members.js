// The Members tab: who has an account, as the Library's rows. What is done to one is in its row's menu: a hold on their files,
// suspend or unsuspend, and help for one who is locked out or full (change their address, set their storage limit, close the
// account). Block Address is the list's last row: the blocked are kept as hashes, so no page can show them.
import { card, chip, listRow, more, note } from "../auth/cards.js";
import { ago } from "../core/ago.js";
import { textField } from "../core/ask.js";
import { ADMIN as T } from "../core/copy-admin.js";
import { fileRow } from "../core/file-rows.js";
import { ICONS } from "../core/icons.js";
import { styled } from "../core/sheet.js";
import { el } from "../core/ui.js";
import { CHROME_ICONS } from "../library/chrome-icons.js";
import { MENU_ICONS } from "../library/menu-icons.js";
import { markOf } from "../page/parts.js";
import { GIB, sizeLabel } from "../shared/units.js";
import { heldChip, holdWork } from "./hold.js";
import { change, listed, rowLine, sayUntold } from "./kit.js";

const PATH = "/api/admin/members";
const SHEETS = ["files", "library-tokens", "library-menus", "page"].map((name) => `/css/${name}.css`);

/** @param {HTMLElement} host @returns {Promise<unknown>} */
export async function mount(host) {
  const again = () => mount(host);
  const draw = (/** @type {any[]} */ members) => [
    card("m-list", "", [
      ...(members.length
        ? [
            el(
              "ul",
              { class: "items" },
              members.map((m) => el("li", {}, [face(m, again)])),
            ),
          ]
        : [note(T.membersNone)]),
      listRow(T.block, "admin-block", block, ICONS["circle-x"]),
    ]),
  ];
  await Promise.all(SHEETS.map(styled));
  return listed(host, PATH, "members", draw, "admin-members-more", again);
}

/** A member has no picture: the first letter on a color, as a page without one. @param {any} m */
const mark = (m) => markOf({ initials: m.email.charAt(0).toUpperCase(), color: m.email.length % 6 }, "thumb");

/** What matters most first. @param {any} m @param {() => Promise<unknown>} again */
function face(m, again) {
  const off = m.suspendedAt !== null;
  const words = [
    ...(off && m.suspendedReason ? [m.suspendedReason] : []),
    T.seen(ago(Date.now(), m.lastSeenAt)),
    T.storageOf(sizeLabel(m.usedBytes), sizeLabel(m.quotaBytes)),
    m.today ? T.todayOf(m.today) : T.breakersUnknown,
  ].join(" · ");
  const acts = [...holdWork("members", m, again), flip(m, again), /** @type {const} */ ("-"), ...help(m, again)];
  const menu = more(T.more, m.email, acts, "admin-member-more");
  return fileRow({
    attrs: { "data-key": m.id, title: m.email },
    picture: [mark(m)],
    name: m.email,
    line: rowLine(
      [off ? chip(T.suspended, "rose") : m.status !== "active" && chip(T.deleting), heldChip(m.heldUntil)],
      words,
    ),
    tick: false,
    end: menu ? [menu] : [],
  });
}

/** @param {any} m @param {() => Promise<unknown>} again */
function flip(m, again) {
  const off = m.suspendedAt !== null;
  const run = async () => {
    const done = await change({
      title: off ? T.unsuspendAsk : T.suspendAsk,
      line: off ? T.unsuspendLine : T.suspendLine,
      action: off ? T.unsuspend : T.suspend,
      rose: !off,
      mark: CHROME_ICONS["user-round"],
      path: `${PATH}/${encodeURIComponent(m.id)}/${off ? "unsuspend" : "suspend"}`,
      fails: { forbidden: T.adminOnly },
    });
    if (!done) return;
    sayUntold(done);
    await again();
  };
  const label = off ? T.unsuspend : T.suspend;
  return { label, feature: "admin-member-suspend", icon: off ? "rotate-ccw" : "clock", danger: !off, run };
}

/** The seldom needed. @param {any} m @param {() => Promise<unknown>} again */
function help(m, again) {
  /** @param {string} what @param {Omit<Parameters<typeof change>[0], "path">} words */
  const write = (what, words) => async () => {
    const path = `${PATH}/${encodeURIComponent(m.id)}/${what}`;
    const done = await change({ ...words, path, fails: { forbidden: T.adminOnly, ...words.fails } });
    if (!done) return;
    sayUntold(done);
    await again();
  };
  const moveEmail = () => {
    const email = textField({ label: T.email, email: true, max: 320 });
    return write("email", {
      title: T.emailMoveAsk,
      line: T.emailMoveLine(m.email),
      action: T.emailMove,
      rose: true,
      fields: [email],
      body: () => ({ email: email.value.trim() }),
      fails: T.emailFails,
    })();
  };
  const setStorage = () => {
    const limit = textField({ label: T.storageNew, max: 5 });
    // Refused in the field rather than rounded: the number confirmed is the number set.
    limit.pattern = String.raw`\s*\d{1,3}(\.\d)?\s*`;
    limit.title = T.storageForm;
    limit.inputMode = "decimal";
    return write("quota", {
      title: T.storageAsk,
      line: T.storageLine(sizeLabel(m.quotaBytes)),
      action: T.storageRaise,
      mark: MENU_ICONS["hard-drive"],
      fields: [limit],
      body: () => ({ quotaBytes: Math.round(Number(limit.value) * GIB) }),
      fails: { bad_request: T.storageLow },
    })();
  };
  const suspended = m.suspendedAt !== null;
  const close = write("close", {
    title: T.closeAsk,
    line: suspended ? T.closeSuspended : T.closeLine,
    action: T.close,
    rose: true,
  });
  return [
    { label: T.emailMove, feature: "admin-member-email", icon: "mail", run: moveEmail },
    { label: T.storageRaise, feature: "admin-member-storage", icon: "hard-drive", run: setStorage },
    // A suspension pauses a deletion that was asked for before it, so Close is offered for that one too.
    ...(m.status === "active" || (suspended && m.status === "deleting")
      ? [{ label: T.close, feature: "admin-member-close", icon: "trash-2", danger: true, run: close }]
      : []),
  ];
}

/** One question, two answers. */
function block() {
  const email = textField({ label: T.email, email: true, max: 320 });
  return change({
    title: T.blockAsk,
    line: T.blockLine,
    action: T.blockGo,
    other: T.unblockGo,
    rose: true,
    mark: CHROME_ICONS["user-round"],
    path: "/api/admin/blocks",
    fields: [email],
    body: (picked) => ({ email: email.value.trim(), blocked: picked === T.blockGo }),
    fails: { forbidden: T.blockAdmin },
    // The answer says what the list held before, so an address that already was as asked is not called a change.
    done: ({ blocked, alreadyBlocked }) =>
      blocked ? (alreadyBlocked ? T.blockSame : T.blocked) : alreadyBlocked ? T.unblocked : T.unblockSame,
  });
}
