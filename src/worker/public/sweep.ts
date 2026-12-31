// The jobs behind the projector: every five minutes what a request left undone or no request did, and each night the
// bucket against the rows, both ways. With a restored database not yet compared, both only take down.
import { DAY_MS, HOUR_MS, MINUTE_MS } from "../../../public/js/shared/units.js";
import { atItem, atPage, decode, encode } from "../../shared/public/manifest.ts";
import { trashLeftPictures } from "./draft.ts";
import { type PublicSetup, project, settle } from "./project.ts";
import { pageOpen } from "./rows.ts";
import { allowed, checked, EXTRAS_LACK, ITEM_FROM, isPublic, mayShow, PDF_OUT, WORDS_OUT } from "./rule.ts";

/** A change that has not reached the public address for this long is somebody's to look at. */
const LATE_MS = 15 * MINUTE_MS;
/** How long a dead address keeps its "gone" manifest. */
export const GONE_MS = 90 * DAY_MS;
/** A copy younger than this may be in the making: its row names it only when it is whole. */
const MAKING_MS = HOUR_MS;
const PAGES_PER_RUN = 200;
/** How long a picture nobody chose lies in the trash, which shows none of them. */
const PICTURE_TRASH_MS = 30 * DAY_MS;

/**
 * Every page that is not as its rows say: a change not projected, an item perhaps open that nobody may open (whoever
 * wrote the row), one that should be open and never was, one with no copy yet, and an open page of an account that is
 * not served; those of accounts that may have none are only.ts's. Throws at the end while a change is late, so the job counts as failed and the health answer tells an admin.
 */
export async function sweepPublic(s: PublicSetup | null, now = Date.now()): Promise<{ swept: number; more: boolean }> {
  if (!s) return { swept: 0, more: false };
  const may = mayShow(s);
  const { results } = await s.db
    .prepare(
      `SELECT user_id, min(first) AS first FROM (
         SELECT i.user_id, 0 AS first FROM ${ITEM_FROM}
           WHERE (i.live_at IS NOT NULL OR i.copy_key IS NOT NULL) AND NOT ${may}
         UNION ALL SELECT user_id, 0 FROM public_page p WHERE p.on_at IS NOT NULL AND p.publishing = 'on'
           AND p.reviewed_at IS NOT NULL AND ${allowed(s, "p.user_id")} AND NOT ${pageOpen(s)}
         UNION ALL SELECT user_id, 1 FROM public_page WHERE rev > projected_rev
         UNION ALL SELECT i.user_id, 2 FROM ${ITEM_FROM}
           WHERE (i.live_at IS NULL AND ${isPublic(s)})
             OR (${checked(s)} AND i.file_id IS NOT NULL AND (i.copy_key IS NULL OR ${EXTRAS_LACK}) AND ${may}))
       GROUP BY user_id ORDER BY first, random() LIMIT ?1`,
    )
    .bind(PAGES_PER_RUN)
    .all<{ user_id: string }>();
  for (const { user_id } of results) await settle(s, user_id, now);
  const late = await s.db
    .prepare("SELECT count(*) AS n FROM public_page WHERE rev > projected_rev AND rev < ?1")
    .bind(now - LATE_MS)
    .first<{ n: number }>();
  if (late?.n) throw new Error(`public pages late: ${late.n}`);
  return { swept: results.length, more: results.length === PAGES_PER_RUN };
}

/** Brings every page that is behind to what its rows say. True once none is: then the bucket holds what the switches let. */
export async function catchUp(s: PublicSetup): Promise<boolean> {
  const { results } = await s.db
    .prepare("SELECT user_id FROM public_page WHERE rev > projected_rev ORDER BY rev")
    .all<{ user_id: string }>();
  let done = true;
  for (const { user_id } of results) if (!(await project(s, user_id))) done = false;
  return done;
}

type Listed = { key: string; uploaded: Date };

/** The keys under `prefix`, a listing at a time. */
async function* listed(s: PublicSetup, prefix: string): AsyncGenerator<Listed[]> {
  let cursor: string | undefined;
  do {
    const part = await s.pages.list(cursor === undefined ? { prefix } : { prefix, cursor });
    yield part.objects;
    cursor = part.truncated ? part.cursor : undefined;
  } while (cursor !== undefined);
}

