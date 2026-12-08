// The gate's refs check, free of the file system so a test can drive it: every backticked repo path in a doc exists.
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
