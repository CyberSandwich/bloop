// The validators' view of the one format table (DROP-14, DROP-15): per type, the family its first bytes must show
// (formats.js) and the part, stream or mimetype that makes it that type, plus the pure checks over what a validator
// already holds: OOXML relationships and content types, ODF packages, magic bytes and brands, plain text and RTF.
// Nothing here reads storage.

import { EXTS, type Family, FORMATS as TABLE } from "../../../../public/js/shared/formats.js";
import { MIB } from "../../../../public/js/shared/units.js";
import type { DropError, FileType } from "../../../shared/protocol.ts";
import { ascii, latin1, majorBrand, startsWith } from "./bytes.ts";
import { ZIP_LIMITS } from "./index.ts";

/** Every type the validators know. The library takes them all; a guest takes the few names.js lists. */
export type FormatType = FileType;
/** A refusal code: a `DropError`, plus `encrypted` (a password protected file; the library's own copy). */
export type Refusal = DropError | "encrypted";
/** The code a guest's phone knows for a refusal: it has no copy for `encrypted`. */
export const dropError = (error: Refusal): DropError => (error === "encrypted" ? "bad_structure" : error);

interface Format {
  /** What the first bytes say the file is; null for text, which has no magic. `zip` and `cfb` hold several types. */
  family: Family | null;
  /** OOXML: the part that makes the package this type. */
  part?: string;
  /** ODF: the `mimetype` entry's exact text. */
  odf?: string;
  /** Compound file: the directory entries (lower case) of which the file must hold one. */
  streams?: readonly string[];
}
/** What tells one type of a family from another; a type not named here is told by its family alone. */
const DETAIL: Readonly<Partial<Record<FormatType, Omit<Format, "family">>>> = {
  pptx: { part: "ppt/presentation.xml" },
  ppsx: { part: "ppt/presentation.xml" },
  docx: { part: "word/document.xml" },
  xlsx: { part: "xl/workbook.xml" },
  odp: { odf: TABLE.odp.mime },
  odt: { odf: TABLE.odt.mime },
  ods: { odf: TABLE.ods.mime },
  ppt: { streams: ["powerpoint document"] },
  pps: { streams: ["powerpoint document"] },
  doc: { streams: ["worddocument"] },
  xls: { streams: ["workbook", "book"] },
};
export const FORMATS = Object.fromEntries(
  EXTS.map((ext) => [ext, { family: TABLE[ext].family, ...DETAIL[ext] }]),
) as Readonly<Record<FormatType, Format>>;

/** The verdict shape shared by cfb.ts, pdf-scan.ts and this file; `reason` names the rule for logs and tests. */
export type Check = { ok: true } | { ok: false; error: Refusal; reason: string };
export const OK: Check = { ok: true };
export const fail = (error: Refusal, reason: string): Check => ({ ok: false, error, reason });

/** A relationships part, in any folder: the wiring passes every part whose name matches. */
export const isRelsPart = (name: string): boolean => /(^|\/)_rels\/[^/]*\.rels$/i.test(name);

/** An XML part as text, or null when it is UTF-16 (a byte order mark), not valid UTF-8, or declares another encoding. */
export function decodeXml(bytes: Uint8Array): string | null {
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) return null;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
  const declared = /^\uFEFF?<\?xml[^>]*\sencoding\s*=\s*["']([^"']*)["']/i.exec(text)?.[1];
  return declared === undefined || /^utf-8$/i.test(declared) ? text : null;
}

