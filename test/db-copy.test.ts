// The daily copy of the database: written by the job, loaded into an empty database by tools/after-restore.mjs's own
// statements. Project `worker`.
import { createScheduledController } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { DAY_MS } from "../public/js/shared/units.js";
import { configFor } from "../src/worker/config.ts";
import worker from "../src/worker/index.ts";
import { purgeUser } from "../src/worker/library/account-purge.ts";
import { copyDatabase } from "../src/worker/library/db-copy.ts";
import {
  type CopyManifest,
  joinCopy,
  LEFT_OUT,
  NAMES,
  READS,
  type Row,
  type Rows,
  rowsOf,
  type Saved,
  SLICED,
} from "../src/worker/library/restore-tables.ts";
import { retentionDepsFor } from "../src/worker/library/wiring.ts";
import { d1, member } from "./harness.ts";
import { converted, libraryFile } from "./library-live.ts";

type Plan = { purge: string[]; steps: { put: Row[]; remove: Row[] }[] };
type Tool = {
  LIFT: string;
  GUARD: string;
  planAfterRestore(saved: Saved, rows: Saved["tables"]): Plan;
  statementsFor(plan: Plan): string[];
  notAsListed(saved: Saved, rows: Saved["tables"]): string | null;
  takenAfter(saved: Saved, guard: unknown): string | null;
};
// A glob, not an import: the test project's Worker types cannot check a tool's node code.
type Glob = { glob: (p: string, o: object) => object };
const files = (import.meta as unknown as Glob).glob("../tools/after-restore.mjs", { eager: true });
const tool = Object.values(files)[0] as Tool;

const stores = { db: env.DB, bucket: env.LIBRARY };
const object = async <T>(key: string) => JSON.parse((await (await env.LIBRARY.get(key))?.text()) ?? "") as T;
/** The copy as the tool's `fetch` joins it. */
const list = async (key: string) => {
  const manifest = await object<CopyManifest>(key);
  return joinCopy(manifest, await Promise.all(manifest.parts.map((p) => object<Rows>(p.key))));
};
const read = async () => rowsOf(await Promise.all(READS.map((sql) => d1(sql))));
const tables = async () =>
  (
    await d1("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB '_cf*' AND name NOT GLOB 'sqlite*'")
  ).map((r) => String(r.name));
const jobs = async () => {
  for (const cron of ["*/5 * * * *", "0 * * * *", "30 3 * * *", "0 * * * *"])
    await worker.scheduled(createScheduledController({ cron, scheduledTime: Date.now() }), env);
};
/** Every listed table as SQLite holds it, not as the copy's own reads give it. */
const stored = async (): Promise<Saved["tables"]> =>
  Object.fromEntries(
    await Promise.all(
      NAMES.map(async (t) => [
        t,
        await d1(`SELECT * FROM ${t}${t === "setting" ? " WHERE key NOT LIKE 'restore%'" : ""} ORDER BY 1, 2`),
      ]),
    ),
  );

