// After a database restore: the rows may be older than what visitors have. The public bucket is not restored, so before the
// hold ends (library/restore-guard.ts) each page is compared with its manifests and the stricter of the two stays, in the
// rows: what is closed in the bucket is closed there too, and opens again only by its owner and after a person has looked.
// What the rows keep closed (a page that is off, a suspended account, files that are shut, a private item) keeps its
// owner's choice, and unless the bucket shows that very thing it waits for a new look: it may have been taken down since.
// What the bucket has open and the rows do not is closed in the same run.
import { DAY_MS } from "../../../public/js/shared/units.js";
import { type AtItem, type AtPage, atItem, atPage, decode, itemKey, pageKey } from "../../shared/public/manifest.ts";
import { skeleton } from "../../shared/public/names.ts";
import { dbOf, type Statement } from "../auth/db.ts";
import { erasedName } from "./claim.ts";
import { bump, setVisibility } from "./items.ts";
import { type PublicSetup, project } from "./project.ts";
import { currentName, hasPages, type ItemRow, kindOf, type Rows, readRows } from "./rows.ts";
import { RESTORED_AT } from "./rule.ts";
import { keepSetup } from "./site.ts";
import { among, close, closeItems, GONE_MS, partOf } from "./sweep.ts";

type Bindings = { DB: unknown; LIBRARY: unknown; PUBLIC_PAGES?: unknown; CODE_PEPPER?: unknown };

/** Whether the manifest shows what the row does: the same address or copy, or both have nothing ready. */
function sameSource(i: ItemRow, m: AtItem): boolean {
  if (m.is === "file") return m.copy === i.copy_key;
  if (m.is === "link") return m.url === i.url;
  return m.is === "updating" && i.open === 0;
}

const UNSEEN = "passed_id = NULL, passed_text = NULL, passed_pdf = NULL";
/** As if new: checked before it is shown again. `review` holds a link until a person has looked, whatever the check says. */
const ANEW = `check_state = CASE WHEN link_id IS NULL THEN 'waiting' ELSE 'review' END, check_key = NULL, checked_at = NULL`;

const isOpen = (m: AtItem | null): m is Exclude<AtItem, { is: "gone" }> => m !== null && m.is !== "gone";

/** @param named whether the page has a current name */
function itemWrites(s: PublicSetup, userId: string, i: ItemRow, m: AtItem | null, named: boolean, now: number) {
  const set = (columns: string, ...values: (string | null)[]) =>
    s.db.prepare(`UPDATE public_item SET ${columns} WHERE id = ?1`).bind(i.id, ...values);
  const writes: Statement[] = [];
  if (i.may === 0) {
    // So that the run that closes it knows that it is open.
    if (isOpen(m) && i.live_at === null) writes.push(set(`live_at = ${Math.trunc(now)}`));
    if (!isOpen(m) || m.is === "updating" || !sameSource(i, m)) {
      const free = i.hidden_at === null && i.check_state !== "refused";
      return [...writes, set(free ? `${ANEW}, ${UNSEEN}` : UNSEEN)];
    }
  } else if (!isOpen(m) || !sameSource(i, m))
    return [
      ...setVisibility(s.db, userId, [i.id], "me", now),
      set(`${ANEW}, hidden_why = NULL, kept_at = NULL, ${UNSEEN}`),
    ];
  if (m.title !== i.title) writes.push(set("title = ?2", m.title));
  // Without a current name an item on the page names none either.
  if (named && i.visibility === "page" && m.page === null) writes.push(set("visibility = 'link'"));
  if (m.is !== "file") return writes;
  if (!m.pdf && m.about !== i.about) writes.push(set("about = ?2", m.about));
  if (!m.pdf) {
    // With Downloads off too: it may have been on since, and the look taken back. Beside a PDF the words are in it, and the look at the one is the look at both. What a person left out stays so.
    writes.push(set("passed_pdf = nullif(passed_pdf, 1)"));
    if (!m.text) writes.push(set("passed_text = nullif(passed_text, text_hash)"));
  }
  return writes;
}

/** There are files with pages, and none has its PDF or its words out: nothing says that Downloads was still on. */
function noneOut(compared: readonly { i: ItemRow; m: AtItem | null }[]): boolean {
  const files = compared.filter(({ i }) => hasPages(kindOf(i)));
  return files.length > 0 && !files.some(({ m }) => m?.is === "file" && (m.pdf || m.text));
}

