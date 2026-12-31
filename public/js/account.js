// The account page (/account): the screens that show the member's files now, the email, their public page, the passkeys, the connected
// accounts, the devices, the export, the account activity and deletion. Cheap changes run at once (log out one device); destructive ones ask
// first; a sensitive one answered `reauth_required` shows the one step-up pill and then runs by itself (auth/net.js withProof).

import { action, card, chip, fault, gauge, listRow, message, more, row } from "./auth/cards.js";
import { api, connections } from "./auth/net.js";
import { mountSections } from "./auth/sections.js";
import { deviceIcon, SET } from "./auth/setting-icons.js";
import { FINGERPRINT, MAIL } from "./auth/way.js";
import { afterPaint } from "./core/after-paint.js";
import { ago } from "./core/ago.js";
import { PROVIDER, ACCOUNT as T } from "./core/copy-account.js";
import { byId, el, focusTitle } from "./core/ui.js";
import { CHROME_ICONS } from "./library/chrome-icons.js";
import { clockLabel, dateLabel } from "./shared/date.js";
import { SUPPORT } from "./shared/lines.js";
import { sizeLabel } from "./shared/units.js";

const view = byId("view");
const sections = mountSections([
  ["/help", SET.help, T.help],
  [`mailto:${SUPPORT}`, MAIL, T.mail],
  ["/privacy", SET.lock, T.privacy],
  ["/terms", SET.file, T.terms],
]);
const day = (/** @type {number} */ ms) => dateLabel(ms, { year: true });

/** Whether this browser can make a passkey, asked while the first answers load. */
const probe = import("./core/webauthn.js").then((w) => w.available()).catch(() => false);
let canPasskey = false;
/** The days between asking for a deletion and its purge, as the server reports them. */
let graceDays = 0;

/** What a press does, with its words and its toasts (auth/account-acts.js): asked for once the page is idle, or by the
 * first press, which is then carried out.
 * @type {Promise<typeof import("./auth/account-acts.js")> | undefined} */
let parts;
const acts = () =>
  (parts ??= Promise.all([
    import("./auth/account-acts.js"),
    // Named here so that they come beside it, not after it.
    import("./core/copy-account-acts.js"),
    import("./core/toast.js"),
    import("./auth/notify.js"),
  ]).then(
    ([m]) => {
      m.reloadsWith(load);
      return m;
    },
    (failed) => {
      parts = undefined;
      throw failed;
    },
  ));
afterPaint(() => acts().catch(() => {}));

const sessionRow = (/** @type {any} */ s) =>
  row({
    key: s.id,
    mark: deviceIcon(s.label ?? ""),
    name: s.label ?? T.sessionUnknown,
    line: T.sessionLine(T.sessionMethod(s.method), ago(Date.now(), s.lastSeenAt)),
    chips: [s.current && chip(T.sessionHere, "mint")],
    end: [
      action(T.sessionOut, "account-session-out", () =>
        acts().then((m) => (s.current ? m.leave() : m.endSession(s.id))),
      ),
    ],
  });

const passkeyRow = (/** @type {any} */ p) =>
  row({
    key: p.id,
    mark: deviceIcon(p.name, FINGERPRINT),
    name: p.name,
    line: T.passkeyLine(day(p.createdAt), p.lastUsedAt ? ago(Date.now(), p.lastUsedAt) : null),
    end: [
      more(T.more, p.name, [
        {
          label: T.passkeyRename,
          feature: "account-passkey-rename",
          icon: "pencil",
          run: () => acts().then((m) => m.rename(p)),
        },
        {
          label: T.passkeyRemove,
          feature: "account-passkey-remove",
          icon: "trash-2",
          danger: true,
          run: () => acts().then((m) => m.remove(p)),
        },
      ]),
    ],
  });

/** @param {string} provider */
const logo = (provider) => el("img", { src: `/img/${provider}.svg`, alt: "", width: "20", height: "20" });
const connectionRow = (/** @type {any} */ c) =>
  row({
    key: c.id,
    mark: logo(c.provider),
    name: PROVIDER[c.provider] ?? c.provider,
    line: T.connectionLine(c.email, day(c.createdAt), c.lastUsedAt ? ago(Date.now(), c.lastUsedAt) : null),
    end: [action(T.disconnect, "account-disconnect", () => acts().then((m) => m.unlink(c)))],
  });

