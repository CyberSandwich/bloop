// The daily copy of the database, in a bucket of its own, for the day the database itself is lost: its restore history
// goes with it. `tools/after-restore.mjs fetch` joins a copy into the list the tool reads. It holds personal data, so
// nothing here reads one back and no route serves one. The bucket's own rules lock each object for 28 days and then delete
// it: a day or two under the 30 the privacy notice names, and under the 31 an erased account's mark is kept
// (account-purge.ts), which is what erases that account again after a copy is loaded.
import { DAY_MS, MIB } from "../../../public/js/shared/units.js";
import {
  type CopyManifest,
  GUARD,
  NAMES,
  READS,
  type Row,
  type Rows,
  rowsOf,
  SCHEMA,
  SLICED,
  sliceRead,
  TABLES,
} from "./restore-tables.ts";

/**
 * The snapshot is one answer, in memory as text and as rows at once: about twice its size, of the 128 MB a Worker has.
 * Measured 2026-12-22 on rows shaped like real ones: 50 members with 440 files each make 15 MB.
 */
const SNAPSHOT_WARN_BYTES = 28 * MIB;
const SLICE_ROWS = 2000;
/** The privacy notice's word on how long a copy is kept. */
const KEPT_DAYS = 30;

interface Stores {
  db: D1Database;
  bucket: R2Bucket;
}
interface Made {
  manifest: string;
  parts: number;
  /** The snapshot's size. */
  bytes: number;
}

/**
 * Makes the day's copy, or throws: a job that throws is what the health answer reports. A snapshot past `warnBytes`
 * throws once its copy is whole: the copy is good, and someone has to slice `library_file` too while there is time. A
 * copy the bucket's rules should have deleted throws too. A failed job runs again the same day (cron.ts): where the
 * day's copy is whole it makes no second, which would be locked for 28 days too, and only checks again.
 */
export async function copyDatabase(
  stores: Stores,
  now: number = Date.now(),
  { warnBytes = SNAPSHOT_WARN_BYTES, sliceRows = SLICE_ROWS } = {},
): Promise<{ manifest: string; parts: number }> {
  const { bucket } = stores;
  // A failed list must not stop the copy: a second one is the safe side, and the list below tells of the fault.
  const { manifest, parts, bytes } =
    (await madeOn(bucket, now).catch(() => null)) ?? (await writeCopy(stores, now, sliceRows));
  // Named by their time, so the first one listed is the oldest.
  const oldest = (await bucket.list({ prefix: "db/", limit: 1 })).objects[0]?.key.split("/")[1];
  if (oldest && Date.parse(oldest) < now - KEPT_DAYS * DAY_MS)
    throw Object.assign(new Error("an old copy was not deleted"), { name: "OldCopyKept" });
  if (bytes > warnBytes)
    throw Object.assign(new Error("the snapshot is getting large"), { name: "CopyNearlyTooLarge" });
  return { manifest, parts };
}

/** The whole copy already made on `now`'s UTC day, if there is one. */
async function madeOn(bucket: R2Bucket, now: number): Promise<Made | null> {
  const { objects } = await bucket.list({ prefix: `db/${new Date(now).toISOString().slice(0, 10)}` });
  const manifest = objects.find((o) => o.key.endsWith("/manifest.json"))?.key;
  if (!manifest) return null;
  const parts = objects.filter((o) => o.key !== manifest && o.key.startsWith(manifest.replace("manifest.json", "")));
  return { manifest, parts: parts.length, bytes: parts.find((o) => o.key.endsWith("/0.json"))?.size ?? 0 };
}

/** Writes one copy. The manifest goes last, so a copy cut off half way has none and is no copy. */
async function writeCopy({ db, bucket }: Stores, now: number, sliceRows: number): Promise<Made> {
  // The time to the millisecond: a locked object cannot be overwritten, so a second run on one day needs its own names.
  const folder = `db/${new Date(now).toISOString()}`;
  const parts: CopyManifest["parts"] = [];
  const put = async (tables: Rows): Promise<number> => {
    const key = `${folder}/${parts.length}.json`;
    const body = JSON.stringify(tables);
    await bucket.put(key, body);
    parts.push({ key, rows: Object.values(tables).reduce((n, rows) => n + rows.length, 0) });
    return body.length;
  };
  // One batch is one transaction: no row points to one that another table's read missed.
  const whole = NAMES.filter((t) => !(t in SLICED));
  const [guard, schema, ...results] = await db.batch<Row>(
    [GUARD, SCHEMA, ...whole.map((t) => READS[NAMES.indexOf(t)] as string)].map((sql) => db.prepare(sql)),
  );
  const bytes = await put(
    rowsOf(
      results.map((r) => r.results),
      whole,
    ),
  );
  for (const table of Object.keys(SLICED) as (keyof typeof SLICED)[]) {
    let after: readonly unknown[] | null = SLICED[table];
    while (after) {
      const { results: rows }: D1Result<Row> = await db
        .prepare(sliceRead(table))
        .bind(...after, sliceRows)
        .all<Row>();
      const last = rows.at(-1);
      if (last) await put({ [table]: rows });
      after = last && rows.length === sliceRows ? TABLES[table].map((k) => last[k]) : null;
    }
  }
  const manifest = `${folder}/manifest.json`;
  const listed: CopyManifest = {
    takenAt: now,
    guard: guard?.results[0]?.value ?? null,
    schema: String(schema?.results[0]?.name),
    parts,
  };
  await bucket.put(manifest, JSON.stringify(listed));
  return { manifest, parts: parts.length, bytes };
}
