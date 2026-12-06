// The one command before pushing, also the pre-push hook, the Claude Code Stop hook and CI's check job:
//   node tools/gate.mjs
// Prints each step's time and the total. Exit 1 when a blocking step fails; WARN lines never fail.
// Checks on gitignored or outside files (CLAUDE.md, tasks/, internal/, the repo's decisions) skip when the file is
// absent, as it always is in CI. The leak-check script lives outside the repo: `git config gate.leakCheck <path>` names it, unset skips the step.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { git as gitIn, MAIN, ROOT } from "./lib.mjs";

const TARGET_S = 60;
const BIOME_EXT = /\.(?:[cm]?[jt]s|json|jsonc|css|html)$/;
const BUDGETS = [
  { file: "CLAUDE.md", max: 4500, unit: "bytes" },
  { file: "tasks/todo.md", max: 80, unit: "lines" },
  { file: "tasks/lessons.md", max: 30, unit: "lines" },
  { file: "tasks/log.md", max: 40, unit: "lines" },
];
// internal/*.md: a file grows to WARN lines, then splits before BLOCK; one past CONTENTS_AFTER lines has a Contents: line.
const INTERNAL_WARN = 300;
const INTERNAL_BLOCK = 500;
const CONTENTS_AFTER = 100;
// Past this many files, internal/ is sprawl around its good files: merge before adding one.
const INTERNAL_MAX_FILES = 12;
// A backticked name with no slash is read as a repo file when it has one of these extensions.
const SOURCE_EXT = /\.(?:md|mjs|ts|js|css|html|yml|py|sh)$/;
// No trailing slash required: a worktree's internal, tasks and .claude are symlinks, which git would track as files.
const PRIVATE_PATH = /^(?:internal|tasks|\.claude)(?:\/|$)|(?:^|\/)CLAUDE\.md$|Mobile Documents|\/Users\//;
// The threat table may be split across internal/threats*.md; every file's rows are checked.
const THREATS = /^threats.*\.md$/;
// Shipped copy: the pages' sources, the hand pages, the client strings and the server-written mail and error pages.
const COPY = [
  "content",
  "public/*.html",
  "public/js",
  ":(exclude)public/js/vendor",
  "src/worker/auth/templates.ts",
  "src/worker/auth/error-page.ts",
];
// Files that fail `copy` today: a ratchet, so an entry leaves in the change that cleans the file (gate fails on a clean one).
/** @type {readonly string[]} */
const COPY_ALLOW = ["public/js/core/length-extra.js", "public/js/phone.js", "public/js/viewer.js"];

// Literals with one owner: a copy elsewhere in these paths fails the `literals` step. Each rule's owner is the only file
// that may hold it (an owner holds none of the others' literals). Comment text is not tested.
const LITERAL_SCOPE = ["src", "public/js", ":(exclude)public/js/vendor"];
// Files that fail `literals` today: the same ratchet.
/** @type {readonly string[]} */
const LITERAL_ALLOW = [];
const LITERAL_RULES = [
  { re: /\b86_?400_?000\b|24 \* 3_600_000|24 \* 60 \* 60 \* 1000/, owner: "public/js/shared/units.js", use: "DAY_MS" },
  { re: /\b60_000\b/, owner: "public/js/shared/units.js", use: "MINUTE_MS" },
  { re: /\b3_600_000\b/, owner: "public/js/shared/units.js", use: "HOUR_MS" },
  { re: /1024 \* 1024|1024 \*\* [23]|\b1_048_576\b/, owner: "public/js/shared/units.js", use: "MIB or GIB" },
  { re: /\[(?:0-9a-f|a-f0-9)\]\{64\}/, owner: "src/worker/shapes.ts", use: "SHA256_HEX, HEX64 or sha" },
  { re: /\{ v: 1, (?:t:|\.\.\.)/, owner: "public/js/shared/frame.js", use: "encodeFrame" },
  { re: /MAX_FRAME_BYTES\s*=\s*\d/, owner: "public/js/shared/frame.js", use: "MAX_FRAME_BYTES" },
  // The pages keep their own base64 (they cannot import the Worker's).
  { re: /\b(?:atob|btoa)\(/, owner: "src/worker/ids.ts", use: "base64url or fromBase64url", only: /^src\// },
];
/** @param {string} line @returns {string} the line without comment text */
const code = (line) =>
  /^\s*(?:\/\*|\*)/.test(line) ? "" : line.replace(/\/\*.*?\*\//g, "").replace(/(?<!:)\/\/.*$/, "");

/** @param {string[]} args @returns {string} */
const git = (args) => gitIn(args).out;
// The venture folder sits beside the main checkout.
const VENTURE = `${MAIN}/../context`;
const DECISIONS = `${VENTURE}/repo-decisions.md`;
const lines = (/** @type {string} */ s) => (s ? s.split("\n") : []);
const bin = (/** @type {string} */ name) => `${ROOT}node_modules/.bin/${name}`;

/** Runs a command; resolves with its exit code and combined output.
 * @param {string} cmd @param {string[]} args @returns {Promise<{ code: number, out: string }>} */
function run(cmd, args) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: ROOT, env: process.env });
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.on("data", (d) => {
      out += d;
    });
    child.on("error", (e) => resolve({ code: 1, out: String(e) }));
    child.on("close", (code) => resolve({ code: code ?? 1, out }));
  });
}

