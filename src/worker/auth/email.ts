// The one way mail leaves bloop: the `email` switch, then the spend takes, then the Email Service binding,
// all inside ctx.waitUntil so no response waits on mail or reveals by its timing whether mail was sent (AUTH-10).
import { z } from "zod";
import { type AccountConfig, accountVars } from "../config/account.ts";
import { coreVars, isLocalOrigin } from "../config/core.ts";
import type { Config } from "../config.ts";
import type { Env } from "../env.ts";
import { hmacHex } from "../ids.ts";
import { readSettings } from "../settings.ts";
import { deliveryClaims, logNotify, type Notify } from "../spend/breaker.ts";
import { capOverridesOf } from "../spend/caps.ts";
import type { Spend } from "../spend/client.ts";
import { spendFor } from "../spend/guard.ts";
import { effectiveAll } from "../spend/switches.ts";
import { directoryStub } from "../stubs.ts";
import { dbOf } from "./db.ts";
import { emailSet, normalizeEmail } from "./email-norm.ts";
import { type Email, moreReports, spendAlert, spendDigest, type TemplateConfig } from "./templates.ts";

/** A rendered email and its one recipient. `codeScope` (the network hash) marks a code request, which also takes `email_code`. */
interface Message extends Email {
  to: string;
  codeScope?: string;
  /** The address has no account: the send counts on the month's share of people with none. */
  stranger?: boolean;
  /**
   * The old address's way back from a change (AUTH-14): the day's first to an address leaves though it or the members have
   * had their mails, and only such a notice uses that up. The next one counts like any other mail.
   */
  wayBack?: boolean;
  /** To an address somebody typed into the report form: a few a day, whoever types it. */
  thanks?: boolean;
  /** Run once the service has taken this mail, never for one refused or held back. */
  delivered?: () => Promise<unknown>;
}

/** The `email` switch (seam: spend): admin_only mails ADMIN_EMAILS recipients only. */
type EmailSwitch = "on" | "admin_only" | "off";

/** The Email Service binding (env.EMAIL) as mail calls it. */
export interface Sender {
  send(message: { to: string; from: string; subject: string; text: string; html: string }): Promise<unknown>;
}

interface WaitUntil {
  waitUntil(promise: Promise<unknown>): void;
}

interface MailDeps {
  account: Pick<AccountConfig, "emailFrom" | "adminEmails" | "devMailbox">;
  sender: Sender | undefined;
  /** The email meters fail open, within a per-isolate cap, while their guard is unreachable (spend/client.ts). */
  spend: Pick<Spend, "take">;
  emailSwitch: EmailSwitch;
  /** Notes whether the service took a mail, for the health answer. Never throws. */
  note: (ok: boolean) => Promise<void>;
}

/** What admitting one message needs beside delivering it. */
interface AdmitDeps extends MailDeps {
  /** The scope an admin's report mails are counted under: a hash, so the guard holds no address. */
  scopeOf: (address: string) => Promise<string>;
  /** The mail that stands for the report mails past their allowance. */
  moreReports: () => Promise<Email>;
}

/** The name mail's results are noted under (do/directory.ts `noteRun`). */
export const MAIL_RUN = "mail";

const noteMail =
  (env: Pick<Env, "DIRECTORY" | "PUBLIC_ORIGIN">): MailDeps["note"] =>
  (ok) =>
    directoryStub(env)
      .noteRun(MAIL_RUN, ok)
      .catch(() => log({ evt: "email", kind: "note_failed" }));

/**
 * The refusals that are about one address and not the service (Email Service error codes, read 2026-12-22). Every other
 * code is about the service, one not known here included.
 */
const ADDRESS_FAULTS: ReadonlySet<unknown> = new Set([
  "E_RECIPIENT_SUPPRESSED",
  "E_DELIVERY_FAILED",
  "E_VALIDATION_ERROR",
]);

function switchAllows(deps: Pick<MailDeps, "account" | "emailSwitch">, to: string): boolean {
  if (deps.emailSwitch === "off") return false;
  if (deps.emailSwitch === "on") return true;
  const norm = normalizeEmail(to);
  return !!norm && deps.account.adminEmails.has(norm);
}

/**
 * What to send for a report mail: itself within the admin's allowance, past it one that says more are waiting, or
 * nothing once that one has gone. `email` bounds it too.
 */
async function withinReportAllowance(deps: AdmitDeps, message: Message): Promise<Message | null> {
  const scope = await deps.scopeOf(message.to);
  const own = await deps.spend.take("report_mail", 1, scope);
  if (own.ok || own.reason !== "cap_hit") return message;
  const held = await deps.spend.take("report_mail_held", 1, await deps.scopeOf(`${message.to}\n${message.text}`));
  if (!held.ok && held.reason === "cap_hit") return null;
  // Child safety has its own, so the first one held back is told at once whatever was announced before it.
  const meter = message.about === "child_safety" ? "report_mail_more_child" : "report_mail_more";
  const more = await deps.spend.take(meter, 1, scope);
  return more.ok ? { to: message.to, ...(await deps.moreReports()) } : null;
}

