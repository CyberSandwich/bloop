// The checks of public files, and what they share with the checks of links (link-checks.ts). An item is `clear` only by
// an answer about what it shows now: `check_key` names that, and `unknown` leaves it closed. A change of what the page
// shows raises `rev` in the same batch; `changed` names those pages, for the caller to project at once.
import { DAY_MS, MINUTE_MS } from "../../../public/js/shared/units.js";
import { type BatchDb, dbOf } from "../auth/db.ts";
import { newRef } from "../ids.ts";
import { holdFiles, holdPeriod } from "../library/hold.ts";
import { type ImageProvider, type Match, match, type Need, proveAll } from "../seams/image-match/index.ts";
import { CHECKED, ITEM_FROM, KEY, mayShow, type Open } from "./rule.ts";

/** Lists grow, so a clear file is asked about again. */
const RECHECK_MS = 90 * DAY_MS;
/** One run asks about this many items at most, longest unasked first. */
export const BATCH = 20;
/** PDQ's makers advise discarding a hash of quality 49 or less (the PDQ readme of facebook/ThreatExchange). */
const QUALITY_MIN = 50;
/** What the providers have not said by then, of one file or to prove themselves, counts as not answered. */
const FILE_MS = MINUTE_MS;
/** No further file is begun after this; those left are the first of the next run. */
const RUN_MS = MINUTE_MS;
/** A clear file whose recheck has had no answer for this long is told to the admin. */
const UNANSWERED_MS = 7 * DAY_MS;

/**
 * Why a check took an item down; in `hidden_why`. While `check_key` is NULL what follows from it is still to be done.
 * `hash_low` is a match on a hash of low quality only: the item is not shown, and nothing is concluded from it.
 */
export type Taken = "hash_abuse" | "hash_intimate" | "hash_low" | "link_listed";
/** On a `waiting` item: its hashes will never all be there, so it is not waiting for them. */
const INCOMPLETE = "hash_incomplete";
/** On a `waiting` item: the providers did not get through it in time, `SLOW_TRIES` times. It is tried daily from then on. */
export const SLOW = "hash_slow";
const SLOW_TRIES = 3;
/** The marks of a waiting file that its owner reads as "couldn't be checked". */
export const UNCHECKABLE: readonly (string | null)[] = [INCOMPLETE, SLOW];
/** The setting that says an admin put this item back and its owner has not heard yet that it is open; its value is the file. */
export const PUT_BACK = "public_put_back:";

/** For the wiring to mail. Of `abuse` the owner is never told. */
export type Notice =
  | { kind: "hash_hit"; need: Need; reportId: string; userId: string }
  | { kind: "link_listed"; itemId: string; userId: string }
  | { kind: "hash_unconfirmed"; itemId: string; userId: string }
  | { kind: "provider_missing" | "provider_back"; provider: string }
  | { kind: "recheck_unanswered"; count: number };

const setting = (db: BatchDb, key: string, value: string, now: number) =>
  db.prepare("INSERT OR IGNORE INTO setting (key, value, updated_at) VALUES (?1, ?2, ?3)").bind(key, value, now);
const forget = (db: BatchDb, key: string) => db.prepare("DELETE FROM setting WHERE key = ?1").bind(key).run();

/** Tells once until `forget`, and again at the next run where the telling failed. */
async function tellOnce(
  db: BatchDb,
  key: string,
  tell: (notice: Notice) => Promise<void>,
  notice: Notice,
  now: number,
): Promise<void> {
  if ((await setting(db, key, "", now).run()).meta.changes === 0) return;
  await tell(notice).catch(async () => {
    console.error(JSON.stringify({ evt: "public_check_tell_failed", kind: notice.kind }));
    await forget(db, key);
  });
}

const BUMP = "UPDATE public_page SET rev = max(rev + 1, ?1)";

export interface Due {
  id: string;
  user_id: string;
  file_id: string | null;
  link_id: string | null;
  url: string | null;
  version: number | null;
  /** `refused`: by this very run, before its second question (`weakMatch`). */
  state: "waiting" | "clear" | "review" | "refused";
  check_key: string | null;
  /** `check_key` as it is once this item is answered for. */
  key: string;
  reviewed_at: number | null;
  /** A person looked at this very file and left it up, or put it back. */
  let_through: number;
}