const npm = (/** @type {string} */ script) => () => run("npm", ["run", "--silent", script]);

async function format() {
  const base = git(["rev-parse", "--verify", "--quiet", "origin/main"]) ? "origin/main" : "HEAD";
  const files = [
    ...new Set([
      ...lines(git(["diff", "--name-only", "--diff-filter=d", base])),
      ...lines(git(["ls-files", "--others", "--exclude-standard"])),
    ]),
  ].filter((f) => BIOME_EXT.test(f) && existsSync(`${ROOT}${f}`));
  if (files.length === 0) return { code: 0, out: "" };
  const before = git(["status", "--porcelain"]);
  const result = await run(bin("biome"), ["check", "--write", "--no-errors-on-unmatched", ...files]);
  const after = git(["status", "--porcelain"]);
  const note = before === after ? "" : "biome rewrote files: commit them\n";
  return { code: result.code, out: note + result.out };
}

/** Builds pages and dist/, then .facts/. The build also rewrites a hand page's regions: a diff means the commit is missing them. */
async function build() {
  const before = git(["status", "--porcelain"]);
  const result = await run("npm", ["run", "--silent", "build"]);
  if (result.code !== 0) return result;
  if (git(["status", "--porcelain"]) !== before)
    return { code: 1, out: `build changed tracked files, commit them:\n${git(["status", "--short"])}\n` };
  return run("npm", ["run", "--silent", "facts"]);
}

/** The three first-load budgets, printed on every run; only a size over its limit blocks. */
async function size() {
  const result = await run(bin("size-limit"), ["--json"]);
  /** @type {{ name: string, size: number, sizeLimit: number, passed: boolean }[]} */
  let entries;
  try {
    entries = JSON.parse(result.out);
  } catch {
    return { code: 1, out: `size-limit gave no JSON:\n${result.out}` };
  }
  const out = entries
    .map((e) => `${e.passed ? "ok  " : "OVER"} ${e.name}: ${e.size} of ${e.sizeLimit} bytes gzip\n`)
    .join("");
  return { code: entries.every((e) => e.passed) ? 0 : 1, out, show: true };
}

function budgets() {
  const over = [];
  for (const { file, max, unit } of BUDGETS) {
    if (!existsSync(`${ROOT}${file}`)) continue;
    const text = readFileSync(`${ROOT}${file}`, "utf8");
    const n = unit === "bytes" ? Buffer.byteLength(text) : text.split("\n").length - 1;
    if (n > max) over.push(`budget: ${file} is ${n} ${unit}, cap ${max}`);
  }
  // tasks/ holds only the budgeted files; a plan or report is archived to the drive when its work lands.
  const allowed = BUDGETS.filter((b) => b.file.startsWith("tasks/")).map((b) => b.file.slice("tasks/".length));
  if (existsSync(`${ROOT}tasks`))
    for (const f of readdirSync(`${ROOT}tasks`).filter((f) => !allowed.includes(f)))
      over.push(`tasks/${f}: only ${allowed.join(", ")} belong in tasks/; archive it`);
  return Promise.resolve({ code: over.length ? 1 : 0, out: over.join("\n") });
}