/** Whether an address that is no admin's may have one more today. A guard that is out of reach leaves it to `email`. */
async function withinMemberShare(deps: AdmitDeps, norm: string): Promise<boolean> {
  if (deps.account.adminEmails.has(norm)) return true;
  const own = await deps.spend.take("mail_address", 1, await deps.scopeOf(norm));
  if (!own.ok && own.reason === "cap_hit") return false;
  const all = await deps.spend.take("mail_members", 1);
  return all.ok || all.reason !== "cap_hit";
}

/** The mail to send, or null. It is `message` itself unless a report mail was past its allowance. */
async function admit(deps: AdmitDeps, message: Message): Promise<Message | null> {
  const norm = normalizeEmail(message.to);
  if (norm === null || !switchAllows(deps, message.to)) return null;
  if (message.thanks && !(await deps.spend.take("report_thanks", 1, await deps.scopeOf(norm))).ok) return null;
  if (message.codeScope !== undefined) {
    // Codes to people nobody knows are counted apart, so they cannot use up what everyone else there may be mailed.
    const scope = message.stranger ? `stranger:${message.codeScope}` : message.codeScope;
    if (!(await deps.spend.take("email_code", 1, scope)).ok) return null;
  }
  if (message.stranger && !(await deps.spend.take("stranger_mail", 1)).ok) return null;
  const first = message.wayBack && (await deps.spend.take("mail_way_back", 1, await deps.scopeOf(norm))).ok;
  if (!first && !(await withinMemberShare(deps, norm))) return null;
  const send = message.about ? await withinReportAllowance(deps, message) : message;
  return send && (await deps.spend.take("email", 1)).ok ? send : null;
}

export interface DevMail {
  to: string;
  subject: string;
  text: string;
  at: number;
}

/** Local only (DEV_MAILBOX, which config refuses on a deployed origin): the newest mail, oldest dropped first. */
const DEV_MAILBOX_CAP = 50;
const devMailbox: DevMail[] = [];

export const readDevMailbox = (to?: string): DevMail[] =>
  devMailbox.filter((m) => to === undefined || m.to === to).map((m) => ({ ...m }));

export const clearDevMailbox = (): void => {
  devMailbox.length = 0;
};

const log = (fields: Record<string, string>) => console.log(JSON.stringify(fields));

/**
 * True when the message was handed over. Never throws: errors are logged by code only, never with the address, and a
 * suppressed recipient is the unknown-address case.
 */
async function deliver(
  { account, sender, note }: Pick<MailDeps, "account" | "sender" | "note">,
  m: Message,
  now: number,
): Promise<boolean> {
  if (account.devMailbox) {
    devMailbox.push({ to: m.to, subject: m.subject, text: m.text, at: now });
    if (devMailbox.length > DEV_MAILBOX_CAP) devMailbox.shift();
    return true;
  }
  if (!sender) {
    log({ evt: "email", kind: "no_binding" });
    await note(false);
    return false;
  }
  try {
    await sender.send({ to: m.to, from: account.emailFrom, subject: m.subject, text: m.text, html: m.html });
    await note(true);
    return true;
  } catch (e) {
    const code = (e as { code?: unknown } | null)?.code;
    if (code === "E_RECIPIENT_SUPPRESSED") log({ evt: "email_suppressed" });
    else log({ evt: "email", kind: "send_failed", code: typeof code === "string" ? code : "error" });
    if (!ADDRESS_FAULTS.has(code)) await note(false);
    return false;
  }
}

/**
 * Queues one email. Resolves to whether it was admitted (a valid address, the switch and spend), never to whether it
 * was delivered, so a caller may await it (an invite's `mailed`) or ignore it (a code request, which must not wait).
 * A refusal sends nothing and is not an error.
 */
function mail(deps: AdmitDeps, ctx: WaitUntil, message: Message, now: number = Date.now()): Promise<boolean> {
  const admitted = admit(deps, message).catch(() => {
    log({ evt: "email", kind: "admit_failed" });
    return null;
  });
  ctx.waitUntil(
    admitted.then(async (send) => {
      // Whether a mail left, which a job reads (library/wiring.ts sendNow).
      const left = !!send && (await deliver(deps, send, now));
      // A mail sent in this one's place tells nothing about this one.
      if (left && send === message) await message.delivered?.();
      return left;
    }),
  );
  return admitted.then((send) => send === message);
}

export type Mailer = (message: Message) => Promise<boolean>;

/** The reports waiting in /admin, child safety apart. */
async function openReports(env: Pick<Env, "DB">): Promise<{ childSafety: number; other: number }> {
  const row = await dbOf(env.DB)
    .prepare(
      `SELECT count(*) FILTER (WHERE category = 'child_safety') AS childSafety,
              count(*) FILTER (WHERE category != 'child_safety') AS other
         FROM report WHERE status = 'open'`,
    )
    .first<{ childSafety: number; other: number }>();
  return row ?? { childSafety: 0, other: 0 };
}

