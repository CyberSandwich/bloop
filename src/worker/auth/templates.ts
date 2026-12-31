// Every email bloop sends: pure functions from values to {subject, text, html}. Subjects are fixed
// text plus at most a date or a meter kind, never a code or anything a user typed. Each value passes through `oneLine`,
// and the HTML escapes it, so a file name cannot add a header line or markup. Links point only at the configured origin.
import type { LaunchMode } from "../../shared/protocol.ts";
import type { Alert, DigestMessage } from "../spend/breaker.ts";
import { isSwitchName } from "../spend/switches.ts";

export interface Email {
  subject: string;
  text: string;
  html: string;
  /** A mail to an admin about a report, one about child safety marked so: it has an allowance of its own (email.ts). */
  about?: "report" | "child_safety";
}

export interface TemplateConfig {
  /** PUBLIC_ORIGIN: the only host a link may name. */
  origin: string;
  codeTtlSeconds: number;
}

const MAX_VALUE_CHARS = 120;

/**
 * CR, LF, every other control character and every format character (bidi overrides, zero-width spaces) dropped, so a
 * value can neither add a line nor reorder the text around it.
 */
export const stripControls = (value: string): string => value.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, "");

/** One line of at most 120 code points (`stripControls`), cut between code points so no surrogate pair splits. */
function oneLine(value: string): string {
  return [...stripControls(value)].slice(0, MAX_VALUE_CHARS).join("");
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// As on the screens (public/js/shared/date.js): "Dec 2", "Dec 2, 14:05", in UK time.
const DAY = new Intl.DateTimeFormat("en-US", { day: "numeric", month: "short", timeZone: "Europe/London" });
const TIME = new Intl.DateTimeFormat("en-US", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "Europe/London",
});
const formatDay = (ms: number): string => DAY.format(ms);
const formatTime = (ms: number): string => TIME.format(ms);

/** A paragraph: plain text, or a code line whose code is its own node in the HTML. */
type Para = string | { code: string; after: string };

const host = (c: Pick<TemplateConfig, "origin">) => new URL(c.origin).host;
const minutes = (c: TemplateConfig) => Math.round(c.codeTtlSeconds / 60);

export function render(c: Pick<TemplateConfig, "origin">, subject: string, paras: Para[]): Email {
  const all: Para[] = [...paras, `Bloop · ${host(c)}. Reply to this email to reach a person.`];
  const text = all.map((p) => (typeof p === "string" ? p : `${p.code}${p.after}`)).join("\n\n");
  const origin = escapeHtml(c.origin);
  const link = (escaped: string) =>
    escaped.replace(new RegExp(`${origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:/[^\\s<]*)?`, "g"), (url) => {
      const href = url.replace(/[.,]$/, "");
      return `<a href="${href}">${href}</a>${url.slice(href.length)}`;
    });
  const body = all
    .map((p) =>
      typeof p === "string"
        ? `<p>${link(escapeHtml(p))}</p>`
        : `<p><span style="font-size:28px;font-weight:600;letter-spacing:4px">${escapeHtml(p.code)}</span>${escapeHtml(p.after)}</p>`,
    )
    .join("");
  const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;font-size:16px;line-height:1.5">${body}</body></html>`;
  return { subject, text, html };
}

const preheader = (c: TemplateConfig) => `Your Bloop code is inside. Enter it only at ${host(c)}.`;
const ignoreLine = "Didn't ask for it? You can ignore this email. Nobody can log in without the code.";

/** A code to log in, to sign up or for an invite, under a name that fits all three. Line 1 is the preheader, line 2 the code unspaced, for mail apps' code detection. */
export const signinCode = (v: { code: string }, c: TemplateConfig): Email =>
  render(c, "Your Bloop Code", [
    preheader(c),
    { code: oneLine(v.code), after: ` is your code. It works for ${minutes(c)} minutes.` },
    ignoreLine,
  ]);

export const reauthCode = (v: { code: string }, c: TemplateConfig): Email =>
  render(c, "Your Bloop Confirmation Code", [
    preheader(c),
    { code: oneLine(v.code), after: ` is your code to confirm it's you. It works for ${minutes(c)} minutes.` },
    `Didn't ask for it? Someone may be using your account. Log in at ${host(c)}/settings and choose Log Out Everywhere.`,
  ]);

