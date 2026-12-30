// The Members tab: who has an account, suspend or unsuspend, a hold on their files, and help for one who is locked out or full
// (change their address, set their storage limit, close the account). Block Address stands over the list: the blocked are kept
// as hashes, so no page can show them.
import { action, card, chip, note, row, working } from "../auth/cards.js";
import { textField } from "../core/ask.js";
import { ADMIN as T } from "../core/copy-admin.js";
import { ago } from "../core/format.js";
import { toast } from "../core/toast.js";
import { GIB, sizeLabel } from "../shared/units.js";
import { heldChip, holdActions } from "./hold.js";
import { change, listed } from "./kit.js";

const PATH = "/api/admin/members";

/** @param {HTMLElement} host @returns {Promise<unknown>} */
export function mount(host) {
  const again = () => mount(host);
  const draw = (/** @type {any[]} */ members) => [
    card(
      "m-list",
      T.members,
      members.length ? members.map((m) => face(m, again)) : [note(T.membersNone)],
      action(T.block, "admin-block", block),
    ),
  ];
  return listed(host, PATH, "members", draw, "admin-members-more", again);
}

/** @param {any} m @param {() => Promise<unknown>} again */
function face(m, again) {
  const off = m.suspendedAt !== null;
  return row({
    key: m.id,
    name: m.email,
    line: [
      T.seen(ago(Date.now(), m.lastSeenAt)),
      T.storageOf(sizeLabel(m.usedBytes), sizeLabel(m.quotaBytes)),
      ...(off && m.suspendedReason ? [m.suspendedReason] : []),
    ].join(" · "),
    chips: [off ? chip(T.suspended, "rose") : m.status !== "active" && chip(T.deleting), heldChip(m.heldUntil)],
    end: [...holdActions("members", m, again), flip(m, again), help(m, again)],
  });
}

/** @param {any} m @param {() => Promise<unknown>} again */
function flip(m, again) {
  const off = m.suspendedAt !== null;
  return action(off ? T.unsuspend : T.suspend, "admin-member-suspend", async () => {
    const done = await change({
      title: off ? T.unsuspendAsk : T.suspendAsk,
      line: off ? T.unsuspendLine : T.suspendLine,
      action: off ? T.unsuspend : T.suspend,
      rose: !off,
      path: `${PATH}/${encodeURIComponent(m.id)}/${off ? "unsuspend" : "suspend"}`,
      fails: { forbidden: T.adminOnly },
    });
    if (done) await again();
  });
}

/** What is seldom needed, in a menu. @param {any} m @param {() => Promise<unknown>} again */
function help(m, again) {
  /** @param {string} what @param {Omit<Parameters<typeof change>[0], "path">} words */
  const write = (what, words) => async () => {
    const path = `${PATH}/${encodeURIComponent(m.id)}/${what}`;
    const done = await change({ ...words, path, fails: { forbidden: T.adminOnly, ...words.fails } });
    if (!done) return;
    if (done.mailed === false) toast({ title: T.unmailed, body: T.unmailedLine, tone: "error" });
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
      fields: [limit],
      body: () => ({ quotaBytes: Math.round(Number(limit.value) * GIB) }),
      fails: { bad_request: T.storageLow },
    })();
  };
  const close = write("close", { title: T.closeAsk, line: T.closeLine, action: T.close, rose: true });
  const more = action(T.more, "admin-member-more", async () => {
    const { openMenu } = await import("../core/menu.js");
    // An item's work is this button's: the focus comes back here.
    const item = (/** @type {() => Promise<unknown>} */ run) => () => void working(more, run, true);
    openMenu({
      opener: more,
      label: `${T.more}, ${m.email}`,
      items: [
        { label: T.emailMove, feature: "admin-member-email", run: item(moveEmail) },
        { label: T.storageRaise, feature: "admin-member-storage", run: item(setStorage) },
        ...(m.status === "active" && m.suspendedAt === null
          ? [{ label: T.close, feature: "admin-member-close", danger: true, run: item(close) }]
          : []),
      ],
    });
  });
  more.setAttribute("aria-haspopup", "menu");
  return more;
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
    path: "/api/admin/blocks",
    fields: [email],
    body: (picked) => ({ email: email.value.trim(), blocked: picked === T.blockGo }),
    fails: { forbidden: T.blockAdmin },
    // The answer says what the list held before, so an address that already was as asked is not called a change.
    done: ({ blocked, alreadyBlocked }) =>
      blocked ? (alreadyBlocked ? T.blockSame : T.blocked) : alreadyBlocked ? T.unblocked : T.unblockSame,
  });
}
