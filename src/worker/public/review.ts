// Reports about public pages and what an admin does about them (seam: moderation). A child abuse or intimate image report
// hides what it names at once; everything else waits for a person: the queue and the look here, the decision in decide.ts.
import { z } from "zod";
import { DAY_MS, HOUR_MS, MINUTE_MS } from "../../../public/js/shared/units.js";
import { type foundPage, LOOK_MINUTES, type publicQueue, type takenList } from "../../shared/contract/public.ts";
import {
  copyKey,
  type FileManifest,
  type ItemManifest,
  type PageManifest,
  slideText,
} from "../../shared/public/manifest.ts";
import { nameOf, skeleton } from "../../shared/public/names.ts";
import type { Place, RenderPage } from "../../shared/public/render.ts";
import { type BatchDb, dbOf } from "../auth/db.ts";
import { type Mailer, templateConfig } from "../auth/email.ts";
import { stripControls } from "../auth/templates.ts";
import type { Config } from "../config.ts";
import type { Env } from "../env.ts";
import { bucketOf } from "../library/bucket.ts";
import { storedAsset, storedBundle } from "../library/bundle.ts";
import { holdFiles, pendHolds } from "../library/hold.ts";
import { ADMIN_LOOK } from "../library/store.ts";
import { loggedBatch } from "../moderation/actions.ts";
import { PUT_BACK, SLOW } from "./checks.ts";
import { reportReceived } from "./mails.ts";
import { textOf } from "./project.ts";
import { hasWords, itemIn, readRows, wordsWait } from "./rows.ts";
import {
  AT_ONCE,
  CHECKED,
  checked,
  EXTRAS_WAIT,
  ITEM_FROM,
  LOOKED,
  linkNeedsNone,
  mayShow,
  type Open,
  PDF_OUT,
  PDF_REFUSED,
  PDF_WAIT,
  WORDS_OUT,
  WORDS_REFUSED,
  WORDS_WAIT,
} from "./rule.ts";
import type { AdminItem } from "./view.ts";

/** What this module asks of the projector and the owner's rows, so that no answer of theirs is worked out twice. */
export interface Publisher {
  /** Brings the public bucket in step with the account's rows; true once it is. */
  project(env: Env, userId: string): Promise<boolean>;
  /** Writes "gone" where a name that has no account any more was. */
  closeName(env: Env, name: string): Promise<boolean>;
  /** Every item of the account, its page's picture too, in the state its owner reads. */
  views(env: Env, userId: string): Promise<AdminItem[]>;
  /** The address of the account's page once visitors have it; null before, and while the pages are off. */
  pageAt(env: Env, userId: string): Promise<string | null>;
  /** The page and its items as visitors will get them once a person has approved, of what is checked and copied. */
  drawn(env: Env, userId: string): Promise<{ page: PageManifest; items: ItemManifest[] } | null>;
  render: RenderPage;
  /** Where that drawing finds its style and what its links lead to. */
  place(env: Env): Promise<Pick<Place, "origin" | "style">>;
  /** The kinds that are open, and to whom. */
  kinds(env: Env): Promise<Open>;
  /** The public bucket; null while there is none to use. */
  bucket(env: Env): Promise<unknown>;
}

// ---- A report ---------------------------------------------------------------------------------------------------------
/** How long a person has, from the arrival; a reason not listed has a day. The 48 hours are the law's. */
const HOURS: Readonly<Record<string, number>> = { child_safety: 0, intimate_image: 48 };
const HOURS_ELSE = 24;
const DUE_AT = `r.created_at + CASE r.category ${Object.entries(HOURS)
  .map(([category, hours]) => `WHEN '${category}' THEN ${hours * HOUR_MS}`)
  .join(" ")} ELSE ${HOURS_ELSE * HOUR_MS} END`;

/** What a report is filed as: an intimate image of someone under 18 is child abuse material, from the first moment. */
export const filedAs = (category: string, under18: boolean | undefined): string =>
  category === "intimate_image" && under18 ? "child_safety" : category;

/** `hidden_why`: hidden by this report until a person decides. A check writes its own, a person's is in decide.ts. */
export const byReport = (reportId: string) => `report:${reportId}`;
/** Of a page report, so many files are kept from deletion in one request. */
const PARK_MAX = 50;
/** What a report keeps of a page's links: enough to name each in a filing, and never more than a row can hold. */
const ABOUT_MAX_CHARS = 20_000;

/** What a report names. `itemId` is null for a page, and for a closed address whose item is gone too, which is `dead`. */
export interface Named {
  userId: string;
  itemId: string | null;
  dead: boolean;
  fileId: string | null;
  /** What stood there when the report came, for the front of its text: the owner can change or delete it afterwards. */
  about: string;
}

const quoted = (text: string) => JSON.stringify(stripControls(text));
export const NAME = "(SELECT name FROM public_name n WHERE n.user_id = p.user_id AND n.current = 1)";
const RAISE = "UPDATE public_page SET rev = max(rev + 1, ?1) WHERE user_id = ?2";

