// The account page (/account): the email, the sessions, the passkeys, the audit log and deletion. Cheap changes run at
// once (sign out one device); destructive ones ask first; a sensitive one answered `reauth_required` shows the one
// step-up pill and then runs by itself (auth/net.js withProof).

import { action, card } from "./auth/cards.js";
import {
  api,
  connections,
  connectStart,
  disconnect,
  me,
  registerOptions,
  registerPasskey,
  signOut,
  withProof,
} from "./auth/net.js";
import { failed } from "./auth/notify.js";
import { PROVIDER, ACCOUNT as T } from "./core/copy-account.js";
import { COPY } from "./core/copy-auth.js";
import { ago } from "./core/format.js";
import { textRow } from "./core/rows.js";
import { toast } from "./core/toast.js";
import { byId, el, focusTitle, setText } from "./core/ui.js";
import { dateLabel } from "./shared/date.js";

/** The question dialog loads on the first tap that needs it: the first load carries only the first paint. @param {Parameters<typeof import("./core/ask.js").ask>[0]} question */
const ask = async (question) => (await import("./core/ask.js")).ask(question);

const view = byId("view");
const day = (/** @type {number} */ ms) => dateLabel(ms, { year: true });

/** Whether this browser can make a passkey, asked while the first answers load. */
const probe = import("./core/webauthn.js").then((w) => w.available()).catch(() => false);
let canPasskey = false;
/** The days between asking for a deletion and its purge, as the server reports them. */
let graceDays = 0;

const sessionRow = (/** @type {any} */ s) =>
  textRow(
    s.label ?? T.sessionUnknown,
    `${s.current ? `${T.sessionHere} · ` : ""}${T.sessionLine(T.sessionMethod(s.method), ago(Date.now(), s.lastSeenAt))}`,
    [action(T.sessionOut, "account-session-out", () => (s.current ? leave() : endSession(s.id)))],
  );

const passkeyRow = (/** @type {any} */ p) =>
  textRow(p.name, T.passkeyLine(day(p.createdAt), p.lastUsedAt ? ago(Date.now(), p.lastUsedAt) : null), [
    action(T.passkeyRename, "account-passkey-rename", () => rename(p)),
    action(T.passkeyRemove, "account-passkey-remove", () => remove(p)),
  ]);

const connectionRow = (/** @type {any} */ c) =>
  textRow(
    PROVIDER[c.provider] ?? c.provider,
    T.connectionLine(c.email, day(c.createdAt), c.lastUsedAt ? ago(Date.now(), c.lastUsedAt) : null),
    [action(T.disconnect, "account-disconnect", () => unlink(c))],
  );

/** The card exists only where a provider is set up or a link remains, so a site with none looks as it did. @param {{connections: any[], available: string[]}} links */
function connectionsCard(links) {
  if (links.available.length === 0 && links.connections.length === 0) return [];
  const linked = new Set(links.connections.map((/** @type {any} */ c) => c.provider));
  return [
    card("c-connections", T.connectionsTitle, [
      ...(links.connections.length > 0
        ? links.connections.map(connectionRow)
        : [el("p", { class: "small" }, [T.connectionsNone])]),
      el(
        "div",
        { class: "actions" },
        links.available
          .filter((p) => !linked.has(p))
          .map((p) => action(T.connect(PROVIDER[p] ?? p), `account-connect-${p}`, () => connect(p), "secondary")),
      ),
    ]),
  ];
}

/** @param {any} account @param {any[]} sessions @param {any[]} passkeys @param {{connections: any[], available: string[]}} links */
function render(account, sessions, passkeys, links) {
  view.replaceChildren(
    card("c-email", T.emailTitle, [
      textRow(account.email, "", [action(T.emailChange, "account-email-change", changeEmail)]),
    ]),
    card("c-sessions", T.sessionsTitle, [
      ...sessions.map(sessionRow),
      el("div", { class: "actions" }, [action(T.sessionOutAll, "account-signout-all", signOutAll, "secondary")]),
    ]),
    card("c-passkeys", T.passkeysTitle, [
      ...(passkeys.length > 0 ? passkeys.map(passkeyRow) : [el("p", { class: "small" }, [T.passkeysNone])]),
      ...(canPasskey
        ? [el("div", { class: "actions" }, [action(T.passkeyAdd, "account-passkey-add", addPasskey, "secondary")])]
        : []),
    ]),
    ...connectionsCard(links),
    card("c-data", T.dataTitle, [
      textRow(T.auditTitle, T.auditLine, [action(T.auditDownload, "account-audit", downloadAudit)]),
    ]),
    card("c-delete", T.deleteTitle, [
      el("p", { class: "small" }, [T.deleteLine(graceDays)]),
      el("div", { class: "actions" }, [action(T.deleteTitle, "account-delete", deleteAccount, "rose")]),
    ]),
  );
}

/** A member in the deletion grace sees only this, and can cancel it. @param {any} account */
function renderDeleting(account) {
  view.replaceChildren(
    card("c-deleting", T.deletingTitle, [
      el("p", { class: "small" }, [T.deletingLine(day(account.deleteAfter))]),
      el("div", { class: "actions" }, [
        action(T.deletingCancel, "account-restore", restore, "primary"),
        action(T.sessionOut, "account-session-out", leave, "secondary"),
      ]),
    ]),
  );
}

