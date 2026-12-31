// What an admin decides about a public page or item (seam: moderation). Each decision is one logged batch with the end of
// the report it answers; then the bucket follows, and the answer says whether it has, so "hidden" is never said too soon.
import { DAY_MS } from "../../../public/js/shared/units.js";
import type { ITEM_ACTIONS, LEAVE, PAGE_ACTIONS } from "../../shared/contract/public.ts";
import { nameOf, nameRefusal, newNameRefusal, skeleton } from "../../shared/public/names.ts";
import { type BatchDb, dbOf, isConstraintError, type Statement } from "../auth/db.ts";
import { mailerFor, templateConfig } from "../auth/email.ts";
import { stripControls } from "../auth/templates.ts";
import type { Config } from "../config.ts";
import type { Env } from "../env.ts";
import { drawCode, newRef } from "../ids.ts";
import { COPY_OWED, holdRelease, pendHolds } from "../library/hold.ts";
import { type AdminLog, loggedBatch } from "../moderation/actions.ts";
import { blockChange } from "../moderation/blocks.ts";
import { suspendMember } from "../moderation/suspend.ts";
import { PUT_BACK } from "./checks.ts";
import { erasedName } from "./claim.ts";
import { pagePublished, pageRenamed, publicTakenDown, reportDecided, type TakenDown } from "./mails.ts";
import {
  anyItemCase,
  byReport,
  CHILD,
  CHILD_PAGE,
  copyEvidence,
  DOUBTED,
  extrasDue,
  itemCase,
  itemSeen,
  LISTED,
  log,
  NAME,
  type Publisher,
  pageCase,
  projected,
  REVERSED,
  stands,
  takedowns,
  waitsFor,
} from "./review.ts";
import {
  CHECKED,
  checked,
  DOWNLOADS,
  ITEM_FROM,
  LOOKED,
  type Open,
  PDF_OUT,
  PDF_REFUSED,
  PDF_WAIT,
  RESTORED_AT,
  WORDS_ALONE,
  WORDS_OUT,
  WORDS_REFUSED,
  WORDS_WAIT,
} from "./rule.ts";

/** `hidden_why` of what a person took down. */
const BY_ADMIN = "admin";
export type ItemAction = (typeof ITEM_ACTIONS)[number];
export type PageAction = (typeof PAGE_ACTIONS)[number];
export interface Decision<A> {
  adminId: string;
  /** The item's or page's id. */
  id: string;
  action: A;
  /** The owner reads it in the mail. */
  reason: string;
  /** The open report this answers, which it closes. */
  report?: string | undefined;
  /** The page's `rev` as the admin's list had it: what lets something out holds for that alone, what closes never asks. */
  rev?: number | undefined;
  /** With refuse_words: what is left out. */
  leave?: (typeof LEAVE)[number] | undefined;
  /** With set_name: the right one. */
  name?: string | undefined;
  /** The report whose confirmed finding this undoes. */
  reverses?: string | undefined;
}
type Refusal = "not_found" | "bad_request" | "wrong_state" | "forbidden" | "internal";
export type Decided = { ok: true; projected: boolean; copying?: true } | { ok: false; error: Refusal };
const refuse = (error: Refusal): Decided => ({ ok: false, error });

interface Call {
  env: Env;
  config: Config;
  ctx: Pick<ExecutionContext, "waitUntil">;
  publisher: Publisher;
}

interface Owner {
  user_id: string;
  email: string | null;
  email_norm: string | null;
}

type PageOwner = Owner & { name: string | null };

/**
 * The report a decision names. An item's decision answers only a report of that item: one of the whole page hid more than
 * that, and is answered for the page. A page's decision answers any report of the account.
 */
async function answers(db: BatchDb, reportId: string | undefined, userId: string, itemId: string | null) {
  if (!reportId) return { ok: true as const, report: null };
  const row = await db
    .prepare(
      `SELECT category, status, public_item_id, reporter_email FROM report
       WHERE id = ?1 AND public_user_id = ?2 AND (?3 IS NULL OR public_item_id = ?3)`,
    )
    .bind(reportId, userId, itemId)
    .first<{ category: string; status: string; public_item_id: string | null; reporter_email: string | null }>();
  return row ? { ok: true as const, report: { id: reportId, ...row } } : { ok: false as const };
}
type Answered = Extract<Awaited<ReturnType<typeof answers>>, { ok: true }>["report"];

/** What is closed for an open report, or as child abuse, is evidence: its file is held and copied (OSA-02). */
const isEvidence = (entry: AdminLog, report: Answered): boolean =>
  report?.status === "open" || entry.action === "public.child_abuse";

/**
 * The copies, once the thing is closed. `copying` while one is still to be made, also when the call is sent again: the
 * hourly job goes on with it.
 */
async function copied(call: Call, entry: AdminLog, report: Answered, fileId: string | null, applied: boolean) {
  const db = dbOf(call.env.DB);
  const id = report?.id ?? null;
  const tried = applied && isEvidence(entry, report);
  if (tried && !(await copyEvidence(call.env, db, id, fileId, entry.at).catch(() => false)))
    return { copying: true as const };
  const owed = await db
    .prepare(`SELECT 1 FROM report WHERE id = ?1 AND ${COPY_OWED("?2")}`)
    .bind(id, entry.at)
    .first();
  return owed ? { copying: true as const } : {};
}

