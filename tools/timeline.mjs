// What happened in a room, or to a member, on one day, for someone who wrote in. It only reads, and it never asks the
// database for a file name.
//   node tools/timeline.mjs <reference or member id> <YYYY-MM-DD> <where>
// The reference is the Room line of their mail. The day and every time printed are UTC: British summer time is an hour on.
// <where> is `--local <persist dir>`, or `--live` for the live database. A session is listed on the day its phone scanned the code.
import { resolve } from "node:path";
import { d1 } from "./after-restore.mjs";
import { fail } from "./lib.mjs";

const DAY_MS = 86_400_000;

/** One row per event, or one for a session with none. The columns are the whole list of what can be printed.
 * @param {string} id @param {string} day @returns {string} */
export function timelineSql(id, day) {
  // Whole ids only, so none can end the SQL text; a credential holds a dot. The answer never repeats what was typed.
  if (!/^[\w-]{8,64}$/.test(id)) throw new Error("that is not a room reference or a member id");
  const from = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(from) || new Date(from).toISOString().slice(0, 10) !== day)
    throw new Error("the day must be a real one, as YYYY-MM-DD");
  return `SELECT s.id, s.screen_ref, s.mode, s.kind, s.claimed_at, s.first_open_at, a.at, a.type, a.actor,
      json_extract(a.detail, '$.cause') AS cause, json_extract(a.detail, '$.reason') AS reason,
      json_extract(a.detail, '$.purpose') AS purpose, json_extract(a.detail, '$.client') AS client
    FROM session s LEFT JOIN audit_event a ON a.session_id = s.id
    WHERE (s.screen_ref = '${id}' OR s.user_id = '${id}') AND s.claimed_at >= ${from} AND s.claimed_at < ${from + DAY_MS}
    ORDER BY s.claimed_at, s.id, a.at, a.id`;
}

/** @param {unknown} ms */
const clock = (ms) => `${new Date(Number(ms)).toISOString().slice(11, 19)} UTC`;

/** @param {Record<string, unknown>[]} rows the answer to `timelineSql` @returns {string[]} */
export function timelineLines(rows) {
  /** @type {string[]} */
  const out = [];
  let session;
  for (const r of rows) {
    if (r.id !== session) {
      session = r.id;
      const opened = r.first_open_at === null ? "never opened" : `opened ${clock(r.first_open_at)}`;
      out.push(`${clock(r.claimed_at)} ${r.mode} session, ${r.kind}, room ${r.screen_ref}, ${opened}`);
    }
    if (r.type === null) continue;
    const why = [r.cause, r.reason, r.purpose, r.client].filter((v) => v !== null);
    out.push(`  ${clock(r.at)} ${[r.type, `by ${r.actor}`, ...why].join(" ")}`);
  }
  return out;
}

function main() {
  // Read by place: a reference can start with a dash.
  const [id = "", day = "", where, dir, ...more] = process.argv.slice(2);
  const local = where === "--local" && dir;
  if (more.length || !(local || (where === "--live" && !dir)))
    return fail("usage: <reference or member id> <YYYY-MM-DD> (--local <dir> | --live)");
  // `d1` can write too: the one statement it gets here is the SELECT above.
  const lines = timelineLines(
    d1("bloop", local ? ["--local", "--persist-to", resolve(local)] : ["--remote"], timelineSql(id, day))[0] ?? [],
  );
  console.log(lines.length ? lines.join("\n") : "no session of theirs on that day (UTC)");
}

if (process.argv[1]?.endsWith("timeline.mjs")) {
  try {
    main();
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
}