/** The request's mailer: the `email` switch and the spend client are read once, then each message goes through `mail`. */
export async function mailerFor(env: Env, config: Config, ctx: WaitUntil): Promise<Mailer> {
  const settings = await readSettings(env);
  const deps: AdmitDeps = {
    scopeOf: (address) => hmacHex(config.hashPepper, address),
    moreReports: async () => moreReports(await openReports(env), templateConfig(config)),
    account: config.account,
    sender: env.EMAIL as unknown as Sender | undefined,
    spend: spendFor(env, () => capOverridesOf(settings)),
    emailSwitch: effectiveAll(env as unknown as Record<string, unknown>, settings).email as EmailSwitch,
    note: noteMail(env),
  };
  return (message) => mail(deps, ctx, message);
}

/** Every ADMIN_EMAILS address gets this one message (AUTH-21): a compromised admin cannot act unseen by the others. */
export const mailAdmins = (
  mailer: Mailer,
  config: Pick<Config, "account">,
  email: Email,
  delivered?: () => Promise<unknown>,
): Promise<boolean[]> =>
  Promise.all([...config.account.adminEmails].map((to) => mailer({ to, ...email, ...(delivered && { delivered }) })));

/** The template config: the only host a link may name, and the code lifetime a mail states. */
export const templateConfig = (config: Config): TemplateConfig => ({
  origin: config.origin,
  codeTtlSeconds: config.account.codeTtlSeconds,
});

/**
 * The spend breaker's mail: one message to each ADMIN_EMAILS address, never to anyone else, under the `email` switch.
 * It skips the spend takes, which would call back into the guard the breaker is acting on. The breaker sends each
 * alert key once a UTC day (`alertOnce`); throwing when no address took the message releases that claim, so the next
 * run tries again. Nothing to send (the switch, no admin address) is not a failure.
 */
const breakerNotify =
  (
    deps: Omit<MailDeps, "spend">,
    config: Pick<TemplateConfig, "origin">,
  ): ((message: Parameters<Notify>[0]) => Promise<void>) =>
  async (message) => {
    const to = [...deps.account.adminEmails].filter((address) => switchAllows(deps, address));
    if (to.length === 0) return;
    const email = message.kind === "digest" ? spendDigest(message, config) : spendAlert(message, config);
    let delivered = 0;
    for (const address of to) if (await deliver(deps, { to: address, ...email }, Date.now())) delivered++;
    if (delivered === 0) throw new Error("alert_undelivered");
  };

/** The vars the breaker's mail needs, parsed alone: the config_invalid alert still mails when another var broke. */
const alertVars = z.object({
  PUBLIC_ORIGIN: coreVars.PUBLIC_ORIGIN,
  EMAIL_FROM: accountVars.EMAIL_FROM,
  ADMIN_EMAILS: accountVars.ADMIN_EMAILS,
  DEV_MAILBOX: accountVars.DEV_MAILBOX,
});

/** The guard's once-a-UTC-day claim (`alertOnce`). An unreachable guard counts as claimed, so the alert still goes out. */
export type Claim = (key: string) => Promise<boolean>;

/**
 * The five-minute breaker's `notify` (cron-jobs.ts), valid config or not. The breaker calls it again on every run until
 * it resolves, so the structured log line (an Observability alert matches it) has its own claim and is written once a
 * day, and the mail has `ALERT_MAIL_TRIES` claims (`deliveryClaims`, which a breaker reset releases): a failed send
 * throws and is retried next run, at most that often.
 * The `email` switch is read fresh. An invalid alert var leaves the log line only.
 */
export const cronNotify =
  (env: Pick<Env, "DIRECTORY" | "PUBLIC_ORIGIN"> & { DB: unknown; EMAIL?: Sender }, claim: Claim): Notify =>
  async (message, key) => {
    const claimed = (claimKey: string) => claim(claimKey).catch(() => true);
    const claims = deliveryClaims(key);
    if (await claimed(claims.log)) await logNotify(message, key);
    const parsed = alertVars.safeParse(env);
    if (!parsed.success) return;
    const v = parsed.data;
    const vars = env as unknown as Readonly<Record<string, unknown>>;
    const emailSwitch = effectiveAll(vars, await readSettings(env, { fresh: true })).email as EmailSwitch;
    const account = {
      emailFrom: v.EMAIL_FROM,
      adminEmails: emailSet(v.ADMIN_EMAILS),
      // Config refuses DEV_MAILBOX on a deployed origin; this parse does not, so the rule is repeated here.
      devMailbox: v.DEV_MAILBOX === "1" && isLocalOrigin(v.PUBLIC_ORIGIN),
    };
    let tried = false;
    for (const mailClaim of claims.mail) {
      tried = await claimed(mailClaim);
      if (tried) break;
    }
    if (!tried) return;
    await breakerNotify(
      { account, sender: env.EMAIL, emailSwitch, note: noteMail(env) },
      { origin: new URL(v.PUBLIC_ORIGIN).origin },
    )(message);
  };