/**
 * One decision as one batch: the log row where `possible` holds and the named report is still open, then the writes and
 * the end of the report, each only where that row is. What closes something, `closes`, waits for no report and no copy:
 * the hold goes in with it, on the item's file at that moment and the one the report names.
 */
async function decide(
  db: BatchDb,
  entry: AdminLog,
  report: Answered,
  possible: { sql: string; binds: readonly unknown[] },
  resolution: string,
  writes: (guard: string, binds: readonly unknown[]) => Statement[],
  closes?: { itemId: string | null },
): Promise<boolean> {
  const open = report && !closes ? " AND EXISTS (SELECT 1 FROM report WHERE id = ? AND status = 'open')" : "";
  const guard =
    "EXISTS (SELECT 1 FROM admin_action WHERE target_kind = ? AND target_id = ? AND at = ? AND action = ? AND admin_user_id = ?)";
  const binds = [entry.targetKind, entry.targetId, entry.at, entry.action, entry.adminUserId];
  const evidence = {
    sql: "SELECT file_id FROM report WHERE id = ? UNION SELECT file_id FROM public_item WHERE id = ?",
    binds: [report?.id ?? null, closes?.itemId ?? null],
  };
  return loggedBatch(
    db,
    {
      ...entry,
      ...(report && { reportId: report.id }),
      when: { sql: `${possible.sql}${open}`, binds: [...possible.binds, ...(open && report ? [report.id] : [])] },
    },
    [
      ...(closes && isEvidence(entry, report)
        ? pendHolds(db, report?.id ?? null, evidence, entry.at, { sql: guard, binds })
        : []),
      ...writes(guard, binds),
      ...(report
        ? [
            db
              .prepare(
                `UPDATE report SET status = 'resolved', resolved_at = ?, resolution = ? WHERE id = ? AND status = 'open' AND ${guard}`,
              )
              .bind(entry.at, resolution, report.id, ...binds),
          ]
        : []),
    ],
  );
}

/** Over `public_page p`: it is as the admin saw it, or as this very decision, asked for before, has left it. */
const seenOrDone = (entry: AdminLog, rev: number | undefined) => ({
  sql: `(p.rev = ? OR EXISTS (SELECT 1 FROM admin_action a WHERE a.target_kind = ? AND a.target_id = ? AND a.action = ? AND a.at >= p.rev))`,
  binds: [rev ?? null, entry.targetKind, entry.targetId, entry.action],
});

/** What a look has let through, by where it is; `renamed`: the page itself, at another name. */
type Opened = { address: string; renamed?: true };

/** Tells the owner, and the reporter whose report this closed. Never in a child abuse case. */
async function tell(call: Call, owner: Owner, report: Answered, taken: TakenDown | Opened | null) {
  const mailer = await mailerFor(call.env, call.config, call.ctx);
  const words = templateConfig(call.config);
  if (owner.email && taken) {
    const opened = "address" in taken ? (taken.renamed ? pageRenamed : pagePublished)(taken, words) : null;
    void mailer({ to: owner.email, ...(opened ?? publicTakenDown(taken as TakenDown, words)) });
  }
  if (report?.reporter_email && report.status === "open" && report.category !== "child_safety") {
    void mailer({ to: report.reporter_email, ...reportDecided({ removed: !!taken && !("address" in taken) }, words) });
  }
}

/**
 * The confirmed finding: publishing is off with the item or page, then the account is suspended and its address blocked
 * for good. Each step is its own logged change and does nothing the second time, so a call that was cut off is made again.
 */
async function endAccount(call: Call, owner: Owner, d: Decision<unknown>): Promise<void> {
  const { env, config } = call;
  const at = Date.now();
  const entry = { at, adminUserId: d.adminId, reason: d.reason, ...(d.report && { reportId: d.report }) };
  await suspendMember(env, owner.user_id, entry);
  const pepper = config.secrets.codePepper;
  if (!pepper || !owner.email_norm) return;
  const block = await blockChange(dbOf(env.DB), pepper, owner.email_norm, true, at);
  await loggedBatch(
    dbOf(env.DB),
    { ...entry, action: "email.block", targetKind: "user", targetId: block.target, when: block.when },
    [block.write],
  );
}

/** Why the finding cannot be acted on: an admin's own account, as with Suspend, or no key to make the block with. */
const cannotEnd = ({ config }: Call, owner: Owner): Refusal | null =>
  owner.email_norm && config.account.adminEmails.has(owner.email_norm)
    ? "forbidden"
    : config.secrets.codePepper
      ? null
      : "internal";

/**
 * What lets something out again is refused while a confirmed finding stands, unless it names that one: a slip cannot undo
 * a finding, and a mistake can be undone. `of` is SQL for the findings that count, taking a test of the report's id.
 */
function past(of: ((which: string) => string)[], own: (which: string) => string, reverses: string | undefined) {
  const named = reverses === undefined ? "" : "IS NOT ?";
  const others = of.map((one) => ` AND NOT ${one(named)}`).join("");
  const sql = reverses === undefined ? others : `${others} AND ${own("IS ?")}`;
  return { sql, binds: Array(sql.split("?").length - 1).fill(reverses) as string[] };
}

/** `reverses` goes with putting back alone, and with no other report. */
const misplaced = (d: Decision<string>, back: string): boolean =>
  d.reverses !== undefined && (d.action !== back || (d.report !== undefined && d.report !== d.reverses));

