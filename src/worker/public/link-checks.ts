// The checks of public links, on save and daily while shown: the address may be shown at all (`cleanLink`), and it is on
// no list (seam: link-risk). A listed link is taken down, asked about daily, and back once the answer is clear. With no
// answer nothing is cleared, and a first publication goes to the person who looks. Past the month's count nothing is
// asked, so that the service stays free: new links wait. So do those past their account's day.
import { cleanLink } from "../../../public/js/shared/links.js";
import { DAY_MS, HOUR_MS } from "../../../public/js/shared/units.js";
import { type BatchDb, dbOf } from "../auth/db.ts";
import type { LinkRisk } from "../seams/link-risk/index.ts";
import { answered, BATCH, type Due, due, followUp, type Notice, type Taken } from "./checks.ts";
import { kindsIn, type Open, WORDS_ALONE } from "./rule.ts";

/** Web Risk's Lookup API is free to 100,000 calls a month; the rest is room for what else uses the key. */
const MONTH_MAX = 99_000;
/** Of which so many a day may go to links that are shown already, so that the rest is always free for new ones. */
const AGAIN_MAX = Math.floor((MONTH_MAX * 2) / 3 / 31);
/** One row, whose `updated_at` says of which day it counts. */
const AGAIN = "public_webrisk_again";
/** A clear answer serves another new link to that address for so long, which then has to be asked about itself. */
export const FRESH_MS = 6 * HOUR_MS;

/** Counts one call of this UTC month, and says no once the month is full. */
async function mayAsk(db: BatchDb, now: number): Promise<boolean> {
  const counted = await db
    .prepare(
      `INSERT INTO setting (key, value, updated_at) VALUES (?1, '1', ?2)
       ON CONFLICT (key) DO UPDATE SET value = value + 1, updated_at = ?2 WHERE CAST(value AS INTEGER) < ?3`,
    )
    .bind(`public_webrisk:${new Date(now).toISOString().slice(0, 7)}`, now, MONTH_MAX)
    .run();
  return counted.meta.changes > 0;
}

const dayStart = (now: number) => now - (now % DAY_MS);

async function mayAskAgain(db: BatchDb, now: number): Promise<boolean> {
  const counted = await db
    .prepare(
      `INSERT INTO setting (key, value, updated_at) VALUES (?1, '1', ?2)
       ON CONFLICT (key) DO UPDATE SET value = CASE WHEN updated_at < ?4 THEN 1 ELSE value + 1 END, updated_at = ?2
         WHERE updated_at < ?4 OR CAST(value AS INTEGER) < ?3`,
    )
    .bind(AGAIN, now, AGAIN_MAX, dayStart(now))
    .run();
  return counted.meta.changes > 0;
}

async function refuseLink(db: BatchDb, item: Due, now: number) {
  const why: Taken = "link_listed";
  await db.batch([
    db
      .prepare(
        `UPDATE public_item SET check_state = 'refused', check_key = NULL, checked_at = ?2,
           hidden_at = coalesce(hidden_at, ?2), hidden_why = ?3 WHERE id = ?1 AND link_id = ?4`,
      )
      .bind(item.id, now, why, item.link_id),
    db.prepare("UPDATE public_page SET rev = max(rev + 1, ?2) WHERE user_id = ?1").bind(item.user_id, now),
  ]);
}

/**
 * Nothing of a person's stands against the item: no takedown in the admin's log, no report that is still open. A listed
 * link comes back by the service's answer only while this holds.
 */
const UNTOUCHED = `NOT EXISTS (SELECT 1 FROM admin_action a WHERE a.target_kind = 'public_item'
    AND a.target_id = i.user_id || '/' || i.id AND a.action IN ('public.hide', 'public.child_abuse'))
  AND NOT EXISTS (SELECT 1 FROM report r WHERE r.public_user_id = i.user_id AND r.status = 'open'
    AND (r.public_item_id = i.id OR (r.public_item_id IS NULL AND r.category IN ('child_safety', 'intimate_image'))))`;

/**
 * The listed links that are due: daily, or at once where an admin asked to check again (`waiting`). Clear brings the item
 * back; still listed, the owner is not told a second time.
 */