/** To the new address of an email change. */
export const emailChangeCode = (v: { code: string }, c: TemplateConfig): Email =>
  render(c, "Confirm Your New Email for Bloop", [
    preheader(c),
    {
      code: oneLine(v.code),
      after: ` is your code to move your Bloop account to this address. It works for ${minutes(c)} minutes.`,
    },
    ignoreLine,
  ]);

/** To the old address of an email change, with the revert link. */
export const emailChanged = (v: { newMasked: string; token: string; revertDays: number }, c: TemplateConfig): Email =>
  render(c, "Your Bloop Email Was Changed", [
    `Your Bloop account now logs in with ${oneLine(v.newMasked)}.`,
    "Was this you? Then there's nothing to do.",
    `If it wasn't, change it back within ${v.revertDays} days: ${c.origin}/signin#revert=${oneLine(v.token)}`,
    "Changing it back logs out every device.",
  ]);

/** To the old address after a revert. */
export const emailBack = (_v: Record<string, never>, c: TemplateConfig): Email =>
  render(c, "Your Bloop Email Is Back", [
    `Your Bloop account logs in with this address again, and every device was logged out. Every passkey on the account was removed, so add yours again after you log in. Log in at ${host(c)}/signin.`,
  ]);

/** To the old address when an admin moved the account: no link back, since another person may hold this mailbox now. */
export const emailMovedAway = (v: { newMasked: string }, c: TemplateConfig): Email =>
  render(c, "Your Bloop Email Was Changed", [
    `An administrator moved your Bloop account to ${oneLine(v.newMasked)}, and every device was logged out.`,
    "If you didn't ask for this, reply to this email.",
  ]);

/** To the new address of an admin's change. */
export const emailMovedHere = (v: { suspended: boolean }, c: TemplateConfig): Email =>
  render(c, "Your Bloop Account Moved Here", [
    "Your Bloop account now logs in with this address. Every device was logged out and every passkey removed.",
    ...(v.suspended ? [] : [`Log in at ${host(c)}/signin.`]),
  ]);

/** The sections a mail relies on, in the Terms each launch mode shows (content/terms.md). */
const SECTIONS = {
  preview: { file: "7.3", account: "7.4" },
  open: { file: "8.3", account: "8.4" },
} as const;
const rule = (about: "file" | "account", mode: LaunchMode, c: TemplateConfig): string => {
  const section = SECTIONS[mode][about];
  return `The rule behind it is section ${section} of the Terms: ${c.origin}/terms#${section}`;
};

/** How to appeal: a plain reply does (Terms, Reports, Removal and Suspension). */
const appeal = "If you think that's wrong, reply to this email and say why. A person looks at it again.";

/** To a member whose account an admin suspended (Terms 7.5). The admin's own note stays in the log. */
export const suspendedByAdmin = (v: { mode: LaunchMode }, c: TemplateConfig): Email =>
  render(c, "Your Bloop Account Is Suspended", [
    "Bloop suspended your account. While it is suspended you can't log in, present or upload. Your files stay in your library.",
    rule("account", v.mode, c),
    appeal,
  ]);

/** To the owner of a file an admin disabled after a report (Terms 7.5). Who reported it is never said. */
export const fileDisabled = (v: { name: string; mode: LaunchMode }, c: TemplateConfig): Email =>
  render(c, "A File of Yours Was Disabled", [
    `Bloop disabled "${oneLine(v.name)}" after a report. It can't be shown, opened or exported. Your other files stay as they are.`,
    rule("file", v.mode, c),
    appeal,
  ]);

/** When an admin started the deletion for a member who could not. */
export const closedByAdmin = (
  v: { deleteAfter: number; blocked: boolean; mode: LaunchMode },
  c: TemplateConfig,
): Email =>
  render(c, `Your Bloop Account Will Be Deleted on ${formatDay(v.deleteAfter)}`, [
    `An administrator closed your Bloop account. Your files, library and history are deleted on ${formatDay(v.deleteAfter)}, except for any copy kept as evidence.`,
    ...(v.blocked
      ? [rule("account", v.mode, c), appeal]
      : [`To keep it, log in at ${host(c)}/signin before then and choose Cancel Deletion.`]),
  ]);