/** A row that is `clear` by an answer about something else (a replaced file) is waiting again, before anything is asked. */
async function demoteStale(db: BatchDb, now: number, changed: Set<string>): Promise<void> {
  const stale = `check_state = 'clear' AND check_key IS NOT (${KEY})`;
  const { results } = await db
    .prepare(`SELECT DISTINCT i.user_id FROM public_item i WHERE ${stale}`)
    .all<{ user_id: string }>();
  if (results.length === 0) return;
  await db.batch([
    db.prepare(`${BUMP} WHERE user_id IN (SELECT i.user_id FROM public_item i WHERE ${stale})`).bind(now),
    db.prepare(`UPDATE public_item AS i SET check_state = 'waiting', checked_at = NULL WHERE ${stale}`),
  ]);
  for (const r of results) changed.add(r.user_id);
}

/** The shown items of one sort that want an answer: waiting, asked about something else, or asked `every` ago. */
export async function due(
  db: BatchDb,
  kinds: Open,
  sort: "file_id" | "link_id",
  every: number,
  now: number,
  changed: Set<string>,
): Promise<Due[]> {
  await demoteStale(db, now, changed);
  const { results } = await db
    .prepare(
      `SELECT i.id, i.user_id, i.file_id, i.link_id, i.check_state AS state, i.check_key, ${KEY} AS key, p.reviewed_at,
         (i.kept_at IS NOT NULL AND i.passed_id IS i.file_id) AS let_through,
         (SELECT url FROM library_link WHERE id = i.link_id) AS url,
         (SELECT version FROM library_file WHERE id = i.file_id) AS version
       FROM ${ITEM_FROM} WHERE i.${sort} IS NOT NULL AND ${mayShow(kinds)}
         AND ((i.check_state = 'waiting' AND i.hidden_why IS NOT '${INCOMPLETE}' AND i.hidden_why IS NOT '${SLOW}')
           OR (i.hidden_why IS '${SLOW}' AND i.checked_at <= ?3) OR i.check_key IS NOT (${KEY})
           OR i.checked_at IS NULL OR i.checked_at <= ?1)
       ORDER BY i.checked_at IS NOT NULL, i.checked_at LIMIT ?2`,
    )
    .bind(now - every, BATCH, now - DAY_MS)
    .all<Due>();
  return results;
}

/**
 * Writes an answer that takes nothing down, only where the row is still what was asked about. `clear` never ends a
 * person's `review`; `review` is for a first publication a service could not answer for. `unknown` changes no state and
 * is asked again: at the next run for what is closed, after `retry` for what was clear and stays so.
 */
export async function answered(
  db: BatchDb,
  item: Due,
  answer: "clear" | "review" | "unknown",
  { now, every, retry }: { now: number; every: number; retry: number },
  changed: Set<string>,
): Promise<void> {
  const same = "id = ?2 AND check_state = ?3 AND coalesce(file_id, link_id) IS ?4";
  const bound = [now, item.id, item.state, item.file_id ?? item.link_id] as const;
  if (answer === "unknown") {
    const at = item.state === "clear" ? now - every + retry : now;
    await db
      .prepare(`UPDATE public_item SET checked_at = ?1 WHERE ${same}`)
      .bind(at, ...bound.slice(1))
      .run();
    return;
  }
  const state = item.state === "review" ? "review" : answer;
  const writes = [
    db
      .prepare(`UPDATE public_item SET check_state = ?5, check_key = ?6, checked_at = ?1,
           hidden_why = CASE WHEN hidden_why IN ('hash_low', '${SLOW}') THEN NULL ELSE hidden_why END WHERE ${same}`)
      .bind(...bound, state, item.key),
  ];
  if (state !== item.state) {
    writes.unshift(
      db.prepare(`${BUMP} WHERE user_id IN (SELECT user_id FROM public_item WHERE ${same})`).bind(...bound),
    );
    changed.add(item.user_id);
  }
  await db.batch(writes);
}

/**
 * What is still to do about an item a check took down: hold the file for each report of the hit, tell, and only then
 * mark it done. A run that stops half way is finished by the next. A copy that fails keeps no mail back, and a report is
 * `mailed_at` only once its mail has left: until then the daily mail for untold reports names it too.
 */
