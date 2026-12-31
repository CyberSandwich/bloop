// The gate's refs check, free of the file system so a test can drive it: every backticked repo path in a doc exists, and
// a module reaches nothing but what its contract hands it.
// A path cited only from a private doc (internal/ is one folder shared by every worktree) may name a file that
// exists on another lane's branch, so there it is a WARN; a tracked doc's miss blocks.
// A backticked name with no slash is read as a repo file when it has one of these extensions.
const SOURCE_EXT = /\.(?:md|mjs|ts|js|css|html|yml|py|sh)$/;

/**
 * @typedef {object} RefsWorld
 * @property {string[]} known repo-relative files the docs may name (tracked, unignored, internal/, tasks/)
 * @property {Set<string>} top the repo's top-level entries
 * @property {(path: string) => boolean} onDisk
 * @property {(path: string) => number} lineCount lines of a file on disk
 * @property {(path: string) => boolean | null} venture whether a `context/` path exists in the venture folder; null when that folder is absent
 */

/**
 * @param {{ label: string, text: string, priv?: boolean }[]} docs
 * @param {RefsWorld} world
 * @returns {{ bad: string[], seams: Map<string, string> }} problem lines (WARN-prefixed ones do not block) and the seams the docs name
 */
export function checkRefs(docs, { known, top, onDisk, lineCount, venture }) {
  const tails = known.map((f) => `/${f}\n`).join("");
  /** @type {string[]} */
  const bad = [];
  /** @type {Map<string, string>} */
  const seams = new Map();
  for (const { label, text, priv = false } of docs) {
    const problem = (/** @type {string} */ msg) => bad.push(priv ? `WARN ${msg}` : msg);
    text.split("\n").forEach((line, i) => {
      const at = `${label}:${i + 1}`;
      const seam = /^## Seam: (.+)$/i.exec(line)?.[1];
      if (seam) seams.set(seam, at);
      for (const [, span = ""] of line.matchAll(/`([^`\s]+)`/g)) {
        const [, claim = "", lineNo] = /^([^:]+)(?::(\d+)(?:-\d+)?)?$/.exec(span) ?? [];
        if (!/^(?:\.\.\/)?[\w.@+*-]+(?:\/[\w.@+*-]*)*\/?$/.test(claim) || /^\d-/.test(claim)) continue;
        const inVenture = /^(?:\.\.\/)?context\/(.+)$/.exec(claim)?.[1];
        if (inVenture !== undefined) {
          if (venture(inVenture) === false) problem(`${at}: no such path ${span}`);
          continue;
        }
        const path = claim.replace(/\/$/, "");
        const [first = "", ...rest] = path.split("/");
        // A bare name must look like source; a path must start in a real top-level entry or end in a file name, which
        // leaves out `application/json`, a route or a runtime output name such as slides.json.
        const looksLikePath = rest.length ? top.has(first) || /\.\w+$/.test(path) : SOURCE_EXT.test(path);
        if (first === ".." || !looksLikePath) continue;
        const stands = new RegExp(`/${path.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/\\n]*")}[/\\n]`);
        const there = onDisk(path);
        if (!there && !stands.test(tails)) problem(`${at}: no such path ${span}`);
        else if (there && lineNo && Number(lineNo) > lineCount(path))
          problem(`${at}: ${span} is past the end of the file`);
      }
    });
  }
  return { bad, seams };
}

