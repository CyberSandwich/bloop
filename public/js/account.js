// The account page (/account): the screens that show the member's files now, the email, their public page, the passkeys, the connected
// accounts, the devices, the export, the account activity and deletion. Cheap changes run at once (log out one device); destructive ones ask
// first; a sensitive one answered `reauth_required` shows the one step-up pill and then runs by itself (auth/net.js withProof).

import { action, card, chip, fault, note, redraw, row } from "./auth/cards.js";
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
import { solved, toast } from "./core/toast.js";
import { byId, el, focusTitle, setText } from "./core/ui.js";
import { dateLabel } from "./shared/date.js";
import { SUPPORT } from "./shared/errors.js";
import { sizeLabel } from "./shared/units.js";

/** The question dialog loads on the first tap that needs it: the first load carries only the first paint. @param {Parameters<typeof import("./core/ask.js").ask>[0]} question */
const ask = async (question) => (await import("./core/ask.js")).ask(question);

const [live, view] = [byId("live"), byId("view")];
const day = (/** @type {number} */ ms) => dateLabel(ms, { year: true });

/** Whether this browser can make a passkey, asked while the first answers load. */
const probe = import("./core/webauthn.js").then((w) => w.available()).catch(() => false);
let canPasskey = false;
/** The days between asking for a deletion and its purge, as the server reports them. */
let graceDays = 0;

const sessionRow = (/** @type {any} */ s) =>
  row({
    key: s.id,
    name: s.label ?? T.sessionUnknown,
    line: T.sessionLine(T.sessionMethod(s.method), ago(Date.now(), s.lastSeenAt)),
    chips: [s.current && chip(T.sessionHere, "mint")],
    end: [action(T.sessionOut, "account-session-out", () => (s.current ? leave() : endSession(s.id)))],
  });

const passkeyRow = (/** @type {any} */ p) =>
  row({
    key: p.id,
    name: p.name,
    line: T.passkeyLine(day(p.createdAt), p.lastUsedAt ? ago(Date.now(), p.lastUsedAt) : null),
    end: [
      action(T.passkeyRename, "account-passkey-rename", () => rename(p)),
      action(T.passkeyRemove, "account-passkey-remove", () => remove(p)),
    ],
  });

const connectionRow = (/** @type {any} */ c) =>
  row({
    key: c.id,
    name: PROVIDER[c.provider] ?? c.provider,
    line: T.connectionLine(c.email, day(c.createdAt), c.lastUsedAt ? ago(Date.now(), c.lastUsedAt) : null),
    end: [action(T.disconnect, "account-disconnect", () => unlink(c))],
  });

/** A card's own buttons, under its rows. @param {HTMLElement[]} buttons */
const buttons = (...buttons) => (buttons.length ? [el("div", { class: "actions" }, buttons)] : []);

/** The screens that show the member's files; none is no card. @returns {Promise<Node[]>} */
async function screens() {
  const res = await api.get("/api/me/screens");
  if (res.ok && res.value.screens.length === 0) return [];
  const part = await import("./auth/screens.js").catch(() => null);
  return part ? [await part.screensCard(res.ok ? res.value.screens : null, showScreens)] : [];
}

let asked = 0;
/** Only the newest answer is drawn: a slow older one could show a screen that has ended. */
async function showScreens() {
  const mine = ++asked;
  const cards = await screens();
  if (mine === asked) redraw(live, cards);
}

/** The card exists only where a provider is set up or a link remains, so a site with none looks as it did. @param {{connections: any[], available: string[]}} links */
function connectionsCard(links) {
  if (links.available.length === 0 && links.connections.length === 0) return [];
  const linked = new Set(links.connections.map((/** @type {any} */ c) => c.provider));
  return [
    card("c-connections", T.connectionsTitle, [
      ...(links.connections.length > 0 ? links.connections.map(connectionRow) : [note(T.connectionsNone)]),
      ...buttons(
        ...links.available
          .filter((p) => !linked.has(p))
          .map((p) => action(T.connect(PROVIDER[p] ?? p), `account-connect-${p}`, () => connect(p), "secondary")),
      ),
    ]),
  ];
}

/**
 * The way to the member's public page. The server knows no such address while public pages are off, and then there is no card.
 * @param {{address: string | null, on: boolean, publishing: string} | null} page
 */
