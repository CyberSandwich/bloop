// The gzip first-load budgets: each page's HTML plus every stylesheet and script it loads before any tap, read from the
// built page so the file list never goes stale. A limit is the measured size plus 2%; lower it when a page shrinks, and
// make room (a lazy import) instead of raising it. Lazy modules are not budgeted: they load on intent.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Packing differs by machine: GitHub's Node brings a zlib of its own, a Mac's may use the system's, and equal pages came
 * out up to 54 bytes larger there. Room for that, bytes, only for small parts that sit closer than that to their limit.
 */
const PACKING = 60;
const packed = (/** @type {number} */ bytes) => `${bytes + PACKING} B`;

/** A module's own code and sheet on one side of the pairing, the kit beside it not counted. Lazy, but each has a ceiling. */
const moduleSide = (/** @type {string} */ id, /** @type {string[]} */ files) =>
  files.map((file) => `dist/v/*/js/modules/${id}/${file}`);

/** @param {string} page the built page, under dist/ */
const firstLoad = (page) => [
  `dist/${page}`,
  ...[...readFileSync(`dist/${page}`, "utf8").matchAll(/(?:href|src)="\/((?:v\/[0-9a-f]+\/)?(?:css|js)\/[^"]+)"/g)].map(
    (m) => `dist/${m[1]}`,
  ),
];

/** What a public page loads before any tap: its sheet, and the visitors' script with all it imports at once. */
function visitorLoad() {
  const scripts = new Set(["dist-public/assets/visit.js"]);
  // A set read while it grows is read to the end.
  for (const path of scripts)
    for (const [, rel = ""] of readFileSync(path, "utf8").matchAll(/(?:\bfrom|\bimport)\s*"(\.{1,2}\/[^"]+)"/g))
      scripts.add(join(dirname(path), rel));
  return ["dist-public/assets/visit.css", ...scripts];
}

export default [
  { name: "landing (/about)", path: firstLoad("about.html"), limit: "6900 B", gzip: true },
  { name: "homepage (/home)", path: firstLoad("home.html"), limit: "13472 B", gzip: true },
  { name: "screen (/s)", path: firstLoad("s.html"), limit: "40755 B", gzip: true },
  { name: "phone (/a)", path: firstLoad("a.html"), limit: "35414 B", gzip: true },
  { name: "join (/j)", path: firstLoad("j.html"), limit: "13939 B", gzip: true },
  { name: "sign-in (/signin)", path: firstLoad("signin.html"), limit: "12834 B", gzip: true },
  { name: "enter code (/code)", path: firstLoad("code.html"), limit: "18942 B", gzip: true },
  { name: "invite (/invite)", path: firstLoad("invite.html"), limit: "15971 B", gzip: true },
  { name: "admin (/admin)", path: firstLoad("admin.html"), limit: "36400 B", gzip: true },
  { name: "account (/account)", path: firstLoad("account.html"), limit: "37000 B", gzip: true },
  { name: "report (/report)", path: firstLoad("report.html"), limit: "18108 B", gzip: true },
  // Raised by 60 B on 2026-12-31: its tiles draw the pictures the page made of added files (core/own-thumbs.js).
  { name: "library (/library)", path: firstLoad("library.html"), limit: "30388 B", gzip: true },
  // A public page's HTML comes from src/shared/public/render.ts; these are what stands beside it.
  { name: "public page", path: visitorLoad(), limit: "38589 B", gzip: true },
  // Not a first load: the animated player's vendored converter and player, fetched on intent inside the frame.
  { name: "animated player unit", path: "dist/js/vendor/pptx2html-*/*.js", limit: "160573 B", gzip: true },
  // Scan Code's reader, fetched at its tap where the browser reads no codes itself.
  { name: "qr, a code's reader", path: "dist/js/vendor/qr-*/qr.js", limit: "17400 B", gzip: true },
  // Modules, fetched when one is opened: the measured size and a little room (CI packs up to 50 B worse). Each
  // module has its own ceiling, set at its first build; the kit's in the modules plan is 3000 B.
  { name: "modules, kit", path: "dist/v/*/js/modules/kit/*.js", limit: packed(2428), gzip: true },
  {
    name: "clock, screen",
    path: moduleSide("clock", ["rules.js", "face.js", "stage.js", "module.css"]),
    limit: "2772 B",
    gzip: true,
  },
  {
    name: "clock, phone",
    path: moduleSide("clock", ["rules.js", "face.js", "remote.js", "module.css"]),
    limit: "4063 B",
    gzip: true,
  },
  {
    name: "scoreboard, screen",
    path: moduleSide("scoreboard", ["stage.js", "module.css"]),
    limit: "1376 B",
    gzip: true,
  },
  {
    name: "scoreboard, phone",
    path: moduleSide("scoreboard", ["rules.js", "remote.js", "module.css"]),
    limit: "2440 B",
    gzip: true,
  },
  {
    name: "wheel, screen",
    path: moduleSide("wheel", ["rules.js", "stage.js", "module.css"]),
    limit: packed(4328),
    gzip: true,
  },
  {
    name: "wheel, phone",
    path: moduleSide("wheel", ["rules.js", "remote.js", "module.css"]),
    limit: "3863 B",
    gzip: true,
  },
  {
    name: "poll, screen",
    path: moduleSide("poll", ["answer.js", "stage.js", "module.css"]),
    limit: packed(2854),
    gzip: true,
  },
  {
    name: "poll, phone",
    path: moduleSide("poll", ["rules.js", "lines.js", "answer.js", "remote.js", "module.css"]),
    limit: packed(7680),
    gzip: true,
  },
  {
    name: "poll, audience",
    path: moduleSide("poll", ["answer.js", "audience.js", "module.css"]),
    limit: packed(2991),
    gzip: true,
  },
  { name: "join, a question", path: "dist/v/*/js/join/ask.js", limit: "1480 B", gzip: true },
  { name: "an answer's rule", path: "dist/v/*/js/shared/answer.js", limit: "472 B", gzip: true },
  {
    name: "logo (/signin)",
    path: "dist/v/*/{js/core/{mascot,puck}.js,css/mascot.css}",
    limit: packed(6248),
    gzip: true,
  },
  { name: "modules, charts", path: "dist/v/*/js/modules/charts/*.js", limit: packed(5066), gzip: true },
  {
    name: "chess, screen",
    path: moduleSide("chess", ["stage.js", "table.js", "board.js", "drag.js", "result.js", "module.css"]),
    limit: "5419 B",
    gzip: true,
  },
  {
    name: "chess, phone",
    path: moduleSide("chess", ["remote.js", "table.js", "board.js", "drag.js", "result.js", "pgn.js", "module.css"]),
    limit: packed(6206),
    gzip: true,
  },
  {
    name: "chess, player",
    path: moduleSide("chess", ["player.js", "table.js", "board.js", "drag.js", "result.js", "module.css"]),
    limit: packed(5965),
    gzip: true,
  },
  // Its rules run in the Worker, and on a page only without a session: apart from its sides, chess.js too.
  { name: "chess, rules", path: moduleSide("chess", ["rules.js"]), limit: "1610 B", gzip: true },
  { name: "chess.js", path: "dist/js/vendor/chessjs-*/chess.js", limit: "13169 B", gzip: true },
];