/** A row in every listed table a member's file does not fill, so that no table is equal for being empty. */
const rows = (user: string, file: string) => `
INSERT INTO org VALUES ('o', 'It''s', 1);
INSERT INTO room (id, org_id, name, screen_ref, key_hash, key_kid, key_rotated_at, created_at) VALUES ('rm', 'o', 'R', 'r', 'h', 1, 1, 1);
INSERT INTO token_grant (user_id, kid, dek_wrapped, rt_ct, rt_iv, scope, version, updated_at) VALUES ('${user}', 'k1', x'00ff10', x'', x'27', 's', 1, 9e12);
INSERT INTO waitlist (id, email_norm, email, created_at) VALUES ('w', 'w@x.test', 'w@x.test', 1);
INSERT INTO invite (id, token_hash, email_norm, email, created_at, expires_at) VALUES ('i', 'h', 'i@x.test', 'i@x.test', 1, 9e12);
INSERT INTO passkey VALUES ('p', '${user}', x'00ff', 0, NULL, NULL, 1, 'Phone', 1, NULL);
INSERT INTO oidc_identity (id, provider, issuer, subject, user_id, created_at) VALUES ('oi', 'google', 'g', 's', '${user}', 1);
INSERT INTO library_folder (id, user_id, parent_id, name, created_at, updated_at) VALUES ('z', '${user}', NULL, 'Top', 1, 1);
INSERT INTO library_folder (id, user_id, parent_id, name, created_at, updated_at) VALUES ('a', '${user}', 'z', 'In', 1, 1);
INSERT INTO library_link (id, user_id, url, name, created_at, updated_at) VALUES ('l', '${user}', 'https://x.test/', 'X', 1, 1);
INSERT INTO public_page (user_id, id, title, created_at) VALUES ('${user}', 'pp', 'Page', 1);
INSERT INTO public_name (skeleton, name, user_id, created_at) VALUES ('ann', 'ann', '${user}', 1);
INSERT INTO public_section (id, user_id, title, position) VALUES ('ps', '${user}', 'Talks', 0);
INSERT INTO public_item (id, user_id, slug, link_id, section_id, title, created_at) VALUES ('pi', '${user}', 'ssssssssssssssssssssss', 'l', 'ps', 'X', 1);
INSERT INTO public_gone (slug, user_id, at) VALUES ('wwwwwwwwwwwwwwwwwwwwww', '${user}', 1);
INSERT INTO upload (id, owner_kind, user_id, file_id, bucket, r2_key, r2_upload_id, name, ext, bytes, part_bytes, parts, fingerprint, created_at, expires_at, completed_at)
  VALUES ('up', 'library', '${user}', '${file}', 'library', 'k', 'm', 'é.pdf', 'pdf', 5, 5, 1, 'f', 1, 9e12, 2);
INSERT INTO upload_part (upload_id, n, etag, bytes, at) VALUES ('up', 1, 'e', 5, 1);
INSERT INTO account_pref (user_id, prefs, updated_at) VALUES ('${user}', '{}', 1);
INSERT INTO report (id, created_at, channel, category, detail) VALUES ('rep', 1, 'site', 'other', 'a' || char(0) || char(10) || '''b');
INSERT INTO hold (id, file_id, bucket, r2_key, created_at, release_after, copied_at) VALUES ('hol', 'x', 'library', 'h/hol', 1, 9e12, 1);
INSERT INTO email_block VALUES ('hash', 'abuse', 1);
INSERT INTO admin_action (at, action, target_kind, target_id, reason) VALUES (9e12, 'a', 'user', 'u', 'why');
INSERT INTO setting (key, value, updated_at) VALUES ('switch.export', 'off', 1);
INSERT INTO session (id, screen_ref, mode, kind, claimed_at, ended_at) VALUES ('s', 'r', 'live', 'owner', 8e12, 9e12);
INSERT INTO audit_event (session_id, at, actor, type) VALUES ('s', 8e12, 'phone', 'claimed')`;

// Break: the copy is unreadable, or lacks a table, a row or a byte, and that is found on the day it is the last one;
// or it brings back an account erased since.
it("LIB-08 the copy fills an empty database with every listed table as it was, and an account erased since goes again", async () => {
  const [ann, gone] = [await member(), await member()];
  const file = await libraryFile(ann.id);
  await converted(ann.id, file);
  for (const sql of rows(ann.id, file.id).split(";\n")) await d1(sql);
  const before = await stored();
  expect(Object.entries(before).filter(([, rows]) => rows.length === 0)).toEqual([]);

  // Slices of one row, and of exactly as many as there are: neither drops the last one.
  await d1("INSERT INTO audit_event (session_id, at, actor, type) VALUES ('s', 8e12, 'phone', 'ended')");
  before.audit_event = (await stored()).audit_event as Row[];
  const { manifest, parts } = await copyDatabase(stores, Date.now(), { sliceRows: 1 });
  expect((await object<CopyManifest>(manifest)).schema).toBe(
    (await d1("SELECT max(name) AS name FROM d1_migrations"))[0]?.name,
  );
  expect(parts).toBe(1 + (before.audit_event?.length ?? 0) + (before.derived?.length ?? 0));
  const config = configFor(env);
  if (!config.ok) throw new Error("config");
  await d1("UPDATE app_user SET status = 'purging' WHERE id = ?", gone.id);
  expect(await purgeUser(env, gone.id, { rounds: 50 }, await retentionDepsFor(env, config.config))).toBe("purged");

  await env.DB.batch([
    env.DB.prepare("PRAGMA defer_foreign_keys = ON"),
    ...(await tables()).filter((t) => t !== "d1_migrations").map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  ]);
  const saved = await list(manifest);
  for (const sql of tool.statementsFor(tool.planAfterRestore(saved, await read()))) await d1(sql);
  expect(await stored()).toEqual(before);
  expect(tool.notAsListed(saved, await read())).toBeNull();
  expect(tool.takenAfter(saved, (await d1(tool.GUARD))[0]?.value)).toBeNull();

  // The lift's own tick, before any hourly job: nobody can sign in to the erased account from here on.
  await d1(tool.LIFT);
  await worker.scheduled(createScheduledController({ cron: "*/5 * * * *", scheduledTime: Date.now() }), env);
  expect((await d1("SELECT id FROM app_user WHERE status = 'purging'")).map((r) => r.id)).toEqual([gone.id]);
  await jobs();
  expect((await d1("SELECT id FROM app_user WHERE id IN (?, ?)", ann.id, gone.id)).map((r) => r.id)).toEqual([ann.id]);
  expect(await env.LIBRARY.head(file.key)).not.toBeNull();
});

