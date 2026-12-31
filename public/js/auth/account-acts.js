// What a press on Settings does, with its questions and toasts: no part of the first load (account.js asks for it once the
// page is idle, or at the first press).
import { PROVIDER, ACCOUNT as T } from "../core/copy-account.js";
import { ACTS as A } from "../core/copy-account-acts.js";
import { COPY } from "../core/copy-auth.js";
import { ICONS } from "../core/icons.js";
import { solved, toast } from "../core/toast.js";
import { el } from "../core/ui.js";
import { api, connectStart, disconnect, registerOptions, registerPasskey, signOut, withProof } from "./net.js";
import { failed } from "./notify.js";
import { FINGERPRINT, MAIL } from "./way.js";

/** Reads the page again, as account.js does. @type {() => Promise<unknown>} */
let load;
export const reloadsWith = (/** @type {() => Promise<unknown>} */ again) => {
  load = again;
};

/** Back from a provider or a refused export, by the hash account.js read: one toast. @param {string} from @param {string} how */
export function cameBack(from, how) {
  const refused = from === "export" ? A.exportFail[how] : undefined;
  if (refused) toast({ title: refused[0], body: refused[1], tone: "error" });
  else if (from === "connect" && how === "ok") toast({ title: A.connected, body: A.connectedLine, tone: "success" });
  else if (from === "connect") toast({ title: A.connectFailed, body: COPY.tryLine, tone: "error" });
}

/**
 * The question dialog loads on the first tap that needs it.
 * @param {Parameters<typeof import("../core/ask.js").ask>[0]} question
 */
const ask = async (question) => (await import("../core/ask.js")).ask(question);

/** Goes to the provider to prove the account; it comes back to /account#connect=ok or =failed. @param {string} provider */
export async function connect(provider) {
  const started = await withProof(() => connectStart(provider));
  if (started.ok) location.assign(started.value.url);
  else failed(started);
}

/** @param {any} c */
export async function unlink(c) {
  const name = PROVIDER[c.provider] ?? c.provider;
  const answer = await ask({
    title: A.disconnectTitle(name),
    line: A.disconnectLine,
    action: T.disconnect,
    rose: true,
  });
  if (answer !== null) await settle(await withProof(() => disconnect(c.id)));
}

/** Whatever a refused change said, then the page as it now is. @param {{ok: boolean, error?: string, away?: boolean}} res */
async function settle(res) {
  // The proof was put away: nothing was sent, so there is nothing to read again.
  if (res.away) return;
  if (res.ok) solved();
  else failed(res);
  await load();
}

async function loggedOut() {
  await import("../join/old-seat.js").then((m) => m.dropGames()).catch(() => {});
  location.replace("/signin");
}
/** A 401: this browser was logged out already. After any other refusal it still is in, and so the games stay. */
export const leave = async () => {
  const res = await signOut();
  await (res.ok || res.status === 401 ? loggedOut() : failed(res));
};
export const endSession = async (/** @type {string} */ id) =>
  settle(await api.call("DELETE", `/api/me/sessions/${id}`));

export async function signOutAll() {
  const mark = ICONS["shield-check"];
  if ((await ask({ title: `${T.sessionOutAll}?`, line: A.sessionOutAllLine, action: T.sessionOut, mark })) === null)
    return;
  const res = await api.post("/api/me/signout-all", {});
  await (res.ok ? loggedOut() : failed(res));
}

export async function addPasskey() {
  const webauthn = await import("../core/webauthn.js");
  const options = await withProof(registerOptions);
  if (!options.ok) return failed(options);
  const credential = await webauthn.create(options.value.options);
  // A canceled sheet changes nothing and says nothing.
  if (!credential) return;
  const made = await withProof(() => registerPasskey(options.value.challengeId, credential));
  if (made.ok) (await import("./saved.js")).savedHere(credential);
  await settle(made);
}

/** @param {any} p */
export async function rename(p) {
  const field = { label: A.passkeyNameLabel, value: p.name, max: 40 };
  const name = await ask({ title: A.passkeyRenameTitle, action: A.save, field, mark: FINGERPRINT });
  if (name !== null) {
    await settle(await api.call("PATCH", `/api/me/passkeys/${encodeURIComponent(p.id)}`, { body: { name } }));
  }
}

/** @param {any} p */
export async function remove(p) {
  const answer = await ask({
    title: A.passkeyRemoveTitle,
    line: A.passkeyRemoveLine,
    action: T.passkeyRemove,
    rose: true,
  });
  if (answer === null) return;
  await settle(await withProof(() => api.call("DELETE", `/api/me/passkeys/${encodeURIComponent(p.id)}`)));
}

export async function changeEmail() {
  const field = { label: A.emailLabel, max: 320, email: true };
  const address = await ask({ title: A.emailChange, line: A.emailNewLine, action: A.emailSend, field, mark: MAIL });
  if (address === null) return;
  const send = () => withProof(() => api.post("/api/me/email/request", { email: address }));
  const sent = await send();
  if (!sent.ok) return failed(sent);
  const [{ codeDialog }, { mailed }] = await Promise.all([import("./code-entry.js"), import("./rules.js")]);
  const emailed = mailed(sent.value.challengeId, send, (challengeId, code) =>
    withProof(() => api.post("/api/me/email/verify", { challengeId, code })),
  );
  if (!(await codeDialog({ title: A.emailChange, line: address, ...emailed }))) return;
  toast({ title: A.emailChanged, body: A.emailChangedLine, tone: "success" });
  await load();
}

/**
 * The archive's address itself refuses a proof that is not recent, so the page asks first, then goes there. It learns nothing
 * of a download that starts, so one toast covers the wait and the start; a refusal comes back as `#export=`.
 */
export async function exportAll() {
  const { proveFresh } = await import("./stepup.js");
  if (!(await proveFresh())) return;
  toast({ title: A.exportGoing, body: "" });
  el("a", { href: `/api/me/export.zip?k=${crypto.randomUUID()}` }).click();
}

/** The whole audit log as one JSON file, a page of rows at a time (DATA-05). */
export async function downloadAudit() {
  /** @type {unknown[]} */
  const rows = [];
  let before = "";
  do {
    const page = await api.get(`/api/me/audit?limit=200${before}`);
    if (!page.ok) return failed(page);
    rows.push(...page.value.rows);
    before = page.value.nextId ? `&beforeId=${page.value.nextId}` : "";
  } while (before);
  if (rows.length === 0) return toast({ title: A.auditEmpty, body: "" });
  const link = el("a", {
    href: URL.createObjectURL(new Blob([JSON.stringify({ rows }, null, 2)], { type: "application/json" })),
    download: `bloop-audit-${new Date().toISOString().slice(0, 10)}.json`,
  });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}

export async function deleteAccount(/** @type {number} */ graceDays) {
  const answer = await ask({ title: A.deleteAsk, line: A.deleteLine(graceDays), action: T.deleteTitle, rose: true });
  if (answer !== null) await settle(await withProof(() => api.call("DELETE", "/api/me", { body: {} })));
}

export async function restore() {
  const res = await api.post("/api/me/restore", {});
  if (res.ok) await load();
  else if (/** @type {string} */ (res.error) === "restore_too_late")
    toast({ title: A.restoreLate, body: A.restoreLateLine, tone: "error" });
  else failed(res);
}
