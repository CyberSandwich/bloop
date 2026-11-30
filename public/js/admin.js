// Admin (/admin), the Invites tab: create, resend and revoke. The link of a new or resent invite shows once, in a copy
// frame, and a failed mail never blocks the admin. A write answered `reauth_required` asks for a fresh proof (stepup).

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

load();
