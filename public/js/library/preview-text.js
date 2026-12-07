// The preview's inline text tier (formats.js `previewTier`): a txt or md file as plain text, a csv as a table, each
// from the first HEAD_BYTES of the original. Loaded with the first text preview. Text reaches the page only as text
// nodes, never as markup: a file's bytes are the user's.
/** @import {Api} from "../core/api.js" */
import { P, rowsCut } from "../core/copy-library-preview.js";
import { el } from "../core/ui.js";
import { KIB } from "../shared/units.js";
import { need } from "./regions.js";

/** How much of the original a text preview reads. */
const HEAD_BYTES = 256 * KIB;
/** The most rows a csv table shows. */
const MAX_ROWS = 500;

/**
 * A csv's first `max` records (RFC 4180: quoted fields, `""` for a quote, CRLF, LF or CR between records, empty cells),
 * and whether more follow. A trailing line break ends the last record and opens none.
 * @param {string} text @param {number} [max] @returns {{rows: string[][], more: boolean}}
 */
function parseCsv(text, max = MAX_ROWS) {
  /** @type {string[][]} */
  const rows = [];
  /** @type {string[]} */
  let record = [];
  let field = "";
  let quoted = false;
  let i = 0;
  const endRecord = () => {
    record.push(field);
    rows.push(record);
    record = [];
    field = "";
  };
  while (i < text.length) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i += 2;
        continue;
      }
      if (c === '"') quoted = false;
      else field += c;
      i += 1;
      continue;
    }
    if (c === '"' && field === "") quoted = true;
    else if (c === ",") {
      record.push(field);
      field = "";
    } else if (c === "\r" || c === "\n") {
      if (rows.length === max) return { rows, more: true };
      endRecord();
      if (c === "\r" && text[i + 1] === "\n") i += 1;
    } else field += c;
    i += 1;
  }
  if (field !== "" || record.length > 0 || quoted) {
    if (rows.length === max) return { rows, more: true };
    endRecord();
  }
  return { rows, more: false };
}

/**
 * The first HEAD_BYTES of the file behind `url` as text, and whether the file goes on past them; null when it did not
 * load. A server that ignores the Range answers the whole file, which is cut here. A cut never ends in half a UTF-8
 * sequence: the decoder's stream mode holds a trailing partial character back.
 * @param {Api} api @param {string} url @param {number} bytes the file's size
 */
export async function readHead(api, url, bytes) {
  const got = await api.call("GET", url, {
    file: true,
    as: "blob",
    headers: { Range: `bytes=0-${HEAD_BYTES - 1}` },
  });
  if (!got.ok || !(got.value instanceof Blob)) return null;
  const cut = bytes > HEAD_BYTES || got.value.size > HEAD_BYTES;
  const head = await got.value.slice(0, HEAD_BYTES).arrayBuffer();
  return { text: new TextDecoder("utf-8", { fatal: false }).decode(head, { stream: cut }), cut };
}

/**
 * The stage's content for a text file: a table for a csv, the text as it is for txt and md, with a note when it is
 * only the start. A cut csv drops its last record, which the cut most likely split.
 * @param {string} ext @param {{text: string, cut: boolean}} head @returns {HTMLElement[]}
 */
export function textView(ext, { text, cut }) {
  if (ext !== "csv") {
    return [el("pre", { class: "lib-plain", tabindex: "0" }, [text]), ...(cut ? [note(P.textCut)] : [])];
  }
  const { table, more } = csvTable(text, cut);
  const wrap = el("div", { class: "lib-plain", tabindex: "0" }, [table]);
  return [wrap, ...(more ? [note(rowsCut(MAX_ROWS))] : cut ? [note(P.textCut)] : [])];
}

/** A csv's records as a table, and whether more follow. @param {string} text @param {boolean} cut */
function csvTable(text, cut) {
  const { rows, more } = parseCsv(text);
  if (cut && !more) rows.pop();
  const body = el(
    "tbody",
    {},
    rows.map((r) =>
      el(
        "tr",
        {},
        r.map((cell) => el("td", {}, [cell])),
      ),
    ),
  );
  return { table: el("table", { class: "lib-table" }, [body]), more };
}

/**
 * The file manager's text page (a `.fm-text` box): Markdown set as a page, a csv as a table, any other text as it is, each
 * with a note when it is only the start.
 * @param {string} ext @param {{text: string, cut: boolean}} head @returns {Promise<Node[]>}
 */
export async function pageView(ext, { text, cut }) {
  /** @type {Node[]} */
  let body;
  let more = false;
  if (ext === "md") {
    const md = await need("markdown");
    if (!md) throw new Error("markdown did not load");
    body = md.markdownView(text);
  } else if (ext === "csv") {
    const csv = csvTable(text, cut);
    body = [el("div", { class: "fm-text-table" }, [csv.table])];
    more = csv.more;
  } else body = [el("pre", {}, [text])];
  return [...body, ...(more || cut ? [el("p", { class: "fm-text-cut" }, [more ? rowsCut(MAX_ROWS) : P.textCut])] : [])];
}

/** @param {string} words */
const note = (words) => el("p", { class: "small lib-plain-note" }, [words]);