async function recheckListed(db: BatchDb, risk: LinkRisk, now: number, changed: Set<string>): Promise<void> {
  const { results } = await db
    .prepare(
      `SELECT i.id, i.user_id, i.link_id, i.check_state AS state, l.url FROM public_item i
       JOIN library_link l ON l.id = i.link_id
       WHERE i.hidden_why = 'link_listed' AND i.visibility != 'me' AND ${UNTOUCHED}
         AND (i.check_state = 'waiting'
           OR (i.check_state = 'refused' AND i.check_key IS NOT NULL AND i.checked_at <= ?1))
       ORDER BY i.checked_at IS NOT NULL, i.checked_at LIMIT ?2`,
    )
    .bind(now - DAY_MS, BATCH)
    .all<{ id: string; user_id: string; link_id: string; state: string; url: string }>();
  for (const item of results) {
    try {
      const url = cleanLink(item.url);
      if (url !== null && item.state === "refused" && !(await mayAskAgain(db, now))) continue;
      let answer: Awaited<ReturnType<LinkRisk>> = "listed";
      if (url !== null) answer = (await mayAsk(db, now)) ? await risk(url).catch(() => "unknown" as const) : "unknown";
      // The answer is about the link that was sent, and written only while the item still has it.
      const where = "id = ?1 AND check_state = ?2 AND hidden_why = 'link_listed' AND link_id = ?4";
      if (answer === "unknown") {
        await db
          .prepare(`UPDATE public_item SET checked_at = ?3 WHERE ${where}`)
          .bind(item.id, item.state, item.state === "refused" ? now - DAY_MS + HOUR_MS : now, item.link_id)
          .run();
      } else if (answer === "listed") {
        await db
          .prepare(`UPDATE public_item SET check_state = 'refused', check_key = ?4, checked_at = ?3 WHERE ${where}`)
          .bind(item.id, item.state, now, item.link_id)
          .run();
      } else {
        // A person may have decided while the service was asked.
        const still = `id IN (SELECT i.id FROM public_item i WHERE i.id = ?1 AND ${UNTOUCHED}) AND ${where}`;
        await db.batch([
          db
            .prepare(
              `UPDATE public_page SET rev = max(rev + 1, ?3) WHERE user_id IN
                 (SELECT user_id FROM public_item WHERE ${still})`,
            )
            .bind(item.id, item.state, now, item.link_id),
          db
            .prepare(
              `UPDATE public_item SET hidden_at = NULL, hidden_why = NULL, check_state = 'clear', check_key = ?4,
                 checked_at = ?3 WHERE ${still}`,
            )
            .bind(item.id, item.state, now, item.link_id),
        ]);
        changed.add(item.user_id);
      }
    } catch {
      console.error(JSON.stringify({ evt: "public_check_failed", itemId: item.id }));
    }
  }
}

/** What keeps one account's new links from using up the month for all. */
export interface Thrift {
  /** One more for this account today. */
  may(userId: string): Promise<boolean>;
  /** Whether the service has just found the address clear, and what it has said of it now. */
  isClear(url: string): Promise<boolean>;
  said(url: string, answer: "clear" | "listed"): Promise<void>;
}

/**
 * New links first. Then those that are shown and due again, the oldest answer first, as far as the day's share goes: one
 * that is late stays up.
 */
async function* dueLinks(db: BatchDb, kinds: Open, now: number, changed: Set<string>) {
  // No answer is that old: what is left are the links nobody was asked about as they are now.
  yield* await due(db, kinds, "link_id", now + 1, now, changed);
  for (const item of await due(db, kinds, "link_id", DAY_MS, now, changed)) {
    if (item.check_key !== item.key || item.state === "waiting") continue;
    if (!(await mayAskAgain(db, now))) return;
    yield item;
  }
}

export async function checkLinks(
  env: { DB: unknown; LIBRARY: unknown; GUEST_FILES: unknown },
  checks: {
    kinds: Open;
    risk: LinkRisk;
    tell(notice: Notice): Promise<void>;
    thrift?: Thrift;
  },
  now: number,
): Promise<{ changed: string[] }> {
  const db = dbOf(env.DB);
  const changed = new Set<string>();
  const when = { now, every: DAY_MS, retry: HOUR_MS };
  for await (const item of dueLinks(db, checks.kinds, now, changed)) {
    try {
      const url = item.url === null ? null : cleanLink(item.url);
      // One that is shown is asked about daily whatever its account did, and never by an answer of before.
      const thrift = item.state === "waiting" ? checks.thrift : undefined;
      if (url !== null && (await thrift?.isClear(url))) {
        // As old as makes it due by the time that answer has run out.
        await answered(db, item, "clear", { ...when, now: now - DAY_MS + FRESH_MS }, changed);
        continue;
      }
      if (url !== null && !((await thrift?.may(item.user_id)) !== false && (await mayAsk(db, now)))) {
        await answered(db, item, "unknown", when, changed);
        continue;
      }
      const risk = url === null ? "listed" : await checks.risk(url).catch(() => "unknown" as const);
      if (url !== null && risk !== "unknown") await checks.thrift?.said(url, risk);
      if (risk === "listed") {
        await refuseLink(db, item, now);
        changed.add(item.user_id);
      } else {
        const unseen = item.reviewed_at === null || item.reviewed_at === WORDS_ALONE;
        const first = risk === "unknown" && item.state === "waiting" && unseen;
        await answered(db, item, first ? "review" : risk, when, changed);
      }
    } catch {
      console.error(JSON.stringify({ evt: "public_check_failed", itemId: item.id }));
    }
  }
  if (kindsIn(checks.kinds).includes("link")) await recheckListed(db, checks.risk, now, changed);
  await followUp(env, checks.tell, now);
  return { changed: [...changed] };
}
