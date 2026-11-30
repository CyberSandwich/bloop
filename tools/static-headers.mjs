// Writes dist/_headers from src/worker/headers.ts (`staticHeadersFile`), and resolves it for one path the way
// Cloudflare does: matching blocks in order, `! Name` detaches. The one generator and resolver for the build, the tests
// and tools/live-check.mjs, so all three agree on the headers.
import { CSP, headersFor } from "../src/worker/headers.ts";

const IMMUTABLE = "Cache-Control: public, max-age=31536000, immutable";
// Page paths whose policy differs from the `/*` default (the landing policy), in the order Cloudflare matches them.
/** @type {[string, import("../src/worker/headers.ts").Policy][]} */
const PAGES = [
  ["/s", "screen"],
  ["/a", "app"],
  ["/code", "app"],
  ["/signin", "auth"],
  ["/invite", "auth"],
  ["/account", "auth"],
  ["/admin", "auth"],
  ["/report", "report"],
  ["/library", "library"],
];
// The workers.dev host answers only what it must (ADR 0018): a rule written as `https://host/path` applies to that host.
const FILE_HOST = "https://bloop.dsap.workers.dev/*";

/** @param {Record<string, string>} headers @param {string[]} [detach] */
const lines = (headers, detach = []) => [
  ...detach.map((name) => `  ! ${name}`),
  ...Object.entries(headers).map(([name, value]) => `  ${name}: ${value}`),
];

/** The `_headers` text for the static assets: one block per rule, each page detaching what it replaces. */
export function staticHeadersFile() {
  const base = headersFor("landing");
  /** @type {string[][]} */
  const blocks = [["/*", ...lines(base)]];
  for (const [path, policy] of PAGES) {
    const own = headersFor(policy);
    // A page differs from the default in these two only. Each is detached before it is set again: a header written
    // twice would be joined by a comma.
    const changed = ["Content-Security-Policy", "Permissions-Policy"].filter((name) => own[name] !== base[name]);
    const other = Object.keys({ ...base, ...own }).find((n) => !changed.includes(n) && own[n] !== base[n]);
    if (other) throw new Error(`${path}: the ${policy} policy sets ${other}, which _headers does not write`);
    blocks.push([path, ...changed.map((n) => `  ! ${n}`), ...changed.map((n) => `  ${n}: ${own[n]}`)]);
  }
  blocks.push(
    ["/js/workers/*", ...lines({ "Content-Security-Policy": CSP.worker }, ["Content-Security-Policy"])],
    ["/fonts/*", `  ${IMMUTABLE}`],
    ["/js/vendor/*", `  ${IMMUTABLE}`],
    ["/js/workers/:unit/*", `  ${IMMUTABLE}`],
    ["/img/*", "  Cache-Control: no-cache"],
    ["/img/:name.:hash.:ext", "  ! Cache-Control", `  ${IMMUTABLE}`],
    [FILE_HOST, ...lines({ "Content-Security-Policy": CSP["file-origin"] }, ["Content-Security-Policy"])],
  );
  return `${blocks.map((b) => b.join("\n")).join("\n\n")}\n`;
}

/**
 * A `_headers` rule as a regex: one `*` splat and `:name` placeholders only, as Cloudflare allows.
 * @param {string} rule
 */
function rulePattern(rule) {
  if (rule.split("*").length > 2) throw new Error(`${rule}: a rule may hold one splat`);
  const source = rule
    .split(/(:[A-Za-z]\w*|\*)/)
    .map((part) => (part === "*" ? ".*" : part.startsWith(":") ? "[^/]+" : part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")))
    .join("");
  return new RegExp(`^${source}$`);
}

/**
 * @param {string} text the _headers file @param {string} path an exact page path
 * @param {string} host the request's host; a rule written as `https://host/path` applies to that host only
 * @returns {Record<string, string>} lower-case names
 */
export function staticHeaders(text, path, host) {
  const out = new Map();
  let applies = false;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    if (!line.startsWith(" ")) {
      const ruleHost = /^https:\/\/([^/]+)(\/.*)$/.exec(line);
      applies = ruleHost
        ? ruleHost[1] === host && rulePattern(ruleHost[2] ?? "").test(path)
        : rulePattern(line).test(path);
      continue;
    }
    if (!applies) continue;
    const entry = line.trim();
    if (entry.startsWith("! ")) {
      out.delete(entry.slice(2).toLowerCase());
      continue;
    }
    const colon = entry.indexOf(":");
    const name = entry.slice(0, colon).trim().toLowerCase();
    // Cloudflare joins repeated names with a comma, which would corrupt a CSP; every override must detach first.
    if (out.has(name)) throw new Error(`${path}: ${name} set twice without detaching`);
    out.set(name, entry.slice(colon + 1).trim());
  }
  return Object.fromEntries(out);
}