/**
 * The report a finding stands on where the admin found it without one: it is what gets filed, what the evidence is held
 * for and what a mistake is undone by. A call that was cut off finds the one it made.
 */
async function reportFound(
  db: BatchDb,
  of: { userId: string; itemId: string | null; fileId: string | null; about: string },
) {
  const made = await db
    .prepare(
      `SELECT id FROM report WHERE public_user_id = ?1 AND public_item_id IS ?2 AND channel = 'admin' AND status = 'open'`,
    )
    .bind(of.userId, of.itemId)
    .first<{ id: string }>();
  if (made) return made.id;
  const id = newRef();
  await db
    .prepare(
      `INSERT INTO report (id, created_at, channel, category, detail, file_id, mailed_at, public_item_id, public_user_id)
       VALUES (?1, ?2, 'admin', 'child_safety', ?3, ?4, ?2, ?5, ?6)`,
    )
    .bind(
      id,
      Date.now(),
      `Found by an admin, without a report: ${stripControls(of.about)}`,
      of.fileId,
      of.itemId,
      of.userId,
    )
    .run();
  return id;
}

/**
 * The report a decision is about. A finding has one of its own where the admin named none, or one whose finding was undone:
 * on that it would not stand. `found`: one stands already.
 */
async function reportOf(
  db: BatchDb,
  d: Decision<string>,
  of: Parameters<typeof reportFound>[1],
  found: boolean,
): ReturnType<typeof answers> {
  const named = await answers(db, d.report, of.userId, of.itemId);
  if (d.action !== "child_abuse" || !named.ok) return named;
  const counts = await db
    .prepare(`SELECT 1 WHERE ${stands("?1")}`)
    .bind(d.report ?? null)
    .first();
  if (named.report && counts) return named;
  if (found) return { ok: true, report: null };
  return answers(db, await reportFound(db, of), of.userId, of.itemId);
}

/** Asks the list again about a listed link (link-checks.ts). It stays closed: only the answer brings it back. */
async function checkAgain({ env }: Call, d: Decision<ItemAction>): Promise<Decided> {
  if (d.report) return refuse("wrong_state");
  const db = dbOf(env.DB);
  const item = await db
    .prepare(
      `SELECT i.user_id, i.check_state = 'waiting' AND i.hidden_why IS 'link_listed' AS asked FROM public_item i WHERE i.id = ?1`,
    )
    .bind(d.id)
    .first<{ user_id: string; asked: number }>();
  if (!item) return refuse("not_found");
  const entry = log(d.adminId, d.action, "public_item", `${item.user_id}/${d.id}`, d.reason);
  const possible = { sql: `EXISTS (SELECT 1 FROM public_item i WHERE i.id = ? AND ${LISTED})`, binds: [d.id] };
  const applied = await decide(db, entry, null, possible, "", (guard, g) => [
    db
      .prepare(`UPDATE public_item SET check_state = 'waiting', check_key = NULL WHERE id = ? AND ${guard}`)
      .bind(d.id, ...g),
  ]);
  return applied || item.asked ? { ok: true, projected: true } : refuse("wrong_state");
}

/** The marks of a look at the words and the PDF, for a SET over `i`: what waits is let through, and nothing else. */
const LET_OUT = `passed_text = CASE WHEN ${WORDS_WAIT} THEN i.text_hash ELSE i.passed_text END,
  passed_pdf = CASE WHEN ${PDF_WAIT} THEN 1 ELSE i.passed_pdf END`;
/** Nothing of the item waits, so its approval is about what was left out. */
const leftOut = (open: Open) =>
  `(NOT ${waitsFor(open)} AND NOT ${extrasDue(open)} AND (${WORDS_REFUSED} OR ${PDF_REFUSED}))`;

/** What may be left out: waiting for a look, or out after one. */
const LEAVES = { words: `(${WORDS_WAIT} OR ${WORDS_OUT})`, pdf: `(${PDF_WAIT} OR ${PDF_OUT})` };
const LEAVES_REFUSED = { words: WORDS_REFUSED, pdf: PDF_REFUSED };

/**
 * Leaves out what the call names, the words or the PDF or both, beside pictures that stay as they are. It closes, so it
 * works on any state of the page. The PDF has the words in it, so it stays in with them (rule.ts).
 */