export async function followUp(
  env: { DB: unknown; LIBRARY: unknown; GUEST_FILES: unknown },
  tell: (notice: Notice) => Promise<void>,
  now: number,
): Promise<void> {
  const db = dbOf(env.DB);
  const { results } = await db
    .prepare(
      `SELECT id, user_id, file_id, link_id, hidden_why AS why FROM public_item
       WHERE check_state = 'refused' AND check_key IS NULL
         AND hidden_why IN ('hash_abuse', 'hash_intimate', 'hash_low', 'link_listed')
       LIMIT ?1`,
    )
    .bind(BATCH)
    .all<{
      id: string;
      user_id: string;
      file_id: string | null;
      link_id: string | null;
      why: Taken;
    }>();
  for (const item of results) {
    try {
      if (item.why === "link_listed" || item.why === "hash_low")
        await tell({
          kind: item.why === "hash_low" ? "hash_unconfirmed" : "link_listed",
          itemId: item.id,
          userId: item.user_id,
        });
      else {
        // By the item too: its file may have been replaced since the hit, and it is the matched one that is held.
        const { results: reports } = await db
          .prepare(
            `SELECT id, category, file_id, mailed_at FROM report
             WHERE channel = 'hash' AND status = 'open' AND (public_item_id = ?1 OR file_id = ?2)`,
          )
          .bind(item.id, item.file_id)
          .all<{ id: string; category: string; file_id: string; mailed_at: number | null }>();
        let unheld: unknown;
        for (const report of reports) {
          const need: Need = report.category === "child_safety" ? "abuse" : "intimate";
          const target = { fileIds: [report.file_id] };
          await holdFiles(
            env,
            {
              reportId: report.id,
              target,
              keepMs: holdPeriod(report.category),
            },
            now,
          ).catch((e: unknown) => {
            unheld = e ?? new Error("hold");
          });
          if (report.mailed_at !== null) continue;
          await tell({
            kind: "hash_hit",
            need,
            reportId: report.id,
            userId: item.user_id,
          });
          await db.prepare("UPDATE report SET mailed_at = ?2 WHERE id = ?1").bind(report.id, now).run();
        }
        if (unheld) throw unheld;
      }
      // A file may stand on the page twice (item and picture): both are done with it.
      await db
        .prepare(
          `UPDATE public_item AS i SET check_key = ${KEY}
           WHERE check_state = 'refused' AND check_key IS NULL AND (id = ?1 OR file_id = ?2)`,
        )
        .bind(item.id, item.file_id)
        .run();
    } catch {
      console.error(
        JSON.stringify({
          evt: "public_check_follow_up_failed",
          itemId: item.id,
        }),
      );
    }
  }
}

/**
 * A hit refuses the file wherever it stands, stops the whole page and opens a case: a report of its own for each need
 * that matched, which the admin's list shows and the hold is made for.
 */
async function refuseFile(db: BatchDb, item: Due, needs: readonly Need[], now: number, changed: Set<string>) {
  const report = (need: Need) =>
    db
      .prepare(
        `INSERT INTO report (id, created_at, channel, file_id, category, detail, public_item_id, public_user_id)
         SELECT ?1, ?2, 'hash', ?3, ?4, 'A hash provider matched this file.', ?5, ?6 WHERE NOT EXISTS
           (SELECT 1 FROM report WHERE channel = 'hash' AND file_id = ?3 AND category = ?4 AND status = 'open')`,
      )
      .bind(newRef(), now, item.file_id, need === "abuse" ? "child_safety" : "intimate_image", item.id, item.user_id);
  const why: Taken = needs.includes("abuse") ? "hash_abuse" : "hash_intimate";
  await db.batch([
    ...needs.map(report),
    db
      .prepare(
        `UPDATE public_item SET check_state = 'refused', check_key = NULL, checked_at = ?2,
           hidden_at = coalesce(hidden_at, ?2), hidden_why = ?3 WHERE file_id = ?1 OR id = ?4`,
      )
      .bind(item.file_id, now, why, item.id),
    db.prepare(`${BUMP}, publishing = 'off' WHERE user_id = ?2`).bind(now, item.user_id),
  ]);
  changed.add(item.user_id);
}

/**
 * A match on hashes of low quality alone (a blank slide is one): the file is not shown and the admin is told. No finding
 * is filed, nothing is held and the page stays on.
 */
async function doubtFile(db: BatchDb, item: Due, now: number, changed: Set<string>) {
  const why: Taken = "hash_low";
  await db.batch([
    db
      .prepare(
        `UPDATE public_item SET check_state = 'refused', check_key = NULL, checked_at = ?2, hidden_why = ?3
         WHERE (file_id = ?1 OR id = ?4) AND hidden_at IS NULL`,
      )
      .bind(item.file_id, now, why, item.id),
    db.prepare(`${BUMP} WHERE user_id = ?2`).bind(now, item.user_id),
  ]);
  changed.add(item.user_id);
}

