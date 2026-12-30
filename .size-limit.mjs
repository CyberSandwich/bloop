// The gzip first-load budgets: each page's HTML plus every stylesheet and script it loads before any tap, read from the
// built page so the file list never goes stale. A limit is the measured size plus 2%; lower it when a page shrinks, and
// make room (a lazy import) instead of raising it. Lazy modules are not budgeted: they load on intent.
import { readFileSync } from "node:fs";

/** @param {string} page the built page, under dist/ */
const firstLoad = (page) => [
  `dist/${page}`,
  ...[...readFileSync(`dist/${page}`, "utf8").matchAll(/(?:href|src)="\/((?:v\/[0-9a-f]+\/)?(?:css|js)\/[^"]+)"/g)].map(
    (m) => `dist/${m[1]}`,
  ),
];

export default [
  { name: "landing (/)", path: firstLoad("index.html"), limit: "12747 B", gzip: true },
  { name: "screen (/s)", path: firstLoad("s.html"), limit: "41018 B", gzip: true },
  { name: "phone (/a)", path: firstLoad("a.html"), limit: "36641 B", gzip: true },
  { name: "sign-in (/signin)", path: firstLoad("signin.html"), limit: "13830 B", gzip: true },
  { name: "invite (/invite)", path: firstLoad("invite.html"), limit: "17797 B", gzip: true },
  { name: "admin (/admin)", path: firstLoad("admin.html"), limit: "21419 B", gzip: true },
  { name: "account (/account)", path: firstLoad("account.html"), limit: "26837 B", gzip: true },
  { name: "page editor (/page)", path: firstLoad("page.html"), limit: "34888 B", gzip: true },
  { name: "report (/report)", path: firstLoad("report.html"), limit: "18594 B", gzip: true },
  { name: "library (/library)", path: firstLoad("library.html"), limit: "32885 B", gzip: true },
  // A public page's HTML comes from src/shared/public/render.ts; these are what stands beside it.
  { name: "public page, sheet", path: "dist-public/css/visit.css", limit: "9821 B", gzip: true },
  { name: "public page, script", path: "dist-public/js/visit.js", limit: "1322 B", gzip: true },
  // Not a first load: the animated player's vendored converter and player, fetched on intent inside the frame.
  { name: "animated player unit", path: "dist/js/vendor/pptx2html-*/*.js", limit: "160573 B", gzip: true },
];