function pageWrites(s: PublicSetup, { page }: Rows, m: AtPage | null): Statement[] {
  const set = (columns: string, ...values: string[]) =>
    s.db.prepare(`UPDATE public_page SET ${columns} WHERE id = ?1`).bind(page.id, ...values);
  if (m?.is !== "page") {
    // A page nobody has looked at yet opens by a person's yes alone, and its owner may have turned it off since.
    const opens = page.open === 1 || (page.on_at !== null && page.reviewed_at === null);
    return [set(opens ? "on_at = NULL, reviewed_at = NULL" : "reviewed_at = NULL")];
  }
  return [
    ...(m.title !== page.title || m.about !== page.about ? [set("title = ?2, about = ?3", m.title, m.about)] : []),
    ...(!m.search && page.searchable === 1 ? [set("searchable = 0")] : []),
  ];
}

/**
 * A link needs a person's look only after a takedown, and the rows may have lost one: from here on each does, and those
 * that are still open have had it. Of one account, or of all with a null `userId`. The admin's log may have lost it too,
 * so the time is kept beside it (decide.ts `setTakenAt`).
 */
const lookAtLinks = (s: PublicSetup, userId: string | null, now: number): Statement[] => [
  s.db
    .prepare(
      `UPDATE public_item SET passed_id = link_id WHERE (?1 IS NULL OR user_id = ?1) AND link_id IS NOT NULL
         AND visibility != 'me' AND hidden_at IS NULL AND live_at IS NOT NULL AND check_state = 'clear' AND check_key IS link_id`,
    )
    .bind(userId),
  s.db.prepare("UPDATE public_page SET taken_at = ?2 WHERE ?1 IS NULL OR user_id = ?1").bind(userId, now),
  s.db
    .prepare("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES (?1, ?2, ?3)")
    .bind(RESTORED_AT, String(now), now),
];

/** Compares one account's page, then closes what its rows do not open. How many manifests it read. */
async function keepPage(s: PublicSetup, userId: string, now: number): Promise<number> {
  const rows = await readRows(s.db, userId, s);
  if (!rows) return 0;
  const name = currentName(rows)?.name ?? null;
  const writes: Statement[] = [];
  const compared: { i: ItemRow; m: AtItem | null }[] = [];
  let lost = false;
  for (const i of rows.items) {
    const m = decode(atItem, await (await s.pages.get(itemKey(i.slug)))?.text());
    compared.push({ i, m });
    writes.push(...itemWrites(s, userId, i, m, name !== null, now));
    // A private one that the trash took off keeps its address, and can have been open there since.
    const kept = i.visibility !== "me" || i.visibility_was !== null;
    lost ||= i.link_id !== null && kept && (m ? m.is === "gone" : i.live_at !== null || i.may === 0);
  }
  const page = name === null ? null : decode(atPage, await (await s.pages.get(pageKey(name)))?.text());
  writes.push(...pageWrites(s, rows, page));
  if (rows.page.downloads === 1 && noneOut(compared))
    writes.push(s.db.prepare("UPDATE public_page SET downloads = 0 WHERE user_id = ?1").bind(userId));
  // First, so that what a link loses here stays lost.
  await s.db.batch([...(lost ? lookAtLinks(s, userId, now) : []), ...writes, bump(s.db, userId, now)]);
  // While the hold is on it only takes down, and what it fails to is the sweep's: `rev` is ahead.
  await project(s, userId, now);
  return rows.items.length + 1;
}

/**
 * One listing of the names after `after`; the last one while there are more, else null. A name the bucket knows and the
 * rows do not was given since: it is closed, and goes back to its page's owner, who may claim it, or to nobody.
 */
async function keepNames(s: PublicSetup, pepper: unknown, after: string, now: number): Promise<string | null> {
  const { objects, truncated } = await s.pages.list({ prefix: "page/", ...(after ? { startAfter: after } : {}) });
  const names = objects.map((o) => o.key.slice("page/".length, -".json".length));
  const { results } = await s.db
    .prepare(
      `SELECT value AS name FROM json_each(?1)
       WHERE value NOT IN (SELECT name FROM public_name WHERE name IS NOT NULL)`,
    )
    .bind(JSON.stringify(names))
    .all<{ name: string }>();
  const at = new Map(objects.map((o) => [partOf(o.key, 1), o]));
  for (const { name } of results) {
    const m = decode(atPage, await (await s.pages.get(pageKey(name)))?.text());
    const owner =
      m?.is === "page"
        ? await s.db.prepare("SELECT user_id FROM public_page WHERE id = ?1").bind(m.id).first<{ user_id: string }>()
        : null;
    if (!owner && (typeof pepper !== "string" || pepper === "")) throw new Error("no pepper to keep a name with");
    const key = skeleton(name);
    await s.db
      .prepare(
        "INSERT OR IGNORE INTO public_name (skeleton, name, user_id, current, created_at) VALUES (?1, ?2, ?3, 0, ?4)",
      )
      .bind(owner ? key : await erasedName(pepper as string, key), owner ? name : null, owner?.user_id ?? null, now)
      .run();
    const object = at.get(name);
    if (object) await close(s, atPage, object, now);
  }
  return truncated ? (objects.at(-1)?.key ?? null) : null;
}

