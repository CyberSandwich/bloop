// The nightly sum of opens: what the public Worker counted (src/public-worker/count.ts) becomes one number for each page
// and item that was opened that UTC day. What no longer exists is dropped.
import { z } from "zod";
import { DAY_MS, dayStart } from "../../../public/js/shared/units.js";
import { OPENS_DAYS } from "../../shared/contract/public.ts";
import type { BatchDb } from "../auth/db.ts";
import { dayOf } from "../metrics.ts";

/** `of_id` of the one row that says a day was counted, at 0. A day without it is a gap, never a zero. */
export const COUNTED = "counted";
/** Missed nights are read later, up to this many days: Analytics Engine keeps three months. */
const CATCH_UP_DAYS = 60;
const TIMEOUT_MS = 10_000;

/** A 64-bit number can come as a string. */
const answer = z.object({
  data: z.array(z.object({ what: z.string(), opens: z.coerce.number().int().positive() })),
});

/** Every table of the account. The column's name is not documented, so none is read. */
const tables = z.object({ data: z.array(z.record(z.string(), z.unknown())) });

interface OpensDeps {
  token: string;
  accountId: string;
  now: number;
  fetch: typeof fetch;
}

async function ask(deps: OpensDeps, body: string): Promise<unknown> {
  const res = await deps.fetch(`https://api.cloudflare.com/client/v4/accounts/${deps.accountId}/analytics_engine/sql`, {
    method: "POST",
    headers: { authorization: `Bearer ${deps.token}` },
    body,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`http ${res.status}`);
  return res.json();
}

/** Analytics Engine makes the table with the first open, and refuses to read it before. */
const hasOpens = async (deps: OpensDeps): Promise<boolean> =>
  tables.parse(await ask(deps, "SHOW TABLES FORMAT JSON")).data.some((t) => Object.values(t).includes("public_opens"));

/** What was opened on the UTC day from `from` on, and how often: a kept row stands for `_sample_interval` opens. */
async function read(deps: OpensDeps, from: number): Promise<[string, number][]> {
  const at = (ms: number) => `toDateTime('${dayOf(ms)} 00:00:00')`;
  const rows = await ask(
    deps,
    `SELECT index1 AS what, SUM(_sample_interval) AS opens FROM public_opens
        WHERE timestamp >= ${at(from)} AND timestamp < ${at(from + DAY_MS)} GROUP BY what FORMAT JSON`,
  );
  return answer.parse(rows).data.map((row) => [row.what, row.opens]);
}

/** Sums each full day since the last one counted, and deletes what is older than OPENS_DAYS. Throws when a day cannot be read. */
export async function sumOpens(db: BatchDb, deps: OpensDeps): Promise<{ days: number }> {
  const today = dayStart(deps.now);
  await db
    .prepare("DELETE FROM public_open WHERE day < ?1")
    .bind(dayOf(today - OPENS_DAYS * DAY_MS))
    .run();
  const last = await db
    .prepare("SELECT max(day) AS day FROM public_open WHERE of_id = ?1")
    .bind(COUNTED)
    .first<{ day: string | null }>();
  if (!last?.day && !(await hasOpens(deps))) return { days: 0 };
  // The first night counts one day: before it there was nothing to count.
  let day = last?.day ? Math.max(Date.parse(last.day) + DAY_MS, today - CATCH_UP_DAYS * DAY_MS) : today - DAY_MS;
  let days = 0;
  for (; day < today; day += DAY_MS, days++) {
    const found = await read(deps, day);
    const items = found.flatMap(([what, n]) => (what.startsWith("i/") ? [[what.slice(2), n]] : []));
    const date = dayOf(day);
    // One transaction, so a day is there whole or not at all.
    await db.batch([
      db
        .prepare(
          `INSERT OR REPLACE INTO public_open (of_id, day, opens)
           SELECT i.id, ?2, j.value ->> 1 FROM json_each(?1) j JOIN public_item i ON i.slug = j.value ->> 0`,
        )
        .bind(JSON.stringify(items), date),
      db
        .prepare(
          `INSERT OR REPLACE INTO public_open (of_id, day, opens)
           SELECT p.id, ?2, j.value ->> 1 FROM json_each(?1) j JOIN public_page p ON p.id = j.value ->> 0`,
        )
        .bind(JSON.stringify(found), date),
      db.prepare("INSERT OR REPLACE INTO public_open (of_id, day, opens) VALUES (?1, ?2, 0)").bind(COUNTED, date),
    ]);
  }
  return { days };
}