type Attrs = ReadonlyMap<string, string>;
const ATTR = /\s*([^\s=/>"']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
const TAIL = /\s*\/?\s*$/y;
const SKIPPED = [
  ["<!--", "-->"],
  ["<![CDATA[", "]]>"],
  ["<?", "?>"],
] as const;

/** The attributes of one start tag's text after its name, keyed in lower case; null when malformed or one repeats. */
function attributes(rest: string): Attrs | null {
  const out = new Map<string, string>();
  let at = 0;
  for (;;) {
    ATTR.lastIndex = at;
    const m = ATTR.exec(rest);
    if (!m) break;
    const key = (m[1] as string).toLowerCase();
    if (out.has(key)) return null;
    out.set(key, (m[2] ?? m[3]) as string);
    at = ATTR.lastIndex;
  }
  TAIL.lastIndex = at;
  return TAIL.test(rest) ? out : null;
}

/** Where a comment, CDATA section or processing instruction at `i` ends; null when unterminated; undefined when none. */
function skipMarkup(xml: string, i: number): number | null | undefined {
  for (const [open, close] of SKIPPED) {
    if (!xml.startsWith(open, i)) continue;
    const end = xml.indexOf(close, i + open.length);
    return end === -1 ? null : end + close.length;
  }
  return undefined;
}

/**
 * The attributes of every element with the local name `local` (a namespace prefix is ignored), or null when the XML
 * is not plain: a DOCTYPE (entities), an unterminated tag or comment, a malformed attribute. Quotes are honored, so a
 * `>` or a look-alike attribute inside a value is data. One pass, linear in the text.
 */
function elements(xml: string, local: string): Attrs[] | null {
  const out: Attrs[] = [];
  for (let i = xml.indexOf("<"); i !== -1; i = xml.indexOf("<", i)) {
    const past = skipMarkup(xml, i);
    if (past === null || (past === undefined && xml.startsWith("<!", i))) return null;
    if (past !== undefined) {
      i = past;
      continue;
    }
    let quote = "";
    let j = i + 1;
    for (; j < xml.length; j++) {
      const c = xml[j] as string;
      if (quote) quote = c === quote ? "" : quote;
      else if (c === '"' || c === "'") quote = c;
      else if (c === ">") break;
    }
    if (j >= xml.length) return null;
    const tag = /^(?:[\w.-]+:)?([\w.-]+)/.exec(xml.slice(i + 1, j));
    if (tag?.[1] === local) {
      const attrs = attributes(xml.slice(i + 1 + tag[0].length, j));
      if (!attrs) return null;
      out.push(attrs);
    }
    i = j + 1;
  }
  return out;
}

/** A macro project or ActiveX control relationship, internal or not. */
const REFUSED_REL_TYPE = /\/(vbaProject\w*|activeXControl\w*|control|oleObject)$/i;
/** The only relationship types that may leave the package: a link the reader clicks, never one a converter follows. */
const HYPERLINK_TYPES: ReadonlySet<string> = new Set([
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink",
  "http://purl.oclc.org/ooxml/officeDocument/relationships/hyperlink",
]);

interface Relationship {
  type: string;
  target: string;
  external: boolean;
}

/** Every relationship in one `.rels` part, or null when the part is not plain XML or hides a value behind an entity. */
function relationships(relsXml: string): Relationship[] | null {
  const found = elements(relsXml, "Relationship");
  if (!found) return null;
  const out: Relationship[] = [];
  for (const a of found) {
    const [type, mode] = [a.get("type") ?? "", a.get("targetmode") ?? ""];
    if (type.includes("&") || mode.includes("&")) return null;
    out.push({ type, target: a.get("target") ?? "", external: mode.toLowerCase() === "external" });
  }
  return out;
}

/** The one `.bin` part Word and Excel write into ordinary files; every other `.bin` is refused. */
const PRINTER_SETTINGS = /(^|\/)printerSettings\/printerSettings\d+\.bin$/;

/** A macro, ActiveX or other binary part, in a docx, xlsx or pptx. */
export const isRefusedPart = (name: string): boolean =>
  !PRINTER_SETTINGS.test(name) && ZIP_LIMITS.refusedParts.some((p) => p.test(name));

/** Refuses a macro-enabled or VBA content type, and a content types part that is not plain XML or hides a value. */
function checkContentTypes(xml: string): Check {
  const entries = [elements(xml, "Default"), elements(xml, "Override")];
  if (entries.some((e) => e === null)) return fail("bad_structure", "content types");
  const values = entries.flatMap((e) => (e ?? []).map((a) => a.get("contenttype") ?? ""));
  if (values.some((v) => v.includes("&"))) return fail("bad_structure", "content types");
  if (ZIP_LIMITS.refusedContentTypes.some((p) => p.test(xml))) return fail("macro_content", "macro content type");
  return OK;
}

/** A package's entry names: one spelling each, and none an extractor could read as another path. */
function checkNames(names: readonly string[]): Check {
  // A `\` or `%` can spell a separator an extractor honors but `isRelsPart` does not see (`word\_rels\x.rels`).
  if (names.some((n) => /[\\%]/.test(n))) return fail("bad_structure", "entry name");
  // Two parts of one name: the reader may pick either, and only one was checked.
  if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) return fail("bad_structure", "duplicate name");
  // A rooted name, or an empty, `.` or `..` part: a reader may resolve it onto another part (`/Basic/x.xml`).
  const bent = (n: string) =>
    n.startsWith("/") ||
    n
      .replace(/\/$/, "")
      .split("/")
      .some((p) => p === "" || /^\.\.?$/.test(p));
  if (names.some(bent)) return fail("bad_structure", "entry path");
  return OK;
}

const OOXML_CONTENT_TYPES = "[Content_Types].xml";
export const ODF_MIMETYPE = "mimetype";
export const ODF_MANIFEST = "META-INF/manifest.xml";
/** Where an ODF package, or a document embedded in one, keeps Basic macros and scripts. */
const ODF_SCRIPT_PART = /(?:^|\/)(?:basic|scripts)\//i;
/** Manifest media types of a macro library, a script or an embedded OLE object. */
const ODF_REFUSED_MEDIA = /basic|script|oleobject/i;

/** An attribute's values by local name, whatever prefix each is written under (`manifest:`, `m:`, none). */
const byLocalName = (attrs: Attrs, local: string): string[] =>
  [...attrs].filter(([key]) => key === local || key.endsWith(`:${local}`)).map(([, value]) => value);

/**
 * An ODF package (odp, odt, ods) is its declared type only when its `mimetype` entry says so exactly (else `bad_type`)
 * and it has its content and manifest. Every part outside `META-INF/` is a manifest entry with a media type, so no
 * part escapes the media type check. It is refused when it holds a macro or script part or an OLE object, when its
 * manifest names encryption, or when it is also an OOXML package. Links in its content are not read here: the
 * converter never follows them (CONV-01).
 */
export function checkOdf(names: readonly string[], mimetype: string, expected: string, manifestXml: string): Check {
  const named = checkNames(names);
  if (!named.ok) return named;
  if (mimetype !== expected) return fail("bad_type", "ODF mimetype");
  if (!names.includes("content.xml") || names.includes(OOXML_CONTENT_TYPES)) return fail("bad_structure", "ODF parts");
  if (names.some((n) => isRefusedPart(n) || ODF_SCRIPT_PART.test(n))) return fail("macro_content", "ODF script part");
  const entries = elements(manifestXml, "file-entry");
  if (entries === null) return fail("bad_structure", "ODF manifest");
  const media = entries.map((a) => byLocalName(a, "media-type"));
  if (media.some((m) => m.length === 0)) return fail("bad_structure", "ODF entry with no media type");
  const values = [...media.flat(), ...entries.flatMap((a) => byLocalName(a, "full-path"))];
  if (values.some((v) => v.includes("&"))) return fail("bad_structure", "ODF manifest");
  if (media.flat().some((m) => ODF_REFUSED_MEDIA.test(m))) return fail("macro_content", "ODF script or object");
  const listed = new Set(entries.flatMap((a) => byLocalName(a, "full-path")));
  const unlisted = (n: string) =>
    n !== ODF_MIMETYPE && !n.startsWith("META-INF/") && !n.endsWith("/") && !listed.has(n);
  if (names.some(unlisted)) return fail("bad_structure", "ODF part not in the manifest");
  if ((elements(manifestXml, "encryption-data") ?? []).length > 0) return fail("encrypted", "ODF encryption");
  return OK;
}

/**
 * What an RTF reader acts on: an OLE object, raw binary, an attached template (control words), and a field that
 * fetches or links another file or program (field instruction words, in any case).
 */
const RTF_REFUSED = /\\(?:obj[a-z]|bin(?![a-z])|template(?![a-z]))|\b(?:includepicture|includetext|ddeauto|dde)\b/i;

/**
 * One window of an RTF file: no NUL (RTF is text) and none of the refused words. A literal backslash before such a
 * control word, or such a field word in the text, is refused too: the check is a scan, not a parser.
 */
export function checkRtf(bytes: Uint8Array): Check {
  const text = latin1.decode(bytes);
  if (text.includes("\0")) return fail("bad_structure", "NUL in RTF");
  return RTF_REFUSED.test(text) ? fail("macro_content", "RTF object or field") : OK;
}

/**
 * An OOXML package (docx, xlsx, pptx and their macro twins) is refused when its content types name a macro-enabled
 * main part or a VBA project, when a macro or ActiveX part or relationship is present, or when a relationship other
 * than a hyperlink points outside the package. Judged on content, never on the extension: a `.docx` that carries a
 * docm content type is a docm.
 *
 * Wiring contract: `rels` holds the text (see `decodeXml`) of every part for which `isRelsPart(name)` is true; a
 * missing one is refused, so a partial list cannot pass.
 */
export function checkOoxml(
  names: readonly string[],
  contentTypesXml: string,
  rels: ReadonlyMap<string, string>,
): Check {
  const named = checkNames(names);
  if (!named.ok) return named;
  // Also an ODF package: a reader that detects by content may open it as that instead.
  if (names.includes(ODF_MIMETYPE) || names.includes(ODF_MANIFEST)) return fail("bad_structure", "ODF parts");
  const types = checkContentTypes(contentTypesXml);
  if (!types.ok) return types;
  if (names.some(isRefusedPart)) return fail("macro_content", "macro part");
  for (const name of names.filter(isRelsPart)) {
    const text = rels.get(name);
    const parsed = text === undefined ? null : relationships(text);
    if (!parsed) return fail("bad_structure", "unreadable relationships");
    if (parsed.some((r) => REFUSED_REL_TYPE.test(r.type))) return fail("macro_content", "macro relationship");
    if (parsed.some((r) => r.external && !HYPERLINK_TYPES.has(r.type))) {
      return fail("bad_structure", "external relationship");
    }
  }
  return OK;
}

/** Major brands that open as HEIC or HEIF stills and sequences. */
const HEIC_BRANDS: ReadonlySet<string> = new Set([
  ...["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs"],
  ...["mif1", "msf1"],
]);
const MOV_BRAND = "qt  ";
const MP4_BRANDS: ReadonlySet<string> = new Set([
  ...["isom", "iso2", "iso4", "iso5", "iso6", "mp41", "mp42", "mp71", "avc1", "dash"],
  ...["M4V ", "M4VP", "3gp4", "3gp5", "XAVC"],
]);
const JPEG_MAGIC = [0xff, 0xd8, 0xff];
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const CFB_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const EBML_MAGIC = [0x1a, 0x45, 0xdf, 0xa3];
/** The EBML header is a few dozen bytes; the DocType element sits inside it. */
const EBML_SCAN_BYTES = 64;
/** EBML DocType element (0x4282), a 4 byte value, then "webm". */
const WEBM_DOCTYPE = [0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d];

const hasSequence = (b: Uint8Array, seq: number[], from = 0, to = b.length): boolean => {
  for (let i = from; i + seq.length <= to; i++) if (seq.every((s, j) => b[i + j] === s)) return true;
  return false;
};

const hasMagic = (b: Uint8Array, magic: number[]) => b.length >= magic.length && magic.every((m, i) => b[i] === m);

/**
 * What the first bytes say the file is, or null: the one place a magic number or brand is read. WebM and Matroska
 * share a header, so only the `webm` DocType passes; any other `ftyp` brand is none.
 */
export function detect(head: Uint8Array): Family | null {
  if (startsWith(head, "PK\x03\x04")) return "zip";
  if (hasMagic(head, CFB_MAGIC)) return "cfb";
  if (startsWith(head, "%PDF-")) return "pdf";
  if (startsWith(head, "{\\rtf")) return "rtf";
  if (hasMagic(head, JPEG_MAGIC)) return "jpg";
  if (hasMagic(head, PNG_MAGIC)) return "png";
  if (startsWith(head, "GIF87a") || startsWith(head, "GIF89a")) return "gif";
  if (ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 4) === "WEBP") return "webp";
  const brand = majorBrand(head);
  if (brand === MOV_BRAND) return "mov";
  if (brand !== null && MP4_BRANDS.has(brand)) return "mp4";
  if (brand !== null && HEIC_BRANDS.has(brand)) return "heic";
  if (hasMagic(head, EBML_MAGIC) && hasSequence(head, WEBM_DOCTYPE, 4, EBML_SCAN_BYTES)) return "webm";
  return null;
}

export const MAX_TEXT_BYTES = 5 * MIB;

/** Plain text: at most 5 MB, valid UTF-8 (a leading byte order mark is allowed) and no NUL. */
export function checkText(bytes: Uint8Array): Check {
  if (bytes.length > MAX_TEXT_BYTES) return fail("too_large", "text over 5 MB");
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return text.includes("\0") ? fail("bad_structure", "NUL in text") : OK;
  } catch {
    return fail("bad_structure", "not UTF-8");
  }
}
