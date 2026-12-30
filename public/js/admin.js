// Admin (/admin): the tabs, and the Invites tab itself (create, resend and revoke; the other tabs are admin/*.js). The
// link of a new or resent invite shows once, under the form, and a failed mail never blocks the admin. A read or write
// answered `reauth_required` asks for a fresh proof (stepup).

import { action, card, chip, fault, note, redraw, row } from "./auth/cards.js";
import { api, read, withProof } from "./auth/net.js";
import { refusalLine } from "./auth/rules.js";
import { COPY } from "./core/copy-auth.js";
import { INVITES } from "./core/copy-invites.js";
import { ariaFlag, byId, lostFocus, setText } from "./core/ui.js";
import { dateLabel } from "./shared/date.js";

const form = byId("invite-form");
const email = /** @type {HTMLInputElement} */ (byId("invite-email"));
const send = /** @type {HTMLButtonElement} */ (byId("send"));
const errorLine = byId("invite-error");
const created = byId("created");
const list = byId("list");
const link = /** @type {HTMLInputElement} */ (byId("created-link"));
let key = "";

/** @param {string} text */
function showError(text) {
  setText(byId("invite-error-text"), text);
  errorLine.classList.toggle("is-on", text !== "");
  ariaFlag(email, "aria-invalid", text !== "");
}

const TONES = /** @type {Record<string, "mint" | "">} */ ({ open: "", accepted: "mint" });
/** @param {{id: string, email: string, status: string, expiresAt: number}} invite */
function face({ id, email, status, expiresAt }) {
  const [open, day] = [status === "open", dateLabel(expiresAt)];
  return row({
    key: id,
    name: email,
    // The date is when it runs out, which says nothing of one that was used or revoked.
    line: open ? INVITES.expires(day) : status === "expired" ? INVITES.expired(day) : "",
    chips: [chip(status.charAt(0).toUpperCase() + status.slice(1), TONES[status] ?? "rose")],
    end: open
      ? [
          action(INVITES.resend, "admin-invite-resend", () => resend(id)),
          action(INVITES.revoke, "admin-invite-revoke", () => revoke(id)),
        ]
      : [],
  });
}

/** @param {{link: string, mailed: boolean}} made */
function reveal(made) {
  link.value = made.link;
  setText(byId("created-line"), made.mailed ? INVITES.inviteLink : INVITES.inviteUnmailed);
  created.hidden = false;
  link.select();
}

/** @returns {Promise<unknown>} */
async function load() {
  const res = await read("/api/admin/invites");
  if (!res.ok) return fault(list, res, load, INVITES.title, INVITES.proof);
  const { invites, usage } = res.value;
  byId("cap").hidden = usage.cap === null;
  if (usage.cap !== null) setText(byId("cap"), INVITES.cap(usage.open + usage.members, usage.cap));
  redraw(list, [card("i-list", INVITES.title, invites.length ? invites.map(face) : [note(INVITES.none)])]);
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
    if (!res.away) showError(INVITES.refused[res.error] ?? refusalLine(res.error, COPY.actionFailed));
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

// The tabs (WAI-ARIA APG, automatic activation): one tab stop, arrows move between tabs, a tab's module loads on its
// first use and draws again each time the tab is chosen. `#reports` (the new-report mail's link) opens that tab.
const TABS = ["invites", "status", "spend", "settings", "members", "reports", "public"];
/** @type {Record<string, () => Promise<{mount: (host: HTMLElement) => Promise<unknown>}>>} */
const MODULES = {
  status: () => import("./admin/status.js"),
  spend: () => import("./admin/spend.js"),
  settings: () => import("./admin/settings.js"),
  members: () => import("./admin/members.js"),
  reports: () => import("./admin/reports.js"),
  public: () => import("./admin/public.js"),
};

/** @param {string} id @param {boolean} [focus] */
function select(id, focus = false) {
  for (const name of TABS) {
    const tab = byId(`tab-${name}`);
    tab.setAttribute("aria-selected", String(name === id));
    tab.tabIndex = name === id ? 0 : -1;
    byId(name).hidden = name !== id;
  }
  if (focus) byId(`tab-${id}`).focus();
  history.replaceState(null, "", `#${id}`);
  MODULES[id]?.().then((tab) => tab.mount(byId(id)));
}

byId("tablist").addEventListener("click", (e) => {
  const id = /** @type {HTMLElement} */ (e.target).closest("[role=tab]")?.id.slice("tab-".length);
  if (id) select(id);
});
byId("tablist").addEventListener("keydown", (e) => {
  const at = TABS.findIndex((name) => byId(`tab-${name}`) === document.activeElement);
  const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  const to =
    e.key === "Home"
      ? 0
      : e.key === "End"
        ? TABS.length - 1
        : step === undefined
          ? -1
          : (at + step + TABS.length) % TABS.length;
  if (at < 0 || to < 0) return;
  e.preventDefault();
  select(TABS[to] ?? "invites", true);
});
const first = location.hash.slice(1);
if (TABS.includes(first) && first !== "invites") select(first);

load();