async function load() {
  const [account, sessions, passkeys, links] = await Promise.all([
    me(),
    api.get("/api/me/sessions"),
    api.get("/api/me/passkeys"),
    connections(),
  ]);
  if (!account.ok) return setText(byId("line"), T.loadFailed);
  if (!account.value.signedIn) return location.replace("/signin");
  // A member in the deletion grace is refused the other two, and needs only the first.
  const deleting = account.value.status === "deleting";
  if (!deleting && !(sessions.ok && passkeys.ok && links.ok)) return setText(byId("line"), T.loadFailed);
  canPasskey = await probe;
  graceDays = account.value.deleteGraceDays;
  setText(byId("line"), T.signedInAs(account.value.email ?? ""));
  if (deleting) renderDeleting(account.value);
  else if (sessions.ok && passkeys.ok && links.ok) render(account.value, sessions.value, passkeys.value, links.value);
}

/** Goes to the provider to prove the account; it comes back to /account#connect=ok or =failed. @param {string} provider */
async function connect(provider) {
  const started = await withProof(() => connectStart(provider));
  if (started.ok) location.assign(started.value.url);
  else failed(started);
}

/** @param {any} c */
async function unlink(c) {
  const name = PROVIDER[c.provider] ?? c.provider;
  const answer = await ask({
    title: T.disconnectTitle(name),
    line: T.disconnectLine,
    action: T.disconnect,
    rose: true,
  });
  if (answer !== null) await settle(await withProof(() => disconnect(c.id)));
}

/** Whatever a refused change said, then the page as it now is. @param {{ok: boolean, error?: string}} res */
async function settle(res) {
  if (!res.ok) failed(res);
  await load();
}

async function leave() {
  await signOut();
  location.replace("/signin");
}
const endSession = async (/** @type {string} */ id) => settle(await api.call("DELETE", `/api/me/sessions/${id}`));

async function signOutAll() {
  if ((await ask({ title: T.sessionOutAll, line: T.sessionOutAllLine, action: T.sessionOutAll })) === null) return;
  const res = await api.post("/api/me/signout-all", {});
  if (res.ok) location.replace("/signin");
  else failed(res);
}

async function addPasskey() {
  const webauthn = await import("./core/webauthn.js");
  const options = await withProof(registerOptions);
  if (!options.ok) return failed(options);
  const credential = await webauthn.create(options.value.options);
  // A canceled sheet changes nothing and says nothing.
  if (credential) await settle(await registerPasskey(options.value.challengeId, credential));
}

/** @param {any} p */
async function rename(p) {
  const name = await ask({
    title: T.passkeyRenameTitle,
    action: T.save,
    field: { label: T.passkeyNameLabel, value: p.name, max: 40 },
  });
  if (name !== null) {
    await settle(await api.call("PATCH", `/api/me/passkeys/${encodeURIComponent(p.id)}`, { body: { name } }));
  }
}

/** @param {any} p */
async function remove(p) {
  const answer = await ask({
    title: T.passkeyRemoveTitle,
    line: T.passkeyRemoveLine,
    action: T.passkeyRemove,
    rose: true,
  });
  if (answer === null) return;
  await settle(await withProof(() => api.call("DELETE", `/api/me/passkeys/${encodeURIComponent(p.id)}`)));
}

async function changeEmail() {
  const address = await ask({
    title: T.emailChange,
    line: T.emailNewLine,
    action: T.emailSend,
    field: { label: T.emailLabel, max: 320, email: true },
  });
  if (address === null) return;
  const send = () => withProof(() => api.post("/api/me/email/request", { email: address }));
  const sent = await send();
  if (!sent.ok) return failed(sent);
  let id = sent.value.challengeId;
  const { codeDialog } = await import("./auth/code-entry.js");
  codeDialog({
    title: T.emailChange,
    submit: (code) => api.post("/api/me/email/verify", { challengeId: id, code }),
    resend: async () => {
      const again = await send();
      if (again.ok) id = again.value.challengeId;
      return again;
    },
    done: () => {
      toast({ title: T.emailChanged, body: T.emailChangedLine, tone: "success" });
      load();
    },
  });
}

/** The whole audit log as one JSON file, a page of rows at a time (DATA-05). */
async function downloadAudit() {
  /** @type {unknown[]} */
  const rows = [];
  let before = "";
  do {
    const page = await api.get(`/api/me/audit?limit=200${before}`);
    if (!page.ok) return failed(page);
    rows.push(...page.value.rows);
    before = page.value.nextId ? `&beforeId=${page.value.nextId}` : "";
  } while (before);
  if (rows.length === 0) return toast({ title: T.auditTitle, body: T.auditEmpty });
  const link = el("a", {
    href: URL.createObjectURL(new Blob([JSON.stringify({ rows }, null, 2)], { type: "application/json" })),
    download: `bloop-audit-${new Date().toISOString().slice(0, 10)}.json`,
  });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}

async function deleteAccount() {
  const answer = await ask({ title: T.deleteAsk, line: T.deleteLine(graceDays), action: T.deleteGo, rose: true });
  if (answer !== null) await settle(await withProof(() => api.call("DELETE", "/api/me", { body: {} })));
}

async function restore() {
  const res = await api.post("/api/me/restore", {});
  if (res.ok) await load();
  else if (/** @type {string} */ (res.error) === "restore_too_late")
    toast({ title: COPY.failTitle, body: T.restoreLate, tone: "error" });
  else failed(res);
}

// Back from a provider: one toast, and the hash is cleared so a reload does not repeat it.
const connected = /^#connect=(ok|failed)$/.exec(location.hash)?.[1];
if (connected) {
  history.replaceState(null, "", location.pathname + location.search);
  if (connected === "ok") toast({ title: T.connected, body: T.connectedLine, tone: "success" });
  else toast({ title: COPY.failTitle, body: T.connectFailed, tone: "error" });
}

focusTitle(byId("title"));
load();
