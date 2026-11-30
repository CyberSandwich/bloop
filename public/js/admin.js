// Admin (/admin): the tabs, and the Invites tab itself (create, resend and revoke; the other tabs are admin/*.js). The
// link of a new or resent invite shows once, in a copy frame, and a failed mail never blocks the admin. A write answered
// `reauth_required` asks for a fresh proof (stepup).

import { api, withProof } from "./auth/net.js";
import { refusalLine } from "./auth/rules.js";
import { COPY } from "./core/copy-auth.js";
import { ariaFlag, byId, el, setText } from "./core/ui.js";

const form = byId("invite-form");
const email = /** @type {HTMLInputElement} */ (byId("invite-email"));
const send = /** @type {HTMLButtonElement} */ (byId("send"));
const errorLine = byId("invite-error");
const created = byId("created");
const link = /** @type {HTMLInputElement} */ (byId("created-link"));
const rows = byId("rows");
/** Ids with a write under way: a row's buttons wait, keyed by id and never by position. @type {Set<string>} */
const working = new Set();
/** @type {{id: string, email: string, status: string, expiresAt: number}[]} */
let invites = [];
let key = "";

/** @param {string} text */
function showError(text) {
  setText(byId("invite-error-text"), text);
  errorLine.classList.toggle("is-on", text !== "");
  ariaFlag(email, "aria-invalid", text !== "");
}
const refusal = (/** @type {string} */ error) =>
  error === "invite_cap" ? COPY.inviteCap : refusalLine(error, COPY.actionFailed);
/** The list and its rows have their own line, apart from the address field's. @param {string} text */
const listError = (text) => {
  setText(byId("list-error"), text);
  byId("list-error").hidden = text === "";
};

function render() {
  byId("empty").hidden = invites.length > 0;
  byId("list").hidden = invites.length === 0;
  rows.replaceChildren(
    ...invites.map((invite) => {
      const open = invite.status === "open";
      const act = (/** @type {string} */ label, /** @type {string} */ feature, /** @type {() => void} */ run) => {
        const b = el("button", { class: "btn secondary text", type: "button", "data-feature": feature }, [label]);
        b.disabled = working.has(invite.id);
        b.addEventListener("click", run);
        return b;
      };
      const cell = (/** @type {string} */ label, /** @type {(Node | string)[]} */ body) =>
        el("td", {}, [el("span", { class: "label" }, [label]), ...body]);
      return el("tr", { "data-id": invite.id }, [
        el("th", { scope: "row" }, [invite.email]),
        cell("Status", [invite.status.charAt(0).toUpperCase() + invite.status.slice(1)]),
        cell("Expires", [new Date(invite.expiresAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })]),
        cell(
          "Actions",
          open
            ? [
                act(COPY.resend, "admin-invite-resend", () => resend(invite.id)),
                act(COPY.revoke, "admin-invite-revoke", () => revoke(invite.id)),
              ]
            : [],
        ),
      ]);
    }),
  );
}

/** @param {{link: string, mailed: boolean}} made */
function reveal(made) {
  link.value = made.link;
  setText(byId("created-line"), made.mailed ? COPY.inviteLink : COPY.inviteUnmailed);
  created.hidden = false;
  link.select();
}

async function load() {
  const res = await api.get("/api/admin/invites");
  if (!res.ok) return listError(COPY.loadFailed);
  listError("");
  invites = res.value.invites;
  const { open, members, cap } = res.value.usage;
  byId("cap").hidden = cap === null;
  if (cap !== null) setText(byId("cap"), COPY.cap(open + members, cap));
  render();
}

/** @param {string} id @param {() => ReturnType<typeof api.call>} call @param {(value: any) => void} [after] */
async function change(id, call, after) {
  working.add(id);
  render();
  const res = await withProof(call);
  working.delete(id);
  if (res.ok) after?.(res.value);
  else listError(refusal(res.error));
  await load();
}
const resend = (/** @type {string} */ id) =>
  change(id, () => api.call("POST", `/api/admin/invites/${encodeURIComponent(id)}/resend`, { body: {} }), reveal);
const revoke = (/** @type {string} */ id) =>
  change(id, () => api.call("DELETE", `/api/admin/invites/${encodeURIComponent(id)}`));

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
  const address = email.value.trim();
  const res = await withProof(() =>
    api.call("POST", "/api/admin/invites", { body: { email: address }, headers: { "Idempotency-Key": key } }),
  );
  send.disabled = false;
  if (!res.ok) return showError(refusal(res.error));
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
    setText(byId("copy"), COPY.copied);
    setTimeout(() => setText(byId("copy"), COPY.copy), 2000);
  } catch {
    // no clipboard: the link is selected, so the system's own copy takes it
  }
});

// The tabs (WAI-ARIA APG, automatic activation): one tab stop, arrows move between tabs, a tab's module loads on its
// first use and draws again each time the tab is chosen. `#reports` (the new-report mail's link) opens that tab.
const TABS = ["invites", "status", "spend", "settings", "members", "reports"];
/** @type {Record<string, () => Promise<{mount: (host: HTMLElement) => Promise<void>}>>} */
const MODULES = {
  status: () => import("./admin/status.js"),
  spend: () => import("./admin/spend.js"),
  settings: () => import("./admin/settings.js"),
  members: () => import("./admin/members.js"),
  reports: () => import("./admin/reports.js"),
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