export const invite = (v: { email: string; token: string; expiresAt: number }, c: TemplateConfig): Email =>
  render(c, "You're Invited to Bloop", [
    `Early access to Bloop for ${oneLine(v.email)}.`,
    "Bloop puts your files on the room screen from your phone. The screen never gets your account.",
    `Accept Invite: ${c.origin}/invite#t=${oneLine(v.token)}`,
    `The invite works until ${formatDay(v.expiresAt)}. It's for this address only, so your log-in code comes here too.`,
    "Before your lecture: add your slides on your computer, look through them once, and keep a copy on a stick.",
  ]);

/** To every admin (AUTH-21): an invite was created, resent or revoked, and for which address. No link, no token. */
export const inviteNotice = (
  v: { action: "created" | "resent" | "revoked"; email: string; at: number },
  c: TemplateConfig,
): Email =>
  render(c, "A Bloop Invite Was Changed", [
    `An invite for ${oneLine(v.email)} was ${v.action} at ${formatTime(v.at)}.`,
    `Wasn't you or another admin? Log in at ${host(c)}/admin and revoke it, and check the log-in methods on your account.`,
  ]);

/** Passkey registration's notice. No passkey name: the mail carries nothing the member typed. */
export const passkeyAdded = (v: { label: string; at: number }, c: TemplateConfig): Email =>
  render(c, "A Passkey Was Added to Your Bloop Account", [
    `A passkey was added to your Bloop account on ${oneLine(v.label)} at ${formatTime(v.at)}.`,
    `Was this you? Then there's nothing to do. If it wasn't, log in at ${host(c)}/settings, remove it, and choose Log Out Everywhere.`,
  ]);

/** A provider sign-in was connected from the account page (AUTH-25). `provider` is a fixed name, never a typed one. */
export const signInConnected = (v: { provider: string; label: string; at: number }, c: TemplateConfig): Email =>
  render(c, `${oneLine(v.provider)} Was Connected to Your Bloop Account`, [
    `${oneLine(v.provider)} can now log in to your Bloop account. It was connected on ${oneLine(v.label)} at ${formatTime(v.at)}.`,
    `Was this you? Then there's nothing to do. If it wasn't, log in at ${host(c)}/settings, disconnect it, and choose Log Out Everywhere.`,
  ]);

/** To the member who asked to delete the account. */
export const deletionScheduled = (v: { deleteAfter: number }, c: TemplateConfig): Email =>
  render(c, `Your Bloop Account Will Be Deleted on ${formatDay(v.deleteAfter)}`, [
    `You asked to delete your Bloop account. Your files, library and history are deleted on ${formatDay(v.deleteAfter)}, except for any copy kept as evidence.`,
    `Changed your mind? Log in at ${host(c)}/signin before then and choose Cancel Deletion.`,
  ]);

/** To an inactive member, before the retention job deletes the account. */
export const inactivityWarning = (v: { months: number; deleteAfter: number }, c: TemplateConfig): Email =>
  render(c, `Your Bloop Account Will Be Deleted on ${formatDay(v.deleteAfter)}`, [
    `Your Bloop account hasn't been used for ${v.months} months, so it and its files are deleted on ${formatDay(v.deleteAfter)}, except for any copy kept as evidence.`,
    `To keep it, log in at ${host(c)}/signin before then.`,
  ]);

/** To the address of an account the purge just deleted. */
export const accountDeleted = (v: { deletedAt: number; backupDays: number }, c: TemplateConfig): Email =>
  render(c, "Your Bloop Account Was Deleted", [
    `Your Bloop account and its files were deleted on ${formatDay(v.deletedAt)}, except for any copy kept as evidence. Backup copies are gone ${v.backupDays} days after that.`,
    "Thank you for trying Bloop.",
  ]);

/** What an admin opens first, said in the subject. */
const URGENT: Readonly<Record<string, string>> = { "child safety": "Child Safety", "intimate image": "Intimate Image" };