async function refuseWords(call: Call, d: Decision<ItemAction>): Promise<Decided> {
  if (d.reverses || !d.leave) return refuse("wrong_state");
  const named = d.leave === "both" ? (["words", "pdf"] as const) : [d.leave];
  const any = (of: typeof LEAVES) => `(${named.map((one) => of[one]).join(" OR ")})`;
  const { env, publisher } = call;
  const db = dbOf(env.DB);
  const item = await db
    .prepare(
      `SELECT i.user_id, i.file_id, i.title, u.email, u.email_norm, ${CHILD} AS child, ${LEAVES.words} AS words
       FROM public_item i JOIN app_user u ON u.id = i.user_id WHERE i.id = ?1`,
    )
    .bind(d.id)
    .first<Owner & { file_id: string | null; title: string; child: number; words: number }>();
  if (!item) return refuse("not_found");
  const answered = await answers(db, d.report, item.user_id, d.id);
  if (!answered.ok) return refuse("not_found");
  const { report } = answered;
  const is = checked(await publisher.kinds(env));
  const entry = log(d.adminId, d.action, "public_item", `${item.user_id}/${d.id}`, d.reason);
  const possible = {
    sql: `EXISTS (SELECT 1 FROM ${ITEM_FROM} WHERE i.id = ? AND i.hidden_at IS NULL AND ${is} AND ${any(LEAVES)})`,
    binds: [d.id],
  };
  const applied = await decide(
    db,
    entry,
    report,
    possible,
    "hidden",
    (guard, g) => [
      db
        .prepare(
          `UPDATE public_item AS i SET passed_text = CASE WHEN ${d.leave !== "pdf"} AND ${LEAVES.words} THEN 'no:' || i.text_hash ELSE i.passed_text END,
             passed_pdf = CASE WHEN ${d.leave !== "words"} AND ${DOWNLOADS} THEN 0 ELSE i.passed_pdf END
           WHERE id = ? AND ${guard}`,
        )
        .bind(d.id, ...g),
      db
        .prepare(`UPDATE public_page SET rev = max(rev + 1, ?) WHERE user_id = ? AND ${guard}`)
        .bind(entry.at, item.user_id, ...g),
    ],
    { itemId: d.id },
  );
  if (!applied) {
    const already = await db
      .prepare(`SELECT 1 FROM public_item i WHERE i.id = ?1 AND ${any(LEAVES_REFUSED)} AND NOT ${any(LEAVES)}`)
      .bind(d.id)
      .first();
    if (!already) return refuse("wrong_state");
  }
  const ok = await projected(env, publisher, item.user_id);
  if (applied && !item.child)
    await tell(call, item, report, {
      what: item.words && d.leave !== "pdf" ? "words" : "pdf",
      title: item.title,
      reason: d.reason,
    });
  return { ok: true, projected: ok, ...(await copied(call, entry, report, item.file_id, applied)) };
}