/** The screens that show the member's files; none is no card. @returns {Promise<Node[]>} */
async function screens() {
  const res = await api.get("/api/me/screens");
  if (res.ok && res.value.screens.length === 0) return [];
  const part = await import("./auth/screens.js").catch(() => null);
  return part ? [await part.screensCard(res.ok ? res.value.screens : null, showScreens)] : [];
}

let asked = 0;
/** The card of the screens that show their files now; none is no section. @type {Node[]} */
let live = [];
/** Only the newest answer is drawn: a slow older one could show a screen that has ended. */
async function showScreens() {
  const mine = ++asked;
  const cards = await screens();
  if (mine !== asked) return;
  live = cards;
  again();
}
/** Draws the sections from what was read last. */
let again = () => {};

/** The accounts that are connected, then those that can be: none where the site has no provider. @param {{connections: any[], available: string[]}} links */
function connectionRows(links) {
  const linked = new Set(links.connections.map((/** @type {any} */ c) => c.provider));
  return [
    ...links.connections.map(connectionRow),
    ...links.available
      .filter((p) => !linked.has(p))
      .map((p) =>
        row({
          key: p,
          mark: logo(p),
          name: PROVIDER[p] ?? p,
          end: [action(T.connect, `account-connect-${p}`, () => acts().then((m) => m.connect(p)))],
        }),
      ),
  ];
}

/** Every way to log in: the address, the passkeys, the connected accounts. @param {any} account @param {any[]} passkeys @param {{connections: any[], available: string[]}} links */
const wayRows = (account, passkeys, links) => [
  row({
    key: "email",
    mark: MAIL,
    name: account.email,
    end: [action(T.change, "account-email-change", () => acts().then((m) => m.changeEmail()))],
  }),
  ...passkeys.map(passkeyRow),
  // The first one says what it is; a browser that can't make one is offered none.
  ...(canPasskey && passkeys.length === 0
    ? [row({ key: "passkey", mark: FINGERPRINT, name: T.passkey, line: T.passkeysNone })]
    : []),
  ...connectionRows(links),
];

/** @type {HTMLElement | null} */
let pageHost = null;
/** Your Page's card, which draws itself (page/settings.js); no section while public pages are off. */
function pageSettings() {
  if (pageHost) return pageHost;
  const host = el("div", {});
  host.hidden = true;
  pageHost = host;
  // A card that can't be loaded is left out; the rest of Settings stands.
  void import("./page/settings.js")
    .then((m) => m.mountSettings(host))
    .then(() => host.hidden || again())
    .catch(() => {});
  return host;
}