/** Every backticked repo path in CLAUDE.md, internal/ and the repo's decisions file exists (a bare tail such as
 * `auth/email.ts` may stand for any tracked path ending in it); a seam the docs name but no src file cites is a WARN. */
function refs() {
  const listed = (/** @type {string} */ dir) => (existsSync(`${ROOT}${dir}`) ? readdirSync(`${ROOT}${dir}`) : []);
  /** @type {[string, string][]} label and file */
  const docs = [
    ["CLAUDE.md", `${ROOT}CLAUDE.md`],
    ["context/repo-decisions.md", DECISIONS],
  ];
  for (const f of listed("internal")) if (f.endsWith(".md")) docs.push([`internal/${f}`, `${ROOT}internal/${f}`]);
  // Tracked and unignored files, plus the gitignored internal/ and tasks/ the docs also name.
  const known = [
    ...lines(git(["ls-files", "--cached", "--others", "--exclude-standard"])),
    ...["internal", "tasks"].flatMap((d) => listed(d).map((f) => `${d}/${f}`)),
  ];
  const tails = known.map((f) => `/${f}\n`).join("");
  const top = new Set(listed(""));
  const bad = [];
  const seams = new Map();
  for (const [label, file] of docs.filter(([, f]) => existsSync(f))) {
    lines(readFileSync(file, "utf8")).forEach((text, i) => {
      const at = `${label}:${i + 1}`;
      const seam = /^## Seam: (.+)$/i.exec(text)?.[1];
      if (seam) seams.set(seam, at);
      for (const [, span = ""] of text.matchAll(/`([^`\s]+)`/g)) {
        const [, claim = "", lineNo] = /^([^:]+)(?::(\d+)(?:-\d+)?)?$/.exec(span) ?? [];
        if (!/^(?:\.\.\/)?[\w.@+*-]+(?:\/[\w.@+*-]*)*\/?$/.test(claim) || /^\d-/.test(claim)) continue;
        const venture = /^(?:\.\.\/)?context\/(.+)$/.exec(claim)?.[1];
        if (venture !== undefined) {
          if (existsSync(VENTURE) && !existsSync(`${VENTURE}/${venture}`)) bad.push(`${at}: no such path ${span}`);
          continue;
        }
        const path = claim.replace(/\/$/, "");
        const [first = "", ...rest] = path.split("/");
        // A bare name must look like source; a path must start in a real top-level entry or end in a file name, which
        // leaves out `application/json`, a route or a runtime output name such as slides.json.
        const looksLikePath = rest.length ? top.has(first) || /\.\w+$/.test(path) : SOURCE_EXT.test(path);
        if (first === ".." || !looksLikePath) continue;
        const stands = new RegExp(`/${path.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/\\n]*")}[/\\n]`);
        const onDisk = existsSync(`${ROOT}${path}`);
        if (!onDisk && !stands.test(tails)) bad.push(`${at}: no such path ${span}`);
        else if (onDisk && lineNo && Number(lineNo) > lines(readFileSync(`${ROOT}${path}`, "utf8")).length)
          bad.push(`${at}: ${span} is past the end of the file`);
      }
    });
  }
  const src = known
    .filter((f) => f.startsWith("src/") && existsSync(`${ROOT}${f}`))
    .map((f) => readFileSync(`${ROOT}${f}`, "utf8"))
    .join("\n");
  for (const [seam, at] of seams) {
    const words = seam
      .trim()
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\s+/g, "[\\s-]+");
    if (!new RegExp(`seam: ${words}|${words}[\\s-]+seam`, "i").test(src))
      bad.push(`WARN ${at}: no src file cites seam: ${seam}`);
  }
  return Promise.resolve({ code: bad.some((b) => !b.startsWith("WARN")) ? 1 : 0, out: bad.join("\n") });
}

