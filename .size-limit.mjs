// Three gzip first-load budgets, each the page's HTML plus every stylesheet and script it loads before any tap, read
// from the built page so the file list never goes stale. Each limit is the size measured at adoption plus 25%
// (landing 11682 B, screen 36797 B, phone 28239 B). `npm run size` reports all three; only a size over its limit
// fails. Lazy modules are not budgeted: they load on intent.
import { readFileSync } from "node:fs";

/** @param {string} page the built page, under dist/ */
const firstLoad = (page) => [
  `dist/${page}`,
  ...[...readFileSync(`dist/${page}`, "utf8").matchAll(/(?:href|src)="\/((?:css|js)\/[^"]+)"/g)].map(
    (m) => `dist/${m[1]}`,
  ),
];

export default [
  { name: "landing (/)", path: firstLoad("index.html"), limit: "14603 B", gzip: true },
  { name: "screen (/s)", path: firstLoad("s.html"), limit: "45997 B", gzip: true },
  { name: "phone (/a)", path: firstLoad("a.html"), limit: "35299 B", gzip: true },
];
