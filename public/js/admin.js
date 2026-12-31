// Admin (/admin): its sections, and Invites itself (create, resend and revoke; the others are admin/*.js). The
// link of a new or resent invite shows once, under the form, and a failed mail never blocks the admin. A read or write
// answered `reauth_required` asks for a fresh proof (stepup).

import { action, chip, fault, more, note, redraw, row } from "./auth/cards.js";
import { api, read, withProof } from "./auth/net.js";
import { mountSections } from "./auth/sections.js";
import { SET } from "./auth/setting-icons.js";
import { MAIL } from "./auth/way.js";
import { afterPaint } from "./core/after-paint.js";
import { INVITES, SECTION_NAMES } from "./core/copy-invites.js";
import { fieldError } from "./core/field-error.js";
import { byId, el, lostFocus, setText } from "./core/ui.js";
import { CHROME_ICONS } from "./library/chrome-icons.js";
import { dateLabel } from "./shared/date.js";

const form = byId("invite-form");
const email = /** @type {HTMLInputElement} */ (byId("invite-email"));
const send = /** @type {HTMLButtonElement} */ (byId("send"));
const created = byId("created");
const list = byId("list");
const link = /** @type {HTMLInputElement} */ (byId("created-link"));
let key = "";
/** The other sections are read once Invites came: where the proof is due, it is asked for once. */
let filled = false;

const showError = fieldError(email);

const TONES = /** @type {Record<string, "mint" | "rose">} */ ({ accepted: "mint", revoked: "rose" });
/** @param {{id: string, email: string, status: string, expiresAt: number}} invite */
function face({ id, email, status, expiresAt }) {
  const [open, late, day] = [status === "open", status === "expired", dateLabel(expiresAt)];
  return row({
    key: id,
    mark: MAIL,
    name: email,
    // The date is when it runs out, which says nothing of one that was used or revoked.
    line: open ? INVITES.expires(day) : late ? INVITES.expired(day) : "",
    // One that waits is as it should be: its line says enough.
    chips: [!open && chip(status.charAt(0).toUpperCase() + status.slice(1), TONES[status] ?? "")],
    end: [
      (open || late) && action(INVITES.resend, "admin-invite-resend", () => resend(id)),
      open &&
        more(INVITES.more, email, [
          {
            label: INVITES.revoke,
            feature: "admin-invite-revoke",
            icon: "circle-x",
            danger: true,
            run: () => revoke(id),
          },
        ]),
    ],
  });
}

/** @param {{link: string, mailed: boolean}} made */
function reveal(made) {
  link.value = made.link;
  setText(byId("created-line"), made.mailed ? INVITES.inviteLink : INVITES.inviteUnmailed);
  created.hidden = false;
  link.select();
}

/** The sections' words: asked for once the page is idle, and beside the sections, which would else ask after they came. */
const words = () => void import("./core/copy-admin.js").catch(() => {});
afterPaint(words);

function fill() {
  if (filled) return;
  filled = true;
  words();
  for (const part of parts) part.fill();
}

/** @returns {Promise<unknown>} */
async function load() {
  const res = await read("/api/admin/invites");
  if (!res.ok) {
    // A proof that was not given holds them all: one place asks for it.
    if (/** @type {string} */ (res.error) !== "reauth_required") fill();
    return fault(list, res, load, INVITES.title, INVITES.proof);
  }
  const { invites, usage } = res.value;
  const places = usage.cap === null ? [] : [note(INVITES.cap(usage.open + usage.members, usage.cap))];
  redraw(list, [
    el("div", { class: "card" }, [...(invites.length ? invites.map(face) : [note(INVITES.none)]), ...places]),
  ]);
  fill();
}

/** @param {() => ReturnType<typeof api.call>} call @param {(value: any) => void} [after] */
async function change(call, after) {
  const res = await withProof(call);
  if (res.ok) after?.(res.value);
  else {
    const error = /** @type {string} */ (res.error);
    const { failed } = await import("./auth/notify.js");
    failed(res, error === "reauth_required" ? INVITES.proof : INVITES.fails[error]);
    // The list is behind the same proof: read now, it would ask again for what was just put away.
    if (error === "reauth_required") return;
  }
  await load();
}
const resend = (/** @type {string} */ id) =>
  change(() => api.call("POST", `/api/admin/invites/${encodeURIComponent(id)}/resend`, { body: {} }), reveal);
async function revoke(/** @type {string} */ id) {
  const { ask } = await import("./core/ask.js");
  const answer = await ask({ title: INVITES.revokeAsk, line: INVITES.revokeLine, action: INVITES.revoke, rose: true });
  if (answer !== null) await change(() => api.call("DELETE", `/api/admin/invites/${encodeURIComponent(id)}`));
}

email.addEventListener("input", () => {
  send.disabled = email.value === "" || !email.validity.valid;
  showError("");
  // A new address is a new request; the same one retried keeps its key, so a replay mails nothing twice.
  key = "";
});
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (send.disabled) return;
  send.disabled = true;
  key ||= crypto.randomUUID();
  // As it was sent, however long the proof takes.
  email.readOnly = true;
  const address = email.value.trim();
  const res = await withProof(() =>
    api.call("POST", "/api/admin/invites", { body: { email: address }, headers: { "Idempotency-Key": key } }),
  );
  send.disabled = email.readOnly = false;
  if (!res.ok) {
    if (lostFocus()) send.focus();
    // About the address, or about something else.
    const words = INVITES.fails[res.error];
    if (words) showError(words);
    else (await import("./auth/notify.js")).failed(res);
    return;
  }
  key = "";
  email.value = "";
  send.disabled = true;
  reveal(res.value);
  await load();
});
byId("copy").addEventListener("click", async () => {
  link.select();
  try {
    await navigator.clipboard.writeText(link.value);
    setText(byId("copy"), INVITES.copied);
    setTimeout(() => setText(byId("copy"), INVITES.copy), 2000);
  } catch {
    // no clipboard: the link is selected, so the system's own copy takes it
  }
});

// The sections: each but Invites is a module of its own.
/** @type {[string, string, import("./types.js").IconPart[], (() => Promise<{mount: (host: HTMLElement) => Promise<unknown>}>)?][]} */
const SECTIONS = [
  ["invites", INVITES.title, MAIL],
  ["members", SECTION_NAMES.members, SET.user, () => import("./admin/members.js")],
  ["reports", SECTION_NAMES.reports, SET.flag, () => import("./admin/reports.js")],
  ["public", SECTION_NAMES.publicPages, CHROME_ICONS.globe, () => import("./admin/public.js")],
  ["spend", SECTION_NAMES.spend, SET.money, () => import("./admin/spend.js")],
  ["usage", SECTION_NAMES.usage, SET.chart, () => import("./admin/usage.js")],
  ["settings", SECTION_NAMES.settings, SET.sliders, () => import("./admin/settings.js")],
];
const parts = SECTIONS.map(([id, name, mark, part]) => {
  const host = part ? el("div", {}) : byId("invite");
  return { id, name, mark, kids: [host], fill: () => void part?.().then((m) => m.mount(host)) };
});
mountSections([["/help", SET.help, SECTION_NAMES.help]]).draw(parts);
// What one section did can change another (a page taken down from its report): one that is gone to is read again.
addEventListener("hashchange", () => {
  if (filled) parts.find((p) => `#${p.id}` === location.hash)?.fill();
});

load();