/** What the form's `item` (the address's slug) or `page` (its manifest's id) names; null for one that never was. */
export async function namedBy(env: Env, asked: { item?: string; page?: string }): Promise<Named | null> {
  const db = dbOf(env.DB);
  if (asked.item) {
    const at = (where: string) =>
      db
        .prepare(
          `SELECT i.id, i.user_id, i.file_id, i.title, i.visibility, i.slug, ${NAME} AS name,
             (SELECT url FROM library_link WHERE id = i.link_id) AS url FROM ${ITEM_FROM} ${where}`,
        )
        .bind(asked.item)
        .first<{
          id: string;
          user_id: string;
          file_id: string | null;
          title: string;
          visibility: string;
          slug: string;
          name: string | null;
          url: string | null;
        }>();
    // An old address: the item it led to, or the one that shows the same file or link now.
    const row =
      (await at("WHERE i.slug = ?1")) ??
      (await at(`JOIN public_gone g ON g.user_id = i.user_id AND (g.item_id = i.id OR g.source_id = coalesce(i.file_id, i.link_id))
        WHERE g.slug = ?1 ORDER BY g.item_id = i.id DESC, i.role LIMIT 1`));
    if (row) {
      const on = row.visibility === "page" && row.name ? ` on the page ${row.name}` : "";
      const old = row.slug === asked.item ? "" : ", reported at an address it had before";
      const what = row.url
        ? `The link ${quoted(row.title)} to ${stripControls(row.url)}`
        : `The file ${quoted(row.title)}`;
      return { userId: row.user_id, itemId: row.id, dead: false, fileId: row.file_id, about: `${what}${on}${old}.` };
    }
    const gone = await db
      .prepare("SELECT user_id FROM public_gone WHERE slug = ?1")
      .bind(asked.item)
      .first<{ user_id: string }>();
    const about = "An address that was closed by then.";
    return gone && { userId: gone.user_id, itemId: null, dead: true, fileId: null, about };
  }
  if (!asked.page) return null;
  const page = await db
    .prepare(`SELECT p.user_id, p.title, p.about, ${NAME} AS name FROM public_page p WHERE p.id = ?1`)
    .bind(asked.page)
    .first<{ user_id: string; title: string; about: string; name: string | null }>();
  if (!page) return null;
  const { results: links } = await db
    .prepare(
      `SELECT i.title, l.url FROM public_item i JOIN library_link l ON l.id = i.link_id
       WHERE i.user_id = ?1 AND i.visibility = 'page' ORDER BY i.position, i.id`,
    )
    .bind(page.user_id)
    .all<{ title: string; url: string }>();
  const lines = [
    `The page ${page.name ?? ""} ${quoted(page.title)}: ${quoted(page.about)}.`,
    ...links.map((l) => `${quoted(l.title)} ${stripControls(l.url)}`),
  ];
  const about = lines.join("\n").slice(0, ABOUT_MAX_CHARS);
  return { userId: page.user_id, itemId: null, dead: false, fileId: null, about };
}

interface PublicReport {
  category: string;
  public_item_id: string | null;
  public_user_id: string;
}

/** An open report about something public, from its own row. */
const openReport = (db: BatchDb, id: string) =>
  db
    .prepare(
      `SELECT category, public_item_id, public_user_id FROM report
       WHERE id = ?1 AND status = 'open' AND public_user_id IS NOT NULL`,
    )
    .bind(id)
    .first<PublicReport>();

/**
 * What a stored report does by itself: a child abuse or intimate image report hides the item it names, or for a page
 * everything the account shows. `dead`: it names a closed address whose item is gone, and hides nothing. An item a person
 * has looked at and left up stays. A child abuse report also keeps the files from
 * being deleted, in the same write, and copies nothing: reports come from anyone, so the copy is an admin's decision.
 */
export async function hideReported(
  env: Env,
  publisher: Pick<Publisher, "project">,
  reportId: string,
  now: number,
  dead = false,
): Promise<{ hidden: number; projected: boolean }> {
  const db = dbOf(env.DB);
  const report = await openReport(db, reportId);
  if (!report || !(AT_ONCE as readonly string[]).includes(report.category)) return { hidden: 0, projected: true };
  const { public_user_id: userId, public_item_id: itemId } = report;
  const why = byReport(reportId);
  const aimed = `user_id = ?1 AND (id = ?2 OR (?2 IS NULL AND visibility != 'me' AND ${!dead}))`;
  const named = {
    sql: `SELECT file_id FROM (SELECT file_id FROM public_item WHERE user_id = ? AND file_id IS NOT NULL
      AND (id = ? OR (? IS NULL AND visibility != 'me' AND ${!dead})) ORDER BY id LIMIT ${PARK_MAX})
      UNION SELECT file_id FROM report WHERE id = ?`,
    binds: [userId, itemId, itemId, reportId],
  };
  const [hidden] = await db.batch([
    db
      .prepare(
        `UPDATE public_item SET hidden_at = ?3, hidden_why = ?4 WHERE ${aimed} AND hidden_at IS NULL AND kept_at IS NULL`,
      )
      .bind(userId, itemId, now, why),
    // While the report is open its account's new links wait for a look. Those up when it came have had their chance to be
    // named by it, and stay.
    db
      .prepare(
        `UPDATE public_item AS i SET passed_id = i.link_id FROM public_page p, report r
         WHERE r.id = ?1 AND i.user_id = r.public_user_id AND p.user_id = i.user_id AND i.visibility != 'me'
           AND i.hidden_at IS NULL AND i.live_at IS NOT NULL AND ${CHECKED} AND i.checked_at <= r.created_at
           AND ${linkNeedsNone("AND urgent.id != r.id")}`,
      )
      .bind(reportId),
    db.prepare(RAISE).bind(now, userId),
    ...(report.category === "child_safety" ? pendHolds(db, reportId, named, now, { sql: "1", binds: [] }, true) : []),
  ]);
  return { hidden: hidden?.meta.changes ?? 0, projected: await projected(env, publisher, userId) };
}

