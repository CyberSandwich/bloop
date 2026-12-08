// The gzip first-load budgets, each the page's HTML plus every stylesheet and script it loads before any tap, read
// from the built page so the file list never goes stale. Each limit is the size measured at adoption plus 25%
// (landing 11682 B, screen 36797 B, phone 28239 B, sign-in 17720 B, invite 17075 B, admin 17102 B, account 21030 B, report 16600 B, library 27167 B).`npm run size`
// reports them all; only a size over its limit
// fails. /files, admin-only, is the measured 26839 B plus 10%, raised for link rows (29546 B measured plus 154 B). Lazy modules are not budgeted: they load on intent.
import { readFileSync } from "node:fs";

/** @param {string} page the built page, under dist/ */
const firstLoad = (page) => [
  `dist/${page}`,
  ...[...readFileSync(`dist/${page}`, "utf8").matchAll(/(?:href|src)="\/((?:v\/[0-9a-f]+\/)?(?:css|js)\/[^"]+)"/g)].map(
    (m) => `dist/${m[1]}`,
  ),
];

export default [
  { name: "landing (/)", path: firstLoad("index.html"), limit: "14603 B", gzip: true },
  { name: "screen (/s)", path: firstLoad("s.html"), limit: "45997 B", gzip: true },
  { name: "phone (/a)", path: firstLoad("a.html"), limit: "35299 B", gzip: true },
  { name: "sign-in (/signin)", path: firstLoad("signin.html"), limit: "22150 B", gzip: true },
  { name: "invite (/invite)", path: firstLoad("invite.html"), limit: "21344 B", gzip: true },
  { name: "admin (/admin)", path: firstLoad("admin.html"), limit: "21378 B", gzip: true },
  { name: "account (/account)", path: firstLoad("account.html"), limit: "26288 B", gzip: true },
  { name: "report (/report)", path: firstLoad("report.html"), limit: "20750 B", gzip: true },
  { name: "library (/library)", path: firstLoad("library.html"), limit: "34035 B", gzip: true },
  { name: "files (/files)", path: firstLoad("files.html"), limit: "29700 B", gzip: true },
  // Not a first load: the animated player's vendored converter and player, fetched on intent inside the frame.
  { name: "animated player unit", path: "dist/js/vendor/pptx2html-*/*.js", limit: "200000 B", gzip: true },
];
