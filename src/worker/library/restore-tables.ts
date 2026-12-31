// Which tables a saved list of the database holds, and how each is read: the one list that the daily copy (db-copy.ts) and
// tools/after-restore.mjs share, so that the tool can always load what the job wrote. A new table goes into TABLES or,
// with its reason, into LEFT_OUT; test/db-copy.test.ts fails until it does.

export type Row = Record<string, unknown>;
export type Rows = Record<string, Row[]>;
/**
 * `guard`: the restore guard's number at the time, which only a list from before a restore has higher than the database.
 * `copy`: joined from a daily copy, so it loads into a new database only, one migrated up to `schema`.
 */
export interface Saved {
  takenAt: number;
  guard?: unknown;
  copy?: true;
  schema?: string;
  tables: Rows;
}

/** Every table a restore must not leave old, with its key; a table comes after those it points to. */
export const TABLES = {
  org: ["id"],
  room: ["id"],
  app_user: ["id"],
  token_grant: ["user_id"],
  waitlist: ["id"],
  invite: ["id"],
  passkey: ["id"],
  oidc_identity: ["id"],
  library_folder: ["id"],
  library_file: ["id"],
  library_link: ["id"],
  public_page: ["user_id"],
  public_name: ["skeleton"],
  public_section: ["id"],
  public_item: ["id"],
  public_gone: ["slug"],
  derived: ["file_id", "version"],
  upload: ["id"],
  upload_part: ["upload_id", "n"],
  account_pref: ["user_id"],
  report: ["id"],
  hold: ["id"],
  email_block: ["email_hash"],
  admin_action: ["id"],
  setting: ["key"],
  session: ["id"],
  audit_event: ["id"],
} as const satisfies Record<string, readonly string[]>;
export const NAMES: readonly string[] = Object.keys(TABLES);

/**
 * The tables the daily copy reads in slices, after the snapshot of the others: the two that grow fastest. Only a table
 * with no foreign key to or from it may be here, since a slice can miss what changed meanwhile. The values are a key
 * before every row's.
 */
export const SLICED = { derived: ["", 0], audit_event: [0] } as const satisfies Partial<
  Record<keyof typeof TABLES, readonly unknown[]>
>;
/** One slice in key order: binds the last key read, then how many rows. */
export const sliceRead = (table: keyof typeof SLICED): string => {
  const keys = TABLES[table].join(", ");
  return `SELECT * FROM ${table} WHERE (${keys}) > (${TABLES[table].map(() => "?").join(", ")}) ORDER BY ${keys} LIMIT ?`;
};

/** The tables no list holds, each with why nobody misses it. */
export const LEFT_OUT: Readonly<Record<string, string>> = {
  phone_session: "everyone signs in again after a restore",
  email_code: "minutes",
  auth_challenge: "minutes",
  invite_idem: "a repeated request, two days",
  webhook_event: "a repeated request, three days",
  guest_item: "a session's own files, a day",
  metric_event: "counts",
  metric_daily: "counts",
  metric_user_week: "counts",
  public_open: "counts",
  hash_job: "asked for again where what it made is missing",
  guest_file: "no longer written",
  guest_pass: "no longer written",
  r2_ops: "no longer written",
};

/** The guard's own numbers and the jobs' cursors belong to the database as it is now. */
const OWN_SETTINGS =
  "key NOT LIKE 'restore\\_guard%' ESCAPE '\\' AND key NOT LIKE 'library\\_%\\_cursor' ESCAPE '\\' AND key != 'after_restore_list'";
/** Read as hex: JSON has no bytes, and wrangler prints a BLOB as text ("[10, 16]"), which would be written back as that text. */
export const BLOBS: Readonly<Record<string, readonly string[]>> = {
  token_grant: ["dek_wrapped", "rt_ct", "rt_iv", "at_ct", "at_iv"],
  passkey: ["public_key"],
};
export const READS: readonly string[] = NAMES.map((t) => {
  const hex = (BLOBS[t] ?? []).map((c) => `, CASE WHEN ${c} IS NULL THEN NULL ELSE hex(${c}) END AS ${c}_hex`);
  return `SELECT *${hex.join("")} FROM ${t}${t === "setting" ? ` WHERE ${OWN_SETTINGS}` : ""}`;
});

/** The number the Worker raises every five minutes, read apart so that leaving out `setting` never loses it. */
export const GUARD = "SELECT value FROM setting WHERE key = 'restore_guard'";

/** The last migration a database has had. */
export const SCHEMA = "SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1";

/** The answers to READS, in order, as a list holds them; `names` when not all were read. */
export const rowsOf = (results: readonly (readonly Row[])[], names: readonly string[] = NAMES): Rows =>
  Object.fromEntries(
    names.map((t, i) => [
      t,
      (results[i] ?? []).map((row) => {
        const out = { ...row };
        for (const c of BLOBS[t] ?? []) {
          out[c] = row[`${c}_hex`] === null ? null : { hex: row[`${c}_hex`] };
          delete out[`${c}_hex`];
        }
        return out;
      }),
    ]),
  );

/** What a copy's `manifest.json` says of it; each part is some tables' rows. */
export interface CopyManifest {
  takenAt: number;
  guard: unknown;
  schema: string;
  parts: { key: string; rows: number }[];
}

/** A copy's parts, in the manifest's order, as one list. Throws when a part is not the one the job wrote. */
export function joinCopy({ takenAt, guard, schema, parts }: CopyManifest, bodies: readonly Rows[]): Saved {
  const tables: Rows = Object.fromEntries(NAMES.map((t) => [t, []]));
  for (const [i, { key, rows }] of parts.entries()) {
    let found = 0;
    for (const [table, more] of Object.entries(bodies[i] ?? {})) {
      const into = tables[table];
      if (!into) throw new Error(`${key} holds ${table}, which no list has`);
      for (const row of more) into.push(row);
      found += more.length;
    }
    if (found !== rows) throw new Error(`${key} holds ${found} rows, its manifest says ${rows}`);
  }
  return { takenAt, guard, copy: true, schema, tables };
}