/** The copies an admin's decision makes, of what the report parked and `fileId`; false when it has to be asked again. */
export async function copyEvidence(env: Env, db: BatchDb, reportId: string | null, fileId: string | null, now: number) {
  const { results } = await db
    .prepare("SELECT DISTINCT file_id FROM hold WHERE report_id = ?1 AND copied_at IS NULL")
    .bind(reportId)
    .all<{ file_id: string }>();
  const fileIds = [...new Set([...results.map((r) => r.file_id), ...(fileId ? [fileId] : [])])];
  if (fileIds.length === 0) return true;
  for (let round = 0; round * 10 <= PARK_MAX; round++) {
    if (!(await holdFiles(env, { reportId, target: { fileIds } }, now)).more) return true;
  }
  return false;
}

export const projected = async (env: Env, publisher: Pick<Publisher, "project">, userId: string): Promise<boolean> => {
  try {
    return await publisher.project(env, userId);
  } catch {
    // The rows are right and `rev` is ahead, so the sweep goes on; the answer must not say it is done.
    console.error(JSON.stringify({ evt: "public_project_failed", userId }));
    return false;
  }
};

/** To the reporter, when the report is new and gave an address. Only a child abuse report promises no second mail. */
export function acknowledge(mailer: Mailer, config: Config, email: string | null, category: string): void {
  if (!email) return;
  const child = category === "child_safety";
  const hours = HOURS[category] || HOURS_ELSE;
  void mailer({ to: email, thanks: true, ...reportReceived({ hours, answer: !child }, templateConfig(config)) });
}

// ---- What is waiting --------------------------------------------------------------------------------------------------
/** In the log: a confirmed child abuse finding undone as a mistake. Its row names the report of the finding. */
export const REVERSED = "public.reverse_finding";

/**
 * The takedowns of the account `user` (in SQL) that stand, over `admin_action a`: what was put back was a mistake. The
 * target of each is `<account>/<item or name>`, so it still counts once the owner has deleted the item.
 */
export const takedowns = (user: string) => `a.target_kind IN ('public_item', 'public_name')
  AND a.target_id > ${user} || '/' AND a.target_id < ${user} || '0'
  AND a.action IN ('public.hide', 'public.child_abuse', 'public.take_name')
  AND NOT EXISTS (SELECT 1 FROM admin_action b WHERE b.target_kind = a.target_kind AND b.target_id = a.target_id
    AND b.action IN ('public.put_back', '${REVERSED}') AND b.id > a.id)`;