/** To the admin, when a report arrives: no detail and no file name, so the alert holds nothing the reporter typed. */
export const newReport = (
  v: { category: string; at: number; open: number; noCopy?: boolean; ordinaryFull?: boolean },
  c: TemplateConfig,
): Email => ({
  ...render(c, URGENT[v.category] ? `Urgent Bloop Report: ${URGENT[v.category]}` : "New Bloop Report", [
    `A ${oneLine(v.category)} report arrived at ${formatTime(v.at)}. ${v.open} open in all; other reports in the next 10 minutes may not be mailed; child safety and intimate image reports are. Open ${c.origin}/admin#reports.`,
    ...(v.noCopy ? ["No copy could be kept. Use Hold now, while the file is on the Screen."] : []),
    ...(v.ordinaryFull ? ["Storage for the copies of ordinary reports is full."] : []),
  ]),
  about: v.category === "child safety" ? "child_safety" : "report",
});

/** To the admin, in place of the report mails past their allowance: one for however many there are. */
export const moreReports = (open: { childSafety: number; other: number }, c: TemplateConfig): Email => {
  const counts = open.childSafety > 0 ? `${open.childSafety} Child Safety, ${open.other} Other` : `${open.other}`;
  return render(c, `Bloop Reports Open: ${counts}`, [
    `More mails about reports are held back for now. Every report is kept: open ${c.origin}/admin#reports.`,
  ]);
};

/** To the admin, once a day while open reports have had no mail: held back by a limit, or one that never went. */
export const untoldReports = (untold: { childSafety: number; other: number }, c: TemplateConfig): Email => {
  const { childSafety, other } = untold;
  const counts = childSafety > 0 ? `${childSafety} Child Safety, ${other} Other` : `${other}`;
  return render(c, `Bloop Reports Waiting: ${counts}`, [
    `No mail has told you about these open reports yet. Read them at ${c.origin}/admin#reports.`,
  ]);
};

/** To the admin: a copy for a report or a Hold failed. It names the report's reference and nothing else. */
export const copyFailed = (v: { reportId: string | null; lost: boolean }, c: TemplateConfig): Email => {
  const what = v.reportId ? `report ${oneLine(v.reportId)}` : "a Hold on an Account";
  const email = render(c, "Bloop Copy Failed", [
    v.lost
      ? `No copy was made for ${what} and the original is gone, so nothing is held.`
      : `The copy for ${what} failed and is being tried again. Open ${c.origin}/admin#reports and use Hold now: a guest's file is deleted within hours.`,
  ]);
  return { ...email, about: "report" };
};

const numberLines = (v: Record<string, unknown>): string[] =>
  Object.entries(v).flatMap(([key, value]) =>
    typeof value === "number" && Number.isFinite(value)
      ? [`${oneLine(key).replace(/[^A-Za-z0-9_]/g, "")}: ${value}`]
      : [],
  );

/** An identifier from the breaker: lowercase letters, digits and `_` only, whatever the field held. */
const ident = (value: unknown): string => (typeof value === "string" ? oneLine(value).replace(/[^a-z0-9_]/g, "") : "");

/**
 * To the admin, from the spend breaker: the kind, the rule, each switch it flipped (a known switch name only) with its
 * new value, and the numbers under `readings`; any other field is dropped.
 */
export const spendAlert = (
  v: Pick<Alert, "kind" | "rule" | "switch" | "value" | "flips" | "readings">,
  c: Pick<TemplateConfig, "origin">,
): Email => {
  const kind = ident(v.kind);
  const rule = ident(v.rule);
  const flips = [...(v.flips ?? []), ...(v.switch ? [{ switch: v.switch, value: v.value ?? "" }] : [])]
    .filter((f) => isSwitchName(f.switch))
    .map((f) => `${f.switch} set to ${ident(f.value)}`);
  const switches = [...new Set(flips)];
  return render(c, `Bloop Spend: ${kind}`, [
    `Spend alert: ${kind}.`,
    ...(rule ? [`Rule: ${rule}.`] : []),
    ...(switches.length > 0 ? [`Switches: ${switches.join(", ")}.`] : []),
    ...numberLines(v.readings),
  ]);
};

/** To the admin, the breaker's Monday digest: spend/report.ts builds its text from numbers and fixed labels only. */
export const spendDigest = (v: Pick<DigestMessage, "subject" | "text">, c: Pick<TemplateConfig, "origin">): Email =>
  render(
    c,
    oneLine(v.subject),
    v.text.split("\n").filter((line) => line.trim() !== ""),
  );