const MODULES = "public/js/modules/";
/** Core files a view may build with; everything else of core/ comes to it through its `io` or modules/kit. */
const VIEW_CORE = /^public\/js\/core\/(?:ui|svg|icons|motion|module-again)\.js$/;
const FOR_ALL = /^public\/js\/(?:modules\/(?:kit|charts)|shared|vendor)\//;
/** The same for rules.js and its helpers, which the Worker runs: of the kit the clock alone, the rest draws on a page. */
const FOR_RULES = /^public\/js\/(?:modules\/kit\/clock\.js$|shared\/|vendor\/)/;
/** @type {{ re: RegExp, use: string, kit?: boolean, rules?: boolean }[]} `kit`: the kit may; `rules`: asked of rules.js and all it imports */
const BANS = [
  { re: /backdrop-?filter|\bblur\(/i, use: "a blur of its own: wear .glass" },
  { re: /\bwakeLock\b/, use: "a wake lock of its own: the page keeps the display on (core/awake.js)" },
  {
    re: /\b(?:WebSocket|WebTransport|EventSource|RTCPeerConnection|XMLHttpRequest|sendBeacon|BroadcastChannel)\b|\bfetch\(/,
    use: "a line of its own to the network: io.act sends",
  },
  { re: /\b(?:localStorage|sessionStorage|indexedDB|cookieStore|caches)\b|\.cookie\b/, use: "storage of its own" },
  {
    re: /\b(?:innerHTML|outerHTML|insertAdjacentHTML|setHTMLUnsafe)\b/,
    use: "HTML from a string: text goes in as text",
  },
  {
    re: /\(\s*["']button["']|["']?aria-live\b|["']status["']/,
    use: "a button or spoken line of its own: kit/parts.js, io.say",
    kit: true,
  },
  {
    re: /\bDate\b|\bperformance\b|\bMath\.random\b|\bcrypto\b|\b(?:document|window|globalThis|navigator)\b|\bset(?:Timeout|Interval)\b/,
    use: "a clock, chance or page of its own: `env` hands it the time and a number",
    rules: true,
  },
];

/** Source without its comments, the lines kept. A `//` after a colon is an address. @param {string} text */
const uncommented = (text) =>
  text.replace(/\/\*[\s\S]*?\*\//g, (all) => all.replace(/[^\n]/g, "")).replace(/(?<!:)\/\/.*$/gm, "");

/** The repo path `spec` names in `file`. @param {string} file @param {string} spec */
const target = (file, spec) => {
  const parts = file.split("/").slice(0, -1);
  for (const step of spec.split("/")) {
    if (step === "..") parts.pop();
    else if (step !== ".") parts.push(step);
  }
  return parts.join("/");
};

/** The files a line of source imports, early or late. @param {string} path @param {string} text */
const imported = (path, text) =>
  [...text.matchAll(/(?:\bfrom|\bimport)[\s(]*["']([^"']+)["']/g)].map(([, spec = ""]) =>
    spec.startsWith(".") ? target(path, spec) : spec,
  );

/** Every module's rules.js and what it reaches under public/js/modules/. @param {Map<string, string>} sources */
function ruleFiles(sources) {
  const reached = new Set([...sources.keys()].filter((path) => /^public\/js\/modules\/[^/]+\/rules\.js$/.test(path)));
  // A Set hands out what is added while it is walked.
  for (const path of reached)
    for (const to of imported(path, sources.get(path) ?? "")) if (sources.has(to)) reached.add(to);
  return reached;
}

/**
 * What a module does by itself that is the core's or the kit's to do, so that both can be made better in one place.
 * @param {{ path: string, text: string }[]} files the scripts and sheets under public/js/modules/, by repo path
 * @returns {string[]} problem lines, all blocking
 */
export function checkModules(files) {
  /** @type {string[]} */
  const bad = [];
  const sources = new Map(files.map(({ path, text }) => [path, uncommented(text)]));
  const ruled = ruleFiles(sources);
  for (const [path, text] of sources) {
    const [, id] = /^public\/js\/modules\/([^/]+)\//.exec(path) ?? [];
    if (!id || path.endsWith(".d.ts")) continue;
    const kit = id === "kit";
    const rules = ruled.has(path);
    text.split("\n").forEach((line, i) => {
      const at = `${path}:${i + 1}`;
      for (const ban of BANS)
        if (!(ban.kit && kit) && !(ban.rules && !rules) && ban.re.test(line)) bad.push(`${at}: ${ban.use}`);
      for (const to of imported(path, line)) {
        const ok =
          to.startsWith(`${MODULES}${id}/`) ||
          (rules ? FOR_RULES.test(to) : kit || FOR_ALL.test(to) || VIEW_CORE.test(to));
        if (!ok) bad.push(`${at}: imports ${to}, which is not a module's to reach`);
      }
    });
  }
  return bad;
}

/** Folders under public/js/modules/ that are no module: the kit and its kind. */
const NO_MODULE = new Set(["kit", "charts"]);
/** What a module's page, for whoever changes it, must have. */
const HEADINGS = ["What It Does", "Messages", "State", "Limits", "Test"];
const README_LINES = 40;

/**
 * Every module has its page (README.md) and its line in both tables; without one it cannot be found or mended.
 * @param {{ path: string, text: string }[]} files all files under public/js/modules/, by repo path
 * @returns {string[]} problem lines, all blocking
 */
export function checkModuleDocs(files) {
  const texts = new Map(files.map(({ path, text }) => [path, text]));
  const ids = new Set(files.flatMap(({ path }) => /^public\/js\/modules\/([^/]+)\//.exec(path)?.[1] ?? []));
  /** @type {string[]} */
  const bad = [];
  for (const id of [...ids].filter((name) => !NO_MODULE.has(name)).sort()) {
    const readme = `${MODULES}${id}/README.md`;
    const page = texts.get(readme)?.trimEnd().split("\n");
    if (!page) bad.push(`${readme}: missing`);
    else if (page.length > README_LINES) bad.push(`${readme}: over ${README_LINES} lines`);
    for (const heading of page ? HEADINGS : [])
      if (!page?.includes(`## ${heading}`)) bad.push(`${readme}: no heading "## ${heading}"`);
    // A line in a table is known by the import() or import that names the folder.
    for (const [table, file] of [
      ["rules.js", "rules.js"],
      ["index.js", "stage.js"],
    ])
      if (!uncommented(texts.get(`${MODULES}${table}`) ?? "").includes(`"./${id}/${file}"`))
        bad.push(`${MODULES}${table}: no line for ${id}`);
  }
  return bad;
}