/** Approve or put back (left up), hide, or a confirmed child abuse finding, for one item. */
export async function decideItem(call: Call, d: Decision<ItemAction>): Promise<Decided> {
  if (d.action === "check_again") return checkAgain(call, d);
  if (d.action === "refuse_words") return refuseWords(call, d);
  const { env, publisher } = call;
  const db = dbOf(env.DB);
  const open = await publisher.kinds(env);
  const item = await db
    .prepare(
      `SELECT i.user_id, i.file_id, i.link_id, i.check_state, i.title, u.email, u.email_norm, ${CHILD} AS child, ${itemCase()} AS found,
         (p.reviewed_at IS NOT NULL AND ${waitsFor(open)}) OR ${DOUBTED} AS waits
       FROM ${ITEM_FROM} JOIN app_user u ON u.id = i.user_id WHERE i.id = ?1`,
    )
    .bind(d.id)
    .first<
      Owner & {
        file_id: string | null;
        link_id: string | null;
        check_state: string;
        title: string;
        child: number;
        found: number;
        waits: number;
      }
    >();
  if (!item) return refuse("not_found");
  if (misplaced(d, "put_back")) return refuse("wrong_state");
  const abuse = d.action === "child_abuse";
  const down = abuse || d.action === "hide";
  if (!down && d.rev === undefined) return refuse("wrong_state");
  const barred = abuse ? cannotEnd(call, item) : null;
  if (barred) return refuse(barred);
  const about = { userId: item.user_id, itemId: d.id, fileId: item.file_id, about: item.title };
  const named = await reportOf(db, d, about, item.found === 1);
  if (!named.ok) return refuse("not_found");
  const { report } = named;
  // An unknown check is never clear: a person stands in for a link's check, not for a file's, and the log says so.
  const unanswered = d.action === "approve" && item.check_state === "review" && item.link_id !== null;
  const reason = unanswered ? `${d.reason} (${UNANSWERED})` : d.reason;
  const entry = {
    ...log(d.adminId, d.action, "public_item", `${item.user_id}/${d.id}`, reason),
    ...(d.reverses && { action: REVERSED, reportId: d.reverses }),
  };
  // Already so: only a report still to be closed makes it a decision again.
  const done = {
    approve: `i.hidden_at IS NULL AND ${checked(open)} AND i.kept_at IS NOT NULL
      AND i.passed_id IS coalesce(i.file_id, i.link_id) AND NOT ${extrasDue(open)} AND NOT ${leftOut(open)}`,
    put_back: "i.hidden_at IS NULL AND i.check_state != 'refused' AND i.kept_at IS NOT NULL",
    hide: `i.hidden_at IS NOT NULL AND i.hidden_why NOT LIKE 'report:%'`,
    child_abuse: `i.hidden_at IS NOT NULL AND i.hidden_why NOT LIKE 'report:%'
      AND EXISTS (SELECT 1 FROM public_page p WHERE p.user_id = i.user_id AND p.publishing = 'off')`,
  }[d.action];
  const seen = "EXISTS (SELECT 1 FROM public_page p WHERE p.user_id = i.user_id AND p.rev = ?)";
  const stopped = "(i.hidden_at IS NOT NULL AND i.check_state != 'refused' AND i.hidden_why IS NOT 'link_listed')";
  const can = {
    approve: `i.hidden_at IS NULL AND ${unanswered ? "i.check_state = 'review'" : checked(open)} AND ${seen}`,
    // A listed link that is being asked about again is still listed.
    put_back: `(${stopped} OR ${DOUBTED}) AND ${seen}`,
    hide: "1",
    child_abuse: "1",
  }[d.action];
  const again = report?.status === "open" ? "" : ` AND NOT (${done})`;
  const free =
    d.action === "put_back"
      ? past([itemCase, (which) => pageCase("i.user_id", which)], itemCase, d.reverses)
      : { sql: "", binds: [] };
  const possible = {
    sql: `EXISTS (SELECT 1 FROM ${ITEM_FROM} WHERE i.id = ? AND ${can}${free.sql}${again})`,
    binds: [d.id, ...(down ? [] : [d.rev ?? null]), ...free.binds],
  };
  const applied = await decide(
    db,
    entry,
    report,
    possible,
    abuse ? "child_abuse" : down ? "hidden" : "kept",
    (guard, g) => [
      ...(down ? [passUp(db, item.user_id, guard, g)] : []),
      // Its owner hears of it when the checks have opened it (check-files.ts).
      ...(d.action === "put_back"
        ? [
            db
              .prepare(
                `INSERT OR REPLACE INTO setting (key, value, updated_at)
                 SELECT '${PUT_BACK}' || i.id, i.file_id, ? FROM public_item i WHERE i.id = ? AND ${DOUBTED} AND ${guard}`,
              )
              .bind(entry.at, d.id, ...g),
          ]
        : []),
      // Before the item's own marks change, which say what waits.
      ...(d.action === "approve"
        ? [
            db
              .prepare(
                `UPDATE public_item AS i SET passed_text = i.text_hash, passed_pdf = CASE WHEN ${DOWNLOADS} THEN 1 ELSE i.passed_pdf END
                 FROM public_page p WHERE p.user_id = i.user_id AND i.id = ? AND ${leftOut(open)} AND ${guard}`,
              )
              .bind(d.id, ...g),
            db.prepare(`UPDATE public_item AS i SET ${LET_OUT} WHERE id = ? AND ${guard}`).bind(d.id, ...g),
          ]
        : []),
      down
        ? db
            .prepare(
              `UPDATE public_item SET hidden_at = coalesce(hidden_at, ?), kept_at = NULL,
               hidden_why = CASE WHEN check_state = 'refused' THEN hidden_why ELSE '${BY_ADMIN}' END WHERE id = ? AND ${guard}`,
            )
            .bind(entry.at, d.id, ...g)
        : db
            .prepare(
              // After a doubtful match the person's word stands for that alone: the file waits until every provider has answered (checks.ts).
              `UPDATE public_item AS i SET hidden_at = NULL, hidden_why = NULL, kept_at = ?,
               passed_id = CASE WHEN ? OR ${DOUBTED} THEN coalesce(file_id, link_id) ELSE passed_id END,
               check_state = CASE WHEN ? THEN 'clear' WHEN ${DOUBTED} THEN 'waiting' ELSE check_state END,
               check_key = CASE WHEN ? THEN ? ELSE check_key END,
               checked_at = CASE WHEN ${DOUBTED} THEN NULL ELSE checked_at END WHERE id = ? AND ${guard}`,
            )
            .bind(
              entry.at,
              d.action === "approve" ? 1 : 0,
              unanswered ? 1 : 0,
              unanswered ? 1 : 0,
              item.link_id,
              d.id,
              ...g,
            ),
      db
        .prepare(
          `UPDATE public_page SET rev = max(rev + 1, ?), publishing = CASE WHEN ? THEN 'off' ELSE publishing END WHERE user_id = ? AND ${guard}`,
        )
        .bind(entry.at, abuse ? 1 : 0, item.user_id, ...g),
      setTakenAt(db, item.user_id, guard, g),
      // Off everywhere, a room included, also once the account is suspended no more (admin-ops.ts, Disable).
      ...(abuse && item.file_id
        ? [
            db
              .prepare(
                `UPDATE library_file SET disabled_at = ?, disabled_reason = ? WHERE id = ? AND disabled_at IS NULL AND ${guard}`,
              )
              .bind(entry.at, report ? `report ${report.id}` : "child abuse", item.file_id, ...g),
          ]
        : []),
    ],
    down ? { itemId: d.id } : undefined,
  );
  if (!applied) {
    const asked = down ? { sql: "1", binds: [] } : seenOrDone(entry, d.rev);
    const already = await db
      .prepare(`SELECT 1 FROM ${ITEM_FROM} WHERE i.id = ? AND ${done} AND ${asked.sql}`)
      .bind(d.id, ...asked.binds)
      .first();
    if (!already) return refuse("wrong_state");
  }
  if (abuse) await endAccount(call, item, { ...d, report: report?.id });
  if (!down && report) await letGo(db, report.id);
  const ok = await projected(env, publisher, item.user_id);
  if (applied && !abuse && !item.child) {
    const up = !down && item.waits ? await liveAddress(call, item.user_id, [d.id]) : null;
    await tell(call, item, report, down ? { what: "item", title: item.title, reason: d.reason } : up);
  }
  return { ok: true, projected: ok, ...(down && (await copied(call, entry, report, item.file_id, applied))) };
}

/** Where the owner can see what a look has just let through; null while none of it is live. */
async function liveAddress({ env, publisher }: Call, userId: string, ids: readonly string[] | null) {
  const live = (await publisher.views(env, userId)).find((v) => v.state === "live" && (!ids || ids.includes(v.id)));
  return live?.address ? { address: live.address } : null;
}