/**
 * The same of the items, all pages being compared: closes what no row has open. An address that no row knows says that
 * rows were lost, and with them perhaps a takedown whose account nobody can tell: then every account's new links wait
 * for a look.
 */
async function keepItems(s: PublicSetup, after: string, now: number): Promise<string | null> {
  const { objects, truncated } = await s.pages.list({ prefix: "item/", ...(after ? { startAfter: after } : {}) });
  await closeItems(s, objects, now);
  // The oldest are left out: their rows go a night before they do.
  const recent = objects.filter((o) => o.uploaded.getTime() > now - GONE_MS + DAY_MS);
  const slugs = recent.map((o) => partOf(o.key, 1));
  const known = await among(
    s,
    `SELECT slug AS found FROM public_item WHERE slug IN (SELECT value FROM json_each(?1))
     UNION SELECT slug FROM public_gone WHERE slug IN (SELECT value FROM json_each(?1))`,
    slugs,
  );
  if (slugs.some((slug) => !known.has(slug))) {
    await s.db.batch(lookAtLinks(s, null, now));
    console.error(
      JSON.stringify({ evt: "restore_rows_lost", now: "new links of every account wait for a look for 12 months" }),
    );
  }
  return truncated ? (objects.at(-1)?.key ?? null) : null;
}

/** How far it is, in `setting`: a list leaves out every key that begins like the guard's (restore-tables.ts). */
const PROGRESS = "restore_guard_public";
interface Progress {
  hold: string;
  /** The last account done; null once all are. */
  account: string | null;
  /** The last name done, and the last item; null once all are. */
  name: string | null;
  item: string | null;
}

/** Far fewer than the requests one invocation may make. */
const MANIFESTS = 1_000;

/**
 * One run of the comparison: true once every page, name and item is done, false while there is more for the next run. It throws
 * when it cannot go on, and either way the hold must stay. `hold` names this hold: what an earlier one left half done,
 * and a restore brought back, is not gone on with.
 */
export async function keepStricter(
  env: Bindings,
  hold: string,
  { now = Date.now(), manifests = MANIFESTS }: { now?: number; manifests?: number } = {},
): Promise<boolean> {
  if (!env.PUBLIC_PAGES) {
    if (await dbOf(env.DB).prepare("SELECT 1 FROM public_page LIMIT 1").first())
      throw new Error("there are public pages, and no bucket to compare them with");
    return true;
  }
  const s = await keepSetup(env);
  if (!s) throw new Error("the settings of public pages cannot be read");
  const kept = await s.db.prepare("SELECT value FROM setting WHERE key = ?1").bind(PROGRESS).first<{ value: string }>();
  const before = kept && (JSON.parse(kept.value) as Progress);
  const at: Progress = before?.hold === hold ? before : { hold, account: "", name: "", item: "" };
  const save = () =>
    s.db
      .prepare("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES (?1, ?2, ?3)")
      .bind(PROGRESS, JSON.stringify(at), now)
      .run();
  if (at.account !== null) {
    let read = 0;
    const { results } = await s.db
      .prepare("SELECT user_id FROM public_page WHERE user_id > ?1 ORDER BY user_id LIMIT ?2")
      .bind(at.account, manifests)
      .all<{ user_id: string }>();
    for (const { user_id } of results) {
      if (read >= manifests) break;
      read += await keepPage(s, user_id, now);
      at.account = user_id;
    }
    const all = results.length < manifests && at.account === (results.at(-1)?.user_id ?? at.account);
    if (all) at.account = null;
    await save();
    if (!all) return false;
  }
  if (at.name !== null) {
    at.name = await keepNames(s, env.CODE_PEPPER, at.name, now);
    await save();
    if (at.name !== null) return false;
  }
  if (at.item !== null) {
    at.item = await keepItems(s, at.item, now);
    await save();
    if (at.item !== null) return false;
  }
  await s.db.prepare("DELETE FROM setting WHERE key = ?1").bind(PROGRESS).run();
  return true;
}