/** @param {any} account @param {any[]} sessions @param {any[]} passkeys @param {{connections: any[], available: string[]}} links */
function render(account, sessions, passkeys, links) {
  // What the library holds is what the archive carries.
  const used = account.quota?.used ?? 0;
  const { fileBytes, decksDay, decksUsed } = account.limits ?? {};
  const total = account.quota?.total ?? 0;
  const page = pageSettings();
  if (account.quota)
    void import("./library/storage.js").then((m) => m.showUsed({ used, reserved: 0, limit: account.quota.total }));
  again = () =>
    sections.draw([
      ...(live.length ? [{ id: "screens", name: T.screens, mark: SET.screen, kids: live }] : []),
      {
        id: "login",
        name: T.waysTitle,
        mark: FINGERPRINT,
        kids: [
          card("c-email", "", [
            ...wayRows(account, passkeys, links),
            ...(canPasskey
              ? [listRow(T.passkeyAdd, "account-passkey-add", () => acts().then((m) => m.addPasskey()))]
              : []),
          ]),
        ],
      },
      {
        id: "devices",
        name: T.sessionsTitle,
        mark: SET.laptop,
        kids: [
          card("c-sessions", "", [
            ...[...sessions].sort((a, b) => Number(b.current) - Number(a.current)).map(sessionRow),
            // Of one device its own Log Out is all of them.
            ...(sessions.length > 1
              ? [listRow(T.sessionOutAll, "account-signout-all", () => acts().then((m) => m.signOutAll()), SET.logOut)]
              : []),
          ]),
        ],
      },
      ...(page.hidden ? [] : [{ id: "page", name: T.page, mark: CHROME_ICONS.globe, kids: [page] }]),
      {
        id: "limits",
        name: T.storageTitle,
        mark: SET.disk,
        kids: [
          card("c-storage", "", [
            row({
              mark: SET.disk,
              name: T.storage,
              line: T.storageLine(sizeLabel(used), sizeLabel(total)),
              end: [total > 0 && gauge(used / total)],
            }),
            // The server counts from midnight UTC; the page says when that is here.
            ...(decksDay
              ? [
                  row({
                    mark: SET.deck,
                    name: T.decks,
                    line: T.decksLine(decksUsed, decksDay, clockLabel(new Date().setUTCHours(24, 0, 0, 0))),
                    end: [decksUsed !== undefined && gauge(decksUsed / decksDay)],
                  }),
                ]
              : []),
            ...(fileBytes
              ? [
                  row({
                    mark: SET.file,
                    name: T.fileMax,
                    end: [el("span", { class: "row-end" }, [sizeLabel(fileBytes)])],
                  }),
                ]
              : []),
          ]),
        ],
      },
      {
        id: "account",
        name: T.dataTitle,
        mark: SET.user,
        kids: [
          card("c-data", "", [
            row({
              mark: SET.download,
              name: T.exportTitle,
              line: T.exportLine(used ? sizeLabel(used) : ""),
              end: [action(T.download, "account-export", () => acts().then((m) => m.exportAll()))],
            }),
            row({
              mark: SET.history,
              name: T.auditTitle,
              line: T.auditLine,
              end: [action(T.download, "account-audit", () => acts().then((m) => m.downloadAudit()))],
            }),
            row({
              mark: SET.trash,
              name: T.deleteTitle,
              line: T.deleteDays(graceDays),
              end: [
                action(T.deleteGo, "account-delete", () => acts().then((m) => m.deleteAccount(graceDays)), "slim rose"),
              ],
            }),
          ]),
        ],
      },
    ]);
  again();
}

/** A member in the deletion grace sees only this, and can cancel it. @param {any} account */
function renderDeleting(account) {
  sections.draw([]);
  return message(view, T.deletingTitle, T.deletingLine(day(account.deleteAfter)), [
    action(T.deletingCancel, "account-restore", () => acts().then((m) => m.restore()), "primary"),
    action(T.sessionOut, "account-session-out", () => acts().then((m) => m.leave()), "secondary"),
  ]);
}

/** A slower, older load draws nothing: it could bring back what was just removed. */
let loads = 0;
/** @returns {Promise<unknown>} */
async function load() {
  const [turn, mine] = [++loads, ++asked];
  const [account, sessions, passkeys, links, shown] = await Promise.all([
    // With the day's count of slides made, which this page alone asks for.
    api.get("/api/me?today"),
    api.get("/api/me/sessions"),
    api.get("/api/me/passkeys"),
    connections(),
    screens(),
  ]);
  if (turn !== loads) return;
  if (!account.ok) return fault(view, account, load, T.title);
  if (!account.value.signedIn) return location.replace("/signin");
  // A member in the deletion grace is refused the others, and needs only the first.
  const deleting = account.value.status === "deleting";
  // The library is shut to them, and opens again with Cancel Deletion.
  byId("back").hidden = deleting;
  graceDays = account.value.deleteGraceDays ?? 0;
  if (deleting) return renderDeleting(account.value);
  if (!(sessions.ok && passkeys.ok && links.ok))
    return fault(view, [sessions, passkeys, links].find((r) => !r.ok) ?? account, load, T.title);
  canPasskey = await probe;
  if (turn !== loads) return;
  if (mine === asked) live = shown;
  render(account.value, sessions.value, passkeys.value, links.value);
}

// Back from a provider or a refused export: the hash is cleared so a reload does not repeat its toast.
const [, from, how = ""] = /^#(connect|export)=(\w+)$/.exec(location.hash) ?? [];
if (from) {
  history.replaceState(null, "", location.pathname + location.search);
  void acts().then((m) => m.cameBack(from, how));
}

// A page left open is behind the room: it asks again when it is looked at.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && !byId("side").hidden) showScreens();
});

focusTitle(byId("title"));
load();