/** What a report kept from deletion is the owner's again, once the report is closed as nothing wrong. */
async function letGo(db: BatchDb, reportId: string): Promise<void> {
  const kept = await db.prepare("SELECT 1 FROM report WHERE id = ?1 AND resolution = 'kept'").bind(reportId).first();
  if (kept) await holdRelease(db, { reportId }, Date.now()).write.run();
}

/** In the log beside an approval: no check stood behind it. */
const UNANSWERED = "the link check had not answered";

/** What of the account waits for this look, as the queue lists it; `extra`: its words or PDF alone. */
async function waitingItems(db: BatchDb, userId: string, open: Open) {
  const { results } = await db
    .prepare(
      `SELECT i.id, i.link_id, i.check_state = 'review' AS unanswered, NOT ${waitsFor(open)} AS extra FROM ${ITEM_FROM}
       WHERE i.user_id = ?1 AND (${waitsFor(open)} OR ${extrasDue(open)})
         AND i.visibility != 'me' AND i.hidden_at IS NULL AND NOT ${CHILD} ORDER BY i.position, i.id`,
    )
    .bind(userId)
    .all<{ id: string; link_id: string | null; unanswered: number; extra: number }>();
  return results;
}

/**
 * Around a takedown: what is up now stays up, by its own file or link, and from here on a person looks at anything new.
 * The first goes before the second, which would otherwise count what still waits after an earlier takedown as up.
 */
const passUp = (db: BatchDb, userId: string, guard: string, g: readonly unknown[]): Statement =>
  db
    .prepare(
      `UPDATE public_item AS i SET passed_id = coalesce(i.file_id, i.link_id) FROM public_page p
       WHERE p.user_id = i.user_id AND i.user_id = ? AND p.reviewed_at IS NOT NULL AND i.hidden_at IS NULL
         AND (i.visibility = 'link' OR (i.visibility = 'page' AND p.on_at IS NOT NULL))
         AND ${CHECKED} AND (i.link_id IS NOT NULL OR i.copy_key IS NOT NULL) AND ${LOOKED} AND ${guard}`,
    )
    .bind(userId, ...g);
/**
 * From the log itself, so a takedown that is put back no longer counts and an earlier one still does. A restore whose
 * takedowns nobody knows goes on counting for a page that it found.
 */
const setTakenAt = (db: BatchDb, userId: string, guard: string, g: readonly unknown[]): Statement =>
  db
    .prepare(
      `UPDATE public_page SET taken_at = (SELECT max(at) FROM (
           SELECT a.at FROM admin_action a WHERE ${takedowns("public_page.user_id")}
           UNION ALL SELECT CAST(value AS INTEGER) FROM setting WHERE key = '${RESTORED_AT}'
             AND public_page.taken_at IS NOT NULL AND CAST(value AS INTEGER) > public_page.created_at))
       WHERE user_id = ? AND ${guard}`,
    )
    .bind(userId, ...g);

const PUBLISHING = { on: "on", pause: "paused", off: "off", child_abuse: "off" } as const;

