// Mails every member and everyone on the waitlist one service notice, by hand, through the owner's wrangler sign-in: no
// route, no token and no Worker code can set it off. It only reads the database and never prints an address.
//   node tools/mail-members.mjs <text file> <where>                          dry run: counts, days, the mail itself
//   node tools/mail-members.mjs <text file> --live --test <your address>     that mail to you alone
//   node tools/mail-members.mjs <text file> --live --send <the count the dry run gave>
// <where> is `--local <persist dir>` or `--live`. `--also <file>` on every run adds addresses the database does not have,
// one a line: the form keeps its own list (Tally), and the database has it only where the webhook is set.
// The text file is `Subject: <subject>`, an empty line, then the body in plain text. A send needs a test of the same text
// first. `<text file>.sent` records the tests, who was tried and who was accepted, by a hash of the address: keep it
// beside the file, outside the repo, for it is what stops a second mail. Each run sends at most what is left of DAY_SHARE
// in the last 24 hours; run it again the next day until none are left. One run at a time.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { d1 } from "./after-restore.mjs";
import { fail, ROOT } from "./lib.mjs";
import { configArgs, wranglerEntry } from "./pinned-wrangler.mjs";
import { wranglerConfig } from "./wrangler-config.mjs";

/** Mails a day Cloudflare allows the account until it raises that. */
export const PLATFORM_DAY = 200;
/** What the Worker never takes: it stops itself at CAP_EMAIL_DAY (spend/caps.ts), so sign-in codes keep all of that. */
export const DAY_SHARE = 20;
const DAY_MS = 86_400_000;

/** Accounts come first: the first row of an address decides, so an account being deleted is not mailed as waiting. */
export const PEOPLE_SQL = `SELECT 0 AS list, email_norm, status FROM app_user WHERE email_norm IS NOT NULL
  UNION ALL SELECT 1, email_norm, CASE WHEN dismissed_at IS NULL THEN 'waiting' ELSE 'dismissed' END FROM waitlist
  ORDER BY 1, 2`;

/** @typedef {{ email_norm: string, status: string }} Person */
/** @typedef {{ to: string, subject: string, text: string }} Mail */
/** @typedef {{ people: () => Person[], send: (mail: Mail) => void, now: () => number, say: (line: string) => void }} Deps
 * `send` throws unless the service accepted the mail. */
/** @typedef {{ file: string, also?: string | undefined, test?: string | undefined, expect?: number | undefined, footer: string }} Options */

/** @param {string} text */
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/** @param {string} path */
function read(path) {
  try {
    return readFileSync(path, "utf8");
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return null;
    throw e;
  }
}

/** @param {string} file @param {string} footer */
function mailOf(file, footer) {
  const [, subject, body] = /^Subject: (\S[^\r\n]*)\r?\n\r?\n([\s\S]*\S)\s*$/.exec(read(file) ?? "") ?? [];
  if (!subject || !body) throw new Error(`${file} must be \`Subject: <subject>\`, an empty line, then the text`);
  const blank = /\{[^}\n]*\}/.exec(subject + body)?.[0];
  if (blank) throw new Error(`${blank} is still to be filled in`);
  return { subject: subject.trim(), text: `${body}\n\n${footer}` };
}

/** @param {string | undefined} file @returns {Person[]} */
function waitingIn(file) {
  if (file === undefined) return [];
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  return lines.flatMap((line, i) => {
    const address = line.trim().toLowerCase();
    if (!address) return [];
    if (!/^[^\s@,;"<>]+@[^\s@,;"<>]+$/.test(address)) throw new Error(`line ${i + 1} of ${file} is not one address`);
    return [{ email_norm: address, status: "waiting" }];
  });
}

/** The record: `test <hash> <ms>` for each test, and once a real send begins `text <hash>`, then `try <key> <ms>` before
 * each send and `ok <key>` after it. A test alone does not bind the text, so it can be changed after reading one.
 * @param {string} record @param {string} hash */
function parse(record, hash) {
  const lines = record.split("\n").filter(Boolean);
  const rows = lines.map((l) => l.split(" "));
  if (rows.some((r) => r[0] === "text" && r[1] !== hash))
    throw new Error("the record is of another text: put the old text back, or give the new notice a new file name");
  const tests = rows.filter((r) => r[0] === "test");
  return {
    tested: tests.some((r) => r[1] === hash),
    testedAt: tests.map((r) => Number(r[2])),
    begun: rows.some((r) => r[0] === "text"),
    tried: new Map(rows.filter((r) => r[0] === "try").map((r) => [r[1], Number(r[2])])),
    ok: new Set(rows.filter((r) => r[0] === "ok").map((r) => r[1])),
  };
}

