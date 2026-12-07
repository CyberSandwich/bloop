// PDF active-content scan (DROP-13): a name-token scan, not a parser. The bytes are read as Latin-1, every `/Name`
// token is decoded (`#xx` escapes, so `/J#61vaScript` is `/JavaScript`) and compared with the refused set. Object
// streams, where a PDF 1.5 file hides its dictionaries, are inflated and scanned the same way. A stream is an object
// stream when its dictionary names `/ObjStm` or holds both `/N` and `/First`: a reader takes it by those keys alone.
//
// The refused set is action types, not the keys that hold actions: an `/OpenAction` or `/AA` that goes to a page or
// a destination passes (LaTeX hyperref and the Office exporters write them), and one holding a script, a launch, a
// form submission or a jump to another file is refused by that action's own name. A GoToR always names another file;
// a GoToE's target is another file or an embedded one, and embedded files are refused, so both are refused outright.
//
// One scanner reads a PDF as a sequence of chunks of any size, and its verdict does not depend on how the file is cut:
// every decision reads a bounded span past its offset, held back at the buffer's end, except an object stream's data,
// which is read on to its `endstream` up to `MAX_STREAM_BYTES` (one window plus the `endstream` keyword), the buffer
// cut to that data first. So the buffer stays within two windows and the overlap.
//
// Limits: the scan covers names, not stream payloads (an XFA form's XML, an embedded file's bytes, a content stream).
// A name inside a string or comment also matches (fail closed). The keywords that steer the scan (`obj<<`, `endobj`)
// are read outside strings and comments, and one inside a string or comment, a string or comment too long to read
// (over `DICT_LOOKBACK` bytes, outside stream data), or an object boundary inside a stream's data, is `unscannable`: a reader reaches objects by offset, so a file that hides a keyword where the scan's reading
// order differs from the reader's is refused, not guessed at. An object stream is read only when its dictionary is
// exactly the plain form (`/Type /ObjStm`, `/N`, `/First`, `/Length`, `/Extends` and one `/Filter /FlateDecode`), opens
// within `DICT_LOOKBACK` bytes of its `stream` keyword and its data is at most `MAX_STREAM_BYTES`; anything else, and
// any `/ObjStm` token or direct `/First` count outside every dictionary read so (a keyword followed by a space, a
// dictionary too far back or split by a second `obj<<`), is refused as `unscannable`, as is a reference `/First` (an
// outline's, or a count a reader resolves) whose object reaches a stream word of any form before its `endobj` without
// that stream's dictionary being read, and any `/Encrypt` (its streams are ciphertext). After the first object stream it
// cannot read the scan inflates no more, but reads every name to the end. Names built at run time by a script are the
// script's own business: `/JS` and `/JavaScript` already refuse the script.

import { MIB } from "../../../../public/js/shared/units.js";
import { concat, inflate, latin1 } from "./bytes.ts";
import { type Check, fail, OK } from "./formats.ts";

/** The next chunk of the file in order, or null at its end. */
export type ChunkSource = () => Promise<Uint8Array | null>;

/** The chunk size a caller reading a stored object should ask for. */
export const PDF_WINDOW_BYTES = 8 * MIB;

/** Action types that run code, start a program, send data, play rich media or leave the file; and what hides content. */
const REFUSED: ReadonlySet<string> = new Set([
  ...["JS", "JavaScript", "Launch", "SubmitForm", "ImportData", "RichMedia", "GoToR", "GoToE"],
  ...["EmbeddedFile", "EmbeddedFiles", "EF", "FileAttachment", "RF", "XFA", "Encrypt"],
]);
/** The keys of a plain object stream dictionary, and the one filter it may name. */
const OBJSTM_KEYS: ReadonlySet<string> = new Set([
  ...["Type", "ObjStm", "N", "First", "Length", "Filter", "FlateDecode", "Extends"],
]);
/** One object stream's stored and inflated size: a real one holds a few hundred small dictionaries. */
const MAX_STREAM_BYTES = PDF_WINDOW_BYTES;
const MAX_TOTAL_INFLATED = 32 * MIB;
const DICT_LOOKBACK = 4096;
/**
 * Bytes kept unscanned at the end of the buffer: a token longer than this cannot decode to a refused name (the
 * longest is 13 characters, 39 bytes with every character escaped), and a mark's dictionary lies within `DICT_LOOKBACK`.
 */