/** How many of them in the last 12 months. */
async function takenDownBefore(env: Env, userId: string, now: number): Promise<number> {
  const row = await dbOf(env.DB)
    .prepare(`SELECT count(DISTINCT a.target_id) AS n FROM admin_action a WHERE ${takedowns("?1")} AND a.at > ?2`)
    .bind(userId, now - 365 * DAY_MS)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** Checked, and closed until a person has looked: a link whose check gave no answer, a new file, or a new link after a takedown. */
export const waitsFor = (open: Open): string => `((i.check_state = 'review' AND i.link_id IS NOT NULL)
  OR (${checked(open)} AND (i.link_id IS NOT NULL OR i.copy_key IS NOT NULL) AND NOT ${LOOKED}))`;
/** The words or the PDF wait, beside pictures that are checked and copied: those of a new file wait with it. */
export const extrasDue = (open: Open): string => `(${checked(open)} AND i.copy_key IS NOT NULL AND ${EXTRAS_WAIT})`;
const stateOf = (waits: string, out: string, refused: string) =>
  `CASE WHEN ${refused} THEN 'refused' WHEN ${out} THEN 'out' WHEN ${waits} THEN 'waiting' END`;
const EXTRAS = `${stateOf(WORDS_WAIT, WORDS_OUT, WORDS_REFUSED)} AS words, ${stateOf(PDF_WAIT, PDF_OUT, PDF_REFUSED)} AS pdf`;
/**
 * Stopped by a match on a hash of low quality alone (checks.ts), from which nothing follows: a person looks and decides.
 * Any other match is shown to nobody here and comes back only by its own case.
 */
export const DOUBTED = "(i.check_state = 'refused' AND i.hidden_why IS 'hash_low')";
/** A listed link that no person has taken down as well: the service's answer alone can bring it back. */
export const LISTED = `(i.check_state = 'refused' AND i.hidden_why IS 'link_listed' AND NOT EXISTS (SELECT 1 FROM admin_action a
  WHERE a.target_kind = 'public_item' AND a.target_id = i.user_id || '/' || i.id AND a.action = 'public.hide'))`;
/**
 * Its file was disabled on a child abuse report and is enabled again: the evidence is held still, which keeps the item
 * closed (rule.ts) until a person has looked at it here and left it up. Not while another such report is open. Over `i`.
 */
export const ENABLED = `(i.visibility != 'me' AND i.hidden_at IS NULL AND i.kept_at IS NULL AND i.check_state != 'refused'
  AND EXISTS (SELECT 1 FROM library_file e WHERE e.id = i.file_id AND e.disabled_at IS NULL AND e.trashed_at IS NULL)
  AND EXISTS (SELECT 1 FROM admin_action a WHERE a.target_kind = 'file' AND a.target_id = i.file_id AND a.action = 'file.enable')
  AND EXISTS (SELECT 1 FROM hold h JOIN report r ON r.id = h.report_id WHERE h.file_id = i.file_id
    AND r.category = 'child_safety' AND r.resolution IS NOT 'dismissed')
  AND NOT EXISTS (SELECT 1 FROM hold h JOIN report r ON r.id = h.report_id WHERE h.file_id = i.file_id
    AND r.category = 'child_safety' AND r.status = 'open'))`;
/** A pause is over by the written rule after this; ending it is an admin's to do. */
const PAUSE_MS = 30 * DAY_MS;
const QUEUE_MAX = 100;
type Queue = z.infer<typeof publicQueue>;

type Looked = Queue["waiting"][number]["items"][number];

/** The pages a finished conversion made, which the look opens by number. */
const PAGES = `(SELECT CASE WHEN json_extract(d.outputs, '$.groups.image') THEN 1
    WHEN json_extract(d.outputs, '$.groups.slides') THEN json_extract(d.outputs, '$.rendered') END
  FROM library_file f JOIN derived d ON d.file_id = f.id AND d.version = f.version AND d.owner_kind = 'library'
  WHERE f.id = i.file_id AND d.status IN ('done', 'ready720'))`;
/** The account's items as the admin's lists give them; `shown` are those it shows to anyone. */
async function itemsOf(env: Env, publisher: Pick<Publisher, "views">, userId: string) {
  const views = await publisher.views(env, userId);
  const { results: rows } = await dbOf(env.DB)
    .prepare(
      `SELECT i.id, i.check_state, l.url, ${EXTRAS}, ${PAGES} AS pages FROM public_item i LEFT JOIN library_link l ON l.id = i.link_id
       WHERE i.user_id = ?1`,
    )
    .bind(userId)
    .all<{ id: string; check_state: string; url: string | null } & Pick<Looked, "words" | "pdf" | "pages">>();
  const of = new Map(rows.map((r) => [r.id, r]));
  const items = views.map(({ id, title, kind, state }): Looked => {
    const row = of.get(id);
    const extras = { words: row?.words ?? null, pdf: row?.pdf ?? null, pages: row?.pages ?? null };
    return { id, title, kind, state, url: row?.url ?? null, unanswered: row?.check_state === "review", ...extras };
  });
  return { items, shown: new Set(views.filter((v) => v.visibility !== "me").map((v) => v.id)) };
}

/** Looks, open reports and pauses that are over, each by what is due first. */
export async function queueOf(env: Env, publisher: Pick<Publisher, "views" | "kinds">, now: number): Promise<Queue> {
  const db = dbOf(env.DB);
  const open = await publisher.kinds(env);
  const [waiting, reports, paused, stopped] = await Promise.all([
    db
      .prepare(
        `SELECT * FROM (SELECT p.id AS page, p.rev, p.user_id, ${NAME} AS name, min(i.created_at) AS since FROM ${ITEM_FROM}
           WHERE ${mayShow(open)} AND (p.reviewed_at IS NULL OR ${waitsFor(open)} OR ${extrasDue(open)}) GROUP BY p.user_id
         UNION ALL SELECT p.id, p.rev, p.user_id, ${NAME}, p.on_at FROM public_page p WHERE ${wordsWait(open)})
         ORDER BY since LIMIT ${QUEUE_MAX}`,
      )
      .all<{ page: string; rev: number; user_id: string; name: string | null; since: number }>(),
    db
      .prepare(
        `SELECT p.id AS page, p.rev, p.user_id, ${NAME} AS name, r.id AS report, r.category, r.detail, r.created_at AS at,
           ${DUE_AT} AS due_at, r.public_item_id AS item
         FROM report r JOIN public_page p ON p.user_id = r.public_user_id
         WHERE r.status = 'open' ORDER BY due_at, at, report LIMIT ${QUEUE_MAX}`,
      )
      .all<{
        page: string;
        rev: number;
        user_id: string;
        name: string | null;
        report: string;
        category: string;
        detail: string;
        at: number;
        due_at: number;
        item: string | null;
      }>(),
    db
      .prepare(
        `SELECT * FROM (SELECT p.id AS page, p.rev, ${NAME} AS name, (SELECT max(a.at) FROM admin_action a
             WHERE a.target_kind = 'public_page' AND a.target_id = p.user_id AND a.action = 'public.pause') AS since
           FROM public_page p WHERE p.publishing = 'paused') WHERE since <= ?1 ORDER BY since LIMIT ${QUEUE_MAX}`,
      )
      .bind(now - PAUSE_MS)
      .all<Queue["paused"][number]>(),
    db
      .prepare(
        `SELECT p.id AS page, p.rev, p.user_id, ${NAME} AS name, i.id AS item,
           CASE WHEN ${ENABLED} THEN (SELECT max(a.at) FROM admin_action a
             WHERE a.target_kind = 'file' AND a.target_id = i.file_id AND a.action = 'file.enable')
             ELSE coalesce(i.checked_at, i.created_at) END AS since,
           CASE WHEN i.link_id IS NOT NULL THEN 'link' WHEN i.check_state = 'refused' THEN 'match' WHEN ${ENABLED} THEN 'enabled'
             WHEN i.hidden_why IS '${SLOW}' THEN 'slow' ELSE 'waits' END AS "by" FROM ${ITEM_FROM}
         WHERE i.visibility != 'me' AND ((${DOUBTED} AND i.hidden_at IS NULL) OR ${LISTED} OR ${ENABLED}
           OR (i.check_state = 'waiting' AND ${mayShow(open)} AND (i.hidden_why IS '${SLOW}' OR EXISTS (
             SELECT 1 FROM setting s WHERE s.key = '${PUT_BACK}' || i.id AND s.value = i.file_id)))) AND NOT ${CHILD}
         ORDER BY since LIMIT ${QUEUE_MAX}`,
      )
      .all<{
        page: string;
        rev: number;
        user_id: string;
        name: string | null;
        item: string;
        since: number;
        by: Queue["stopped"][number]["by"];
      }>(),
  ]);
  const users = [...new Set([...waiting.results, ...reports.results, ...stopped.results].map((r) => r.user_id))];
  const known = new Map<string, { items: Looked[]; shown: Set<string>; earlier: number }>();
  for (const userId of users) {
    known.set(userId, {
      ...(await itemsOf(env, publisher, userId)),
      earlier: await takenDownBefore(env, userId, now),
    });
  }
  return {
    paused: paused.results,
    stopped: stopped.results.flatMap(({ page, name, rev, since, by, user_id, item: id }) => {
      const item = known.get(user_id)?.items.find((i) => i.id === id);
      return item ? [{ page, name, rev, since, by, item }] : [];
    }),
    waiting: waiting.results.map((r) => {
      const of = known.get(r.user_id);
      return {
        page: r.page,
        name: r.name,
        rev: r.rev,
        since: r.since,
        items: of?.items.filter((i) => of.shown.has(i.id)) ?? [],
      };
    }),
    reports: reports.results.map((r) => {
      const of = known.get(r.user_id);
      return {
        page: r.page,
        rev: r.rev,
        name: r.name,
        report: r.report,
        category: r.category,
        detail: r.detail,
        at: r.at,
        dueAt: r.due_at,
        item: of?.items.find((i) => i.id === r.item) ?? null,
        earlier: of?.earlier ?? 0,
      };
    }),
  };
}

/** What an address somebody wrote is of: a name, or the slug of an item. Null for another site's, and for no address. */
function addressed(typed: string, hosts: readonly string[]): { name: string } | { slug: string } | null {
  if (!/[/.:]/.test(typed)) return { name: nameOf(typed) };
  const url = URL.parse(/^https?:\/\//i.test(typed) ? typed : `https://${typed}`);
  if (!url || !hosts.includes(url.host)) return null;
  const [first = "", second = ""] = url.pathname.split("/").filter(Boolean);
  if (first === "i" && second) return { slug: second };
  return first ? { name: nameOf(first) } : null;
}

/** The page an address is of, now or before, whatever the lists have; null when nobody can be meant. */
export async function findPage(
  env: Env,
  config: Pick<Config, "origin">,
  publisher: Publisher,
  typed: string,
): Promise<z.infer<typeof foundPage> | null> {
  const db = dbOf(env.DB);
  const { origin } = await publisher.place(env);
  const at = addressed(
    typed,
    [origin, config.origin].flatMap((o) => URL.parse(o)?.host ?? []),
  );
  if (!at) return null;
  const item = "slug" in at ? await namedBy(env, { item: at.slug }) : null;
  if ("slug" in at && !item?.itemId) return null;
  // A name an admin took is nobody's any more: only the log knows whose it was.
  const named = (name: string) =>
    db
      .prepare(
        `SELECT coalesce(n.user_id, (SELECT substr(a.target_id, 1, length(a.target_id) - length(n.name) - 1) FROM admin_action a
           WHERE a.target_kind = 'public_name' AND a.action = 'public.take_name' AND a.target_id LIKE '%/' || n.name
           ORDER BY a.id DESC LIMIT 1)) AS user_id
         FROM public_name n WHERE n.skeleton = ?1 AND n.name = ?2`,
      )
      .bind(skeleton(name), name)
      .first<{ user_id: string | null }>();
  const userId = "name" in at ? (await named(at.name))?.user_id : item?.userId;
  if (!userId) return null;
  const page = await db
    .prepare(`SELECT p.id AS page, p.rev, p.publishing, ${NAME} AS name FROM public_page p WHERE p.user_id = ?1`)
    .bind(userId)
    .first<Omit<z.infer<typeof foundPage>, "items">>();
  if (!page) return null;
  const { items, shown } = await itemsOf(env, publisher, userId);
  const seen = items.filter((i) => shown.has(i.id) && (!item || i.id === item.itemId));
  return item && seen.length === 0 ? null : { ...page, items: seen };
}

// ---- The look ---------------------------------------------------------------------------------------------------------
/** Not undone as a mistake: the log's row of that names the finding's report. */
export const stands = (reportId: string) => `NOT EXISTS (SELECT 1 FROM admin_action z
  WHERE z.report_id = ${reportId} AND z.action = '${REVERSED}')`;
/**
 * The confirmed cases that stand, as SQL: a finding in the log, or a report filed with the National Crime Agency. `which`
 * is "" for any, or a test of the report's id with one bind, which each of these takes twice.
 */
const cases = (user: string, report: string, target: string, which: string) => `(EXISTS (SELECT 1 FROM report r
    WHERE r.public_user_id = ${user} AND r.nca_ref IS NOT NULL AND ${report} AND ${stands("r.id")} ${which && `AND r.id ${which}`})
  OR EXISTS (SELECT 1 FROM admin_action a WHERE ${target} AND a.action = 'public.child_abuse' AND ${stands("a.report_id")}
    ${which && `AND a.report_id ${which}`}))`;
/** The row of `report` is of a finding on a public page that stands: what `reverses` may name. */
export const STANDING = `(report.public_user_id IS NOT NULL AND ${stands("report.id")} AND (report.nca_ref IS NOT NULL
  OR EXISTS (SELECT 1 FROM admin_action a WHERE a.report_id = report.id AND a.action = 'public.child_abuse')))`;
/** Of the item itself, over `i`; of the page itself; and of anything on it. */
export const itemCase = (which = "") =>
  cases(
    "i.user_id",
    "r.public_item_id = i.id",
    "a.target_kind = 'public_item' AND a.target_id = i.user_id || '/' || i.id",
    which,
  );
export const pageCase = (user: string, which = "") =>
  cases(user, "r.public_item_id IS NULL", `a.target_kind = 'public_page' AND a.target_id = ${user}`, which);
export const anyItemCase = (user: string, which = "") =>
  cases(
    user,
    "r.public_item_id IS NOT NULL",
    `a.target_kind = 'public_item' AND a.target_id > ${user} || '/' AND a.target_id < ${user} || '0'`,
    which,
  );
const openCase = (user: string, more: string) => `EXISTS (SELECT 1 FROM report r WHERE r.public_user_id = ${user}
  AND r.category = 'child_safety' AND r.status = 'open' ${more})`;
/** The page itself is in a child abuse case, open or confirmed. Over `p`. */
export const CHILD_PAGE = `(${openCase("p.user_id", "AND r.public_item_id IS NULL")} OR ${pageCase("p.user_id")})`;
/** The item is, or its page: no one opens it here, and its owner gets no mail. Over `i`. */
export const CHILD = `(i.hidden_why IS 'hash_abuse'
  OR ${openCase("i.user_id", "AND (r.public_item_id = i.id OR r.public_item_id IS NULL)")}
  OR ${itemCase()} OR ${pageCase("i.user_id")})`;
/** Taken down, or its account is suspended: visitors have no copy of it, and an appeal needs it seen. Over `i` and `u`. */
const CLOSED = "(i.hidden_at IS NOT NULL OR u.suspended_at IS NOT NULL)";
/** A child abuse finding was confirmed of it or its page, or one was filed, also where that was a mistake. Over `i`. */
const FOUND_ONCE = `(EXISTS (SELECT 1 FROM admin_action a WHERE a.action = 'public.child_abuse'
    AND ((a.target_kind = 'public_item' AND a.target_id = i.user_id || '/' || i.id)
      OR (a.target_kind = 'public_page' AND a.target_id = i.user_id)))
  OR EXISTS (SELECT 1 FROM report r WHERE r.public_user_id = i.user_id AND r.nca_ref IS NOT NULL
    AND (r.public_item_id = i.id OR r.public_item_id IS NULL)))`;
/**
 * What the look opens from the library's own prepared pages, over `i`, its file `f` and its owner `u`: what a doubtful match
 * stopped, and what is closed or enabled again, as this very version was checked. Never what was once found to be child
 * abuse: the record and its hashes are enough there.
 */
const prepared = (open: Open): string => `(NOT ${CHILD} AND NOT ${FOUND_ONCE} AND (${DOUBTED}
  OR ((${CLOSED} OR ${ENABLED}) AND ${checked(open)})))`;
const WITH_FILE = "public_item i JOIN library_file f ON f.id = i.file_id JOIN app_user u ON u.id = i.user_id";
/** What the look may show. A link whose check gave no answer stands in the queue instead, as text. */
const seenOf = (open: Open): string => `${checked(open)} AND NOT ${CHILD}`;
/**
 * A look at the page is at an item too, and not at its words alone: one that is checked, and copied where it is a file. What
 * is still prepared, has failed or has no answer yet is not drawn. The page's picture is no item. Over `p`.
 */
export const itemSeen = (open: Open): string => `EXISTS (SELECT 1 FROM public_item i WHERE i.user_id = p.user_id
  AND i.role = 'item' AND ${mayShow(open)} AND (i.link_id IS NOT NULL OR i.copy_key IS NOT NULL) AND ${seenOf(open)})`;

const TAKEN_PAGE = 50;
type Taken = z.infer<typeof takenList>;

/**
 * What a person took down or left out and has not put back, newest first: the row is their last word on it in the log, so an item that
 * a check or a report hid since is in the other lists instead. A page that is off is here also where the check turned it
 * off, once no report of a match is open: that report is the way to it before.
 */
export async function takenOf(
  env: Env,
  publisher: Pick<Publisher, "views">,
  after: { at: number; id: string } | null,
): Promise<Taken> {
  const columns = `a.reason, p.user_id, p.id AS page, p.rev, ${NAME} AS name`;
  const { results } = await dbOf(env.DB)
    .prepare(
      `SELECT * FROM (
         SELECT 'item' AS what, i.id, a.at, ${columns}, i.id AS item, ${CHILD} AS closed FROM ${ITEM_FROM}
           JOIN admin_action a ON a.id = (SELECT max(b.id) FROM admin_action b WHERE b.target_kind = 'public_item'
             AND b.target_id = i.user_id || '/' || i.id
             AND b.action IN ('public.hide', 'public.child_abuse', 'public.put_back', '${REVERSED}'))
           WHERE i.hidden_at IS NOT NULL AND a.action IN ('public.hide', 'public.child_abuse')
         UNION ALL
         SELECT 'words', i.id, a.at, ${columns}, i.id, ${CHILD} FROM ${ITEM_FROM}
           JOIN admin_action a ON a.id = (SELECT max(b.id) FROM admin_action b WHERE b.target_kind = 'public_item'
             AND b.target_id = i.user_id || '/' || i.id AND b.action = 'public.refuse_words')
           WHERE i.hidden_at IS NULL AND (${WORDS_REFUSED} OR ${PDF_REFUSED})
         UNION ALL
         SELECT 'page', p.id, coalesce(a.at, (SELECT max(i.checked_at) FROM public_item i WHERE i.user_id = p.user_id
             AND i.check_state = 'refused'), p.rev) AS at, ${columns}, NULL AS item,
           ${openCase("p.user_id", "")} OR ${pageCase("p.user_id")} OR ${anyItemCase("p.user_id")} AS closed
         FROM public_page p LEFT JOIN admin_action a ON a.action IN ('public.off', 'public.child_abuse')
           AND a.id = (SELECT max(b.id) FROM admin_action b
             WHERE (b.target_kind = 'public_page' AND b.target_id = p.user_id
                 AND b.action IN ('public.off', 'public.child_abuse', 'public.on', '${REVERSED}'))
               OR (b.target_kind = 'public_item' AND b.target_id > p.user_id || '/' AND b.target_id < p.user_id || '0'
                 AND b.action = 'public.child_abuse'))
         WHERE p.publishing = 'off' AND (a.id IS NOT NULL OR NOT EXISTS (SELECT 1 FROM report r
           WHERE r.public_user_id = p.user_id AND r.channel = 'hash' AND r.status = 'open')))
       WHERE ?1 IS NULL OR (at, id) < (?1, ?2) ORDER BY at DESC, id DESC LIMIT ${TAKEN_PAGE + 1}`,
    )
    .bind(after?.at ?? null, after?.id ?? null)
    .all<{
      what: Taken["taken"][number]["what"];
      id: string;
      at: number;
      reason: string | null;
      user_id: string;
      page: string;
      rev: number;
      name: string | null;
      item: string | null;
      closed: number;
    }>();
  const rows = results.slice(0, TAKEN_PAGE);
  const last = rows.at(-1);
  const known = new Map<string, Looked[]>();
  for (const userId of new Set(rows.filter((r) => r.item).map((r) => r.user_id)))
    known.set(userId, (await itemsOf(env, publisher, userId)).items);
  return {
    taken: rows.map(({ what, page, name, rev, at, reason, closed, item, user_id }) => ({
      ...{ what, page, name, rev, at, reason, closed: closed === 1 },
      item: known.get(user_id)?.find((i) => i.id === item) ?? null,
    })),
    next: results.length > TAKEN_PAGE && last ? `${last.at}.${last.id}` : null,
  };
}

export const log = (adminUserId: string, action: string, targetKind: string, targetId: string, reason: string) => ({
  at: Date.now(),
  adminUserId,
  action: `public.${action}`,
  targetKind,
  targetId,
  reason,
});

/**
 * The page as visitors will see it, as HTML with no script; null when there is nothing that may be looked at. Where no item
 * may be shown, or not yet, it is the name and the words, which an Approve publishes too; not of a page in a child abuse
 * case.
 */
export async function lookAtPage(env: Env, config: Config, publisher: Publisher, adminId: string, pageId: string) {
  const db = dbOf(env.DB);
  const open = await publisher.kinds(env);
  const page = await db
    .prepare(`SELECT p.user_id, ${hasWords(open)} AND NOT ${CHILD_PAGE} AS words FROM public_page p WHERE p.id = ?1`)
    .bind(pageId)
    .first<{ user_id: string; words: number }>();
  if (!page) return null;
  const { results } = await db
    .prepare(`SELECT i.id, i.slug FROM public_item i WHERE i.user_id = ?1 AND ${seenOf(open)}`)
    .bind(page.user_id)
    .all<{ id: string; slug: string }>();
  const ids = new Map(results.map((r) => [r.slug, r.id]));
  const drawn = ids.size > 0 || page.words === 1 ? await publisher.drawn(env, page.user_id) : null;
  if (!drawn) return null;
  // The log row first: nothing is looked at unlogged. It opens the pictures of this page for a while (`lookAtItem`).
  await loggedBatch(db, log(adminId, "view", "public_page", page.user_id, "the page"), []);
  // The drawing is another module's; what may be seen is decided here.
  const { picture, items, ...rest } = drawn.page;
  const allowed: PageManifest = {
    ...rest,
    picture: picture && ids.has(picture.slug) ? picture : null,
    items: items.filter((i) => ids.has(i.slug)),
  };
  return publisher.render(allowed, {
    ...(await publisher.place(env)),
    report: `${config.origin}/report`,
    picture: (slug) => `${config.origin}/api/admin/public/items/${ids.get(slug)}/p/1`,
    script: "",
  });
}

/** An admin's look that is still going on, over `admin_action a`; binds since when, and whose. */
const LOOKING = "a.at > ? AND a.action = 'public.view' AND a.admin_user_id = ?";

/**
 * Page `n` of an item from the copy visitors will get; an image has one. It belongs to a look this admin has just begun
 * at the item's page, which is the log row for all of them. Null without one, and for what may not be looked at.
 */
export async function lookAtItem(env: Env, publisher: Publisher, adminId: string, itemId: string, n: number) {
  const db = dbOf(env.DB);
  const bucket = await publisher.bucket(env);
  const open = await publisher.kinds(env);
  const item = await db
    .prepare(`SELECT i.user_id, i.slug FROM public_item i JOIN app_user u ON u.id = i.user_id
         WHERE i.id = ? AND i.copy_key IS NOT NULL AND ${seenOf(open)} AND NOT ${CLOSED} AND EXISTS (SELECT 1 FROM admin_action a WHERE a.target_kind = 'public_page' AND a.target_id = i.user_id
           AND ${LOOKING})`)
    .bind(itemId, Date.now() - LOOK_MINUTES * MINUTE_MS, adminId)
    .first<{ user_id: string; slug: string }>();
  if (!item) return lookAtPrepared(env, open, adminId, itemId, n);
  if (!bucket) return null;
  const file = (await publisher.drawn(env, item.user_id))?.items.find(
    (one): one is FileManifest => one.is === "file" && one.slug === item.slug,
  );
  const picture = file && pictureOf(file, n);
  if (!file || !picture) return null;
  const { path, range, type } = picture;
  const object = await bucketOf(bucket).get(copyKey(file.slug, file.copy, path), range ? { range } : undefined);
  return object && { body: object.body, type };
}

const slidesJson = z.object({ offsets: z.record(z.string(), z.array(z.tuple([z.number(), z.number()]))) });

/**
 * Page `n` of a file that is `prepared`. It has no public copy, so the page is the one bloop prepared for the library. It
 * stands on no page to look at: its first picture begins the look, and is the log row for the rest.
 */
async function lookAtPrepared(env: Env, open: Open, adminId: string, itemId: string, n: number) {
  const db = dbOf(env.DB);
  const item = await db
    .prepare(
      `SELECT i.user_id, i.file_id, f.version, ${DOUBTED} AS doubted FROM ${WITH_FILE} WHERE i.id = ?1 AND ${prepared(open)}`,
    )
    .bind(itemId)
    .first<{ user_id: string; file_id: string; version: number; doubted: number }>();
  const stored = item && (await storedBundle(env, item.user_id, item.file_id, item.version, ADMIN_LOOK));
  if (!stored) return null;
  const image = ([1920, 3840] as const).filter((w) => stored.outputs.files.some((f) => f.path === `i/${w}.jpg`));
  const slides = await storedAsset(env, stored, "slides.json")?.body();
  const packs = slides?.ok ? slidesJson.parse(await new Response(slides.stream).json()).offsets : {};
  const picture = pictureOf({ image, packs }, n);
  const asset = picture && storedAsset(env, stored, picture.path);
  if (!asset) return null;
  const entry = log(
    adminId,
    "view",
    "public_item",
    `${item.user_id}/${itemId}`,
    item.doubted ? "a doubtful match" : "its pages, closed to visitors",
  );
  await loggedBatch(
    db,
    {
      ...entry,
      when: {
        sql: `NOT EXISTS (SELECT 1 FROM admin_action a WHERE a.target_kind = 'public_item' AND a.target_id = ? AND ${LOOKING}
          AND a.reason = ?)`,
        binds: [entry.targetId, entry.at - LOOK_MINUTES * MINUTE_MS, adminId, entry.reason],
      },
    },
    [],
  );
  const read = await asset.body(picture.range ?? undefined);
  return read.ok ? { body: read.stream, type: picture.type } : null;
}

/** What the look may open beside the pictures: what the owner lets out, or a look left out. Each opening is a log row. */
async function lookAtExtra(env: Env, open: Open, adminId: string, itemId: string, which: "words" | "pdf") {
  const db = dbOf(env.DB);
  const item = await db
    .prepare(
      `SELECT * FROM (SELECT i.user_id, i.file_id, f.version, ${EXTRAS} FROM ${WITH_FILE}
         WHERE i.id = ?1 AND ${seenOf(open)} AND (NOT ${CLOSED} OR ${prepared(open)})) WHERE ${which} IS NOT NULL`,
    )
    .bind(itemId)
    .first<{ user_id: string; file_id: string; version: number }>();
  if (item) await loggedBatch(db, log(adminId, "view", "public_item", `${item.user_id}/${itemId}`, `the ${which}`), []);
  return item;
}

/** The words, with the hash a look at them is about. */
export async function lookAtWords(env: Env, publisher: Publisher, adminId: string, itemId: string) {
  const open = await publisher.kinds(env);
  const seen = await lookAtExtra(env, open, adminId, itemId, "words");
  const item = seen && itemIn(await readRows(dbOf(env.DB), seen.user_id, open), itemId);
  const text = item && (await textOf({ env }, item));
  return text ? { hash: item.text_hash, pages: slideText.parse(JSON.parse(text)).pages } : null;
}

/** The PDF bloop made of the file, from which the public copy is taken: that has none before a look has let it through. */
export async function lookAtPdf(env: Env, publisher: Publisher, adminId: string, itemId: string) {
  const item = await lookAtExtra(env, await publisher.kinds(env), adminId, itemId, "pdf");
  const stored = item && (await storedBundle(env, item.user_id, item.file_id, item.version, ADMIN_LOOK));
  const read = stored && (await storedAsset(env, stored, "doc.pdf")?.body());
  return read?.ok ? read.stream : null;
}

function pictureOf(file: Pick<FileManifest, "image" | "packs">, n: number) {
  const [image] = file.image;
  if (image !== undefined) return n === 1 ? { path: `i/${image}.jpg`, range: null, type: "image/jpeg" } : null;
  const width = Object.keys(file.packs).sort((a, b) => Number(b) - Number(a))[0];
  const at = width === undefined ? undefined : file.packs[width]?.[n - 1];
  return at ? { path: `s/${width}.pack`, range: { offset: at[0], length: at[1] }, type: "image/webp" } : null;
}