/** Those of `values` that `select` finds; it reads them as `json_each(?1)`. */
export async function among(s: PublicSetup, select: string, values: readonly string[]): Promise<Set<string>> {
  const { results } = await s.db.prepare(select).bind(JSON.stringify(values)).all<{ found: string }>();
  return new Set(results.map((r) => r.found));
}

/** Takes down a manifest no row stands behind, and removes one that has said "gone" for long enough. */
export async function close(s: PublicSetup, schema: typeof atPage | typeof atItem, { key }: Listed, now: number) {
  const object = await s.pages.get(key);
  if (!object) return false;
  if (decode(schema, await object.text())?.is === "gone") {
    if (object.uploaded.getTime() < now - GONE_MS) await s.pages.delete([key]);
    return false;
  }
  // Refused when a run has just written there: that run read rows newer than this listing.
  return (await s.pages.put(key, encode(schema, { is: "gone" }), { onlyIf: { etagMatches: object.etag } })) !== null;
}

/** Those of a listing of items that no row says visitors have; how many were open. */
export async function closeItems(s: PublicSetup, part: Listed[], now: number): Promise<number> {
  const live =
    "SELECT slug AS found FROM public_item WHERE live_at IS NOT NULL AND slug IN (SELECT value FROM json_each(?1))";
  const known = await among(
    s,
    live,
    part.map((o) => partOf(o.key, 1)),
  );
  let closed = 0;
  for (const o of part) if (!known.has(partOf(o.key, 1)) && (await close(s, atItem, o, now))) closed++;
  return closed;
}

export const partOf = (key: string, n: number): string => (key.split("/")[n] ?? "").replace(/\.json$/, "");

/** The nightly comparison. Each listing comes before its rows, so a row made in between is found and nothing new is taken. */
export async function comparePublic(
  s: PublicSetup | null,
  now = Date.now(),
): Promise<{ behind: number; closed: number; copies: number }> {
  const report = { behind: 0, closed: 0, copies: 0 };
  if (!s) return report;

  // From the rows to the bucket: a run reads every manifest that should be open and mends what differs.
  const { results: pages } = await s.db.prepare("SELECT user_id FROM public_page").all<{ user_id: string }>();
  for (const { user_id } of pages) if (!(await project(s, user_id, now))) report.behind++;

  // From the bucket to the rows: what no row stands behind.
  for await (const part of listed(s, "item/")) report.closed += await closeItems(s, part, now);
  for await (const part of listed(s, "page/")) {
    const owned =
      "SELECT name AS found FROM public_name WHERE user_id IS NOT NULL AND name IN (SELECT value FROM json_each(?1))";
    const known = await among(
      s,
      owned,
      part.map((o) => partOf(o.key, 1)),
    );
    for (const o of part) if (!known.has(partOf(o.key, 1)) && (await close(s, atPage, o, now))) report.closed++;
  }
  for await (const part of listed(s, "copy/")) {
    const named = (pdf: string) => `SELECT i.slug || '/' || i.copy_key AS found FROM ${ITEM_FROM}
      WHERE i.slug IN (SELECT value FROM json_each(?1)) AND i.copy_key IS NOT NULL ${pdf} AND ${mayShow(s)}`;
    const slugs = [...new Set(part.map((o) => partOf(o.key, 1)))];
    const whole = await among(s, named(""), slugs);
    const withPdf = await among(s, named(`AND ${PDF_OUT}`), slugs);
    const withText = await among(s, named(`AND ${WORDS_OUT}`), slugs);
    const holders = (key: string) =>
      key.endsWith("/doc.pdf") ? withPdf : key.endsWith("/text.json") ? withText : whole;
    const dead = part.filter((o) => {
      const copy = `${partOf(o.key, 1)}/${partOf(o.key, 2)}`;
      return o.uploaded.getTime() < now - MAKING_MS && !holders(o.key).has(copy);
    });
    if (dead.length > 0) await s.pages.delete(dead.map((o) => o.key));
    report.copies += dead.length;
  }
  await s.db
    .prepare("DELETE FROM public_gone WHERE removed_at < ?1")
    .bind(now - GONE_MS)
    .run();
  await trashLeftPictures(s.db, now, now + PICTURE_TRASH_MS).run();
  return report;
}
