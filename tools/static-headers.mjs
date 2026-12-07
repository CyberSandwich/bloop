// Writes dist/_headers from src/worker/headers.ts, so the static assets and the Worker send one policy.
import { CSP, headersFor } from "../src/worker/headers.ts";

// _headers match by path, not status, so a miss under a hashed tree is also sent immutable. That is safe: a hashed
// name is content-addressed and uploaded before its version goes live, so a cached 404 never shadows a real file.
// The asset layer answers misses there itself whatever not_found_handling says; routing them to the Worker would
// mean a Worker invocation on every hit.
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
  ["/files", "library"],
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