/** Approve what waits, allow, pause or end publishing, take a name or put it right, or a confirmed child abuse finding. */
export async function decidePage(call: Call, d: Decision<PageAction>): Promise<Decided> {
  const { env, publisher } = call;
  const db = dbOf(env.DB);
  const open = await publisher.kinds(env);
  const page = await db
    .prepare(
      `SELECT p.user_id, p.reviewed_at, p.publishing, ${NAME} AS name, u.email, u.email_norm,
         ${pageCase("p.user_id")} AS found, ${itemSeen(open)} AS seen
       FROM public_page p JOIN app_user u ON u.id = p.user_id WHERE p.id = ?1`,
    )
    .bind(d.id)
    .first<PageOwner & { reviewed_at: number | null; publishing: string; found: number; seen: number }>();
  if (!page) return refuse("not_found");
  if (misplaced(d, "on")) return refuse("wrong_state");
  const abuse = d.action === "child_abuse";
  const barred = abuse ? cannotEnd(call, page) : null;
  if (barred) return refuse(barred);
  const about = { userId: page.user_id, itemId: null, fileId: null, about: page.name ?? "a page with no name" };
  const named = await reportOf(db, d, about, page.found === 1);
  if (!named.ok) return refuse("not_found");
  const { report } = named;
  const child =
    abuse ||
    (await db.prepare(`SELECT 1 FROM public_page p WHERE p.id = ?1 AND ${CHILD_PAGE}`).bind(d.id).first()) !== null;
  const approve = d.action === "approve";
  const up = approve || d.action === "on";
  if (up && d.rev === undefined) return refuse("wrong_state");
  if (d.action === "take_name") return takeName(call, d, page, report, child);
  if (d.action === "set_name") return setName(call, d, page, child);
  const waiting = approve ? await waitingItems(db, page.user_id, open) : [];
  const ids = waiting.map((i) => i.id);
  const links = waiting.filter((i) => i.unanswered);
  const fresh = waiting.filter((i) => !i.extra).map((i) => i.id);
  const reason = links.length > 0 ? `${d.reason} (${UNANSWERED}: ${links.map((i) => i.id).join(", ")})` : d.reason;
  const entry = {
    ...log(d.adminId, d.action, "public_page", page.user_id, reason),
    ...(d.reverses && { action: REVERSED, reportId: d.reverses }),
  };
  const state = d.action === "approve" ? null : PUBLISHING[d.action as keyof typeof PUBLISHING];
  const same = approve ? `reviewed_at IS NOT NULL AND ${ids.length === 0}` : `publishing = '${state}'`;
  const onPage = (which: string) => pageCase("p.user_id", which);
  const onItems = (which: string) => anyItemCase("p.user_id", which);
  const free =
    d.action === "on"
      ? past([onPage, onItems], (which) => `(${onPage(which)} OR ${onItems(which)})`, d.reverses)
      : { sql: "", binds: [] };
  const possible = {
    sql: `EXISTS (SELECT 1 FROM public_page p WHERE user_id = ?${up ? " AND rev = ?" : ""}${free.sql}${report?.status === "open" ? "" : ` AND NOT (${same})`})`,
    binds: [page.user_id, ...(up ? [d.rev ?? null] : []), ...free.binds],
  };
  const resolution = abuse ? "child_abuse" : up ? "kept" : PUBLISHING[d.action as "pause"];
  const applied = await decide(
    db,
    entry,
    report,
    possible,
    resolution,
    (guard, g) => [
      approve
        ? db
            .prepare(
              // With no item in the look only the words were seen: the first item that is ready has its look still to come.
              `UPDATE public_page SET rev = max(rev + 1, ?1), reviewed_at = coalesce(nullif(reviewed_at, ${WORDS_ALONE}), ?3)
               WHERE user_id = ?2 AND ${numbered(guard, 4)}`,
            )
            .bind(entry.at, page.user_id, page.seen === 1 ? entry.at : WORDS_ALONE, ...g)
        : db
            .prepare(`UPDATE public_page SET rev = max(rev + 1, ?), publishing = ? WHERE user_id = ? AND ${guard}`)
            .bind(entry.at, state, page.user_id, ...g),
      ...(approve
        ? [
            db
              .prepare(
                `UPDATE public_item AS i SET passed_id = coalesce(file_id, link_id), ${LET_OUT}
               WHERE user_id = ? AND id IN (SELECT value FROM json_each(?)) AND ${guard}`,
              )
              .bind(page.user_id, JSON.stringify(ids), ...g),
            // Those the log names, and no other.
            db
              .prepare(
                `UPDATE public_item AS i SET check_state = 'clear', check_key = x.value ->> 'link_id' FROM json_each(?) x
               WHERE i.id = x.value ->> 'id' AND i.link_id = x.value ->> 'link_id' AND i.check_state = 'review' AND ${guard}`,
              )
              .bind(JSON.stringify(links), ...g),
          ]
        : []),
      ...(up && report
        ? [
            db
              .prepare(
                `UPDATE public_item SET hidden_at = NULL, hidden_why = NULL, kept_at = ?
               WHERE user_id = ? AND hidden_why = ? AND ${guard}`,
              )
              .bind(entry.at, page.user_id, byReport(report.id), ...g),
          ]
        : []),
    ],
    up ? undefined : { itemId: null },
  );
  // Refused, unless it is so already: the page changed after the look, or a finding stands.
  if (!applied) {
    const asked = up ? seenOrDone(entry, d.rev) : { sql: "1", binds: [] };
    const already = await db
      .prepare(`SELECT 1 FROM public_page p WHERE p.user_id = ? AND ${same} AND ${asked.sql}`)
      .bind(page.user_id, ...asked.binds)
      .first();
    if (!already) return refuse("wrong_state");
  }
  if (abuse) await endAccount(call, page, { ...d, report: report?.id });
  if (up && report) await letGo(db, report.id);
  const ok = await projected(env, publisher, page.user_id);
  if (applied && !child) {
    const first = approve && page.reviewed_at === null;
    // Words that come to pictures already public are no news to mail.
    const item = first || fresh.length > 0 ? await liveAddress(call, page.user_id, first ? null : fresh) : null;
    const words = first && !item && ok ? await publisher.pageAt(env, page.user_id) : null;
    const opened = item ?? (words === null ? null : { address: words });
    const stopped = state === "paused" || state === "off";
    await tell(
      call,
      page,
      report,
      stopped ? { what: state === "off" ? "page" : "pause", title: "", reason: d.reason } : opened,
    );
  }
  return { ok: true, projected: ok, ...(!up && (await copied(call, entry, report, null, applied))) };
}

/** The guard with numbered binds from `first`, for a statement that uses a value twice. */
const numbered = (sql: string, first: number): string => {
  let n = first;
  return sql.replaceAll("?", () => `?${n++}`);
};

/** How long a name that was put right leads to the new one. */
const FORWARD_MS = 365 * DAY_MS;

/**
 * Puts a typo in the name right: the old one stays the account's and forwards. One that only looks like it has the same
 * row in the table, so then the old spelling closes and does not forward.
 */
