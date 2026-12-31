// Writes dist/_headers from src/worker/headers.ts, so the static assets and the Worker send one policy.
import { CSP, headersFor } from "../src/worker/headers.ts";

import { immutableUnits } from "./immutable-units.mjs";

// _headers match by path, not status, so a rule that matches a path the build does not hold sends its 404 immutable.
// Every immutable rule therefore names what this build holds: the build's folder, each unit, each hashed image. A
// request for anything else (another build, a mistyped name) matches only the no-cache default and its 404 is never
// kept. Inside a unit's folder the names are content-addressed, so a miss there cannot shadow a later file.
// The asset layer answers misses itself whatever not_found_handling says; routing them to the Worker would mean a
// Worker invocation on every hit.
// Cloudflare reads at most 100 rules.
const MAX_RULES = 100;
const HASHED_IMAGE = /^img\/[^/]+\.[0-9a-f]{8}\.[^./]+$/;
const PLAIN_NAME = /^[\w./-]+$/;
const IMMUTABLE = "Cache-Control: public, max-age=31536000, immutable";
// Everything else, html included, revalidates on every load: it is what names the build's folder (tools/build-prefix.mjs).
const REVALIDATE = "Cache-Control: no-cache";
/** A path whose every file is named by its bytes or its build: the default is detached first, since a header written twice is joined. @param {string} path */
const immutable = (path) => [path, "  ! Cache-Control", `  ${IMMUTABLE}`];
// Page paths whose policy differs from the `/*` default (the landing policy), in the order Cloudflare matches them.
/** @type {[string, import("../src/worker/headers.ts").Policy][]} */
const PAGES = [
  ["/s", "screen"],
  ["/a", "session"],
  ["/code", "app"],
  ["/j", "app"],
  ["/signin", "auth"],
  ["/invite", "auth"],
  // By its file: the Worker answers /settings with it (page-registry.ts SETTINGS).
  ["/account", "auth"],
  ["/admin", "preview"],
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

/** The `_headers` of dist-public/ (build-assets.mjs `visitorFiles`). @param {string[]} rels */
export function visitorHeadersFile(rels) {
  // All under assets/: the folder named by its own bytes, and each font, whose name carries its hash.
  const folder = rels.map((rel) => /^assets\/[0-9a-f]{8}\//.exec(rel)?.[0]).find(Boolean);
  const units = [...(folder ? [`${folder}*`] : []), ...rels.filter((rel) => rel.startsWith("assets/fonts/"))].map(
    (path) => immutable(`/${path}`),
  );
  const blocks = [["/*", ...lines(headersFor("landing")), `  ${REVALIDATE}`], ...units];
  return `${blocks.map((b) => b.join("\n")).join("\n\n")}\n`;
}

/**
 * The `_headers` text for the static assets: one block per rule, each page detaching what it replaces.
 * @param {string | undefined} build the folder `/v/<build>/` that holds this version's page scripts and sheets
 * @param {string[]} rels the built files, by path under dist/
 */
export function staticHeadersFile(build, rels) {
  const units = [...immutableUnits(rels)].map(([unit, files]) => (files.includes(unit) ? `/${unit}` : `/${unit}/*`));
  const images = rels.filter((rel) => HASHED_IMAGE.test(rel)).map((rel) => `/${rel}`);
  const names = [...(build ? [`/v/${build}/*`] : []), ...units, ...images];
  const odd = names.find((n) => !PLAIN_NAME.test(n.replace(/\/\*$/, "")));
  if (odd) throw new Error(`${odd}: a name _headers would read as a pattern`);
  const base = headersFor("landing");
  /** @type {string[][]} */
  const blocks = [["/*", ...lines(base), `  ${REVALIDATE}`]];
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
    // Page scripts and sheets live under their build's folder (tools/build-prefix.mjs).
    ...names.map(immutable),
    [FILE_HOST, ...lines({ "Content-Security-Policy": CSP["file-origin"] }, ["Content-Security-Policy"])],
  );
  if (blocks.length > MAX_RULES) throw new Error(`${blocks.length} _headers rules; Cloudflare reads ${MAX_RULES}`);
  return `${blocks.map((b) => b.join("\n")).join("\n\n")}\n`;
}