/**
 * A match on hashes that are not all of fair quality. It is written down before anything else is asked, so the file is
 * closed whatever becomes of the second question, which is about the fair ones alone: a match there refuses the file.
 * A person's word on this version stands for the weak match and for nothing more: the file is open only once every
 * provider has answered clearly, and waits until then.
 */
async function weakMatch(
  db: BatchDb,
  item: Due,
  others: "clear" | "unknown",
  fair: () => Promise<Match>,
  now: number,
  changed: Set<string>,
): Promise<void> {
  // Closed already, and a person has seen why: they are not asked again.
  const waits = item.let_through === 1 && item.state === "waiting";
  if (!waits) await doubtFile(db, item, now, changed);
  const again = await fair();
  if (again.answer === "hit") return refuseFile(db, item, again.needs, now, changed);
  if (item.let_through === 0) return;
  const clear = again.answer === "clear" && others === "clear";
  const when = { now, every: RECHECK_MS, retry: DAY_MS };
  if (clear) await answered(db, waits ? item : { ...item, state: "refused" }, "clear", when, changed);
  else if (waits) await answered(db, item, "unknown", when, changed);
}

/** Marks a file that waits for hashes it will never have, or takes the mark off one that has them after all. */
const markIncomplete = (db: BatchDb, item: Due, incomplete: boolean) =>
  db
    .prepare(
      `UPDATE public_item SET hidden_why = ?3, check_key = CASE WHEN ?3 IS NULL THEN check_key ELSE ?4 END
       WHERE id = ?1 AND file_id = ?2 AND check_state = 'waiting' AND hidden_at IS NULL
         AND (?3 IS NOT NULL OR hidden_why = '${INCOMPLETE}')`,
    )
    .bind(item.id, item.file_id, incomplete ? INCOMPLETE : null, item.key)
    .run();

/** Counts a run that ended before the providers had answered for a file that waits, and marks the file at the last one. */
async function ranOut(db: BatchDb, key: string, item: Due, now: number): Promise<void> {
  const tries = await db
    .prepare(
      `INSERT INTO setting (key, value, updated_at) VALUES (?1, '1', ?2)
       ON CONFLICT (key) DO UPDATE SET value = value + 1, updated_at = ?2 RETURNING CAST(value AS INTEGER) AS n`,
    )
    .bind(key, now)
    .first<{ n: number }>();
  if (!tries || tries.n < SLOW_TRIES) return;
  await db
    .prepare(
      `UPDATE public_item SET hidden_why = '${SLOW}', check_key = ?4, checked_at = ?3
       WHERE id = ?1 AND file_id = ?2 AND check_state = 'waiting' AND hidden_at IS NULL`,
    )
    .bind(item.id, item.file_id, now, item.key)
    .run();
}

/** How long clear files have gone without an answer to their recheck, told once until none does. */
async function unanswered(db: BatchDb, checks: FileChecks, now: number): Promise<void> {
  const row = await db
    .prepare(
      `SELECT count(*) AS n FROM ${ITEM_FROM} JOIN setting s ON s.key = 'public_unanswered:' || i.id
       WHERE ${CHECKED} AND ${mayShow(checks.kinds)} AND s.updated_at <= ?1`,
    )
    .bind(now - UNANSWERED_MS)
    .first<{ n: number }>();
  const key = "public_told:unanswered";
  if (row?.n) await tellOnce(db, key, checks.tell, { kind: "recheck_unanswered", count: row.n }, now);
  else await forget(db, key);
}

/** Tells that a provider is gone, and that it is back, at most once a day: one that comes and goes is one mail a day. */
async function tellTurn(
  db: BatchDb,
  tell: (notice: Notice) => Promise<void>,
  { name, proven }: { name: string; proven: boolean },
  now: number,
): Promise<void> {
  const key = `public_told:provider:${name}`;
  const [is, was] = proven ? ["back", "gone"] : ["gone", "back"];
  const turn = "SET value = ?2, updated_at = ?3 WHERE key = ?1 AND value = ?4 AND updated_at <= ?5";
  // With no row nothing was ever told, so there is nothing to be back from.
  const sql = proven
    ? `UPDATE setting ${turn}`
    : `INSERT INTO setting (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT (key) DO UPDATE ${turn}`;
  const done = await db
    .prepare(sql)
    .bind(key, is, now, was, now - DAY_MS)
    .run();
  if (done.meta.changes === 0) return;
  const kind = proven ? "provider_back" : "provider_missing";
  await tell({ kind, provider: name }).catch(async () => {
    console.error(JSON.stringify({ evt: "public_check_tell_failed", kind }));
    await db.prepare("UPDATE setting SET value = ?2, updated_at = 0 WHERE key = ?1").bind(key, was).run();
  });
}