/** Private design docs stay small enough to open whole, say what they hold, and each have a row in internal/toc.md. */
function internalDocs() {
  const dir = `${ROOT}internal`;
  if (!existsSync(dir)) return Promise.resolve({ code: 0, out: "" });
  const docs = readdirSync(dir).filter((f) => f.endsWith(".md") && f !== "toc.md");
  const out = [];
  let code = 0;
  if (docs.length + 1 > INTERNAL_MAX_FILES)
    out.push(`WARN internal/ holds ${docs.length + 1} files, past ${INTERNAL_MAX_FILES}: merge before adding one`);
  for (const f of docs) {
    const text = readFileSync(`${dir}/${f}`, "utf8");
    const n = text.split("\n").length - 1;
    if (n > INTERNAL_BLOCK) {
      code = 1;
      out.push(`internal/${f} is ${n} lines, cap ${INTERNAL_BLOCK}: split it`);
    } else if (n > INTERNAL_WARN) out.push(`WARN internal/${f} is ${n} lines, split before ${INTERNAL_BLOCK}`);
    if (n > CONTENTS_AFTER && !/^Contents:/m.test(text)) out.push(`WARN internal/${f} has no Contents: line`);
  }
  const toc = existsSync(`${dir}/toc.md`) ? readFileSync(`${dir}/toc.md`, "utf8") : "";
  for (const f of docs.filter((d) => !toc.includes(`](${d})`))) {
    code = 1;
    out.push(`internal/toc.md has no row linking ${f}`);
  }
  return Promise.resolve({ code, out: out.join("\n") });
}

/** The first string argument of every it() and test() call. An it.each title with a `%` placeholder takes its id from
 * a table row, so in that file every string literal that is exactly an id counts as a title too. @param {string} src */