// Break: the snapshot outgrows the Worker's memory with no word before; or a copy cut off half way passes for one.
it("LIB-08 a snapshot near its limit is reported with its copy whole, and a copy cut off has no manifest", async () => {
  // Days of their own: a day has one whole copy.
  const [near, cut] = [Date.now() + DAY_MS, Date.now() + 2 * DAY_MS];
  const at = (now: number) => `db/${new Date(now).toISOString()}/manifest.json`;
  await expect(copyDatabase(stores, near, { warnBytes: 1 })).rejects.toMatchObject({ name: "CopyNearlyTooLarge" });
  const saved = await list(at(near));
  expect(Object.keys(saved.tables)).toEqual([...NAMES]);
  let puts = 0;
  const failing = {
    put: async (key: string, body: string) => {
      if (++puts > 1) throw new Error("R2");
      return env.LIBRARY.put(key, body);
    },
    list: (o: R2ListOptions) => env.LIBRARY.list(o),
  } as unknown as R2Bucket;
  await member();
  await d1("INSERT INTO audit_event (session_id, at, actor, type) VALUES ('s', 8e12, 'phone', 'claimed')");
  await expect(copyDatabase({ db: env.DB, bucket: failing }, cut)).rejects.toThrow("R2");
  expect(await env.LIBRARY.head(at(cut))).toBeNull();
  const part = { key: "k", rows: 2 };
  expect(() => joinCopy({ takenAt: 1, guard: null, schema: "", parts: [part] }, [{ org: [{}] }])).toThrow("1 rows");
});

// Break: the bucket's rules stop deleting, and copies stay past the 30 days the privacy notice names with no word; or
// each run again that day makes another copy, locked like the first.
it("LIB-08 a copy older than 30 days is reported with today's copy whole, by every run that day, which has one copy; a list that fails stops no copy", async () => {
  const now = Date.now() + 3 * DAY_MS;
  const old = (days: number) => `db/${new Date(now - days * DAY_MS).toISOString()}/0.json`;
  await env.LIBRARY.put(old(29), "{}");
  await env.LIBRARY.put(old(31), "{}");
  const run = (at: number, o = {}) => copyDatabase(stores, at, o);
  for (const at of [now, now + 1]) await expect(run(at)).rejects.toMatchObject({ name: "OldCopyKept" });
  await env.LIBRARY.delete(old(31));
  await expect(run(now + 2, { warnBytes: 1 })).rejects.toMatchObject({ name: "CopyNearlyTooLarge" });
  const { manifest, parts } = await run(now + 3);
  expect(manifest).toBe(`db/${new Date(now).toISOString()}/manifest.json`);
  const day = await env.LIBRARY.list({ prefix: manifest.slice(0, "db/2026-01-01".length) });
  const put = (key: string, body: string) => env.LIBRARY.put(key, body);
  const unlisted = { put, list: () => Promise.reject(new Error("R2")) } as unknown as R2Bucket;
  const next = now + DAY_MS;
  await expect(copyDatabase({ db: env.DB, bucket: unlisted }, next)).rejects.toThrow("R2");
  expect(await env.LIBRARY.head(`db/${new Date(next).toISOString()}/manifest.json`)).not.toBeNull();
  expect(day.objects).toHaveLength(parts + 1);
  await env.LIBRARY.delete(old(29));
});

// Break: a table others point to is read in slices, and a copy holds a row whose parent it lacks.
it("LIB-08 a table read in slices has no foreign key to or from it", async () => {
  for (const table of await tables())
    for (const { table: parent } of await d1(`SELECT "table" FROM pragma_foreign_key_list('${table}')`))
      expect(
        [table, parent].filter((t) => String(t) in SLICED),
        `${table} to ${parent}`,
      ).toEqual([]);
});

// Break: a new table is in no copy, and nobody decided that.
it("LIB-08 every table is in the copy or named as left out", async () => {
  const known = [...NAMES, ...Object.keys(LEFT_OUT), "d1_migrations"];
  expect((await tables()).sort()).toEqual(known.sort());
});