/** The providers as this run may ask them, proved now; `sound`: every one of them could. */
async function proven(db: BatchDb, checks: FileChecks, now: number) {
  const all = await proveAll(checks.providers, now, AbortSignal.timeout(checks.fileMs ?? FILE_MS));
  for (const p of all) await tellTurn(db, checks.tell, p, now);
  await db
    .prepare("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('public_proven', '', ?1)")
    .bind(now)
    .run();
  return { providers: all.map((p) => p.provider), sound: all.every((p) => p.proven) };
}

interface FileRef {
  fileId: string;
  version: number;
  userId: string;
}

export interface FileChecks {
  /** The kinds that are open, and to whom (the setting). */
  kinds: Open;
  providers: readonly ImageProvider[];
  /**
   * Every PDQ hash of the version, as `hashesOf()` of the converter answers: all of them, or "unknown". "incomplete"
   * where its check.json is there and `hashesOf()` still answers "unknown": no job will add to it.
   */
  hashes(file: FileRef): Promise<readonly { hash: string; quality: number }[] | "unknown" | "incomplete">;
  /** Asks for the job that makes them; asking again for one that runs or failed is safe. */
  askForHashes(file: FileRef): Promise<void>;
  tell(notice: Notice): Promise<void>;
  /** The time one file has, for tests; `FILE_MS` without it. */
  fileMs?: number;
}

export async function checkFiles(
  env: { DB: unknown; LIBRARY: unknown; GUEST_FILES: unknown },
  checks: FileChecks,
  now: number,
): Promise<{ changed: string[] }> {
  const db = dbOf(env.DB);
  const changed = new Set<string>();
  const when = { now, every: RECHECK_MS, retry: DAY_MS };
  const items = await due(db, checks.kinds, "file_id", RECHECK_MS, now, changed);
  // Proved before any answer counts, and once a day when there is nothing to ask.
  const last = await db
    .prepare("SELECT updated_at AS at FROM setting WHERE key = 'public_proven'")
    .first<{ at: number }>();
  const { providers, sound } =
    items.length > 0 || !last || last.at <= now - DAY_MS
      ? await proven(db, checks, now)
      : { providers: [], sound: false };
  const end = Date.now() + RUN_MS;
  for (const item of items) {
    if (Date.now() > end) break;
    try {
      const file = {
        fileId: item.file_id as string,
        version: item.version as number,
        userId: item.user_id,
      };
      const hashes = await checks.hashes(file).catch(() => "unknown" as const);
      if (hashes === "unknown") {
        await checks.askForHashes(file).catch(() =>
          console.error(
            JSON.stringify({
              evt: "public_hash_ask_failed",
              itemId: item.id,
            }),
          ),
        );
      }
      const known = typeof hashes === "string" ? null : hashes;
      const until = AbortSignal.timeout(checks.fileMs ?? FILE_MS);
      const found = await match(providers, known ? known.map((h) => h.hash) : "unknown", until);
      const good = known?.filter((h) => h.quality >= QUALITY_MIN).map((h) => h.hash) ?? [];
      if (found.answer === "hit" && known && good.length < known.length) {
        const fair = async (): Promise<Match> =>
          good.length > 0 ? match(providers, good, until) : { answer: sound ? "clear" : "unknown" };
        await weakMatch(db, item, found.others, fair, now, changed);
      } else if (found.answer === "hit") await refuseFile(db, item, found.needs, now, changed);
      else {
        await answered(db, item, found.answer, when, changed);
        await markIncomplete(db, item, hashes === "incomplete");
      }
      // With a provider away it is not the file that takes too long: then nothing is counted.
      const slow = `public_slow:${item.id}`;
      if (!until.aborted) await forget(db, slow);
      else if (sound && item.state === "waiting") await ranOut(db, slow, item, now);
      // Since when a clear file has had no answer to its recheck.
      const since = `public_unanswered:${item.id}`;
      if (item.state === "clear" && found.answer === "unknown") await setting(db, since, "", now).run();
      else await forget(db, since);
    } catch {
      console.error(JSON.stringify({ evt: "public_check_failed", itemId: item.id }));
    }
  }
  await unanswered(db, checks, now);
  await followUp(env, checks.tell, now);
  return { changed: [...changed] };
}