/** @param {Options} options @param {Deps} deps */
export function run({ file, also, test, expect, footer }, { people, send, now, say }) {
  const { subject, text } = mailOf(file, footer);
  const hash = sha256(`${subject}\n${text}`);
  const path = `${file}.sent`;
  const { tested, testedAt, begun, tried, ok } = parse(read(path) ?? "", hash);
  const today = [...tried.values(), ...testedAt].filter((at) => at > now() - DAY_MS).length;
  /** @param {string} to */
  const mail = (to) => {
    try {
      send({ to, subject, text });
    } catch (e) {
      throw new Error((e instanceof Error ? e.message : String(e)).replaceAll(to, "<address>"));
    }
  };
  if (test !== undefined) {
    if (today >= DAY_SHARE) throw new Error("today's share is used up: run it again tomorrow");
    mail(test);
    appendFileSync(path, `test ${hash} ${now()}\n`);
    say("test accepted: read it in your inbox before you send");
    return;
  }

  /** @type {Map<string, Person & { key: string }>} */
  const all = new Map();
  for (const p of [...people(), ...waitingIn(also)])
    if (!all.has(p.email_norm)) all.set(p.email_norm, { ...p, key: sha256(p.email_norm).slice(0, 24) });
  const members = [...all.values()].filter((p) => p.status === "active");
  const waiting = [...all.values()].filter((p) => p.status === "waiting");
  const due = [...members, ...waiting].filter((p) => !tried.has(p.key));
  const unanswered = [...tried.keys()].filter((key) => !ok.has(key));
  const batch = due.slice(0, Math.max(0, DAY_SHARE - today));
  say(`members: ${members.length}; on the waitlist only: ${waiting.length}; already accepted: ${ok.size}`);
  say(`still to mail: ${due.length}, on ${Math.ceil(due.length / DAY_SHARE)} days`);
  say(`left out, deleted, being deleted or dismissed: ${all.size - members.length - waiting.length}`);
  if (unanswered.length)
    say(`tried with no answer, not sent again (delete their lines in ${path} to retry): ${unanswered.join(" ")}`);
  say(`this run: ${batch.length} (at most ${DAY_SHARE} in 24 hours, ${today} already tried)`);

  if (expect === undefined) {
    say(`--- sample, nothing sent ---\nSubject: ${subject}\n\n${text}`);
    return;
  }
  if (!tested) throw new Error("no test of this text yet: --test <your address> first");
  if (!batch.length) throw new Error(due.length ? "today's share is used up: run it again tomorrow" : "nobody is left");
  if (expect !== batch.length) throw new Error(`this run would send ${batch.length}, not ${expect}: nothing sent`);
  if (!begun) appendFileSync(path, `text ${hash}\n`);
  for (const { key, email_norm } of batch) {
    // Written first: a run stopped between the two lines must not mail this person again.
    appendFileSync(path, `try ${key} ${now()}\n`);
    try {
      mail(email_norm);
    } catch (e) {
      throw new Error(`stopped at ${key}; run again for the rest. ${/** @type {Error} */ (e).message}`);
    }
    appendFileSync(path, `ok ${key}\n`);
  }
  say(`accepted: ${batch.length}; still to mail: ${due.length - batch.length}`);
}

function main() {
  const text = { type: /** @type {const} */ ("string") };
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: { local: text, live: { type: "boolean" }, also: text, test: text, send: text },
  });
  const [file, ...more] = positionals;
  const one = [v.test, v.send].filter((x) => x !== undefined).length;
  if (!file || more.length || (v.local === undefined) === !v.live || one > 1)
    return fail("usage: <text file> (--local <dir> | --live) [--also <file>] [--test <your address> | --send <count>]");
  if (one && !v.live) return fail("a local database holds made-up people: --test and --send need --live");
  if (v.send !== undefined && !/^\d+$/.test(v.send)) return fail("--send takes the count the dry run gave");
  if (v.test !== undefined && !/^[^\s@,]+@[^\s@,]+$/.test(v.test)) return fail("--test takes one address, your own");
  const { vars } = wranglerConfig(readFileSync(`${ROOT}wrangler.jsonc`, "utf8"));
  const at = v.local === undefined ? ["--remote"] : ["--local", "--persist-to", resolve(v.local)];
  run(
    {
      file: resolve(file),
      also: v.also,
      test: v.test,
      expect: v.send === undefined ? undefined : Number(v.send),
      footer: `Bloop · ${new URL(vars.PUBLIC_ORIGIN).host}. Reply to this email to reach a person.`,
    },
    {
      people: () => /** @type {Person[]} */ (d1("bloop", at, PEOPLE_SQL)[0] ?? []),
      send: ({ to, subject, text }) => {
        const args = ["email", "sending", "send", `--from=${vars.EMAIL_FROM}`, `--to=${to}`];
        args.push(`--subject=${subject}`, `--text=${text}`);
        const sent = spawnSync(process.execPath, [wranglerEntry(), ...configArgs(args), ...args], { encoding: "utf8" });
        if (sent.status !== 0) throw new Error(`wrangler: ${sent.stderr || sent.error?.message}`);
      },
      now: Date.now,
      say: (line) => console.log(line),
    },
  );
}

if (process.argv[1]?.endsWith("mail-members.mjs")) {
  try {
    main();
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
}
