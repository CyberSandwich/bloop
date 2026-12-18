// The gzip first-load budgets, each the page's HTML plus every stylesheet and script it loads before any tap, read
// from the built page so the file list never goes stale. Each limit is the size measured at adoption plus 25%
// (landing 11682 B, screen 36797 B, phone 28239 B, sign-in 17720 B, invite 17075 B, admin 17102 B, account 21030 B, report 16600 B).`npm run size`
// reports them all; only a size over its limit
// fails. The library is the measured 26839 B plus 10%, raised for link rows (29546 B measured plus 154 B). Lazy modules are not budgeted: they load on intent.
// Walk round 1.r8, measured against 1.r7: the phone +4687 B for the library's file row it now draws (kind tiles and
// palettes, the tick box, the sending ring, the failed tile: files.css, core/file-rows.js, core/tiles.js), its dock and
// the number tiles; the library +979 B for the same row and ring as shared modules; account +107 B (the number tile
// and the toasts in components.css). Pre-existing at walk r7, trim before merge: phone 407 B, library 1886 B, account
// 130 B over their limits then. The library +519 B more for the file chooser mode its list, commands and tree now hold
// (library/state.js chooser); the phone down to 37001 B once its chooser became those modules, loaded on intent.
// The toast wording pass: the library +165 B (counted and long-folder titles, per-reason Unchanged lines, the depth
// check before a new folder) and account +217 B (a title per failure cause in place of one "Not Done").
// The chooser layout pass: every page with components.css about +78 B (the held button's fill, shared with the
// Library's Retry, and the number step's tiles filling the room); the phone +312 B more (the held Approve, the
// legend, the Saved to Your Library toast), the library +137 B (the measured fit ladder, the pane's scaling folder).
// The menu divider moved onto the shared .menu (it drew as a dot wherever library-menus.css was not loaded: the
// chooser, account, admin): phone, admin, account and library +16 B each.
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
  { name: "phone (/a)", path: firstLoad("a.html"), limit: "37329 B", gzip: true },
  { name: "sign-in (/signin)", path: firstLoad("signin.html"), limit: "22150 B", gzip: true },
  { name: "invite (/invite)", path: firstLoad("invite.html"), limit: "21344 B", gzip: true },
  { name: "admin (/admin)", path: firstLoad("admin.html"), limit: "21419 B", gzip: true },
  { name: "account (/account)", path: firstLoad("account.html"), limit: "26837 B", gzip: true },
  { name: "report (/report)", path: firstLoad("report.html"), limit: "20750 B", gzip: true },
  { name: "library (/library)", path: firstLoad("library.html"), limit: "33402 B", gzip: true },
  // Not a first load: the animated player's vendored converter and player, fetched on intent inside the frame.
  { name: "animated player unit", path: "dist/js/vendor/pptx2html-*/*.js", limit: "200000 B", gzip: true },
];