async function setName(call: Call, d: Decision<PageAction>, page: PageOwner, child: boolean): Promise<Decided> {
  const { env, publisher } = call;
  const name = nameOf(d.name ?? "");
  const old = page.name;
  // The name it has already may be asked again, to finish closing the old one, whatever new names must be.
  if (name !== old && newNameRefusal(name) !== null) return refuse("bad_request");
  const pepper = call.config.secrets.codePepper;
  if (d.report || d.rev === undefined || old === null || !pepper) return refuse("wrong_state");
  const db = dbOf(env.DB);
  const key = skeleton(name);
  const alike = key === skeleton(old);
  if (old !== name) {
    const entry = log(d.adminId, d.action, "public_name", `${page.user_id}/${old}`, `${name}: ${d.reason}`);
    const possible = {
      sql: `EXISTS (SELECT 1 FROM public_page p JOIN public_name n ON n.user_id = p.user_id AND n.current = 1
          WHERE p.user_id = ? AND p.rev = ? AND n.name = ?)
        AND NOT EXISTS (SELECT 1 FROM public_name o WHERE o.skeleton IN (?, ?) AND o.user_id IS NOT ?)`,
      binds: [page.user_id, d.rev, old, key, await erasedName(pepper, key), page.user_id],
    };
    const applied = await decide(db, entry, null, possible, "", (guard, g) => [
      alike
        ? db.prepare(`UPDATE public_name SET name = ? WHERE skeleton = ? AND ${guard}`).bind(name, key, ...g)
        : db
            .prepare(`UPDATE public_name SET current = 0, until = ? WHERE user_id = ? AND current = 1 AND ${guard}`)
            .bind(entry.at + FORWARD_MS, page.user_id, ...g),
      ...(alike
        ? []
        : [
            db
              .prepare(
                `INSERT INTO public_name (skeleton, name, user_id, current, created_at) SELECT ?, ?, ?, 1, ? WHERE ${guard}
                 ON CONFLICT (skeleton) DO UPDATE SET name = excluded.name, current = 1, until = NULL, created_at = excluded.created_at`,
              )
              .bind(key, name, page.user_id, entry.at, ...g),
          ]),
      db
        .prepare(`UPDATE public_page SET rev = max(rev + 1, ?) WHERE user_id = ? AND ${guard}`)
        .bind(entry.at, page.user_id, ...g),
    ]);
    if (!applied) return refuse("wrong_state");
    if (!child)
      await tell(call, page, null, { address: `${(await publisher.place(env)).origin}/${name}`, renamed: true });
  }
  const closed = old !== name && alike ? await publisher.closeName(env, old).catch(() => false) : true;
  return { ok: true, projected: (await projected(env, publisher, page.user_id)) && closed };
}

/**
 * Takes the name: nobody gets it again, and the page lives on at a neutral one. The old address is closed at once, by
 * name, since no account leads to it any more; asked again after a failure, it closes the one that was taken last.
 */
async function takeName(
  call: Call,
  d: Decision<PageAction>,
  page: PageOwner,
  report: Answered,
  child: boolean,
): Promise<Decided> {
  const { env, publisher } = call;
  const db = dbOf(env.DB);
  const last = await db
    .prepare(
      `SELECT substr(target_id, length(?1) + 2) AS name FROM admin_action
       WHERE target_kind = 'public_name' AND action = 'public.take_name' AND target_id > ?1 || '/' AND target_id < ?1 || '0' ORDER BY id DESC LIMIT 1`,
    )
    .bind(page.user_id)
    .first<{ name: string }>();
  const neutral = page.name !== null && NEUTRAL.test(page.name);
  if (page.name === null || (neutral && !last)) return refuse("wrong_state");
  const taken = neutral ? (last?.name as string) : page.name;
  const entry = log(d.adminId, d.action, "public_name", `${page.user_id}/${taken}`, d.reason);
  if (!neutral) {
    const name = await freeNeutral(db);
    const holds = {
      sql: "EXISTS (SELECT 1 FROM public_name WHERE user_id = ? AND name = ? AND current = 1)",
      binds: [page.user_id, taken],
    };
    try {
      const applied = await decide(
        db,
        entry,
        report,
        holds,
        "name_taken",
        (guard, g) => [
          passUp(db, page.user_id, guard, g),
          setTakenAt(db, page.user_id, guard, g),
          db
            .prepare(
              `UPDATE public_name SET user_id = NULL, current = 0, until = NULL WHERE user_id = ? AND name = ? AND ${guard}`,
            )
            .bind(page.user_id, taken, ...g),
          db
            .prepare(
              `INSERT INTO public_name (skeleton, name, user_id, current, created_at) SELECT ?, ?, ?, 1, ? WHERE ${guard}`,
            )
            .bind(skeleton(name), name, page.user_id, entry.at, ...g),
          db
            .prepare(`UPDATE public_page SET rev = max(rev + 1, ?) WHERE user_id = ? AND ${guard}`)
            .bind(entry.at, page.user_id, ...g),
        ],
        { itemId: null },
      );
      if (!applied) return refuse("wrong_state");
    } catch (error) {
      // The owner changed the name between the read and the write.
      if (isConstraintError(error)) return refuse("wrong_state");
      throw error;
    }
    if (!child) await tell(call, page, report, { what: "name", title: taken, reason: d.reason });
  }
  const closed = await publisher.closeName(env, taken).catch(() => false);
  const ok = (await projected(env, publisher, page.user_id)) && closed;
  return { ok: true, projected: ok, ...(await copied(call, entry, report, null, !neutral)) };
}

const NEUTRAL = /^page-[a-z0-9]{8}$/;
async function freeNeutral(db: BatchDb): Promise<string> {
  for (;;) {
    const name = `page-${drawCode(8).toLowerCase()}`;
    const used = await db.prepare("SELECT 1 FROM public_name WHERE skeleton = ?1").bind(skeleton(name)).first();
    if (!used && nameRefusal(name) === null) return name;
  }
}
