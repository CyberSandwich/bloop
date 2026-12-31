// What one request writes to D1, counted from the database's own answers, and the day's number an account's library
// changes are held to (`library_rows`). Reads are never refused here.
import type { Spend } from "./client.ts";

type Statement = D1PreparedStatement;

/** `db` with every row its statements write added to `written()`: a row of a table, and one for each index it is in. */
export function countRows(db: D1Database): { db: D1Database; written: () => number } {
  let rows = 0;
  const raws = new WeakMap<Statement, Statement>();
  const note = <T extends { meta: object }>(result: T): T => {
    rows += Number((result.meta as { rows_written?: number }).rows_written ?? 0);
    return result;
  };
  const wrap = (raw: Statement): Statement => {
    const counted = {
      bind: (...values: unknown[]) => wrap(raw.bind(...values)),
      run: async () => note(await raw.run()),
      all: async () => note(await raw.all()),
      // `first` tells nothing of what it wrote, and an UPDATE ... RETURNING may be read with it.
      first: async (column?: string) => {
        const row = note(await raw.all<Record<string, unknown>>()).results[0] ?? null;
        return row && column !== undefined ? row[column] : row;
      },
      raw: (options?: { columnNames: true }) => (options ? raw.raw(options) : raw.raw()),
    } as unknown as Statement;
    raws.set(counted, raw);
    return counted;
  };
  const counted = {
    prepare: (sql: string) => wrap(db.prepare(sql)),
    batch: async (statements: Statement[]) =>
      (await db.batch(statements.map((s) => raws.get(s) ?? s))).map((result) => note(result)),
  } as unknown as D1Database;
  return { db: counted, written: () => rows };
}

/**
 * The seconds an account's next library change must wait, or null while it may go on. The rows are known only after the
 * write, so a change is let in while the count is under the cap and recorded when it is done. A guard that does not
 * answer stops nobody.
 */
export async function rowsWait(spend: Pick<Spend, "take">, userId: string): Promise<number | null> {
  const asked = await spend.take("library_rows", 1, userId);
  return !asked.ok && asked.reason === "cap_hit" ? asked.retryAfterSeconds : null;
}