function pageCard(page) {
  if (!page) return [];
  const go = el("a", { class: "btn secondary text", href: "/page", "data-feature": "account-page" }, [
    page.address ? T.pageOpen : T.pageMake,
  ]);
  const shown = page.on && page.publishing === "on";
  const face = page.address
    ? {
        name: page.address.replace(/^https:\/\//, ""),
        chips: [shown ? chip(T.pageOn, "mint") : chip(T.pageOff)],
      }
    : { name: T.pageNone, line: T.pageNoneLine };
  return [card("c-page", T.pageTitle, [row({ ...face, end: [go] })])];
}

/**
 * @param {any} account @param {any[]} sessions @param {any[]} passkeys @param {{connections: any[], available: string[]}} links
 * @param {Parameters<typeof pageCard>[0]} page
 */
function render(account, sessions, passkeys, links, page) {
  // What the library holds is what the archive carries.
  const used = account.quota?.used ?? 0;
  redraw(view, [
    card("c-email", T.emailTitle, [
      row({ key: "email", name: account.email, end: [action(T.change, "account-email-change", changeEmail)] }),
    ]),
    ...pageCard(page),
    card("c-passkeys", T.passkeysTitle, [
      ...(passkeys.length > 0 ? passkeys.map(passkeyRow) : [note(canPasskey ? T.passkeysNone : T.passkeyOff)]),
      ...buttons(...(canPasskey ? [action(T.passkeyAdd, "account-passkey-add", addPasskey, "secondary")] : [])),
    ]),
    ...connectionsCard(links),
    card("c-sessions", T.sessionsTitle, [
      ...[...sessions].sort((a, b) => Number(b.current) - Number(a.current)).map(sessionRow),
      ...buttons(action(T.sessionOutAll, "account-signout-all", signOutAll, "secondary")),
    ]),
    card("c-data", T.dataTitle, [
      row({
        name: T.exportTitle,
        line: T.exportLine(used ? sizeLabel(used) : ""),
        end: [action(T.download, "account-export", exportAll)],
      }),
      row({ name: T.auditTitle, line: T.auditLine, end: [action(T.download, "account-audit", downloadAudit)] }),
    ]),
    card("c-delete", T.deleteTitle, [
      note(T.deleteLine(graceDays)),
      ...buttons(action(T.deleteTitle, "account-delete", deleteAccount, "rose")),
    ]),
  ]);
}

/** A member in the deletion grace sees only this, and can cancel it. @param {any} account */
function renderDeleting(account) {
  redraw(view, [
    card("c-deleting", T.deletingTitle, [
      note(T.deletingLine(day(account.deleteAfter))),
      ...buttons(
        action(T.deletingCancel, "account-restore", restore, "primary"),
        action(T.sessionOut, "account-session-out", leave, "secondary"),
      ),
    ]),
  ]);
}

/** @returns {Promise<unknown>} */
async function load() {
  const mine = ++asked;
  const [account, sessions, passkeys, links, page, shown] = await Promise.all([
    me(),
    api.get("/api/me/sessions"),
    api.get("/api/me/passkeys"),
    connections(),
    api.get("/api/page"),
    screens(),
  ]);
  if (!account.ok) return fault(view, account, load, T.title);
  if (!account.value.signedIn) return location.replace("/signin");
  // A member in the deletion grace is refused the others, and needs only the first.
  const deleting = account.value.status === "deleting";
  // The address stands in its own card; only a deletion, which has no such card, names it over the page.
  byId("line").hidden = !deleting;
  // The library is shut to them, and opens again with Cancel Deletion.
  byId("library").hidden = deleting;
  setText(byId("line"), T.signedInAs(account.value.email ?? ""));
  graceDays = account.value.deleteGraceDays ?? 0;
  if (deleting) {
    renderDeleting(account.value);
    return live.replaceChildren();
  }
  if (!(sessions.ok && passkeys.ok && links.ok))
    return fault(view, [sessions, passkeys, links].find((r) => !r.ok) ?? account, load, T.title);
  canPasskey = await probe;
  render(account.value, sessions.value, passkeys.value, links.value, page.ok ? page.value : null);
  if (mine === asked) redraw(live, shown);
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
  if (res.ok) solved();
  else failed(res);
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
  if (credential) await settle(await withProof(() => registerPasskey(options.value.challengeId, credential)));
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
  let changed = false;
  codeDialog({
    title: T.emailChange,
    submit: (code) => withProof(() => api.post("/api/me/email/verify", { challengeId: id, code })),
    resend: async () => {
      const again = await send();
      if (again.ok) id = again.value.challengeId;
      return again;
    },
    done: () => {
      changed = true;
    },
  });
  // The dialog it just opened is the open one, and its own close listener runs first, so `changed` is set.
  await new Promise((closed) =>
    document.querySelector("dialog[open]")?.addEventListener("close", closed, { once: true }),
  );
  if (!changed) return;
  toast({ title: T.emailChanged, body: T.emailChangedLine, tone: "success" });
  await load();
}

/**
 * The archive's address itself refuses a proof that is not recent, so the page asks first, then goes there. It learns nothing
 * of a download that starts, so one toast covers the wait and the start; a refusal comes back as `#export=`.
 */
async function exportAll() {
  const { proveFresh } = await import("./auth/stepup.js");
  if (!(await proveFresh())) return;
  toast({ title: T.exportGoing, body: "" });
  el("a", { href: `/api/me/export.zip?k=${crypto.randomUUID()}` }).click();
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
  if (rows.length === 0) return toast({ title: T.auditEmpty, body: "" });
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
    toast({ title: T.restoreLate, body: T.restoreLateLine, tone: "error" });
  else failed(res);
}

// Back from a provider or a refused export: one toast, and the hash is cleared so a reload does not repeat it.
const [, from, how = ""] = /^#(connect|export)=(\w+)$/.exec(location.hash) ?? [];
const refused = from === "export" ? T.exportFail[how] : undefined;
if (from) history.replaceState(null, "", location.pathname + location.search);
if (refused) toast({ title: refused[0], body: refused[1], tone: "error" });
else if (from === "connect" && how === "ok") toast({ title: T.connected, body: T.connectedLine, tone: "success" });
else if (from === "connect") toast({ title: T.connectFailed, body: COPY.tryLine, tone: "error" });

// A page left open is behind the room: it asks again when it is looked at.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && view.querySelector("#c-email")) showScreens();
});

focusTitle(byId("title"));
// The last line stands under whatever the page came to show, a fault too.
load().then(() => {
  const foot = byId("foot");
  foot.prepend(el("a", { href: `mailto:${SUPPORT}` }, [T.mail]));
  foot.hidden = false;
});
