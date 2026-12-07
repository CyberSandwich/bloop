// The .md names a source file's comments cite. A string or template literal that holds a file name (fixture data) is
// not a citation, so only comment text is read; a URL's `//` over-reads its line, never under-reads a comment.
const COMMENT = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g;
const DOC = /([\w./-]+\.md)\b/g;

/** @param {string} source */
export function citedDocs(source) {
  return [...source.matchAll(COMMENT)].flatMap(([comment]) => [...comment.matchAll(DOC)].map((m) => m[1] ?? ""));
}