function itTitles(src) {
  const titles = [];
  let rowIds = false;
  for (const m of src.matchAll(/(?<![.\w])(?:it|test)(\.each)?\(/g)) {
    let i = (m.index ?? 0) + m[0].length;
    if (m[1]) {
      for (let depth = 1; depth > 0 && i < src.length; i++) depth += src[i] === "(" ? 1 : src[i] === ")" ? -1 : 0;
      if (src[i] !== "(") continue;
      i++;
    }
    const title = /^\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/.exec(src.slice(i));
    if (title?.[2]) titles.push(title[2]);
    if (m[1] && title?.[2]?.includes("%")) rowIds = true;
  }
  if (rowIds) for (const id of src.matchAll(/(["'`])([A-Z]+-\d+)\1/g)) titles.push(id[2]);
  return titles;
}

/** Every threat row that names a test file has its id in an it() title; rows whose file is not written yet are listed. */
function threatIds() {
  const sources = existsSync(`${ROOT}internal`)
    ? readdirSync(`${ROOT}internal`)
        .filter((f) => THREATS.test(f))
        .map((f) => `internal/${f}`)
    : [];
  if (sources.length === 0) return Promise.resolve({ code: 0, out: "" });
  const rows = sources.flatMap((src) =>
    [...readFileSync(`${ROOT}${src}`, "utf8").matchAll(/^\| ([A-Z]+-\d+) \|.*\| (test\/\S+\.test\.ts) \|$/gm)].map(
      ([, id, file]) => ({ src, id, file }),
    ),
  );
  const files = readdirSync(`${ROOT}test`).filter((f) => f.endsWith(".test.ts"));
  const titles = files.flatMap((f) => itTitles(readFileSync(`${ROOT}test/${f}`, "utf8"))).join("\n");
  const missing = [];
  const unwritten = new Set();
  for (const { src, id, file } of rows) {
    if (!existsSync(`${ROOT}${file}`)) unwritten.add(`WARN ${src}: ${file} does not exist yet; its rows are unchecked`);
    else if (!new RegExp(`\\b${id}\\b`).test(titles))
      missing.push(`threat ${id} (${src}, ${file}) is in no it() title`);
  }
  const note = [...unwritten];
  return Promise.resolve({ code: missing.length ? 1 : 0, out: [...missing, ...note].join("\n") });
}

/** A runtime dependency needs a line in the repo's decisions file, read only where that folder exists. */
function dependencies() {
  if (!existsSync(DECISIONS)) return Promise.resolve({ code: 0, out: "" });
  const decisions = readFileSync(DECISIONS, "utf8");
  const deps = Object.keys(JSON.parse(readFileSync(`${ROOT}package.json`, "utf8")).dependencies ?? {});
  const bad = deps.filter((d) => !decisions.includes(d));
  return Promise.resolve({
    code: bad.length ? 1 : 0,
    out: bad.map((d) => `runtime dependency ${d} has no line in the venture's context/repo-decisions.md`).join("\n"),
  });
}

async function leak() {
  const script = git(["config", "--get", "gate.leakCheck"]);
  if (!script || !existsSync(script)) return { code: 0, out: "skipped (gate.leakCheck unset)\n" };
  const base = git(["rev-parse", "--verify", "--quiet", "origin/main"]);
  if (!base || base === git(["rev-parse", "HEAD"]))
    return { code: 0, out: "skipped (no commits ahead of origin/main)\n" };
  return run(script, [ROOT, "--range", "origin/main..HEAD"]);
}

/** Private paths, tracked files .gitignore names (a generated page re-added by a reset), and hooks git would skip. */
function trackedPaths() {
  const bad = [
    ...lines(git(["ls-files"]))
      .filter((f) => PRIVATE_PATH.test(f))
      .map((f) => `tracked private path: ${f}`),
    ...lines(git(["ls-files", "-i", "-c", "--exclude-standard"])).map((f) => `tracked but ignored: ${f}`),
    // Git silently skips a hook that is not executable.
    ...lines(git(["ls-files", "-s", "tools/hooks"]))
      .filter((l) => !l.startsWith("100755"))
      .map((l) => `hook not executable (git update-index --chmod=+x): ${l.split("\t")[1]}`),
  ];
  return Promise.resolve({ code: bad.length ? 1 : 0, out: bad.join("\n") });
}

/**
 * A ratchet: an allowlisted file's findings are let through, and the list only shrinks: a listed file that is clean or
 * gone fails, so the entry is removed in the change that fixes it.
 * @param {string} name the allowlist's name @param {readonly string[]} allow
 * @param {Map<string, string[]>} found findings by file, for the files with any @param {string[]} scanned
 * @returns {string[]}
 */
function ratchet(name, allow, found, scanned) {
  const bad = [...found].filter(([f]) => !allow.includes(f)).flatMap(([, problems]) => problems);
  for (const f of allow) {
    if (!scanned.includes(f)) bad.push(`${f}: gone from the scope; remove it from ${name}`);
    else if (!found.has(f)) bad.push(`${f}: clean now; remove it from ${name}`);
  }
  return bad;
}

/** A repeated literal has one owner: a copy elsewhere names the owner to import. */
function literals() {
  const files = lines(git(["ls-files", "-co", "--exclude-standard", "--", ...LITERAL_SCOPE])).filter(
    (f) => /\.(?:js|ts)$/.test(f) && existsSync(`${ROOT}${f}`),
  );
  /** @type {Map<string, string[]>} */
  const found = new Map();
  for (const f of files) {
    const rules = LITERAL_RULES.filter((r) => r.owner !== f && (r.only?.test(f) ?? true));
    /** @type {string[]} */
    const problems = [];
    lines(readFileSync(`${ROOT}${f}`, "utf8")).forEach((line, i) => {
      const text = code(line);
      for (const r of rules) if (r.re.test(text)) problems.push(`${f}:${i + 1}: import ${r.use} from ${r.owner}`);
    });
    if (problems.length) found.set(f, problems);
  }
  const bad = ratchet("LITERAL_ALLOW", LITERAL_ALLOW, found, files);
  return Promise.resolve({ code: bad.length ? 1 : 0, out: bad.join("\n") });
}

/** Shipped copy holds no en or em dash and no phrase from tools/never-say.txt (`#` lines are comments). */
function copy() {
  const phrases = lines(readFileSync(`${ROOT}tools/never-say.txt`, "utf8"))
    .map((l) => l.trim().toLowerCase())
    .filter((l) => l && !l.startsWith("#"));
  const files = lines(git(["ls-files", "--", ...COPY])).filter((f) => existsSync(`${ROOT}${f}`));
  /** @type {Map<string, string[]>} */
  const found = new Map();
  for (const f of files) {
    const text = readFileSync(`${ROOT}${f}`, "utf8").toLowerCase();
    /** @type {string[]} */
    const problems = [];
    if (/[\u2013\u2014]/.test(text)) problems.push(`${f}: an en or em dash`);
    for (const p of phrases)
      if (new RegExp(`\\b${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(text))
        problems.push(`${f}: never say "${p}"`);
    if (problems.length) found.set(f, problems);
  }
  const bad = ratchet("COPY_ALLOW", COPY_ALLOW, found, files);
  return Promise.resolve({ code: bad.length ? 1 : 0, out: bad.join("\n") });
}

/** tools/features.json lists every `data-feature` hook ("area": "suffix suffix"): each must still be in public/ (a literal,
 * or the prefix of a template), and each id the pages and the gallery (public/dev) name must be listed, so a refactor
 * cannot drop a control and a new one gets registered. State ids stay owned by public/dev/fixtures*.js and are not
 * derived from feature ids, so there is no state-per-feature check. */
function features() {
  const read = (/** @type {string} */ f) => readFileSync(`${ROOT}${f}`, "utf8");
  const listed = Object.entries(JSON.parse(read("tools/features.json"))).flatMap(([area, rest]) =>
    String(rest)
      .split(" ")
      .map((s) => `${area}-${s}`),
  );
  const files = lines(git(["ls-files", "public"])).filter((f) => /\.(?:js|html)$/.test(f) && existsSync(`${ROOT}${f}`));
  const page = files.filter((f) => !f.startsWith("public/dev/")).map(read);
  const text = page.join("\n");
  const bad = listed
    .filter((id) => !new RegExp(`["'\`]${id}["'\`]|\`${id.replace(/[^-]*$/, "")}\\$\\{`).test(text))
    .map((id) => `features.json: ${id} is in no public/ source`);
  // An attribute or selector, or a helper call such as action(label, "admin-gate", run).
  const named =
    /data-feature(?:=|["']?\s*:\s*)["']([a-z0-9-]+)|\b(?:action|barButton|button)\([^\n]*?,\s*"([a-z]+-[a-z-]+)"/g;
  for (const id of new Set(
    [...page, ...files.map(read)].flatMap((t) => [...t.matchAll(named)].map((m) => m[1] ?? m[2])),
  ))
    if (!listed.includes(String(id))) bad.push(`public/ names data-feature ${id}: add it to tools/features.json`);
  return Promise.resolve({ code: bad.length ? 1 : 0, out: bad.join("\n") });
}

/** A comment in src/ or public/ that names a .md file names one that exists: a tracked path, or a bare name or internal/
 * path in internal/ (gitignored: skipped where that folder is absent, as in CI). */
function citations() {
  const tracked = new Set(lines(git(["ls-files"])));
  const hasInternal = existsSync(`${ROOT}internal`);
  const bad = [];
  for (const f of [...tracked].filter(
    (f) => /^(?:src|public)\/.+\.(?:[jt]s|css|html)$/.test(f) && existsSync(`${ROOT}${f}`),
  )) {
    for (const [, path = ""] of readFileSync(`${ROOT}${f}`, "utf8").matchAll(/([\w./-]+\.md)\b/g)) {
      const priv = !path.includes("/") || path.startsWith("internal/");
      const ok =
        path === "CLAUDE.md" ||
        (priv ? !hasInternal || existsSync(`${ROOT}internal/${path.replace(/^internal\//, "")}`) : tracked.has(path));
      if (!ok) bad.push(`${f}: cites ${path}, which does not exist`);
    }
  }
  return Promise.resolve({ code: bad.length ? 1 : 0, out: bad.join("\n") });
}

/** @type {{ name: string, fn: () => Promise<{ code: number, out: string, show?: boolean }> }[][]} */
const STAGES = [
  [{ name: "format+lint", fn: format }],
  [{ name: "build", fn: build }],
  [
    { name: "typecheck", fn: npm("typecheck") },
    // The build stage already did what pretest would.
    { name: "test", fn: () => run("npm", ["run", "--silent", "--ignore-scripts", "test"]) },
    { name: "html-validate", fn: npm("html-validate") },
    { name: "knip", fn: () => run(bin("knip"), ["--no-progress"]) },
    { name: "size", fn: size },
    { name: "budgets", fn: budgets },
    { name: "internal docs", fn: internalDocs },
    { name: "refs", fn: refs },
    { name: "threat ids", fn: threatIds },
    { name: "dependencies", fn: dependencies },
    { name: "tracked paths", fn: trackedPaths },
    { name: "copy", fn: copy },
    { name: "literals", fn: literals },
    { name: "features", fn: features },
    { name: "citations", fn: citations },
    { name: "leak-check", fn: leak },
  ],
];

// One gate at a time across every worktree of this repo: concurrent suites starve each other into worker-start and
// test timeouts. The lock is a directory in the shared git dir; a holder that died, or one older than 10 minutes,
// is taken over. Waiting does not count toward the time target.
const LOCK = resolve(ROOT, git(["rev-parse", "--git-common-dir"]).trim(), "bloop-gate.lock");
const alive = (/** @type {number} */ pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === "EPERM";
  }
};
for (let waited = false; ; ) {
  try {
    mkdirSync(LOCK);
    writeFileSync(`${LOCK}/pid`, String(process.pid));
    break;
  } catch {
    const pid = Number(existsSync(`${LOCK}/pid`) ? readFileSync(`${LOCK}/pid`, "utf8") : 0);
    const old = existsSync(LOCK) && Date.now() - statSync(LOCK).mtimeMs > 10 * 60_000;
    if (old || (pid && !alive(pid))) rmSync(LOCK, { recursive: true, force: true });
    else {
      if (!waited) console.log(`waiting for another gate (pid ${pid || "?"}) to finish`);
      waited = true;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}
process.on("exit", () => rmSync(LOCK, { recursive: true, force: true }));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(130));

const started = Date.now();
/** @type {string[]} */
const failedSteps = [];
for (const stage of STAGES) {
  if (failedSteps.length) break;
  const results = await Promise.all(
    stage.map(async ({ name, fn }) => {
      const t = Date.now();
      /** @type {{ code: number, out: string, show?: boolean }} */
      let result;
      try {
        result = await fn();
      } catch (e) {
        // A step that throws fails by name, so the last line still lists it.
        result = { code: 1, out: `${name} threw: ${e}\n` };
      }
      return { name, ...result, s: (Date.now() - t) / 1000 };
    }),
  );
  for (const r of results) {
    console.log(`${r.code === 0 ? "ok  " : "FAIL"} ${r.name.padEnd(14)} ${r.s.toFixed(1)}s`);
    if (r.out.trim() && (r.code !== 0 || r.show || /WARN|rewrote|skipped/i.test(r.out))) console.log(r.out.trimEnd());
    if (r.code !== 0) failedSteps.push(r.name);
  }
}
const total = (Date.now() - started) / 1000;
// Wall time is the regrowth control: past twice the target the gate fails, so a slow suite is fixed, not tolerated.
if (!failedSteps.length && total > TARGET_S * 2) {
  console.log(
    `FAIL gate took ${total.toFixed(1)}s, more than twice its ${TARGET_S}s target: make the slow step faster`,
  );
  failedSteps.push("time");
}
console.log(
  failedSteps.length
    ? `gate FAILED (${failedSteps.join(", ")}) in ${total.toFixed(1)}s`
    : `gate passed in ${total.toFixed(1)}s (target ${TARGET_S}s)`,
);
process.exit(failedSteps.length ? 1 : 0);