const HOLD_BACK = 2 * DICT_LOOKBACK;
/** A real file has a handful of object streams; each one costs an inflate. */
const MAX_OBJECT_STREAMS = 4096;
// PDF white space includes NUL; delimiters end a name.
// biome-ignore lint/suspicious/noControlCharactersInRegex: NUL is PDF white space
const NAME = /\/[^\x00\t\n\f\r /<>[\](){}%]+/g;
/**
 * An `obj` keyword (after white space or a digit, `0obj` too, before a delimiter or white space), an `endobj` keyword,
 * or a stream word after white space or `>>`, with its EOL (CR LF, LF, or the CR alone a reader also takes) when it is
 * the keyword the scan reads from, found in one pass. A stream word without that EOL (`stream \n`) is matched too: a
 * lenient reader may still take it. The left boundaries keep `/ObjStmstream` and `/endobj` names, not keywords.
 * `obj` is the anchor of an object header however its number and generation are spelled (gaps of any length, comments),
 * so inside stream data any one is a hidden object: a reader reaches objects by offset, not by the stream's length.
 */
const MARKS =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: NUL is PDF white space
  /(?<![^\x00\t\n\f\r 0-9])obj(?![^\x00\t\n\f\r /<>[\](){}%])|(?<![^\x00\t\n\f\r >)\]])endobj(?![^\x00\t\n\f\r /<>[\](){}%])|(?<![^\x00\t\n\f\r >)\]])trailer(?![^\x00\t\n\f\r /<>[\](){}%])|(?<![^\x00\t\n\f\r >])stream(?:\r\n|\r|\n)?|[(%]/g;
/** An `obj` or an `endobj` as the marks pass reads them: inside a string or comment they would steer it. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: NUL is PDF white space
const FORGEABLE = /obj[\x00\t\n\f\r /<>[\](){}%]/;
/** What follows `/First` in an outline: a reference. Anything else is an object stream's count. */
const REFERENCE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: NUL is PDF white space
  /[\x00\t\n\f\r ]{0,64}\d{1,10}[\x00\t\n\f\r ]{1,64}\d{1,5}[\x00\t\n\f\r ]{1,64}R(?![^\x00\t\n\f\r /<>[\](){}%])/y;
const ENDSTREAM = Uint8Array.from("endstream", (c) => c.charCodeAt(0));

const decodeName = (token: string): string =>
  token.slice(1).replace(/#([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(Number.parseInt(h, 16)));

/** The decoded names in `text`, one at a time: a hostile file has millions. */
function* names(text: string): Generator<string> {
  for (const m of text.matchAll(NAME)) yield decodeName(m[0]);
}

/** The end of a stream's data: the EOL before `endstream` is not part of it, and inflate rejects trailing bytes. */
function withoutEol(pdf: Uint8Array, from: number, to: number): number {
  if (to - from >= 2 && pdf[to - 2] === 0x0d && pdf[to - 1] === 0x0a) return to - 2;
  return to > from && (pdf[to - 1] === 0x0a || pdf[to - 1] === 0x0d) ? to - 1 : to;
}

/** Where `endstream` first starts in `b` at or after `from`, or -1. */
function findEnd(b: Uint8Array, from: number): number {
  for (let i = b.indexOf(0x65, from); i !== -1 && i + ENDSTREAM.length <= b.length; i = b.indexOf(0x65, i + 1)) {
    if (ENDSTREAM.every((c, j) => b[i + j] === c)) return i;
  }
  return -1;
}

/** A dictionary a reader takes for an object stream's: typed `/ObjStm`, or holding both `/N` and `/First`. */
function isObjStm(dict: string): boolean {
  const keys = new Set(names(dict));
  return keys.has("ObjStm") || (keys.has("N") && keys.has("First"));
}

const followedByReference = (text: string, at: number): boolean => {
  REFERENCE.lastIndex = at;
  return REFERENCE.test(text);
};

/** True when `dict` is the plain object stream dictionary: allowed keys only, one Flate filter, no array or nesting. */
function plainObjStm(dict: string): boolean {
  const open = dict.indexOf("<<");
  if (open === -1 || dict.indexOf("<<", open + 2) !== -1 || dict.includes("[") || dict.includes("(")) return false;
  const seen = [...names(dict)];
  return seen.every((n) => OBJSTM_KEYS.has(n)) && seen.filter((n) => n === "FlateDecode").length === 1;
}

/**
 * The offset just past the literal string or comment that opens at `open` (a balanced `(...)` with backslash escapes,
 * or a `%` to its line end), or -1 when it does not end within `DICT_LOOKBACK` bytes (the caller refuses the file).
 * At the file's end (`atEof`) one still open runs to the end: `%%EOF` needs no line end, and nothing after it can steer.
 */
function quotedEnd(text: string, open: number, atEof: boolean): number {
  const stop = Math.min(text.length, open + DICT_LOOKBACK);
  const unended = atEof && stop === text.length ? text.length : -1;
  if (text[open] === "%") {
    for (let i = open + 1; i < stop; i++) if (text[i] === "\n" || text[i] === "\r") return i + 1;
    return unended;
  }
  let depth = 1;
  for (let i = open + 1; i < stop; i++) {
    const c = text[i];
    if (c === "\\") i++;
    else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i + 1;
  }
  return unended;
}

/**
 * True when `text[from, to)` is an object's dictionary and nothing more: after `obj` its `<<` closes at the last `>>`
 * (strings, hex strings and comments left out of the count). Only a `stream` word after that is a stream's keyword; one
 * inside a dictionary or after an array is a name or a malformed key a reader may still read.
 */
function closedDict(text: string, from: number, to: number): boolean {
  let i = from;
  const blank = (): void => {
    while (i < to) {
      const c = text[i] as string;
      if (c === "%") while (i < to && text[i] !== "\n" && text[i] !== "\r") i++;
      else if (c === " " || c === "\t" || c === "\n" || c === "\f" || c === "\r" || c === "\0") i++;
      else return;
    }
  };
  if (text.startsWith("obj", i)) i += 3;
  blank();
  if (!text.startsWith("<<", i)) return false;
  let depth = 0;
  while (i < to) {
    const c = text[i];
    if (c === "(") {
      for (let open = 1, j = i + 1; ; j++) {
        if (j >= to) return false;
        if (text[j] === "\\") j++;
        else if (text[j] === "(") open++;
        else if (text[j] === ")" && --open === 0) {
          i = j + 1;
          break;
        }
      }
    } else if (c === "%") {
      while (i < to && text[i] !== "\n" && text[i] !== "\r") i++;
    } else if (c === "<" && text[i + 1] === "<") {
      depth++;
      i += 2;
    } else if (c === ">" && text[i + 1] === ">") {
      depth--;
      i += 2;
      if (depth === 0) {
        blank();
        return i >= to;
      }
    } else if (c === "<") {
      const end = text.indexOf(">", i + 1);
      if (end === -1 || end >= to) return false;
      i = end + 1;
    } else i++;
  }
  return false;
}

/**
 * Every refused name in the file or its object streams, deduplicated and sorted; `unscannable` when a stream could
 * not be read or an `/ObjStm` token lies outside every dictionary read. Offsets are absolute (from the file's start);
 * the buffer `data` begins at `base`. `onBuffer` sees the buffer's size after each read, `onWork` the bytes each search
 * (names, string and comment lookahead, `endstream`, a dictionary's text) may read: tests bound their sum, so a scan that
 * reads a stretch again fails without a clock.
 */
export async function scanPdfChunks(
  next: ChunkSource,
  onBuffer?: (bytes: number) => void,
  onWork?: (bytes: number) => void,
): Promise<Check & { found?: string[] }> {
  const found = new Set<string>();
  let data: Uint8Array = new Uint8Array();
  let base = 0;
  let last = false;
  /** Names before this are scanned; marks before `marksDone` are handled (an object stream's data moves it on). */
  let namesDone = 0;
  let marksDone = 0;
  let dictAt = -1;
  let streams = 0;
  let budget = MAX_TOTAL_INFLATED;
  /** An object stream could not be read: none after it is inflated. */
  let failed = false;
  /** The dictionaries of the object streams read, in file order (disjoint), and the next one a token can fall in. */
  const dicts: [number, number][] = [];
  let dictIndex = 0;
  /** `/ObjStm` offsets no dictionary read holds yet, ascending; a later dictionary may still. */
  let pending: number[] = [];
  /**
   * Reference-form `/First` offsets whose object has not closed: an `endobj` releases them, a stream keyword first
   * (a reader resolves the reference as an object stream's count) makes the file unscannable unless that stream's
   * dictionary was read and holds them.
   */
  let refs: number[] = [];

  /** What is left of the source's last chunk: the buffer takes at most a window of it per pull. */
  let spare: Uint8Array = new Uint8Array();
  let ended = false;
  const pull = async (): Promise<void> => {
    while (spare.length === 0 && !ended) {
      const chunk = await next();
      if (chunk === null) ended = true;
      else spare = chunk;
    }
    if (spare.length === 0) last = true;
    else {
      const take = spare.subarray(0, PDF_WINDOW_BYTES);
      spare = spare.subarray(take.length);
      data = concat(data, take);
    }
    onBuffer?.(data.length);
  };
  const cut = (to: number): void => {
    if (to <= base) return;
    data = data.slice(to - base);
    base = to;
  };
  const stray = (): void => {
    found.add("unscannable");
    pending = [];
    refs = [];
  };
  const tracking = () => !failed && !found.has("unscannable");

  const objStmAt = (at: number): void => {
    while (dictIndex < dicts.length && (dicts[dictIndex] as [number, number])[1] <= at) dictIndex++;
    const d = dicts[dictIndex];
    if (d === undefined) pending.push(at);
    else if (d[0] > at) stray();
  };
  const dictRead = (start: number, end: number): void => {
    dicts.push([start, end]);
    while (pending.length > 0 && (pending[0] as number) < end) {
      if ((pending[0] as number) < start) {
        stray();
        return;
      }
      pending.shift();
    }
  };
  /** A pending token is outside every dictionary once the marks have passed the farthest one that could hold it. */
  const settle = (done: boolean): void => {
    const first = pending[0];
    if (first !== undefined && (done || first + DICT_LOOKBACK < marksDone)) stray();
    else if (done && refs.length > 0) stray();
  };
  /** A stream keyword whose dictionary was read from `from` (`Infinity` when it was not read). */
  const streamMet = (from: number): void => {
    if (refs.some((at) => at < from)) stray();
    else refs = [];
  };
  const safeEnd = () => (last ? base + data.length : base + Math.max(0, data.length - HOLD_BACK));

  const tokens = new RegExp(NAME);
  /**
   * Stream data in file order, disjoint: bytes a reader takes as data, not names (a compressed or JPEG stream holds
   * `/JS`, `/EF` or `/RF` by chance, about once in 90 MB). An object stream's data is inflated and read separately.
   */
  const skips: { start: number; end: number }[] = [];
  let skipAt = 0;
  /** No name starts in `[namesDone, nameAhead)`: a scan up to each keyword is then not a search to the buffer's end. */
  let nameAhead = 0;
  /** Scans the names that start before `to`; `text` must hold the bytes past `to` that the hold-back promises. */
  const scanNames = (text: string, to: number): void => {
    if (to <= namesDone) return;
    if (nameAhead < to) {
      tokens.lastIndex = namesDone - base;
      let m = tokens.exec(text);
      for (; m !== null && base + m.index < to; m = tokens.exec(text)) {
        while ((skips[skipAt]?.end ?? Number.POSITIVE_INFINITY) <= base + m.index) skipAt++;
        if ((skips[skipAt]?.start ?? Number.POSITIVE_INFINITY) <= base + m.index) continue;
        const n = decodeName(m[0]);
        if (REFUSED.has(n)) found.add(n);
        if (!tracking() || (n !== "ObjStm" && n !== "First")) continue;
        if (n === "First" && followedByReference(text, m.index + m[0].length)) refs.push(base + m.index);
        else objStmAt(base + m.index);
      }
      // With no match, a name may yet start at the last byte, once the bytes after it arrive.
      nameAhead = base + (m === null ? text.length - 1 : m.index);
      onWork?.(nameAhead - namesDone);
    }
    namesDone = to;
  };

  /** `findEnd` over the buffer, counting what it read. */
  const endOf = (from: number): number => {
    const end = findEnd(data, from);
    onWork?.((end === -1 ? data.length : end) - from);
    return end;
  };

  /** Reads on until `endstream` after `from` arrives or the data is past one stream's cap; its offset, or -1. */
  const readOn = async (from: number): Promise<number> => {
    const need = from + MAX_STREAM_BYTES + ENDSTREAM.length;
    let searched = from;
    for (;;) {
      const end = endOf(searched - base);
      if (end !== -1) return base + end;
      if (last || base + data.length >= need) return -1;
      searched = Math.max(from, base + data.length - ENDSTREAM.length + 1);
      await pull();
    }
  };

  /** Between a stream keyword and its `endstream`: marks there are binary noise, except an object boundary. */
  let inData = false;
  let dataEnd = Number.POSITIVE_INFINITY;
  /** The skip entry of the stream being read; its end follows `dataEnd`. */
  let plainData: { start: number; end: number } | null = null;
  /** Finds the `endstream` at or after `from` in the buffer; infinity when it has not arrived. */
  const refind = (from: number): void => {
    const end = endOf(Math.max(0, from - base));
    dataEnd = end === -1 ? Number.POSITIVE_INFINITY : base + end;
    if (plainData) plainData.end = dataEnd;
  };

  for (let more = true; more; ) {
    if (!last) await pull();
    if (inData && dataEnd === Number.POSITIVE_INFINITY) refind(marksDone - ENDSTREAM.length);
    let text = latin1.decode(data);
    const limit = safeEnd();
    let safe = limit;
    let pulled = false;
    const marks = new RegExp(MARKS);
    marks.lastIndex = Math.max(0, marksDone - base);
    /** Where the last string or comment skipped ends: a pass cut at the buffer's limit resumes there, not inside it. */
    let skipTo = 0;
    for (let m = failed ? null : marks.exec(text); m !== null && base + m.index < limit; m = marks.exec(text)) {
      const at = base + m.index;
      if (inData && at >= dataEnd) inData = false;
      if (m[0] === "(" || m[0] === "%") {
        // Stream data is binary: its parentheses and percent signs are not strings or comments. Once the file is
        // refused nothing steers, and skipping keeps a run of unclosed ones from costing a lookback each.
        if (inData || !tracking()) continue;
        onWork?.(Math.min(text.length - m.index, DICT_LOOKBACK));
        const end = quotedEnd(text, m.index, last);
        if (end === -1) {
          // Too long to read as a string or comment: the marks inside it could be forged, so none is trusted.
          stray();
          continue;
        }
        // A string or comment holding a dictionary opening or an `endobj` is forging marks: fail closed.
        if (FORGEABLE.test(text.slice(m.index, end))) stray();
        marks.lastIndex = end;
        skipTo = base + end;
        continue;
      }
      // An object boundary or a trailer inside a stream's data is one a reader reaches by offset: fail closed.
      if (inData && tracking() && (m[0].startsWith("obj") || m[0] === "endobj" || m[0] === "trailer")) stray();
      if (m[0] === "trailer") continue;
      if (m[0].startsWith("obj")) {
        dictAt = at;
        continue;
      }
      // Names before a keyword are scanned first, so a reference `/First` before it is in `refs`.
      if (tracking()) scanNames(text, at);
      if (m[0] === "endobj") {
        refs = [];
        dictAt = -1;
        continue;
      }
      if (m[0] === "stream") {
        // A stream word of any form since a reference `/First`: its `endobj` no longer closes a plain object.
        if (tracking() && refs.length > 0) stray();
        continue;
      }
      const dictStart = dictAt;
      dictAt = -1;
      const dict = dictStart === -1 || at - dictStart > DICT_LOOKBACK ? "" : text.slice(dictStart - base, m.index);
      onWork?.(dict.length);
      if (!isObjStm(dict)) {
        if (tracking()) streamMet(Number.POSITIVE_INFINITY);
        // Data is skipped only when this keyword closes a dictionary read whole; doubt leaves the bytes scanned.
        const closed =
          dictStart !== -1 && at - dictStart <= DICT_LOOKBACK && closedDict(text, dictStart - base, m.index);
        onWork?.(dict.length);
        if (!inData && closed) {
          inData = true;
          plainData = { start: at + m[0].length, end: Number.POSITIVE_INFINITY };
          skips.push(plainData);
          refind(at + m[0].length);
        }
        continue;
      }
      // A stream still open when an object stream begins: its `endstream` was never read, so nothing is trusted.
      if (inData && dataEnd === Number.POSITIVE_INFINITY) found.add("unscannable");
      inData = false;
      const from = at + m[0].length;
      let end = -1;
      if (streams < MAX_OBJECT_STREAMS && plainObjStm(dict)) {
        end = endOf(from - base);
        if (end !== -1) end += base;
        else if (!last) {
          // The data runs past the buffer: keep only the data, then read on.
          scanNames(text, from);
          cut(from);
          pulled = true;
          end = await readOn(from);
        }
      }
      const inflated =
        end === -1 || end - from > MAX_STREAM_BYTES
          ? null
          : await inflate(
              data.subarray(from - base, withoutEol(data, from - base, end - base)),
              Math.min(MAX_STREAM_BYTES, budget),
              "deflate",
            );
      if (!inflated) {
        failed = true;
        found.add("unscannable");
        break;
      }
      budget -= inflated.length;
      streams++;
      skips.push({ start: from, end });
      for (const n of names(latin1.decode(inflated))) if (REFUSED.has(n)) found.add(n);
      if (tracking()) dictRead(dictStart, at);
      if (tracking()) streamMet(dictStart);
      marksDone = Math.max(marksDone, end);
      if (pulled) {
        // Back to the outer loop from the stream's end, so one stream never makes room for the next.
        safe = end;
        break;
      }
      marks.lastIndex = end - base;
    }
    if (pulled) {
      text = latin1.decode(data);
      if (failed) safe = safeEnd();
    }
    marksDone = Math.max(marksDone, safe, skipTo);
    scanNames(text, safe);
    // A stream that read on stops the pass at its end: the bytes after it are still to do.
    more = !last || (pulled && !failed);
    if (tracking()) settle(!more);
    // Keep the dictionary lookback before the cut so a mark just after it still finds its dictionary.
    cut(Math.min(namesDone, Math.max(base, safe - DICT_LOOKBACK)));
  }
  // A stream with no `endstream` leaves every name after it unread: refuse, never guess where its data ends.
  if (inData && dataEnd === Number.POSITIVE_INFINITY) found.add("unscannable");
  return found.size === 0 ? OK : { ...fail("macro_content", "pdf active content"), found: [...found].sort() };
}

/** One buffer scanned whole: the file as a single chunk. */
export function scanPdf(pdf: Uint8Array): Promise<Check & { found?: string[] }> {
  const chunks: (Uint8Array | null)[] = [pdf, null];
  return scanPdfChunks(async () => chunks.shift() ?? null);
}
