// A Markdown file as a page, built as DOM nodes and never as an HTML string: bloop's pages require Trusted Types, so the
// file's own raw HTML shows as the text it is. `marked` only splits the Markdown into tokens; it loads with the first
// Markdown file shown, never with the page.
import { el } from "../core/ui.js";

/** @type {Promise<typeof import("../vendor/marked-e37717a7/marked.js").Lexer> | null} */
let lexer = null;

/** @param {string} src @returns {Promise<Node[]>} */
export async function markdownView(src) {
  lexer ??= import("../vendor/marked-e37717a7/marked.js").then((m) => m.Lexer);
  return (await lexer).lex(src, { gfm: true }).flatMap(block);
}

// Entities stay spelled as written in the tokens; only the common ones are turned back into characters.
/** @type {Record<string, string>} */
const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
/** @param {string} s */
const decode = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] !== "#") return NAMED[e.toLowerCase()] ?? m;
    const hex = e[1] === "x" || e[1] === "X";
    return String.fromCodePoint(Number.parseInt(e.slice(hex ? 2 : 1), hex ? 16 : 10)) || m;
  });

/** Only web and mail addresses become links; anything else (javascript:, a path into nothing) stays text. @param {string} href */
const safe = (href) => /^(https?:|mailto:)/i.test(href);

/** @param {any[] | undefined} tokens @returns {(Node | string)[]} */
const inline = (tokens = []) => tokens.flatMap(span);

/** @param {any} t @returns {(Node | string)[]} */
function span(t) {
  switch (t.type) {
    case "strong":
      return [el("strong", {}, inline(t.tokens))];
    case "em":
      return [el("em", {}, inline(t.tokens))];
    case "del":
      return [el("del", {}, inline(t.tokens))];
    case "codespan":
      return [el("code", {}, [decode(t.text)])];
    case "br":
      return [el("br")];
    case "checkbox":
      return [el("input", { type: "checkbox", disabled: "", ...(t.checked ? { checked: "" } : {}) })];
    case "link":
      return [
        safe(t.href)
          ? el("a", { href: t.href, target: "_blank", rel: "noopener noreferrer" }, inline(t.tokens))
          : el("span", {}, inline(t.tokens)),
      ];
    // Pictures load from bloop's own origin only (img-src 'self'): an image in Markdown shows as its alt text.
    case "image":
      return [el("span", { class: "fm-text-img" }, [decode(t.text || t.href)])];
    case "text":
      return t.tokens ? [el("span", {}, inline(t.tokens))] : [decode(t.text)];
    default:
      return [decode(t.text ?? t.raw ?? "")];
  }
}

/** @param {any} t @returns {Node[]} */
function block(t) {
  switch (t.type) {
    case "heading":
      return [el(/** @type {"h1"} */ (`h${t.depth}`), {}, inline(t.tokens))];
    case "paragraph":
      return [el("p", {}, inline(t.tokens))];
    case "code":
      return [el("pre", {}, [el("code", {}, [t.text])])];
    case "blockquote":
      return [el("blockquote", {}, t.tokens.flatMap(block))];
    case "hr":
      return [el("hr")];
    case "list":
      return [
        el(
          t.ordered ? "ol" : "ul",
          t.ordered && t.start !== 1 ? { start: String(t.start) } : {},
          t.items.map((/** @type {any} */ i) =>
            el(
              "li",
              i.task ? { class: "is-task" } : {},
              i.tokens.flatMap((/** @type {any} */ k) =>
                k.type === "text" || k.type === "checkbox" ? span(k) : block(k),
              ),
            ),
          ),
        ),
      ];
    case "table":
      return [
        el("div", { class: "fm-text-table" }, [
          el("table", {}, [
            el("thead", {}, [
              el(
                "tr",
                {},
                t.header.map((/** @type {any} */ c, /** @type {number} */ i) =>
                  el("th", { align: t.align[i] ?? "" }, inline(c.tokens)),
                ),
              ),
            ]),
            el(
              "tbody",
              {},
              t.rows.map((/** @type {any[]} */ r) =>
                el(
                  "tr",
                  {},
                  r.map((c, i) => el("td", { align: t.align[i] ?? "" }, inline(c.tokens))),
                ),
              ),
            ),
          ]),
        ]),
      ];
    case "space":
    case "def":
      return [];
    // Raw HTML and anything unknown: shown as the text it is.
    default:
      return [el("p", {}, [t.raw ?? ""])];
  }
}
