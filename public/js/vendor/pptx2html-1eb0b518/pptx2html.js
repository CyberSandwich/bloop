/*! pptx2html c8a96eb (https://github.com/g21589/PPTX2HTML, MIT), bundled by tools/vendor-pptx2html.mjs */

// src/util/inflate.js
var LEN_BASE = new Uint16Array([3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258]);
var LEN_EXTRA = new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0]);
var DIST_BASE = new Uint16Array([1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577]);
var DIST_EXTRA = new Uint8Array([0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13]);
var CL_ORDER = new Uint8Array([16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]);
var REV = new Uint16Array(32768);
for (let i = 0; i < 32768; i++) {
  let x = i;
  x = (x & 43690) >>> 1 | (x & 21845) << 1;
  x = (x & 52428) >>> 2 | (x & 13107) << 2;
  x = (x & 61680) >>> 4 | (x & 3855) << 4;
  x = (x & 65280) >>> 8 | (x & 255) << 8;
  REV[i] = x >>> 1;
}
function buildTable(lengths, n) {
  let maxBits = 0;
  for (let i = 0; i < n; i++) if (lengths[i] > maxBits) maxBits = lengths[i];
  if (maxBits === 0) return { table: new Uint16Array(1), bits: 1 };
  const blCount = new Uint16Array(16);
  for (let i = 0; i < n; i++) blCount[lengths[i]]++;
  blCount[0] = 0;
  const nextCode = new Uint16Array(16);
  let code = 0;
  for (let b = 1; b <= 15; b++) {
    code = code + blCount[b - 1] << 1;
    nextCode[b] = code;
  }
  const size = 1 << maxBits;
  const table = new Uint16Array(size);
  for (let sym = 0; sym < n; sym++) {
    const len = lengths[sym];
    if (!len) continue;
    const c = nextCode[len]++;
    const r = REV[c << 15 - len];
    const entry = sym << 4 | len;
    const step = 1 << len;
    for (let k = r; k < size; k += step) table[k] = entry;
  }
  return { table, bits: maxBits };
}
var FIXED_LIT = null;
var FIXED_DIST = null;
function fixedTables() {
  if (!FIXED_LIT) {
    const l = new Uint8Array(288);
    for (let i = 0; i < 144; i++) l[i] = 8;
    for (let i = 144; i < 256; i++) l[i] = 9;
    for (let i = 256; i < 280; i++) l[i] = 7;
    for (let i = 280; i < 288; i++) l[i] = 8;
    FIXED_LIT = buildTable(l, 288);
    const d = new Uint8Array(30).fill(5);
    FIXED_DIST = buildTable(d, 30);
  }
  return [FIXED_LIT, FIXED_DIST];
}
function inflateRaw(input, sizeHint = 0, cap = sizeHint > 0 ? sizeHint : 536870912) {
  let out = new Uint8Array(sizeHint > 0 ? sizeHint : Math.max(1024, input.length * 4));
  let op = 0;
  let pos = 0;
  let bitBuf = 0;
  let bitCnt = 0;
  const inLen = input.length;
  function need(n) {
    while (bitCnt < n) {
      bitBuf |= (pos < inLen ? input[pos] : 0) << bitCnt;
      pos++;
      bitCnt += 8;
    }
  }
  function bits(n) {
    need(n);
    const v = bitBuf & (1 << n) - 1;
    bitBuf >>>= n;
    bitCnt -= n;
    return v;
  }
  function ensure(extra) {
    if (op + extra <= out.length) return;
    if (op + extra > cap) throw new Error("inflate: output is larger than its declared size");
    const ns = Math.min(Math.max(out.length * 2, op + extra), cap);
    const n = new Uint8Array(ns);
    n.set(out.subarray(0, op));
    out = n;
  }
  function decodeSym(t) {
    need(t.bits);
    const e = t.table[bitBuf & (1 << t.bits) - 1];
    const l = e & 15;
    if (l === 0) throw new Error("inflate: invalid Huffman code");
    bitBuf >>>= l;
    bitCnt -= l;
    return e >>> 4;
  }
  let final = 0;
  while (!final) {
    if (pos > inLen + 4) throw new Error("inflate: unexpected end of data");
    final = bits(1);
    const type = bits(2);
    if (type === 0) {
      bitBuf = 0;
      bitCnt = 0;
      if (pos + 4 > inLen) throw new Error("inflate: truncated stored block");
      const len = input[pos] | input[pos + 1] << 8;
      pos += 4;
      ensure(len);
      out.set(input.subarray(pos, pos + len), op);
      op += len;
      pos += len;
      continue;
    }
    let lit, dist;
    if (type === 1) {
      [lit, dist] = fixedTables();
    } else if (type === 2) {
      const hlit = bits(5) + 257;
      const hdist = bits(5) + 1;
      const hclen = bits(4) + 4;
      const clLens = new Uint8Array(19);
      for (let i2 = 0; i2 < hclen; i2++) clLens[CL_ORDER[i2]] = bits(3);
      const cl = buildTable(clLens, 19);
      const lens = new Uint8Array(hlit + hdist);
      let i = 0;
      while (i < hlit + hdist) {
        const sym = decodeSym(cl);
        if (sym < 16) {
          lens[i++] = sym;
        } else if (sym === 16) {
          if (i === 0) throw new Error("inflate: bad repeat");
          const prev = lens[i - 1];
          let r = 3 + bits(2);
          while (r--) lens[i++] = prev;
        } else if (sym === 17) {
          let r = 3 + bits(3);
          while (r--) lens[i++] = 0;
        } else {
          let r = 11 + bits(7);
          while (r--) lens[i++] = 0;
        }
      }
      lit = buildTable(lens.subarray(0, hlit), hlit);
      dist = buildTable(lens.subarray(hlit), hdist);
    } else {
      throw new Error("inflate: invalid block type");
    }
    const litT = lit.table, litB = lit.bits, litM = (1 << litB) - 1;
    const distT = dist.table, distB = dist.bits, distM = (1 << distB) - 1;
    for (; ; ) {
      while (bitCnt < litB) {
        bitBuf |= (pos < inLen ? input[pos] : 0) << bitCnt;
        pos++;
        bitCnt += 8;
      }
      if (pos > inLen + 8) throw new Error("inflate: unexpected end of data");
      const e = litT[bitBuf & litM];
      const l = e & 15;
      if (l === 0) throw new Error("inflate: invalid literal code");
      bitBuf >>>= l;
      bitCnt -= l;
      const sym = e >>> 4;
      if (sym < 256) {
        if (op >= out.length) ensure(1);
        out[op++] = sym;
        continue;
      }
      if (sym === 256) break;
      const li = sym - 257;
      if (li >= 29) throw new Error("inflate: bad length symbol");
      const len = LEN_BASE[li] + (LEN_EXTRA[li] ? bits(LEN_EXTRA[li]) : 0);
      while (bitCnt < distB) {
        bitBuf |= (pos < inLen ? input[pos] : 0) << bitCnt;
        pos++;
        bitCnt += 8;
      }
      const de = distT[bitBuf & distM];
      const dl = de & 15;
      if (dl === 0) throw new Error("inflate: invalid distance code");
      bitBuf >>>= dl;
      bitCnt -= dl;
      const ds = de >>> 4;
      const d = DIST_BASE[ds] + (DIST_EXTRA[ds] ? bits(DIST_EXTRA[ds]) : 0);
      if (d > op) throw new Error("inflate: distance too far back");
      ensure(len);
      let from = op - d;
      if (d >= len) {
        out.copyWithin(op, from, from + len);
        op += len;
      } else {
        for (let k = 0; k < len; k++) out[op++] = out[from++];
      }
    }
    if (pos > inLen + 4) throw new Error("inflate: unexpected end of data");
  }
  return op === out.length ? out : out.subarray(0, op);
}

// src/util/zip.js
var CP437 = "\0\u263A\u263B\u2665\u2666\u2663\u2660\u2022\u25D8\u25CB\u25D9\u2642\u2640\u266A\u266B\u263C\u25BA\u25C4\u2195\u203C\xB6\xA7\u25AC\u21A8\u2191\u2193\u2192\u2190\u221F\u2194\u25B2\u25BC !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~\u2302\xC7\xFC\xE9\xE2\xE4\xE0\xE5\xE7\xEA\xEB\xE8\xEF\xEE\xEC\xC4\xC5\xC9\xE6\xC6\xF4\xF6\xF2\xFB\xF9\xFF\xD6\xDC\xA2\xA3\xA5\u20A7\u0192\xE1\xED\xF3\xFA\xF1\xD1\xAA\xBA\xBF\u2310\xAC\xBD\xBC\xA1\xAB\xBB\u2591\u2592\u2593\u2502\u2524\u2561\u2562\u2556\u2555\u2563\u2551\u2557\u255D\u255C\u255B\u2510\u2514\u2534\u252C\u251C\u2500\u253C\u255E\u255F\u255A\u2554\u2569\u2566\u2560\u2550\u256C\u2567\u2568\u2564\u2565\u2559\u2558\u2552\u2553\u256B\u256A\u2518\u250C\u2588\u2584\u258C\u2590\u2580\u03B1\xDF\u0393\u03C0\u03A3\u03C3\xB5\u03C4\u03A6\u0398\u03A9\u03B4\u221E\u03C6\u03B5\u2229\u2261\xB1\u2265\u2264\u2320\u2321\xF7\u2248\xB0\u2219\xB7\u221A\u207F\xB2\u25A0\xA0";
var utf8 = typeof TextDecoder !== "undefined" ? new TextDecoder("utf-8") : null;
function decodeUtf8(bytes) {
  if (utf8) return utf8.decode(bytes);
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return decodeURIComponent(escape(s));
}
function decodeText(bytes) {
  if (bytes.length >= 2 && bytes[0] === 255 && bytes[1] === 254) {
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 254 && bytes[1] === 255) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  return decodeUtf8(bytes);
}
function decodeName(bytes, isUtf8) {
  if (isUtf8) return decodeUtf8(bytes);
  let ascii = true;
  for (let i = 0; i < bytes.length; i++) if (bytes[i] > 127) {
    ascii = false;
    break;
  }
  if (ascii) return String.fromCharCode.apply(null, bytes);
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += CP437[bytes[i]];
  return s;
}
var ZipArchive = class {
  /** @param {Uint8Array|ArrayBuffer} data */
  constructor(data) {
    this.data = data instanceof Uint8Array ? data : new Uint8Array(data);
    this.view = new DataView(this.data.buffer, this.data.byteOffset, this.data.byteLength);
    this.entries = /* @__PURE__ */ new Map();
    this.lower = /* @__PURE__ */ new Map();
    this._readDirectory();
  }
  _readDirectory() {
    const d = this.data;
    const v = this.view;
    const n = d.length;
    if (n < 22) throw new Error("Not a ZIP file (too small)");
    let eocd = -1;
    const stop = Math.max(0, n - 22 - 65535);
    for (let i = n - 22; i >= stop; i--) {
      if (d[i] === 80 && d[i + 1] === 75 && d[i + 2] === 5 && d[i + 3] === 6) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) {
      if (d[0] === 208 && d[1] === 207 && d[2] === 17 && d[3] === 224) {
        throw new Error("This is a legacy binary (OLE2) or encrypted Office file, not an OOXML package");
      }
      if (d[0] === 80 && d[1] === 75 && d[2] === 3 && d[3] === 4) {
        this._recoverLocalHeaders();
        if (this.entries.size) return;
      }
      throw new Error("Not a ZIP file (end of central directory not found)");
    }
    try {
      this._readCentral(eocd);
    } catch (e) {
      if (!(d[0] === 80 && d[1] === 75 && d[2] === 3 && d[3] === 4)) throw new Error("Not a ZIP file (damaged central directory)");
      const found = new Map(this.entries);
      this.entries.clear();
      this.lower.clear();
      this._recoverLocalHeaders();
      for (const [name, entry] of found) {
        this.entries.set(name, entry);
        this.lower.set(name.toLowerCase(), entry);
      }
      if (!this.entries.size) throw new Error("Not a ZIP file (damaged central directory)");
    }
  }
  _readCentral(eocd) {
    const d = this.data;
    const v = this.view;
    const n = d.length;
    let count = v.getUint16(eocd + 10, true);
    let cdSize = v.getUint32(eocd + 12, true);
    let cdOff = v.getUint32(eocd + 16, true);
    if ((cdOff === 4294967295 || count === 65535) && eocd >= 20 && v.getUint32(eocd - 20, true) === 117853008) {
      const z64 = Number(v.getBigUint64(eocd - 12, true));
      if (v.getUint32(z64, true) === 101075792) {
        count = Number(v.getBigUint64(z64 + 32, true));
        cdSize = Number(v.getBigUint64(z64 + 40, true));
        cdOff = Number(v.getBigUint64(z64 + 48, true));
      }
    }
    let shift = 0;
    if (v.getUint32(cdOff, true) !== 33639248) {
      const real = eocd - cdSize;
      if (real >= 0 && v.getUint32(real, true) === 33639248) shift = real - cdOff;
    }
    let p = cdOff + shift;
    for (let k = 0; k < count && p + 46 <= n; k++) {
      if (v.getUint32(p, true) !== 33639248) break;
      const flags = v.getUint16(p + 8, true);
      const method = v.getUint16(p + 10, true);
      let csize = v.getUint32(p + 20, true);
      let usize = v.getUint32(p + 24, true);
      const nameLen = v.getUint16(p + 28, true);
      const extraLen = v.getUint16(p + 30, true);
      const commentLen = v.getUint16(p + 32, true);
      let local = v.getUint32(p + 42, true);
      const name = decodeName(d.subarray(p + 46, p + 46 + nameLen), (flags & 2048) !== 0);
      let e = p + 46 + nameLen;
      const eEnd = e + extraLen;
      while (e + 4 <= eEnd) {
        const id = v.getUint16(e, true);
        const sz = v.getUint16(e + 2, true);
        if (id === 1) {
          let q = e + 4;
          if (usize === 4294967295) {
            usize = Number(v.getBigUint64(q, true));
            q += 8;
          }
          if (csize === 4294967295) {
            csize = Number(v.getBigUint64(q, true));
            q += 8;
          }
          if (local === 4294967295) {
            local = Number(v.getBigUint64(q, true));
            q += 8;
          }
        }
        e += 4 + sz;
      }
      const entry = { name, method, csize, usize, local: local + shift, flags, data: null };
      if (!name.endsWith("/")) {
        this.entries.set(name, entry);
        this.lower.set(name.toLowerCase(), entry);
      }
      p += 46 + nameLen + extraLen + commentLen;
    }
  }
  /** Rebuild the directory of a truncated archive by scanning local headers. */
  _recoverLocalHeaders() {
    const d = this.data;
    const v = this.view;
    const n = d.length;
    let p = 0;
    while (p + 30 <= n && v.getUint32(p, true) === 67324752) {
      const flags = v.getUint16(p + 6, true);
      const method = v.getUint16(p + 8, true);
      let csize = v.getUint32(p + 18, true);
      const usize = v.getUint32(p + 22, true);
      const nameLen = v.getUint16(p + 26, true);
      const extraLen = v.getUint16(p + 28, true);
      const start = p + 30 + nameLen + extraLen;
      if (start > n) break;
      const name = decodeName(d.subarray(p + 30, p + 30 + nameLen), (flags & 2048) !== 0);
      if (flags & 8 || csize === 0 || start + csize > n) {
        let q = start;
        while (q + 4 <= n && !(d[q] === 80 && d[q + 1] === 75 && d[q + 2] === 3 && d[q + 3] === 4)) q++;
        csize = Math.min(q, n) - start;
      }
      const entry = { name, method, csize, usize, local: p, flags, data: null };
      if (!name.endsWith("/")) {
        this.entries.set(name, entry);
        this.lower.set(name.toLowerCase(), entry);
      }
      p = start + csize;
      if (flags & 8) {
        if (p + 4 <= n && v.getUint32(p, true) === 134695760) p += 16;
        else if (p + 12 <= n && v.getUint32(p + 12, true) !== 67324752) p += 12;
      }
    }
  }
  _entry(name) {
    if (name.startsWith("/")) name = name.slice(1);
    return this.entries.get(name) || this.lower.get(name.toLowerCase()) || null;
  }
  has(name) {
    return this._entry(name) !== null;
  }
  names() {
    return [...this.entries.keys()];
  }
  /** @returns {Uint8Array|null} */
  read(name) {
    const e = this._entry(name);
    if (!e) return null;
    if (e.data) return e.data;
    const v = this.view;
    if (v.getUint32(e.local, true) !== 67324752) throw new Error("Corrupt ZIP local header for " + e.name);
    if (e.flags & 1) throw new Error("Encrypted ZIP entries are not supported: " + e.name);
    const nameLen = v.getUint16(e.local + 26, true);
    const extraLen = v.getUint16(e.local + 28, true);
    const start = e.local + 30 + nameLen + extraLen;
    const raw = this.data.subarray(start, start + e.csize);
    let out;
    if (e.method === 0) out = raw;
    else if (e.method === 8) {
      const left = 536870912 - (this.inflated || 0);
      const declared = e.flags & 8 ? 0 : Math.max(e.usize, 1);
      if (declared > left) throw new Error("ZIP: unpacked size is over the limit");
      out = inflateRaw(raw, declared, declared > 0 ? declared : left);
      this.inflated = (this.inflated || 0) + (declared || out.length);
    } else throw new Error("Unsupported ZIP compression method " + e.method + " for " + e.name);
    e.data = out;
    return out;
  }
  text(name) {
    const b = this.read(name);
    return b ? decodeText(b) : null;
  }
};

// src/util/xml.js
var NS = {
  "http://schemas.openxmlformats.org/presentationml/2006/main": "p",
  "http://purl.oclc.org/ooxml/presentationml/main": "p",
  "http://schemas.openxmlformats.org/drawingml/2006/main": "a",
  "http://purl.oclc.org/ooxml/drawingml/main": "a",
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships": "r",
  "http://purl.oclc.org/ooxml/officeDocument/relationships": "r",
  "http://schemas.openxmlformats.org/drawingml/2006/chart": "c",
  "http://purl.oclc.org/ooxml/drawingml/chart": "c",
  "http://schemas.openxmlformats.org/drawingml/2006/diagram": "dgm",
  "http://schemas.microsoft.com/office/drawing/2008/diagram": "dsp",
  "http://schemas.openxmlformats.org/drawingml/2006/picture": "pic",
  "http://schemas.openxmlformats.org/drawingml/2006/lockedCanvas": "lc",
  "http://schemas.openxmlformats.org/drawingml/2006/compatibility": "com",
  "http://schemas.openxmlformats.org/markup-compatibility/2006": "mc",
  "http://schemas.openxmlformats.org/package/2006/relationships": "rel",
  "http://schemas.openxmlformats.org/package/2006/content-types": "ct",
  "http://schemas.openxmlformats.org/officeDocument/2006/math": "m",
  "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing": "xdr",
  "http://schemas.openxmlformats.org/drawingml/2006/chartDrawing": "cdr",
  "http://schemas.openxmlformats.org/spreadsheetml/2006/main": "x",
  "http://schemas.microsoft.com/office/powerpoint/2010/main": "p14",
  "http://schemas.microsoft.com/office/powerpoint/2012/main": "p15",
  "http://schemas.microsoft.com/office/powerpoint/2015/09/main": "p159",
  "http://schemas.microsoft.com/office/powerpoint/2015/10/main": "p1510",
  "http://schemas.microsoft.com/office/powerpoint/2017/10/main": "p1710",
  "http://schemas.microsoft.com/office/powerpoint/2018/8/main": "p188",
  "http://schemas.microsoft.com/office/powerpoint/2019/12/main": "p1912",
  "http://schemas.microsoft.com/office/powerpoint/2013/main/command": "pc",
  "http://schemas.microsoft.com/office/powerpoint/2006/main": "p2006",
  "http://schemas.microsoft.com/office/drawing/2010/main": "a14",
  "http://schemas.microsoft.com/office/drawing/2012/main": "a15",
  "http://schemas.microsoft.com/office/drawing/2014/main": "a16",
  "http://schemas.microsoft.com/office/drawing/2016/11/main": "a1611",
  "http://schemas.microsoft.com/office/drawing/2017/decorative": "adec",
  "http://schemas.microsoft.com/office/drawing/2016/SVG/main": "asvg",
  "http://schemas.microsoft.com/office/drawing/2017/model3d": "am3d",
  "http://schemas.microsoft.com/office/drawing/2016/ink": "aink",
  "http://schemas.microsoft.com/office/drawing/2014/chartex": "cx",
  "http://schemas.microsoft.com/office/drawing/2015/9/8/chartex": "cx",
  "http://schemas.microsoft.com/office/drawing/2015/10/21/chartex": "cx",
  "http://schemas.microsoft.com/office/drawing/2016/5/9/chartex": "cx",
  "http://schemas.microsoft.com/office/drawing/2016/5/10/chartex": "cx",
  "http://schemas.microsoft.com/office/drawing/2016/5/11/chartex": "cx",
  "http://schemas.microsoft.com/office/drawing/2016/5/12/chartex": "cx",
  "http://schemas.microsoft.com/office/drawing/2016/5/13/chartex": "cx",
  "http://schemas.microsoft.com/office/drawing/2016/5/14/chartex": "cx",
  "http://schemas.microsoft.com/office/drawing/2007/8/2/chart": "c14",
  "http://schemas.microsoft.com/office/drawing/2012/chart": "c15",
  "http://schemas.microsoft.com/office/drawing/2014/chart": "c16",
  "http://schemas.microsoft.com/office/drawing/2017/03/chart": "c16r3",
  "http://schemas.microsoft.com/office/thememl/2012/main": "thm15",
  "http://schemas.microsoft.com/office/drawing/2013/main/command": "ac",
  "http://www.w3.org/XML/1998/namespace": "xml",
  "urn:schemas-microsoft-com:vml": "v",
  "urn:schemas-microsoft-com:office:office": "o",
  "http://schemas.openxmlformats.org/officeDocument/2006/extended-properties": "ep",
  "http://schemas.openxmlformats.org/package/2006/metadata/core-properties": "cp",
  "http://purl.org/dc/elements/1.1/": "dc",
  "http://purl.org/dc/terms/": "dcterms",
  "http://www.w3.org/2001/XMLSchema-instance": "xsi",
  "http://www.w3.org/2003/InkML": "inkml"
};
var IMPLICIT = { xml: "http://www.w3.org/XML/1998/namespace" };
var XNode = class {
  constructor(name, attrs, parent) {
    this.name = name;
    this.attrs = attrs;
    this.parent = parent;
    this.children = [];
    this.text = "";
  }
  get local() {
    const i = this.name.indexOf(":");
    return i < 0 ? this.name : this.name.slice(i + 1);
  }
  /** First direct child with the given name (or first child if no name). */
  child(name) {
    const ch = this.children;
    if (name === void 0) return ch[0] || null;
    for (let i = 0; i < ch.length; i++) if (ch[i].name === name) return ch[i];
    return null;
  }
  /** All direct children with the given name (or all children). */
  all(name) {
    if (name === void 0) return this.children;
    const out = [];
    const ch = this.children;
    for (let i = 0; i < ch.length; i++) if (ch[i].name === name) out.push(ch[i]);
    return out;
  }
  /** Walk a path of child names, returns null when any step is missing. */
  path(...names) {
    let n = this;
    for (const name of names) {
      n = n.child(name);
      if (!n) return null;
    }
    return n;
  }
  attr(name, def) {
    const v = this.attrs[name];
    return v === void 0 ? def : v;
  }
  int(name, def) {
    const v = this.attrs[name];
    if (v === void 0 || v === "") return def;
    const n = parseInt(v, 10);
    return Number.isNaN(n) ? def : n;
  }
  num(name, def) {
    const v = this.attrs[name];
    if (v === void 0 || v === "") return def;
    const n = parseFloat(v);
    return Number.isNaN(n) ? def : n;
  }
  bool(name, def) {
    const v = this.attrs[name];
    if (v === void 0) return def;
    return v === "1" || v === "true" || v === "on";
  }
  /** Depth-first search for descendants with the given name. */
  find(name, out = []) {
    for (const c of this.children) {
      if (c.name === name) out.push(c);
      c.find(name, out);
    }
    return out;
  }
  /** First descendant with the given name. */
  first(name) {
    for (const c of this.children) {
      if (c.name === name) return c;
      const r = c.first(name);
      if (r) return r;
    }
    return null;
  }
  /** Concatenated text of the node and all descendants. */
  textContent() {
    let s = this.text;
    for (const c of this.children) s += c.textContent();
    return s;
  }
};
var ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function decodeEntities(s) {
  if (s.indexOf("&") < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (m, e) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 1114111) return m;
      return String.fromCodePoint(code);
    }
    const v = ENTITIES[e];
    return v === void 0 ? m : v;
  });
}
function decodeOoxmlEscapes(s) {
  if (s.indexOf("_x") < 0) return s;
  return s.replace(/_x([0-9A-Fa-f]{4})_/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
}
var Scope = class {
  constructor(parent) {
    this.parent = parent;
    this.map = null;
  }
  lookup(prefix) {
    for (let s = this; s; s = s.parent) {
      if (s.map && prefix in s.map) return s.map[prefix];
    }
    return IMPLICIT[prefix];
  }
};
function canon(prefix, uri) {
  if (uri !== void 0) {
    const c = NS[uri];
    if (c !== void 0) return c;
  }
  return prefix;
}
function parseXml(src) {
  if (src.charCodeAt(0) === 65279) src = src.slice(1);
  const docNode = new XNode("#document", {}, null);
  let cur = docNode;
  let scope = new Scope(null);
  const len = src.length;
  let i = 0;
  while (i < len) {
    const lt = src.indexOf("<", i);
    if (lt < 0) {
      if (cur !== docNode) cur.text += decodeEntities(src.slice(i));
      break;
    }
    if (lt > i && cur !== docNode) cur.text += decodeEntities(src.slice(i, lt));
    const c1 = src.charCodeAt(lt + 1);
    if (c1 === 33) {
      if (src.startsWith("<!--", lt)) {
        const e = src.indexOf("-->", lt + 4);
        i = e < 0 ? len : e + 3;
      } else if (src.startsWith("<![CDATA[", lt)) {
        const e = src.indexOf("]]>", lt + 9);
        const end = e < 0 ? len : e;
        if (cur !== docNode) cur.text += src.slice(lt + 9, end);
        i = e < 0 ? len : e + 3;
      } else {
        let depth = 0;
        let j2 = lt + 2;
        for (; j2 < len; j2++) {
          const ch = src.charCodeAt(j2);
          if (ch === 91) depth++;
          else if (ch === 93) depth--;
          else if (ch === 62 && depth <= 0) break;
        }
        i = j2 + 1;
      }
      continue;
    }
    if (c1 === 63) {
      const e = src.indexOf("?>", lt + 2);
      i = e < 0 ? len : e + 2;
      continue;
    }
    if (c1 === 47) {
      const e = src.indexOf(">", lt + 2);
      i = e < 0 ? len : e + 1;
      if (cur.parent) {
        cur = cur.parent;
        scope = scope.parent || scope;
      }
      continue;
    }
    let j = lt + 1;
    while (j < len) {
      const ch = src.charCodeAt(j);
      if (ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 47 || ch === 62) break;
      j++;
    }
    const rawName = src.slice(lt + 1, j);
    const rawAttrs = [];
    let selfClose = false;
    while (j < len) {
      let ch = src.charCodeAt(j);
      while (ch === 32 || ch === 9 || ch === 10 || ch === 13) ch = src.charCodeAt(++j);
      if (ch === 62) {
        j++;
        break;
      }
      if (ch === 47) {
        selfClose = true;
        const e = src.indexOf(">", j);
        j = e < 0 ? len : e + 1;
        break;
      }
      const nameStart = j;
      while (j < len) {
        ch = src.charCodeAt(j);
        if (ch === 61 || ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 62 || ch === 47) break;
        j++;
      }
      const aname = src.slice(nameStart, j);
      while (ch === 32 || ch === 9 || ch === 10 || ch === 13) ch = src.charCodeAt(++j);
      if (ch !== 61) {
        if (aname) rawAttrs.push(aname, "");
        if (j === nameStart) j++;
        continue;
      }
      ch = src.charCodeAt(++j);
      while (ch === 32 || ch === 9 || ch === 10 || ch === 13) ch = src.charCodeAt(++j);
      let value;
      if (ch === 34 || ch === 39) {
        const q = ch === 34 ? '"' : "'";
        const e = src.indexOf(q, j + 1);
        const end = e < 0 ? len : e;
        value = src.slice(j + 1, end);
        j = end + 1;
      } else {
        const vs = j;
        while (j < len) {
          ch = src.charCodeAt(j);
          if (ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 62) break;
          j++;
        }
        value = src.slice(vs, j);
      }
      rawAttrs.push(aname, value);
    }
    i = j;
    const sc = new Scope(scope);
    for (let k = 0; k < rawAttrs.length; k += 2) {
      const an = rawAttrs[k];
      if (an === "xmlns") {
        (sc.map || (sc.map = {}))[""] = decodeEntities(rawAttrs[k + 1]);
      } else if (an.startsWith("xmlns:")) {
        (sc.map || (sc.map = {}))[an.slice(6)] = decodeEntities(rawAttrs[k + 1]);
      }
    }
    const nsScope = sc.map ? sc : scope;
    const colon = rawName.indexOf(":");
    let name;
    if (colon < 0) {
      const uri = nsScope.lookup("");
      const p = uri !== void 0 ? NS[uri] : void 0;
      name = p ? p + ":" + rawName : rawName;
    } else {
      const prefix = rawName.slice(0, colon);
      name = canon(prefix, nsScope.lookup(prefix)) + rawName.slice(colon);
    }
    const attrs = {};
    for (let k = 0; k < rawAttrs.length; k += 2) {
      const an = rawAttrs[k];
      if (an === "xmlns" || an.startsWith("xmlns:")) continue;
      const ac = an.indexOf(":");
      let key = an;
      if (ac > 0) {
        const prefix = an.slice(0, ac);
        key = canon(prefix, nsScope.lookup(prefix)) + an.slice(ac);
      }
      attrs[key] = decodeEntities(rawAttrs[k + 1]);
    }
    if (name === "mc:Choice" && attrs.Requires) {
      attrs.Requires = attrs.Requires.split(/\s+/).filter(Boolean).map((p) => canon(p, nsScope.lookup(p))).join(" ");
    }
    const node2 = new XNode(name, attrs, cur);
    cur.children.push(node2);
    if (!selfClose) {
      cur = node2;
      scope = nsScope === scope ? new Scope(scope) : nsScope;
    }
  }
  return docNode.children.find((n) => n.name) || docNode;
}
function escapeXml(s) {
  return String(s).replace(/[&<>"']/g, (c) => c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : "&#39;");
}

// src/opc/package.js
var REL = {
  officeDocument: "officeDocument",
  slide: "slide",
  slideLayout: "slideLayout",
  slideMaster: "slideMaster",
  notesSlide: "notesSlide",
  notesMaster: "notesMaster",
  handoutMaster: "handoutMaster",
  theme: "theme",
  themeOverride: "themeOverride",
  image: "image",
  chart: "chart",
  chartEx: "chartEx",
  hyperlink: "hyperlink",
  media: "media",
  video: "video",
  audio: "audio",
  oleObject: "oleObject",
  package: "package",
  diagramData: "diagramData",
  diagramLayout: "diagramLayout",
  diagramQuickStyle: "diagramQuickStyle",
  diagramColors: "diagramColors",
  diagramDrawing: "diagramDrawing",
  tableStyles: "tableStyles",
  presProps: "presProps",
  viewProps: "viewProps",
  font: "font",
  comments: "comments",
  commentAuthors: "commentAuthors",
  tags: "tags",
  vmlDrawing: "vmlDrawing",
  customXml: "customXml",
  chartStyle: "chartStyle",
  chartColorStyle: "chartColorStyle",
  chartUserShapes: "chartUserShapes",
  coreProperties: "core-properties",
  extendedProperties: "extended-properties",
  thumbnail: "thumbnail"
};
function relTypeName(type) {
  if (!type) return "";
  const i = type.lastIndexOf("/");
  return i < 0 ? type : type.slice(i + 1);
}
function partDir(partName) {
  const i = partName.lastIndexOf("/");
  return i < 0 ? "/" : partName.slice(0, i + 1);
}
function resolvePartName(base, target) {
  if (!target) return "";
  let t = target;
  try {
    t = decodeURIComponent(t);
  } catch (e) {
  }
  t = t.replace(/\\/g, "/");
  const hash = t.indexOf("#");
  if (hash >= 0) t = t.slice(0, hash);
  let parts;
  if (t.startsWith("/")) parts = t.split("/");
  else parts = (partDir(base) + t).split("/");
  const out = [];
  for (const p of parts) {
    if (p === "" || p === ".") continue;
    if (p === "..") out.pop();
    else out.push(p);
  }
  return "/" + out.join("/");
}
var MIME_BY_EXT = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  jpe: "image/jpeg",
  gif: "image/gif",
  bmp: "image/bmp",
  dib: "image/bmp",
  tif: "image/tiff",
  tiff: "image/tiff",
  svg: "image/svg+xml",
  webp: "image/webp",
  ico: "image/x-icon",
  emf: "image/x-emf",
  wmf: "image/x-wmf",
  wdp: "image/vnd.ms-photo",
  jxr: "image/vnd.ms-photo",
  heic: "image/heic",
  avif: "image/avif",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  ogv: "video/ogg",
  avi: "video/x-msvideo",
  wmv: "video/x-ms-wmv",
  mpg: "video/mpeg",
  mpeg: "video/mpeg",
  mkv: "video/x-matroska",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  wma: "audio/x-ms-wma",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  aac: "audio/aac",
  mid: "audio/midi",
  midi: "audio/midi",
  aiff: "audio/aiff",
  aif: "audio/aiff",
  flac: "audio/flac",
  xml: "application/xml",
  rels: "application/vnd.openxmlformats-package.relationships+xml",
  ttf: "font/ttf",
  otf: "font/otf",
  woff: "font/woff",
  woff2: "font/woff2",
  fntdata: "application/x-fontdata",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  bin: "application/octet-stream"
};
function extOf(name) {
  const i = name.lastIndexOf(".");
  return i < 0 ? "" : name.slice(i + 1).toLowerCase();
}
function sniffMime(bytes) {
  if (!bytes || bytes.length < 4) return null;
  const b = bytes;
  if (b[0] === 137 && b[1] === 80 && b[2] === 78 && b[3] === 71) return "image/png";
  if (b[0] === 255 && b[1] === 216) return "image/jpeg";
  if (b[0] === 71 && b[1] === 73 && b[2] === 70) return "image/gif";
  if (b[0] === 66 && b[1] === 77) return "image/bmp";
  if (b[0] === 73 && b[1] === 73 && b[2] === 42 || b[0] === 77 && b[1] === 77 && b[3] === 42) return "image/tiff";
  if (b[0] === 1 && b[1] === 0 && b[2] === 0 && b[3] === 0 && b.length > 44 && b[40] === 32 && b[41] === 69 && b[42] === 77 && b[43] === 70) return "image/x-emf";
  if (b[0] === 215 && b[1] === 205 && b[2] === 198 && b[3] === 154 || b[0] === 1 && b[1] === 0 && b[2] === 9 && b[3] === 0 || b[0] === 2 && b[1] === 0 && b[2] === 9 && b[3] === 0) return "image/x-wmf";
  if (b[0] === 82 && b[1] === 73 && b[2] === 70 && b[3] === 70 && b.length > 12) {
    const t = String.fromCharCode(b[8], b[9], b[10], b[11]);
    if (t === "WEBP") return "image/webp";
    if (t === "WAVE") return "audio/wav";
    if (t === "AVI ") return "video/x-msvideo";
  }
  if (b.length > 12 && b[4] === 102 && b[5] === 116 && b[6] === 121 && b[7] === 112) {
    const brand = String.fromCharCode(b[8], b[9], b[10], b[11]);
    if (brand === "qt  ") return "video/quicktime";
    if (brand.startsWith("M4A")) return "audio/mp4";
    if (brand === "avif") return "image/avif";
    if (brand === "heic" || brand === "mif1") return "image/heic";
    return "video/mp4";
  }
  if (b[0] === 26 && b[1] === 69 && b[2] === 223 && b[3] === 163) return "video/webm";
  if (b[0] === 73 && b[1] === 68 && b[2] === 51) return "audio/mpeg";
  if (b[0] === 255 && (b[1] & 224) === 224) return "audio/mpeg";
  if (b[0] === 79 && b[1] === 103 && b[2] === 103 && b[3] === 83) return "audio/ogg";
  if (b[0] === 48 && b[1] === 38 && b[2] === 178 && b[3] === 117) return "video/x-ms-wmv";
  if (b[0] === 73 && b[1] === 73 && b[2] === 188) return "image/vnd.ms-photo";
  let s = "";
  for (let i = 0; i < Math.min(b.length, 256); i++) s += String.fromCharCode(b[i]);
  if (/<svg[\s>]/i.test(s) || /^\s*<\?xml/.test(s) && /<svg/i.test(s)) return "image/svg+xml";
  return null;
}
var OpcPackage = class {
  /** @param {Uint8Array|ArrayBuffer} data */
  constructor(data) {
    this.zip = new ZipArchive(data);
    this._xml = /* @__PURE__ */ new Map();
    this._rels = /* @__PURE__ */ new Map();
    this.overrides = /* @__PURE__ */ new Map();
    this.defaults = /* @__PURE__ */ new Map();
    const ct = this.xml("/[Content_Types].xml");
    if (ct) {
      for (const n of ct.children) {
        if (n.local === "Override") this.overrides.set((n.attrs.PartName || "").toLowerCase(), n.attrs.ContentType);
        else if (n.local === "Default") this.defaults.set((n.attrs.Extension || "").toLowerCase(), n.attrs.ContentType);
      }
    }
  }
  has(partName) {
    return this.zip.has(partName);
  }
  bytes(partName) {
    return this.zip.read(partName);
  }
  text(partName) {
    return this.zip.text(partName);
  }
  /** Parsed XML of a part (cached), or null. */
  xml(partName) {
    if (this._xml.has(partName)) return this._xml.get(partName);
    const t = this.zip.text(partName);
    const doc = t === null ? null : parseXml(t);
    this._xml.set(partName, doc);
    return doc;
  }
  contentType(partName) {
    const o = this.overrides.get(partName.toLowerCase());
    if (o) return o;
    return this.defaults.get(extOf(partName)) || null;
  }
  /** Media type of a binary part, using content types, extension and magic. */
  mimeOf(partName) {
    const bytes = this.bytes(partName);
    const sniffed = sniffMime(bytes);
    if (sniffed) return sniffed;
    const ct = this.contentType(partName);
    if (ct && !/octet-stream/.test(ct)) return ct === "image/jpg" ? "image/jpeg" : ct;
    return MIME_BY_EXT[extOf(partName)] || "application/octet-stream";
  }
  /** Relationship map for a part: id -> {id, type, target, external, partName}. */
  rels(partName) {
    if (this._rels.has(partName)) return this._rels.get(partName);
    const dir = partDir(partName);
    const file = partName.slice(dir.length);
    const relsName = dir + "_rels/" + file + ".rels";
    const doc = this.xml(relsName);
    const map = /* @__PURE__ */ new Map();
    if (doc) {
      for (const n of doc.children) {
        if (n.local !== "Relationship") continue;
        const external = n.attrs.TargetMode === "External";
        const target = n.attrs.Target || "";
        map.set(n.attrs.Id, {
          id: n.attrs.Id,
          type: relTypeName(n.attrs.Type),
          typeUri: n.attrs.Type,
          target,
          external,
          partName: external ? null : resolvePartName(partName, target)
        });
      }
    }
    this._rels.set(partName, map);
    return map;
  }
  rel(partName, id) {
    return this.rels(partName).get(id) || null;
  }
  /** First relationship of a given short type. */
  relByType(partName, type) {
    for (const r of this.rels(partName).values()) if (r.type === type) return r;
    return null;
  }
  relsByType(partName, type) {
    const out = [];
    for (const r of this.rels(partName).values()) if (r.type === type) out.push(r);
    return out;
  }
  /** Main document part ("/ppt/presentation.xml"). */
  mainPart() {
    const r = this.relByType("/", REL.officeDocument);
    if (r && this.has(r.partName)) return r.partName;
    for (const [name, ct] of this.overrides) {
      if (/presentationml\.(presentation|slideshow|template)\.main\+xml|presentationml\.presentation\.macroEnabled\.main/.test(ct)) {
        return this.zip._entry(name) ? "/" + this.zip._entry(name).name : name;
      }
    }
    if (this.has("/ppt/presentation.xml")) return "/ppt/presentation.xml";
    return null;
  }
};

// src/util/units.js
var EMU_PER_PX = 9525;
var PX_PER_PT = 96 / 72;
var emu2px = (v) => (Number(v) || 0) / EMU_PER_PX;
var pct = (v, def = 0) => {
  if (v === void 0 || v === null || v === "") return def;
  if (typeof v === "string" && v.endsWith("%")) return parseFloat(v) / 100;
  const n = Number(v);
  return Number.isNaN(n) ? def : n / 1e5;
};
function r2(n) {
  if (!Number.isFinite(n)) return 0;
  const v = Math.round(n * 100) / 100;
  return Object.is(v, -0) ? 0 : v;
}
function r4(n) {
  if (!Number.isFinite(n)) return 0;
  const v = Math.round(n * 1e4) / 1e4;
  return Object.is(v, -0) ? 0 : v;
}
var clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;

// src/pptx/color.js
var PRESET_COLORS = {
  aliceBlue: "F0F8FF",
  antiqueWhite: "FAEBD7",
  aqua: "00FFFF",
  aquamarine: "7FFFD4",
  azure: "F0FFFF",
  beige: "F5F5DC",
  bisque: "FFE4C4",
  black: "000000",
  blanchedAlmond: "FFEBCD",
  blue: "0000FF",
  blueViolet: "8A2BE2",
  brown: "A52A2A",
  burlyWood: "DEB887",
  cadetBlue: "5F9EA0",
  chartreuse: "7FFF00",
  chocolate: "D2691E",
  coral: "FF7F50",
  cornflowerBlue: "6495ED",
  cornsilk: "FFF8DC",
  crimson: "DC143C",
  cyan: "00FFFF",
  darkBlue: "00008B",
  darkCyan: "008B8B",
  darkGoldenrod: "B8860B",
  darkGray: "A9A9A9",
  darkGrey: "A9A9A9",
  darkGreen: "006400",
  darkKhaki: "BDB76B",
  darkMagenta: "8B008B",
  darkOliveGreen: "556B2F",
  darkOrange: "FF8C00",
  darkOrchid: "9932CC",
  darkRed: "8B0000",
  darkSalmon: "E9967A",
  darkSeaGreen: "8FBC8F",
  darkSlateBlue: "483D8B",
  darkSlateGray: "2F4F4F",
  darkSlateGrey: "2F4F4F",
  darkTurquoise: "00CED1",
  darkViolet: "9400D3",
  deepPink: "FF1493",
  deepSkyBlue: "00BFFF",
  dimGray: "696969",
  dimGrey: "696969",
  dodgerBlue: "1E90FF",
  firebrick: "B22222",
  floralWhite: "FFFAF0",
  forestGreen: "228B22",
  fuchsia: "FF00FF",
  gainsboro: "DCDCDC",
  ghostWhite: "F8F8FF",
  gold: "FFD700",
  goldenrod: "DAA520",
  gray: "808080",
  grey: "808080",
  green: "008000",
  greenYellow: "ADFF2F",
  honeydew: "F0FFF0",
  hotPink: "FF69B4",
  indianRed: "CD5C5C",
  indigo: "4B0082",
  ivory: "FFFFF0",
  khaki: "F0E68C",
  lavender: "E6E6FA",
  lavenderBlush: "FFF0F5",
  lawnGreen: "7CFC00",
  lemonChiffon: "FFFACD",
  lightBlue: "ADD8E6",
  lightCoral: "F08080",
  lightCyan: "E0FFFF",
  lightGoldenrodYellow: "FAFAD2",
  lightGray: "D3D3D3",
  lightGrey: "D3D3D3",
  lightGreen: "90EE90",
  lightPink: "FFB6C1",
  lightSalmon: "FFA07A",
  lightSeaGreen: "20B2AA",
  lightSkyBlue: "87CEFA",
  lightSlateGray: "778899",
  lightSlateGrey: "778899",
  lightSteelBlue: "B0C4DE",
  lightYellow: "FFFFE0",
  lime: "00FF00",
  limeGreen: "32CD32",
  linen: "FAF0E6",
  magenta: "FF00FF",
  maroon: "800000",
  medAquamarine: "66CDAA",
  medBlue: "0000CD",
  medOrchid: "BA55D3",
  medPurple: "9370DB",
  medSeaGreen: "3CB371",
  medSlateBlue: "7B68EE",
  medSpringGreen: "00FA9A",
  medTurquoise: "48D1CC",
  medVioletRed: "C71585",
  mediumAquamarine: "66CDAA",
  mediumBlue: "0000CD",
  mediumOrchid: "BA55D3",
  mediumPurple: "9370DB",
  mediumSeaGreen: "3CB371",
  mediumSlateBlue: "7B68EE",
  mediumSpringGreen: "00FA9A",
  mediumTurquoise: "48D1CC",
  mediumVioletRed: "C71585",
  midnightBlue: "191970",
  mintCream: "F5FFFA",
  mistyRose: "FFE4E1",
  moccasin: "FFE4B5",
  navajoWhite: "FFDEAD",
  navy: "000080",
  oldLace: "FDF5E6",
  olive: "808000",
  oliveDrab: "6B8E23",
  orange: "FFA500",
  orangeRed: "FF4500",
  orchid: "DA70D6",
  paleGoldenrod: "EEE8AA",
  paleGreen: "98FB98",
  paleTurquoise: "AFEEEE",
  paleVioletRed: "DB7093",
  papayaWhip: "FFEFD5",
  peachPuff: "FFDAB9",
  peru: "CD853F",
  pink: "FFC0CB",
  plum: "DDA0DD",
  powderBlue: "B0E0E6",
  purple: "800080",
  red: "FF0000",
  rosyBrown: "BC8F8F",
  royalBlue: "4169E1",
  saddleBrown: "8B4513",
  salmon: "FA8072",
  sandyBrown: "F4A460",
  seaGreen: "2E8B57",
  seaShell: "FFF5EE",
  sienna: "A0522D",
  silver: "C0C0C0",
  skyBlue: "87CEEB",
  slateBlue: "6A5ACD",
  slateGray: "708090",
  slateGrey: "708090",
  snow: "FFFAFA",
  springGreen: "00FF7F",
  steelBlue: "4682B4",
  tan: "D2B48C",
  teal: "008080",
  thistle: "D8BFD8",
  tomato: "FF6347",
  turquoise: "40E0D0",
  violet: "EE82EE",
  wheat: "F5DEB3",
  white: "FFFFFF",
  whiteSmoke: "F5F5F5",
  yellow: "FFFF00",
  yellowGreen: "9ACD32",
  dkBlue: "00008B",
  dkCyan: "008B8B",
  dkGoldenrod: "B8860B",
  dkGray: "A9A9A9",
  dkGrey: "A9A9A9",
  dkGreen: "006400",
  dkKhaki: "BDB76B",
  dkMagenta: "8B008B",
  dkOliveGreen: "556B2F",
  dkOrange: "FF8C00",
  dkOrchid: "9932CC",
  dkRed: "8B0000",
  dkSalmon: "E9967A",
  dkSeaGreen: "8FBC8B",
  dkSlateBlue: "483D8B",
  dkSlateGray: "2F4F4F",
  dkSlateGrey: "2F4F4F",
  dkTurquoise: "00CED1",
  dkViolet: "9400D3",
  ltBlue: "ADD8E6",
  ltCoral: "F08080",
  ltCyan: "E0FFFF",
  ltGoldenrodYellow: "FAFAD2",
  ltGray: "D3D3D3",
  ltGrey: "D3D3D3",
  ltGreen: "90EE90",
  ltPink: "FFB6C1",
  ltSalmon: "FFA07A",
  ltSeaGreen: "20B2AA",
  ltSkyBlue: "87CEFA",
  ltSlateGray: "778899",
  ltSlateGrey: "778899",
  ltSteelBlue: "B0C4DE",
  ltYellow: "FFFFE0"
};
var SYSTEM_COLORS = {
  scrollBar: "C8C8C8",
  background: "000000",
  activeCaption: "99B4D1",
  inactiveCaption: "BFCDDB",
  menu: "F0F0F0",
  window: "FFFFFF",
  windowFrame: "646464",
  menuText: "000000",
  windowText: "000000",
  captionText: "000000",
  activeBorder: "B4B4B4",
  inactiveBorder: "F4F7FC",
  appWorkspace: "ABABAB",
  highlight: "3399FF",
  highlightText: "FFFFFF",
  btnFace: "F0F0F0",
  btnShadow: "A0A0A0",
  grayText: "6D6D6D",
  btnText: "000000",
  inactiveCaptionText: "434E54",
  btnHighlight: "FFFFFF",
  "3dDkShadow": "696969",
  "3dLight": "E3E3E3",
  infoText: "000000",
  infoBk: "FFFFE1",
  hotLight: "0066CC",
  gradientActiveCaption: "B9D1EA",
  gradientInactiveCaption: "D7E4F2",
  menuHighlight: "3399FF",
  menuBar: "F0F0F0"
};
var COLOR_NODES = /* @__PURE__ */ new Set(["a:srgbClr", "a:schemeClr", "a:sysClr", "a:prstClr", "a:hslClr", "a:scrgbClr"]);
function hexToRgb(hex) {
  let h = String(hex || "").replace("#", "").trim();
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  const n = parseInt(h.slice(0, 6), 16);
  if (Number.isNaN(n)) return { r: 0, g: 0, b: 0, a: 1 };
  return { r: n >> 16 & 255, g: n >> 8 & 255, b: n & 255, a: 1 };
}
var toLin = (c) => {
  c /= 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};
var fromLin = (c) => {
  c = clamp(c, 0, 1);
  return 255 * (c <= 31308e-7 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
};
function rgbToHsl(r, g, b) {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return { h, s, l };
}
function hslToRgb(h, s, l) {
  h = (h % 360 + 360) % 360;
  s = clamp(s, 0, 1);
  l = clamp(l, 0, 1);
  if (s === 0) {
    const v = l * 255;
    return { r: v, g: v, b: v };
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hk = h / 360;
  const f = (t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return { r: f(hk + 1 / 3) * 255, g: f(hk) * 255, b: f(hk - 1 / 3) * 255 };
}
function applyTransforms(c, mods) {
  let { r, g, b, a } = c;
  for (const m of mods) {
    const v = m.num("val", 0) / 1e5;
    switch (m.local) {
      case "alpha":
        a = clamp(v, 0, 1);
        break;
      case "alphaOff":
        a = clamp(a + v, 0, 1);
        break;
      case "alphaMod":
        a = clamp(a * v, 0, 1);
        break;
      case "tint": {
        const f = (x) => fromLin(toLin(x) * v + (1 - v));
        r = f(r);
        g = f(g);
        b = f(b);
        break;
      }
      case "shade": {
        const f = (x) => fromLin(toLin(x) * v);
        r = f(r);
        g = f(g);
        b = f(b);
        break;
      }
      case "comp": {
        const hsl = rgbToHsl(r, g, b);
        ({ r, g, b } = hslToRgb(hsl.h + 180, hsl.s, hsl.l));
        break;
      }
      case "inv":
        r = 255 - r;
        g = 255 - g;
        b = 255 - b;
        break;
      case "gray": {
        const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        r = g = b = y;
        break;
      }
      case "gamma":
        r = fromLin(r / 255);
        g = fromLin(g / 255);
        b = fromLin(b / 255);
        break;
      case "invGamma":
        r = toLin(r) * 255;
        g = toLin(g) * 255;
        b = toLin(b) * 255;
        break;
      case "hue":
      case "hueOff":
      case "hueMod":
      case "sat":
      case "satOff":
      case "satMod":
      case "lum":
      case "lumOff":
      case "lumMod": {
        const hsl = rgbToHsl(r, g, b);
        const deg = m.num("val", 0) / 6e4;
        switch (m.local) {
          case "hue":
            hsl.h = deg;
            break;
          case "hueOff":
            hsl.h += deg;
            break;
          case "hueMod":
            hsl.h *= v;
            break;
          case "sat":
            hsl.s = v;
            break;
          case "satOff":
            hsl.s += v;
            break;
          case "satMod":
            hsl.s *= v;
            break;
          case "lum":
            hsl.l = v;
            break;
          case "lumOff":
            hsl.l += v;
            break;
          case "lumMod":
            hsl.l *= v;
            break;
          default:
            break;
        }
        ({ r, g, b } = hslToRgb(hsl.h, clamp(hsl.s, 0, 1), clamp(hsl.l, 0, 1)));
        break;
      }
      case "red":
        r = fromLin(v);
        break;
      case "redOff":
        r = fromLin(toLin(r) + v);
        break;
      case "redMod":
        r = fromLin(toLin(r) * v);
        break;
      case "green":
        g = fromLin(v);
        break;
      case "greenOff":
        g = fromLin(toLin(g) + v);
        break;
      case "greenMod":
        g = fromLin(toLin(g) * v);
        break;
      case "blue":
        b = fromLin(v);
        break;
      case "blueOff":
        b = fromLin(toLin(b) + v);
        break;
      case "blueMod":
        b = fromLin(toLin(b) * v);
        break;
      default:
        break;
    }
  }
  return { r: clamp(r, 0, 255), g: clamp(g, 0, 255), b: clamp(b, 0, 255), a };
}
var DEFAULT_CLR_MAP = {
  bg1: "lt1",
  tx1: "dk1",
  bg2: "lt2",
  tx2: "dk2",
  accent1: "accent1",
  accent2: "accent2",
  accent3: "accent3",
  accent4: "accent4",
  accent5: "accent5",
  accent6: "accent6",
  hlink: "hlink",
  folHlink: "folHlink"
};
function resolveColorNode(node2, env) {
  if (!node2) return null;
  let base;
  switch (node2.name) {
    case "a:srgbClr":
      base = hexToRgb(node2.attrs.val);
      break;
    case "a:sysClr":
      base = hexToRgb(node2.attrs.lastClr || SYSTEM_COLORS[node2.attrs.val] || "000000");
      break;
    case "a:prstClr":
      base = hexToRgb(PRESET_COLORS[node2.attrs.val] || "000000");
      break;
    case "a:hslClr": {
      const rgb2 = hslToRgb(node2.num("hue", 0) / 6e4, node2.num("sat", 0) / 1e5, node2.num("lum", 0) / 1e5);
      base = { ...rgb2, a: 1 };
      break;
    }
    case "a:scrgbClr":
      base = { r: fromLin(node2.num("r", 0) / 1e5), g: fromLin(node2.num("g", 0) / 1e5), b: fromLin(node2.num("b", 0) / 1e5), a: 1 };
      break;
    case "a:schemeClr": {
      base = resolveScheme(node2.attrs.val, env);
      if (!base) base = { r: 0, g: 0, b: 0, a: 1 };
      break;
    }
    default:
      return null;
  }
  if (node2.children.length) return applyTransforms(base, node2.children);
  return { r: base.r, g: base.g, b: base.b, a: base.a === void 0 ? 1 : base.a };
}
function resolveScheme(name, env) {
  if (name === "phClr") {
    if (env.phClr) return env.phClr;
    name = "tx1";
  }
  const map = env.clrMap || DEFAULT_CLR_MAP;
  const slot = map[name] || name;
  const scheme = env.scheme || {};
  const c = scheme[slot] || scheme[name];
  return c ? { ...c } : null;
}
function colorFrom(container, env) {
  if (!container) return null;
  for (const c of container.children) {
    if (COLOR_NODES.has(c.name)) return resolveColorNode(c, env);
  }
  return null;
}
function colorChild(container) {
  if (!container) return null;
  for (const c of container.children) if (COLOR_NODES.has(c.name)) return c;
  return null;
}
var hex2 = (v) => Math.round(v).toString(16).padStart(2, "0");
function css(c, alphaMul = 1) {
  if (!c) return "transparent";
  const a = (c.a === void 0 ? 1 : c.a) * alphaMul;
  if (a >= 0.999) return "#" + hex2(c.r) + hex2(c.g) + hex2(c.b);
  return `rgba(${Math.round(c.r)},${Math.round(c.g)},${Math.round(c.b)},${Math.round(a * 1e3) / 1e3})`;
}

// src/util/image.js
function u16be(b, i) {
  return b[i] << 8 | b[i + 1];
}
function u32be(b, i) {
  return (b[i] << 24 >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
}
function u16le(b, i) {
  return b[i] | b[i + 1] << 8;
}
function i32le(b, i) {
  return b[i] | b[i + 1] << 8 | b[i + 2] << 16 | b[i + 3] << 24;
}
function png(b) {
  if (b.length < 24) return null;
  const out = { width: u32be(b, 16), height: u32be(b, 20) };
  let p = 8;
  while (p + 12 <= b.length) {
    const len = u32be(b, p);
    const type = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
    if (type === "pHYs" && len >= 9) {
      const px = u32be(b, p + 8);
      const py = u32be(b, p + 12);
      if (b[p + 16] === 1 && px > 0 && py > 0) {
        out.dpiX = px * 0.0254;
        out.dpiY = py * 0.0254;
      }
      break;
    }
    if (type === "IDAT" || type === "IEND") break;
    p += 12 + len;
  }
  return out;
}
function jpeg(b) {
  let p = 2;
  let dpiX = 0, dpiY = 0;
  while (p + 9 < b.length) {
    if (b[p] !== 255) {
      p++;
      continue;
    }
    const m = b[p + 1];
    if (m === 216 || m === 1 || m >= 208 && m <= 215) {
      p += 2;
      continue;
    }
    const len = u16be(b, p + 2);
    if (m === 224 && b[p + 4] === 74 && b[p + 5] === 70 && b[p + 6] === 73 && b[p + 7] === 70) {
      const unit = b[p + 11];
      const dx = u16be(b, p + 12);
      const dy = u16be(b, p + 14);
      if (unit === 1) {
        dpiX = dx;
        dpiY = dy;
      } else if (unit === 2) {
        dpiX = dx * 2.54;
        dpiY = dy * 2.54;
      }
    }
    if (m >= 192 && m <= 207 && m !== 196 && m !== 200 && m !== 204) {
      return { height: u16be(b, p + 5), width: u16be(b, p + 7), dpiX: dpiX || void 0, dpiY: dpiY || void 0 };
    }
    p += 2 + len;
  }
  return null;
}
function gif(b) {
  return b.length >= 10 ? { width: u16le(b, 6), height: u16le(b, 8) } : null;
}
function bmp(b) {
  if (b.length < 26) return null;
  const hs = i32le(b, 14);
  if (hs === 12) return { width: u16le(b, 18), height: u16le(b, 20) };
  const out = { width: Math.abs(i32le(b, 18)), height: Math.abs(i32le(b, 22)) };
  if (hs >= 40 && b.length >= 46) {
    const ppmX = i32le(b, 38), ppmY = i32le(b, 42);
    if (ppmX > 0 && ppmY > 0) {
      out.dpiX = ppmX * 0.0254;
      out.dpiY = ppmY * 0.0254;
    }
  }
  return out;
}
function webp(b) {
  if (b.length < 30) return null;
  const fmt2 = String.fromCharCode(b[12], b[13], b[14], b[15]);
  if (fmt2 === "VP8 ") return { width: u16le(b, 26) & 16383, height: u16le(b, 28) & 16383 };
  if (fmt2 === "VP8L") {
    const bits = b[21] | b[22] << 8 | b[23] << 16 | b[24] << 24;
    return { width: (bits & 16383) + 1, height: (bits >> 14 & 16383) + 1 };
  }
  if (fmt2 === "VP8X") {
    return { width: 1 + (b[24] | b[25] << 8 | b[26] << 16), height: 1 + (b[27] | b[28] << 8 | b[29] << 16) };
  }
  return null;
}
function emf(b) {
  if (b.length < 88) return null;
  const l = i32le(b, 24), t = i32le(b, 28), r = i32le(b, 32), bt = i32le(b, 36);
  const w = (r - l) / 100 / 25.4 * 96;
  const h = (bt - t) / 100 / 25.4 * 96;
  if (w > 0 && h > 0) return { width: Math.round(w), height: Math.round(h) };
  const bl = i32le(b, 8), bt2 = i32le(b, 12), br = i32le(b, 16), bb = i32le(b, 20);
  return { width: br - bl, height: bb - bt2 };
}
function wmf(b) {
  if (b.length >= 22 && b[0] === 215 && b[1] === 205) {
    const l = (b[6] | b[7] << 8) << 16 >> 16;
    const t = (b[8] | b[9] << 8) << 16 >> 16;
    const r = (b[10] | b[11] << 8) << 16 >> 16;
    const bt = (b[12] | b[13] << 8) << 16 >> 16;
    const inch = u16le(b, 14) || 1440;
    return { width: Math.round((r - l) / inch * 96), height: Math.round((bt - t) / inch * 96) };
  }
  return null;
}
function svg(b) {
  let s = "";
  const n = Math.min(b.length, 4096);
  for (let i = 0; i < n; i++) s += String.fromCharCode(b[i]);
  const m = /<svg[^>]*>/i.exec(s);
  if (!m) return null;
  const tag = m[0];
  const num2 = (name) => {
    const r = new RegExp("\\s" + name + `\\s*=\\s*["']\\s*([0-9.]+)\\s*(px|pt|in|cm|mm)?`, "i").exec(tag);
    if (!r) return 0;
    const v = parseFloat(r[1]);
    const u = (r[2] || "px").toLowerCase();
    return u === "pt" ? v * 96 / 72 : u === "in" ? v * 96 : u === "cm" ? v * 96 / 2.54 : u === "mm" ? v * 96 / 25.4 : v;
  };
  let w = num2("width"), h = num2("height");
  if (!w || !h) {
    const vb = /viewBox\s*=\s*["']\s*([-0-9.]+)[\s,]+([-0-9.]+)[\s,]+([0-9.]+)[\s,]+([0-9.]+)/i.exec(tag);
    if (vb) {
      w = w || parseFloat(vb[3]);
      h = h || parseFloat(vb[4]);
    }
  }
  return w && h ? { width: w, height: h } : null;
}
function tiff(b) {
  const le = b[0] === 73;
  const r16 = (i) => le ? b[i] | b[i + 1] << 8 : b[i] << 8 | b[i + 1];
  const r32 = (i) => le ? (b[i] | b[i + 1] << 8 | b[i + 2] << 16 | b[i + 3] << 24) >>> 0 : u32be(b, i);
  if (b.length < 8) return null;
  const ifd = r32(4);
  if (ifd + 2 > b.length) return null;
  const n = r16(ifd);
  let w = 0, h = 0;
  for (let k = 0; k < n; k++) {
    const e = ifd + 2 + k * 12;
    if (e + 12 > b.length) break;
    const tag = r16(e);
    const type = r16(e + 2);
    const v = type === 3 ? r16(e + 8) : r32(e + 8);
    if (tag === 256) w = v;
    if (tag === 257) h = v;
  }
  return w && h ? { width: w, height: h } : null;
}
function imageSize(bytes, mime) {
  if (!bytes) return null;
  try {
    switch (mime) {
      case "image/png":
        return png(bytes);
      case "image/jpeg":
        return jpeg(bytes);
      case "image/gif":
        return gif(bytes);
      case "image/bmp":
        return bmp(bytes);
      case "image/webp":
        return webp(bytes);
      case "image/x-emf":
        return emf(bytes);
      case "image/x-wmf":
        return wmf(bytes);
      case "image/svg+xml":
        return svg(bytes);
      case "image/tiff":
        return tiff(bytes);
      default:
        return null;
    }
  } catch (e) {
    return null;
  }
}

// src/pptx/context.js
var Diagnostics = class {
  constructor() {
    this.items = /* @__PURE__ */ new Map();
  }
  add(kind, message, part) {
    const key = kind + "|" + message;
    let it = this.items.get(key);
    if (!it) {
      it = { kind, message, count: 0, parts: /* @__PURE__ */ new Set() };
      this.items.set(key, it);
    }
    it.count++;
    if (part) it.parts.add(part);
  }
  list() {
    return [...this.items.values()].map((i) => ({ kind: i.kind, message: i.message, count: i.count, parts: [...i.parts] }));
  }
  /** Items of a kind ("unsupported", "approx", "error", "missing"). */
  ofKind(kind) {
    return this.list().filter((i) => i.kind === kind);
  }
};
var MediaRegistry = class {
  constructor(pkg) {
    this.pkg = pkg;
    this.items = /* @__PURE__ */ new Map();
    this.externals = /* @__PURE__ */ new Map();
  }
  /** Register an internal part, returns a media descriptor. */
  part(partName) {
    let m = this.items.get(partName);
    if (m) return m;
    if (!this.pkg.has(partName)) return null;
    const bytes = this.pkg.bytes(partName);
    const mime = this.pkg.mimeOf(partName);
    m = { id: partName, partName, mime, size: bytes.length, external: false };
    if (mime.startsWith("image/")) {
      const sz = imageSize(bytes, mime);
      if (sz) {
        m.width = sz.width;
        m.height = sz.height;
        m.dpiX = sz.dpiX || 96;
        m.dpiY = sz.dpiY || 96;
      }
    }
    this.items.set(partName, m);
    return m;
  }
  external(url, kind) {
    let m = this.externals.get(url);
    if (!m) {
      m = { id: url, url, external: true, mime: kind || null };
      this.externals.set(url, m);
    }
    return m;
  }
  bytes(id) {
    const m = this.items.get(id);
    return m ? this.pkg.bytes(m.partName) : null;
  }
};
var Ctx = class _Ctx {
  /**
   * @param {object} doc document level state ({pkg, media, diag, options, ...})
   * @param {string} part current part name (used to resolve relationships)
   */
  constructor(doc, part) {
    this.doc = doc;
    this.part = part;
    this.theme = null;
    this.scheme = null;
    this.clrMap = null;
    this.phClr = null;
    this.groupFill = null;
  }
  /** Shallow copy with overrides. */
  with(o) {
    const c = Object.create(_Ctx.prototype);
    Object.assign(c, this, o);
    return c;
  }
  get pkg() {
    return this.doc.pkg;
  }
  color(node2) {
    return resolveColorNode(node2, this);
  }
  rel(id) {
    return id ? this.pkg.rel(this.part, id) : null;
  }
  /** Resolve an image relationship to a media descriptor. */
  image(id) {
    const r = this.rel(id);
    if (!r) {
      if (id) this.note("missing", "image relationship " + id + " not found");
      return null;
    }
    if (r.external) return this.doc.media.external(r.target, "image");
    const m = this.doc.media.part(r.partName);
    if (!m) this.note("missing", "image part " + r.partName + " not found");
    return m;
  }
  /** Resolve any binary relationship (media, audio, video). */
  mediaRel(id, kind) {
    const r = this.rel(id);
    if (!r) return null;
    if (r.external) return this.doc.media.external(r.target, kind);
    return this.doc.media.part(r.partName);
  }
  note(kind, message) {
    this.doc.diag.add(kind, message, this.part);
  }
};

// src/pptx/fill.js
var FILL_NODES = /* @__PURE__ */ new Set(["a:noFill", "a:solidFill", "a:gradFill", "a:blipFill", "a:pattFill", "a:grpFill"]);
function fillChild(container) {
  if (!container) return null;
  for (const c of container.children) if (FILL_NODES.has(c.name)) return c;
  return null;
}
function rectAttrs(n, def = 0) {
  if (!n) return null;
  return { l: pct(n.attrs.l, def), t: pct(n.attrs.t, def), r: pct(n.attrs.r, def), b: pct(n.attrs.b, def) };
}
function parseFillNode(node2, ctx) {
  if (!node2) return null;
  switch (node2.name) {
    case "a:noFill":
      return { type: "none" };
    case "a:solidFill": {
      const color = colorFrom(node2, ctx);
      return color ? { type: "solid", color } : { type: "none" };
    }
    case "a:gradFill": {
      const stops = [];
      const gsLst = node2.child("a:gsLst");
      for (const gs of gsLst ? gsLst.all("a:gs") : []) {
        const color = colorFrom(gs, ctx);
        if (color) stops.push({ pos: pct(gs.attrs.pos, 0), color });
      }
      stops.sort((a, b) => a.pos - b.pos);
      if (!stops.length && gsLst) return { type: "none" };
      const lin = node2.child("a:lin");
      const path = node2.child("a:path");
      const g = {
        type: "grad",
        stops,
        rotWithShape: node2.bool("rotWithShape", true),
        flip: node2.attr("flip", "none"),
        tileRect: rectAttrs(node2.child("a:tileRect"))
      };
      if (path) {
        g.path = path.attr("path", "circle");
        g.fillToRect = rectAttrs(path.child("a:fillToRect")) || { l: 0, t: 0, r: 0, b: 0 };
      } else {
        g.angle = lin ? lin.num("ang", 0) / 6e4 : 90;
        g.scaled = lin ? lin.bool("scaled", false) : false;
      }
      return g;
    }
    case "a:pattFill": {
      const fg = colorFrom(node2.child("a:fgClr"), ctx) || { r: 0, g: 0, b: 0, a: 1 };
      const bg = colorFrom(node2.child("a:bgClr"), ctx) || { r: 255, g: 255, b: 255, a: 1 };
      return { type: "patt", prst: node2.attr("prst", "pct5"), fg, bg };
    }
    case "a:blipFill":
      return parseBlipFill(node2, ctx);
    case "a:grpFill":
      return ctx.groupFill ? ctx.groupFill : { type: "none" };
    default:
      return null;
  }
}
function parseBlipFill(node2, ctx) {
  const blip = node2.child("a:blip");
  const fill = {
    type: "blip",
    image: null,
    srcRect: rectAttrs(node2.child("a:srcRect")),
    rotWithShape: node2.bool("rotWithShape", true),
    dpi: node2.int("dpi", 0),
    alpha: 1,
    effects: []
  };
  const stretch = node2.child("a:stretch");
  const tile = node2.child("a:tile");
  if (tile) {
    fill.tile = {
      tx: emu2px(tile.num("tx", 0)),
      ty: emu2px(tile.num("ty", 0)),
      sx: pct(tile.attrs.sx, 1),
      sy: pct(tile.attrs.sy, 1),
      flip: tile.attr("flip", "none"),
      algn: tile.attr("algn", "tl")
    };
  } else {
    fill.stretch = rectAttrs(stretch && stretch.child("a:fillRect")) || { l: 0, t: 0, r: 0, b: 0 };
  }
  if (blip) {
    let svgId = null;
    for (const e of blip.find("asvg:svgBlip")) svgId = e.attrs["r:embed"] || svgId;
    const embed = blip.attrs["r:embed"];
    const link = blip.attrs["r:link"];
    if (svgId) fill.image = ctx.image(svgId);
    if (!fill.image && embed) fill.image = ctx.image(embed);
    if (!fill.image && link) fill.image = ctx.image(link);
    if (svgId && embed) fill.fallback = ctx.image(embed);
    for (const e of blip.children) {
      switch (e.local) {
        case "alphaModFix":
          fill.alpha *= pct(e.attrs.amt, 1);
          break;
        case "grayscl":
          fill.effects.push({ type: "grayscale" });
          break;
        case "biLevel":
          fill.effects.push({ type: "biLevel", thresh: pct(e.attrs.thresh, 0.5) });
          break;
        case "lum":
          fill.effects.push({ type: "lum", bright: pct(e.attrs.bright, 0), contrast: pct(e.attrs.contrast, 0) });
          break;
        case "duotone": {
          const cols = e.children.filter((x) => x.name.startsWith("a:") && x.name.endsWith("Clr"));
          if (cols.length >= 2) {
            const c1 = colorFrom({ children: [cols[0]] }, ctx);
            const c2 = colorFrom({ children: [cols[1]] }, ctx);
            fill.effects.push({ type: "duotone", c1, c2 });
          }
          break;
        }
        case "clrChange": {
          const from = colorFrom(e.child("a:clrFrom"), ctx);
          const to = colorFrom(e.child("a:clrTo"), ctx);
          if (from && to) fill.effects.push({ type: "clrChange", from, to });
          break;
        }
        case "clrRepl": {
          const c = colorFrom(e, ctx);
          if (c) fill.effects.push({ type: "clrRepl", color: c });
          break;
        }
        case "hsl":
          fill.effects.push({ type: "hsl", hue: e.num("hue", 0) / 6e4, sat: pct(e.attrs.sat, 0), lum: pct(e.attrs.lum, 0) });
          break;
        case "tint":
          fill.effects.push({ type: "tint", hue: e.num("hue", 0) / 6e4, amt: pct(e.attrs.amt, 0) });
          break;
        case "alphaInv":
          fill.effects.push({ type: "alphaInv" });
          break;
        case "blur":
          fill.effects.push({ type: "blur", rad: emu2px(e.num("rad", 0)) });
          break;
        case "alphaBiLevel":
          fill.effects.push({ type: "alphaBiLevel", thresh: pct(e.attrs.thresh, 0.5) });
          break;
        case "alphaFloor":
        case "alphaCeiling":
          fill.effects.push({ type: e.local });
          break;
        case "alphaRepl":
          fill.alpha = pct(e.attrs.a, 1);
          break;
        case "alphaMod": {
          const cont = e.child("a:cont");
          const amt = cont && cont.first("a:alphaModFix");
          if (amt) fill.alpha *= pct(amt.attrs.amt, 1);
          break;
        }
        case "fillOverlay": {
          const f = parseFillNode(fillChild(e), ctx);
          if (f) fill.effects.push({ type: "fillOverlay", blend: e.attr("blend", "over"), fill: f });
          break;
        }
        case "extLst": {
          const art = e.first("a14:imgProps");
          if (art) ctx.note("approx", "artistic image effects");
          break;
        }
        default:
          break;
      }
    }
  }
  if (!fill.image) ctx.note("missing", "picture fill without image data");
  return fill;
}
function parseFill(container, ctx) {
  const n = fillChild(container);
  if (!n) return void 0;
  return parseFillNode(n, ctx);
}
var SIZE = { sm: "sm", med: "med", lg: "lg" };
function parseEnd(n) {
  if (!n) return void 0;
  const type = n.attr("type", "none");
  return { type, w: SIZE[n.attrs.w] || "med", len: SIZE[n.attrs.len] || "med" };
}
function parseLine(ln2, ctx) {
  if (!ln2) return null;
  const out = {};
  if (ln2.attrs.w !== void 0) out.w = emu2px(ln2.num("w", 0));
  if (ln2.attrs.cap) out.cap = ln2.attrs.cap;
  if (ln2.attrs.cmpd) out.cmpd = ln2.attrs.cmpd;
  if (ln2.attrs.algn) out.algn = ln2.attrs.algn;
  const f = fillChild(ln2);
  if (f) out.fill = parseFillNode(f, ctx);
  const pd = ln2.child("a:prstDash");
  if (pd) out.dash = pd.attr("val", "solid");
  const cd = ln2.child("a:custDash");
  if (cd) {
    out.dash = "custom";
    out.custDash = cd.all("a:ds").map((d) => [pct(d.attrs.d, 1), pct(d.attrs.sp, 1)]);
  }
  if (ln2.child("a:round")) out.join = "round";
  else if (ln2.child("a:bevel")) out.join = "bevel";
  else if (ln2.child("a:miter")) {
    out.join = "miter";
    out.miterLimit = ln2.child("a:miter").num("lim", 8e5) / 1e5;
  }
  const he = parseEnd(ln2.child("a:headEnd"));
  if (he) out.head = he;
  const te = parseEnd(ln2.child("a:tailEnd"));
  if (te) out.tail = te;
  return out;
}
function mergeLines(...parts) {
  const out = {};
  for (const p of parts) if (p) Object.assign(out, p);
  return out;
}
function finalizeLine(l) {
  if (!l || !l.fill || l.fill.type === "none") return null;
  return {
    w: l.w === void 0 ? 0.75 : Math.max(l.w, 0.5),
    fill: l.fill,
    dash: l.dash || "solid",
    custDash: l.custDash,
    cap: l.cap || "flat",
    cmpd: l.cmpd || "sng",
    algn: l.algn || "ctr",
    join: l.join || "round",
    miterLimit: l.miterLimit || 8,
    head: l.head && l.head.type !== "none" ? l.head : null,
    tail: l.tail && l.tail.type !== "none" ? l.tail : null
  };
}
function shadowCommon(n, ctx) {
  const dist = emu2px(n.num("dist", 0));
  const dir = n.num("dir", 0) / 6e4;
  return {
    color: colorFrom(n, ctx) || { r: 0, g: 0, b: 0, a: 0.5 },
    blur: emu2px(n.num("blurRad", 0)),
    dx: dist * Math.cos(dir * Math.PI / 180),
    dy: dist * Math.sin(dir * Math.PI / 180),
    dist,
    dir
  };
}
function parseEffects(lst, ctx) {
  if (!lst) return null;
  const fx = {};
  for (const e of lst.children) {
    switch (e.name) {
      case "a:outerShdw": {
        const s = shadowCommon(e, ctx);
        s.sx = pct(e.attrs.sx, 1);
        s.sy = pct(e.attrs.sy, 1);
        s.kx = e.num("kx", 0) / 6e4;
        s.ky = e.num("ky", 0) / 6e4;
        s.algn = e.attr("algn", "b");
        s.rotWithShape = e.bool("rotWithShape", true);
        fx.outerShadow = s;
        break;
      }
      case "a:innerShdw":
        fx.innerShadow = shadowCommon(e, ctx);
        break;
      case "a:prstShdw": {
        const s = shadowCommon(e, ctx);
        s.prst = e.attr("prst", "shdw1");
        s.sx = 1;
        s.sy = 1;
        s.kx = 0;
        s.ky = 0;
        fx.outerShadow = s;
        break;
      }
      case "a:glow":
        fx.glow = { rad: emu2px(e.num("rad", 0)), color: colorFrom(e, ctx) || { r: 255, g: 255, b: 0, a: 0.6 } };
        break;
      case "a:softEdge":
        fx.softEdge = { rad: emu2px(e.num("rad", 0)) };
        break;
      case "a:reflection":
        fx.reflection = {
          blur: emu2px(e.num("blurRad", 0)),
          stA: pct(e.attrs.stA, 1),
          stPos: pct(e.attrs.stPos, 0),
          endA: pct(e.attrs.endA, 0),
          endPos: pct(e.attrs.endPos, 1),
          dist: emu2px(e.num("dist", 0)),
          dir: e.num("dir", 54e5) / 6e4,
          fadeDir: e.num("fadeDir", 54e5) / 6e4,
          sx: pct(e.attrs.sx, 1),
          sy: pct(e.attrs.sy, -1),
          algn: e.attr("algn", "b")
        };
        break;
      case "a:blur":
        fx.blur = { rad: emu2px(e.num("rad", 0)), grow: e.bool("grow", true) };
        break;
      case "a:fillOverlay": {
        const f = parseFillNode(fillChild(e), ctx);
        if (f) fx.fillOverlay = { blend: e.attr("blend", "over"), fill: f };
        break;
      }
      default:
        break;
    }
  }
  return fx;
}
function refColor(ref, ctx) {
  if (!ref) return null;
  const c = colorChild(ref);
  return c ? colorFrom(ref, ctx) : null;
}
function fillFromRef(ref, ctx) {
  if (!ref) return void 0;
  const idx = ref.int("idx", 0);
  if (idx === 0) return { type: "none" };
  const phClr = refColor(ref, ctx);
  const theme = ctx.theme;
  let node2 = null;
  if (idx >= 1e3) node2 = theme.bgFillStyles[idx - 1001];
  else node2 = theme.fillStyles[idx - 1];
  if (!node2) return phClr ? { type: "solid", color: phClr } : void 0;
  return parseFillNode(node2, ctx.with({ phClr, part: theme.partName || ctx.part }));
}
function lineFromRef(ref, ctx) {
  if (!ref) return null;
  const idx = ref.int("idx", 0);
  if (idx === 0) return null;
  const phClr = refColor(ref, ctx);
  const node2 = ctx.theme.lineStyles[idx - 1];
  if (!node2) return phClr ? { fill: { type: "solid", color: phClr }, w: 0.75 } : null;
  return parseLine(node2, ctx.with({ phClr, part: ctx.theme.partName || ctx.part }));
}
function effectsFromRef(ref, ctx) {
  if (!ref) return null;
  const idx = ref.int("idx", 0);
  if (idx === 0) return null;
  const phClr = refColor(ref, ctx);
  const node2 = ctx.theme.effectStyles[idx - 1];
  if (!node2) return null;
  const sub = ctx.with({ phClr });
  const lst = node2.child("a:effectLst");
  const fx = lst ? parseEffects(lst, sub) : null;
  if (node2.child("a:scene3d") || node2.child("a:sp3d")) {
    const sp3d = node2.child("a:sp3d");
    if (sp3d && (sp3d.child("a:bevelT") || sp3d.child("a:bevelB"))) ctx.note("approx", "3D bevel from theme");
  }
  return fx;
}

// src/pptx/symbols.js
var WINGDINGS = {
  33: 128393,
  34: 9986,
  35: 9985,
  36: 128083,
  37: 128365,
  38: 128366,
  39: 128367,
  40: 128383,
  41: 9990,
  42: 128386,
  43: 128387,
  44: 128234,
  45: 128235,
  46: 128236,
  47: 128237,
  48: 128193,
  49: 128194,
  50: 128196,
  51: 128463,
  52: 128464,
  53: 128452,
  54: 8987,
  55: 128430,
  56: 128432,
  57: 128434,
  58: 128435,
  59: 128436,
  60: 128427,
  61: 128428,
  62: 9991,
  63: 9997,
  64: 128398,
  65: 9996,
  66: 128076,
  67: 128077,
  68: 128078,
  69: 9756,
  70: 9758,
  71: 9757,
  72: 9759,
  73: 128400,
  74: 9786,
  75: 128528,
  76: 9785,
  77: 128163,
  78: 9760,
  79: 127987,
  80: 127985,
  81: 9992,
  82: 9788,
  83: 128167,
  84: 10052,
  85: 128326,
  86: 10014,
  87: 128328,
  88: 10016,
  89: 10017,
  90: 9770,
  91: 9775,
  92: 2384,
  93: 9784,
  94: 9800,
  95: 9801,
  96: 9802,
  97: 9803,
  98: 9804,
  99: 9805,
  100: 9806,
  101: 9807,
  102: 9808,
  103: 9809,
  104: 9810,
  105: 9811,
  106: 128624,
  107: 128629,
  108: 9679,
  109: 128318,
  110: 9632,
  111: 9633,
  112: 128912,
  113: 10065,
  114: 10066,
  115: 11047,
  116: 10731,
  117: 9670,
  118: 10070,
  119: 11045,
  120: 8999,
  121: 11193,
  122: 8984,
  123: 127989,
  124: 127990,
  125: 128630,
  126: 128631,
  128: 9450,
  129: 9312,
  130: 9313,
  131: 9314,
  132: 9315,
  133: 9316,
  134: 9317,
  135: 9318,
  136: 9319,
  137: 9320,
  138: 9321,
  139: 9471,
  140: 10102,
  141: 10103,
  142: 10104,
  143: 10105,
  144: 10106,
  145: 10107,
  146: 10108,
  147: 10109,
  148: 10110,
  149: 10111,
  150: 128610,
  151: 128608,
  152: 128609,
  153: 128611,
  154: 128606,
  155: 128604,
  156: 128605,
  157: 128607,
  158: 183,
  159: 8226,
  160: 9642,
  161: 9898,
  162: 128902,
  163: 128904,
  164: 9673,
  165: 9678,
  166: 128319,
  167: 9642,
  168: 9723,
  169: 128962,
  170: 10022,
  171: 9733,
  172: 10038,
  173: 10036,
  174: 10041,
  175: 10037,
  176: 11216,
  177: 8982,
  178: 10209,
  179: 8977,
  180: 11217,
  181: 10026,
  182: 10032,
  183: 128336,
  184: 128337,
  185: 128338,
  186: 128339,
  187: 128340,
  188: 128341,
  189: 128342,
  190: 128343,
  191: 128344,
  192: 128345,
  193: 128346,
  194: 128347,
  195: 11184,
  196: 11185,
  197: 11186,
  198: 11187,
  199: 11188,
  200: 11189,
  201: 11190,
  202: 11191,
  203: 128616,
  204: 128618,
  205: 128617,
  206: 128619,
  207: 128613,
  208: 128615,
  209: 128612,
  210: 128614,
  211: 128625,
  212: 128628,
  213: 9003,
  214: 8998,
  215: 11160,
  216: 10146,
  217: 11161,
  218: 11163,
  219: 11144,
  220: 11146,
  221: 11145,
  222: 11147,
  223: 129128,
  224: 129130,
  225: 129129,
  226: 129131,
  227: 129132,
  228: 129133,
  229: 129135,
  230: 129134,
  231: 129144,
  232: 129146,
  233: 129145,
  234: 129147,
  235: 129148,
  236: 129149,
  237: 129151,
  238: 129150,
  239: 8678,
  240: 8680,
  241: 8679,
  242: 8681,
  243: 11012,
  244: 8691,
  245: 11008,
  246: 11009,
  247: 11011,
  248: 11010,
  249: 129196,
  250: 129197,
  251: 10008,
  252: 10004,
  253: 9746,
  254: 9745,
  255: 8862
};
var SYMBOL = {
  34: 8704,
  36: 8707,
  39: 8715,
  42: 8727,
  45: 8722,
  64: 8773,
  65: 913,
  66: 914,
  67: 935,
  68: 916,
  69: 917,
  70: 934,
  71: 915,
  72: 919,
  73: 921,
  74: 977,
  75: 922,
  76: 923,
  77: 924,
  78: 925,
  79: 927,
  80: 928,
  81: 920,
  82: 929,
  83: 931,
  84: 932,
  85: 933,
  86: 962,
  87: 937,
  88: 926,
  89: 936,
  90: 918,
  92: 8756,
  94: 8869,
  96: 63717,
  97: 945,
  98: 946,
  99: 967,
  100: 948,
  101: 949,
  102: 966,
  103: 947,
  104: 951,
  105: 953,
  106: 981,
  107: 954,
  108: 955,
  109: 956,
  110: 957,
  111: 959,
  112: 960,
  113: 952,
  114: 961,
  115: 963,
  116: 964,
  117: 965,
  118: 982,
  119: 969,
  120: 958,
  121: 968,
  122: 950,
  126: 8764,
  160: 8364,
  161: 978,
  162: 8242,
  163: 8804,
  164: 8260,
  165: 8734,
  166: 402,
  167: 9827,
  168: 9830,
  169: 9829,
  170: 9824,
  171: 8596,
  172: 8592,
  173: 8593,
  174: 8594,
  175: 8595,
  176: 176,
  177: 177,
  178: 8243,
  179: 8805,
  180: 215,
  181: 8733,
  182: 8706,
  183: 8226,
  184: 247,
  185: 8800,
  186: 8801,
  187: 8776,
  188: 8230,
  189: 9168,
  190: 9135,
  191: 8629,
  192: 8501,
  193: 8465,
  194: 8476,
  195: 8472,
  196: 8855,
  197: 8853,
  198: 8709,
  199: 8745,
  200: 8746,
  201: 8835,
  202: 8839,
  203: 8836,
  204: 8834,
  205: 8838,
  206: 8712,
  207: 8713,
  208: 8736,
  209: 8711,
  210: 174,
  211: 169,
  212: 8482,
  213: 8719,
  214: 8730,
  215: 8901,
  216: 172,
  217: 8743,
  218: 8744,
  219: 8660,
  220: 8656,
  221: 8657,
  222: 8658,
  223: 8659,
  224: 9674,
  225: 9001,
  226: 174,
  227: 169,
  228: 8482,
  229: 8721,
  230: 9115,
  231: 9116,
  232: 9117,
  233: 9121,
  234: 9122,
  235: 9123,
  236: 9127,
  237: 9128,
  238: 9129,
  239: 9130,
  241: 9002,
  242: 8747,
  243: 8992,
  244: 9134,
  245: 8993,
  246: 9118,
  247: 9119,
  248: 9120,
  249: 9124,
  250: 9125,
  251: 9126,
  252: 9131,
  253: 9132,
  254: 9133
};
var WINGDINGS2 = {
  79: 10007,
  80: 10003,
  81: 9746,
  82: 9745,
  83: 9746,
  84: 9746,
  151: 9679,
  152: 9679,
  153: 9679,
  154: 9679,
  155: 9675,
  156: 9675,
  157: 9675,
  158: 9679,
  159: 9679,
  161: 9675,
  162: 9679,
  163: 9675,
  164: 9673,
  165: 9678,
  166: 9675,
  167: 9642,
  168: 9632,
  169: 9633,
  170: 9632,
  171: 9642,
  182: 9733,
  183: 9733,
  184: 10038,
  191: 9670,
  192: 9670,
  193: 9671,
  220: 10005,
  221: 10006,
  224: 10005,
  242: 9670,
  243: 9670,
  248: 9733
};
var WINGDINGS3 = {
  93: 9650,
  94: 9660,
  95: 9664,
  96: 9654,
  112: 9650,
  113: 9660,
  114: 9650,
  115: 9660,
  116: 9664,
  117: 9654,
  118: 9668,
  119: 9658,
  120: 9668,
  121: 9658,
  122: 9652,
  123: 9662,
  124: 9666,
  125: 9656,
  128: 9664,
  129: 9654,
  130: 9650,
  131: 9660,
  132: 9664,
  133: 9654,
  197: 9650,
  198: 9660,
  199: 9664,
  200: 9654,
  215: 10146,
  216: 10146
};
var WEBDINGS = {
  61: 9670,
  52: 9654,
  51: 9664,
  53: 9650,
  54: 9660,
  97: 10004,
  114: 10006,
  110: 9679,
  60: 9632,
  103: 9632,
  99: 9633,
  108: 9679,
  62: 9679
};
var TABLES = {
  wingdings: WINGDINGS,
  "wingdings 2": WINGDINGS2,
  "wingdings 3": WINGDINGS3,
  webdings: WEBDINGS,
  symbol: SYMBOL,
  "monotype sorts": WINGDINGS,
  "zapfdingbats": WINGDINGS
};
function isSymbolFont(font) {
  return !!(font && TABLES[String(font).toLowerCase()]);
}
function mapSymbolText(text, font) {
  const table = TABLES[String(font || "").toLowerCase()];
  if (!table || !text) return text;
  let out = "";
  for (const ch of text) {
    let code = ch.codePointAt(0);
    if (code >= 61440 && code <= 61695) code -= 61440;
    const m = table[code];
    if (m) out += String.fromCodePoint(m);
    else if (code >= 32 && code < 127 && table === SYMBOL) out += String.fromCharCode(code);
    else out += ch;
  }
  return out;
}

// src/pptx/text.js
var PPR_ATTRS = ["marL", "marR", "lvl", "indent", "algn", "defTabSz", "rtl", "eaLnBrk", "fontAlgn", "latinLnBrk", "hangingPunct"];
var RPR_ATTRS = ["kumimoji", "lang", "altLang", "sz", "b", "i", "u", "strike", "kern", "cap", "spc", "normalizeH", "baseline", "noProof", "dirty", "err", "bmk"];
function rPrBag(node2) {
  const bag = {};
  if (!node2) return bag;
  for (const a of RPR_ATTRS) if (node2.attrs[a] !== void 0) bag[a] = node2.attrs[a];
  for (const c of node2.children) {
    if (FILL_NODES.has(c.name)) bag.fill = c;
    else switch (c.name) {
      case "a:ln":
        bag.ln = c;
        break;
      case "a:effectLst":
        bag.effectLst = c;
        break;
      case "a:effectDag":
        break;
      case "a:highlight":
        bag.highlight = c;
        break;
      case "a:uLnTx":
        bag.uLn = "tx";
        break;
      case "a:uLn":
        bag.uLn = c;
        break;
      case "a:uFillTx":
        bag.uFill = "tx";
        break;
      case "a:uFill":
        bag.uFill = c;
        break;
      case "a:latin":
        bag.latin = c.attrs.typeface;
        if (c.attrs.pitchFamily) bag.latinPitch = c.attrs.pitchFamily;
        break;
      case "a:ea":
        bag.ea = c.attrs.typeface;
        break;
      case "a:cs":
        bag.cs = c.attrs.typeface;
        break;
      case "a:sym":
        bag.sym = c.attrs.typeface;
        break;
      case "a:hlinkClick":
        bag.hlinkClick = c;
        break;
      case "a:hlinkMouseOver":
        bag.hlinkMouseOver = c;
        break;
      case "a:rtl":
        bag.rtlRun = c.attr("val", "1");
        break;
      default:
        break;
    }
  }
  return bag;
}
function pPrBag(node2) {
  const bag = {};
  if (!node2) return bag;
  for (const a of PPR_ATTRS) if (node2.attrs[a] !== void 0) bag[a] = node2.attrs[a];
  for (const c of node2.children) {
    switch (c.name) {
      case "a:lnSpc":
        bag.lnSpc = c;
        break;
      case "a:spcBef":
        bag.spcBef = c;
        break;
      case "a:spcAft":
        bag.spcAft = c;
        break;
      case "a:buClrTx":
        bag.buClr = "tx";
        break;
      case "a:buClr":
        bag.buClr = c;
        break;
      case "a:buSzTx":
        bag.buSz = "tx";
        break;
      case "a:buSzPct":
        bag.buSz = c;
        break;
      case "a:buSzPts":
        bag.buSz = c;
        break;
      case "a:buFontTx":
        bag.buFont = "tx";
        break;
      case "a:buFont":
        bag.buFont = c;
        break;
      case "a:buNone":
      case "a:buAutoNum":
      case "a:buChar":
      case "a:buBlip":
        bag.bu = c;
        break;
      case "a:tabLst":
        bag.tabLst = c;
        break;
      case "a:defRPr":
        bag.defRPr = rPrBag(c);
        break;
      default:
        break;
    }
  }
  return bag;
}
function mergePBags(a, b) {
  if (!a) return b ? { ...b } : {};
  if (!b) return { ...a };
  const out = { ...a, ...b };
  if (a.defRPr || b.defRPr) out.defRPr = { ...a.defRPr || {}, ...b.defRPr || {} };
  return out;
}
function listStyle(node2) {
  if (!node2) return null;
  const ls = { def: null, lvls: [] };
  for (const c of node2.children) {
    if (c.local === "defPPr") ls.def = pPrBag(c);
    else {
      const m = /^lvl([1-9])pPr$/.exec(c.local);
      if (m) ls.lvls[Number(m[1]) - 1] = pPrBag(c);
    }
  }
  return ls;
}
function levelBag(chain, lvl) {
  let bag = {};
  for (const ls of chain) {
    if (!ls) continue;
    if (ls.def) bag = mergePBags(bag, ls.def);
    if (ls.lvls[lvl]) bag = mergePBags(bag, ls.lvls[lvl]);
  }
  return bag;
}
var BODY_ATTRS = [
  "rot",
  "spcFirstLastPara",
  "vertOverflow",
  "horzOverflow",
  "vert",
  "wrap",
  "lIns",
  "tIns",
  "rIns",
  "bIns",
  "numCol",
  "spcCol",
  "rtlCol",
  "fromWordArt",
  "anchor",
  "anchorCtr",
  "forceAA",
  "upright",
  "compatLnSpc"
];
function bodyPrBag(node2) {
  const bag = {};
  if (!node2) return bag;
  for (const a of BODY_ATTRS) if (node2.attrs[a] !== void 0) bag[a] = node2.attrs[a];
  for (const c of node2.children) {
    switch (c.name) {
      case "a:noAutofit":
      case "a:normAutofit":
      case "a:spAutoFit":
        bag.autofit = c;
        break;
      case "a:prstTxWarp":
        bag.warp = c;
        break;
      case "a:scene3d":
        bag.scene3d = c;
        break;
      case "a:sp3d":
        bag.sp3d = c;
        break;
      case "a:flatTx":
        bag.flatTx = c;
        break;
      default:
        break;
    }
  }
  return bag;
}
function resolveBodyPr(bag) {
  const n = (k, d) => bag[k] === void 0 ? d : Number(bag[k]);
  const body = {
    lIns: emu2px(n("lIns", 91440)),
    tIns: emu2px(n("tIns", 45720)),
    rIns: emu2px(n("rIns", 91440)),
    bIns: emu2px(n("bIns", 45720)),
    anchor: bag.anchor || "t",
    anchorCtr: bag.anchorCtr === "1" || bag.anchorCtr === "true",
    wrap: bag.wrap || "square",
    vert: bag.vert || "horz",
    rot: n("rot", 0) / 6e4,
    upright: bag.upright === "1" || bag.upright === "true",
    numCol: Math.max(1, n("numCol", 1)),
    spcCol: emu2px(n("spcCol", 0)),
    rtlCol: bag.rtlCol === "1",
    autofit: { type: "none", fontScale: 1, lnSpcReduction: 0 },
    warp: bag.warp ? bag.warp.attr("prst", "textNoShape") : "textNoShape",
    fromWordArt: bag.fromWordArt === "1",
    vertOverflow: bag.vertOverflow || "overflow",
    horzOverflow: bag.horzOverflow || "overflow"
  };
  if (bag.warp && body.warp !== "textNoShape") {
    body.warpAdj = {};
    const av = bag.warp.child("a:avLst");
    if (av) for (const gd of av.all("a:gd")) body.warpAdj[gd.attrs.name] = Number((gd.attrs.fmla || "").split(" ")[1]) || 0;
  }
  if (bag.autofit) {
    const a = bag.autofit;
    if (a.local === "normAutofit") {
      body.autofit = { type: "norm", fontScale: pct(a.attrs.fontScale, 1), lnSpcReduction: pct(a.attrs.lnSpcReduction, 0) };
    } else if (a.local === "spAutoFit") body.autofit.type = "shape";
  }
  return body;
}
var ALGN = { l: "left", ctr: "center", r: "right", just: "justify", justLow: "justify", dist: "distribute", thaiDist: "distribute" };
function spacing(node2) {
  if (!node2) return null;
  const p = node2.child("a:spcPct");
  if (p) return { pct: pct(p.attrs.val, 1) };
  const s = node2.child("a:spcPts");
  if (s) return { pt: s.num("val", 0) / 100 };
  return null;
}
function resolveRunProps(bag, ctx, opts = {}) {
  const theme = ctx.theme;
  const lang = bag.lang;
  const fontScale = opts.fontScale || 1;
  const szPt = bag.sz !== void 0 ? Number(bag.sz) / 100 : opts.defaultSize || 18;
  const st = {
    size: szPt * fontScale,
    bold: bag.b === "1" || bag.b === "true",
    italic: bag.i === "1" || bag.i === "true",
    underline: bag.u && bag.u !== "none" ? bag.u : null,
    strike: bag.strike && bag.strike !== "noStrike" ? bag.strike : null,
    cap: bag.cap || "none",
    spacing: bag.spc !== void 0 ? Number(bag.spc) / 100 : 0,
    baseline: bag.baseline !== void 0 ? Number(bag.baseline) / 1e5 : 0,
    kern: bag.kern !== void 0 ? Number(bag.kern) / 100 : 0,
    lang: lang || null,
    latin: theme ? theme.font(bag.latin, lang) : bag.latin,
    ea: theme ? theme.font(bag.ea, lang) : bag.ea,
    cs: theme ? theme.font(bag.cs, lang) : bag.cs,
    sym: bag.sym ? theme ? theme.font(bag.sym, lang) : bag.sym : null,
    fill: null,
    outline: null,
    effects: null,
    highlight: null,
    uLine: null,
    uFill: null
  };
  if (bag.fill) st.fill = parseFillNode(bag.fill, ctx);
  if (!st.fill) st.fill = { type: "solid", color: ctx.scheme ? resolveColorNode({ name: "a:schemeClr", attrs: { val: "tx1" }, children: [] }, ctx) : { r: 0, g: 0, b: 0, a: 1 } };
  if (bag.ln) {
    const l = parseLine(bag.ln, ctx);
    if (l && l.fill && l.fill.type !== "none") st.outline = { w: l.w === void 0 ? 0.75 : l.w, fill: l.fill };
  }
  if (bag.effectLst) st.effects = parseEffects(bag.effectLst, ctx);
  if (bag.highlight) st.highlight = colorFrom(bag.highlight, ctx);
  if (bag.uLn && bag.uLn !== "tx") {
    const l = parseLine(bag.uLn, ctx);
    if (l) st.uLine = l;
  }
  if (bag.uFill && bag.uFill !== "tx") {
    const f = fillChild(bag.uFill);
    if (f) st.uFill = parseFillNode(f, ctx);
  }
  return st;
}
function parseHyperlink(node2, ctx) {
  if (!node2) return null;
  const id = node2.attrs["r:id"];
  const action = node2.attrs.action || "";
  const link = { action, tooltip: node2.attrs.tooltip || "", url: null, slidePart: null, jump: null, useTextColor: false };
  for (const e of node2.find("a:ext")) {
    const hc = e.children.find((c) => c.local === "hlinkClr");
    if (hc && hc.attrs.val === "tx") link.useTextColor = true;
  }
  if (action.startsWith("ppaction://hlinkshowjump")) {
    const m = /jump=([a-z]+)/i.exec(action);
    link.jump = m ? m[1] : "nextslide";
  } else if (action.startsWith("ppaction://hlinksldjump")) {
    const r = ctx.rel(id);
    if (r) link.slidePart = r.partName;
  } else if (action.startsWith("ppaction://noaction") || action.startsWith("ppaction://media")) {
    link.noAction = action.startsWith("ppaction://noaction");
    if (action.startsWith("ppaction://media")) link.media = true;
  } else if (action.startsWith("ppaction://customshow")) {
    const m = /id=(\d+)/.exec(action);
    link.customShow = m ? Number(m[1]) : 0;
    link.jump = "customshow";
  } else if (action.startsWith("ppaction://program") || action.startsWith("ppaction://macro") || action.startsWith("ppaction://ole")) {
    link.noAction = true;
  } else if (id) {
    const r = ctx.rel(id);
    if (r) {
      if (r.external) link.url = r.target;
      else if (r.type === "slide") link.slidePart = r.partName;
      else link.url = r.target;
    }
  }
  if (!link.url && !link.slidePart && !link.jump && !link.media && !link.customShow) {
    if (link.noAction) return null;
    if (!id && !action) return null;
  }
  const snd = node2.child("a:snd");
  if (snd) link.sound = ctx.mediaRel(snd.attrs["r:embed"], "audio");
  return link;
}
function autoNumber(scheme, n) {
  const roman = (num2, upper) => {
    if (num2 <= 0 || num2 >= 4e3) return String(num2);
    const map = [[1e3, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
    let s2 = "";
    for (const [v, r] of map) while (num2 >= v) {
      s2 += r;
      num2 -= v;
    }
    return upper ? s2.toUpperCase() : s2;
  };
  const alpha = (num2, upper) => {
    let s2 = "";
    let k = num2;
    while (k > 0) {
      k--;
      s2 = String.fromCharCode(97 + k % 26) + s2;
      k = Math.floor(k / 26);
    }
    return upper ? s2.toUpperCase() : s2;
  };
  const circled = (num2) => {
    if (num2 >= 1 && num2 <= 20) return String.fromCodePoint(9312 + num2 - 1);
    if (num2 >= 21 && num2 <= 35) return String.fromCodePoint(12881 + num2 - 21);
    if (num2 >= 36 && num2 <= 50) return String.fromCodePoint(12977 + num2 - 36);
    return String(num2);
  };
  const fullwidth = (s2) => s2.replace(/[0-9]/g, (d) => String.fromCharCode(65296 + Number(d)));
  const cjk = (num2) => {
    const digits = "\u3007\u4E00\u4E8C\u4E09\u56DB\u4E94\u516D\u4E03\u516B\u4E5D";
    if (num2 < 10) return digits[num2];
    if (num2 < 20) return "\u5341" + (num2 % 10 ? digits[num2 % 10] : "");
    if (num2 < 100) return digits[Math.floor(num2 / 10)] + "\u5341" + (num2 % 10 ? digits[num2 % 10] : "");
    return String(num2);
  };
  let base;
  let suffix;
  const s = scheme || "arabicPeriod";
  if (s.startsWith("alphaLc")) {
    base = alpha(n, false);
    suffix = s.slice(7);
  } else if (s.startsWith("alphaUc")) {
    base = alpha(n, true);
    suffix = s.slice(7);
  } else if (s.startsWith("romanLc")) {
    base = roman(n, false);
    suffix = s.slice(7);
  } else if (s.startsWith("romanUc")) {
    base = roman(n, true);
    suffix = s.slice(7);
  } else if (s.startsWith("circleNum")) {
    base = circled(n);
    suffix = "";
  } else if (s.startsWith("arabicDb")) {
    base = fullwidth(String(n));
    suffix = s.slice(8);
  } else if (s.startsWith("arabic")) {
    base = String(n);
    suffix = s.slice(6);
  } else if (s.startsWith("ea1") || s.startsWith("thai") || s.startsWith("hindi") || s.startsWith("hebrew")) {
    base = s.startsWith("ea1") ? cjk(n) : String(n);
    suffix = /Period/.test(s) ? "Period" : /Plain/.test(s) ? "Plain" : "Period";
    if (s.startsWith("ea1") && /DbPeriod/.test(s)) return base + "\uFF0E";
    if (s.startsWith("ea1") && suffix === "Period") return base + ".";
  } else {
    base = String(n);
    suffix = "Period";
  }
  switch (suffix) {
    case "Period":
      return base + ".";
    case "ParenR":
      return base + ")";
    case "ParenBoth":
      return "(" + base + ")";
    case "Plain":
      return base;
    case "Minus":
    case "1Minus":
    case "2Minus":
      return "- " + base + " -";
    case "Paren":
      return base + ")";
    default:
      return base + (suffix ? "" : "");
  }
}
function formatDateField(type, date, lang) {
  const d = date || /* @__PURE__ */ new Date();
  const pad = (v) => String(v).padStart(2, "0");
  const Y = d.getFullYear(), M = d.getMonth() + 1, D = d.getDate();
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const h = d.getHours(), mi = d.getMinutes(), s = d.getSeconds();
  const h12 = (h + 11) % 12 + 1;
  const ap = h < 12 ? "AM" : "PM";
  void lang;
  switch (type) {
    case "datetime":
    case "datetime1":
      return `${M}/${D}/${Y}`;
    case "datetime2":
      return `${days[d.getDay()]}, ${months[M - 1]} ${D}, ${Y}`;
    case "datetime3":
      return `${D} ${months[M - 1]} ${Y}`;
    case "datetime4":
      return `${months[M - 1]} ${D}, ${Y}`;
    case "datetime5":
      return `${D}-${months[M - 1].slice(0, 3)}-${String(Y).slice(2)}`;
    case "datetime6":
      return `${months[M - 1]} ${String(Y).slice(2)}`;
    case "datetime7":
      return `${months[M - 1].slice(0, 3)}-${String(Y).slice(2)}`;
    case "datetime8":
      return `${M}/${D}/${Y} ${h12}:${pad(mi)} ${ap}`;
    case "datetime9":
      return `${M}/${D}/${Y} ${h12}:${pad(mi)}:${pad(s)} ${ap}`;
    case "datetime10":
      return `${h}:${pad(mi)}`;
    case "datetime11":
      return `${h}:${pad(mi)}:${pad(s)}`;
    case "datetime12":
      return `${h12}:${pad(mi)} ${ap}`;
    case "datetime13":
      return `${h12}:${pad(mi)}:${pad(s)} ${ap}`;
    case "datetimeFigureOut":
      return `${M}/${D}/${Y}`;
    default:
      return `${M}/${D}/${Y}`;
  }
}
function parseTextBody(txBody, ctx, o = {}) {
  if (!txBody) return null;
  const ownBody = txBody.child("a:bodyPr");
  let bag = {};
  for (const b of o.bodyChain || []) bag = { ...bag, ...b };
  bag = { ...bag, ...bodyPrBag(ownBody) };
  const body = resolveBodyPr(bag);
  const chain = [...o.chain || []];
  const own = listStyle(txBody.child("a:lstStyle"));
  if (o.fontRef) chain.push(o.fontRef.style);
  if (own) chain.push(own);
  const fontScale = body.autofit.type === "norm" ? body.autofit.fontScale : 1;
  const lnSpcReduction = body.autofit.type === "norm" ? body.autofit.lnSpcReduction : 0;
  const paragraphs = [];
  const numbering = [];
  let paraIndex = 0;
  for (const p of txBody.all("a:p")) {
    const pPr = p.child("a:pPr");
    const own2 = pPrBag(pPr);
    const lvl = Math.max(0, Math.min(8, Number(own2.lvl || 0)));
    const base = levelBag(chain.filter(Boolean), lvl);
    const pb = mergePBags(base, own2);
    const defR = pb.defRPr || {};
    const runOpts = { fontScale, defaultSize: 18 };
    const runs = [];
    const items = flattenRuns(p);
    for (const r of items) {
      if (r.name === "a:br") {
        const rb2 = { ...defR, ...rPrBag(r.child("a:rPr")) };
        runs.push({ kind: "br", style: resolveRunProps(rb2, ctx, runOpts) });
        continue;
      }
      const rb = { ...defR, ...rPrBag(r.child("a:rPr")) };
      const style = resolveRunProps(rb, ctx, runOpts);
      const tNode = r.child("a:t");
      let text = tNode ? decodeOoxmlEscapes(tNode.text) : "";
      let kind = "text";
      let field = null;
      if (r.name === "a:fld") {
        field = r.attr("type", "");
        kind = "field";
        if (field === "slidenum" && o.slideNumber !== void 0) text = String(o.slideNumber);
        else if (field.startsWith("datetime") && o.liveDates) text = formatDateField(field, null, style.lang);
      }
      if (style.sym || isSymbolFont(style.latin)) {
        const font = style.sym || style.latin;
        const mapped = mapSymbolText(text, font);
        if (mapped !== text) style.symbolMapped = true;
        text = mapped;
      }
      const link = rb.hlinkClick ? parseHyperlink(rb.hlinkClick, ctx) : null;
      const hover = rb.hlinkMouseOver ? parseHyperlink(rb.hlinkMouseOver, ctx) : null;
      if (link && !link.useTextColor && (link.url || link.slidePart || link.jump)) {
        const hl = ctx.scheme ? resolveColorNode({ name: "a:schemeClr", attrs: { val: "hlink" }, children: [] }, ctx) : null;
        if (hl) style.fill = { type: "solid", color: hl };
        if (!style.underline) style.underline = "sng";
      }
      runs.push({ kind, text, style, field, link, hover });
    }
    const endBag = { ...defR, ...rPrBag(p.child("a:endParaRPr")) };
    const endStyle = resolveRunProps(endBag, ctx, runOpts);
    const para = {
      index: paraIndex++,
      lvl,
      align: ALGN[pb.algn] || "left",
      marL: emu2px(Number(pb.marL || 0)),
      marR: emu2px(Number(pb.marR || 0)),
      indent: emu2px(Number(pb.indent || 0)),
      rtl: pb.rtl === "1",
      defTab: emu2px(Number(pb.defTabSz || 914400)),
      lnSpc: spacing(pb.lnSpc),
      spcBef: spacing(pb.spcBef),
      spcAft: spacing(pb.spcAft),
      fontAlgn: pb.fontAlgn || "auto",
      eaLnBrk: pb.eaLnBrk !== "0",
      latinLnBrk: pb.latinLnBrk === "1",
      tabs: [],
      bullet: null,
      runs,
      endStyle
    };
    if (para.lnSpc && para.lnSpc.pct !== void 0 && lnSpcReduction) {
      para.lnSpc = { pct: Math.max(0.1, para.lnSpc.pct - lnSpcReduction) };
    } else if (!para.lnSpc && lnSpcReduction) {
      para.lnSpc = { pct: Math.max(0.1, 1 - lnSpcReduction) };
    }
    if (pb.tabLst) {
      for (const t of pb.tabLst.all("a:tab")) para.tabs.push({ pos: emu2px(t.num("pos", 0)), algn: t.attr("algn", "l") });
    }
    const hasText = runs.some((r) => r.kind !== "br" && r.text.length > 0);
    const bu = pb.bu;
    if (bu && bu.name !== "a:buNone" && hasText) {
      const first = runs.find((r) => r.kind !== "br") || { style: endStyle };
      const bullet = { kind: "char", char: "\u2022", font: null, color: null, size: 1, sizePt: null };
      if (bu.name === "a:buChar") {
        bullet.char = bu.attr("char", "\u2022");
      } else if (bu.name === "a:buAutoNum") {
        bullet.kind = "num";
        const scheme = bu.attr("type", "arabicPeriod");
        const startAt = bu.int("startAt", 1);
        const prev = numbering[lvl];
        let n = startAt;
        if (prev && prev.scheme === scheme && prev.startAt === startAt) n = prev.n + 1;
        numbering[lvl] = { scheme, n, startAt };
        bullet.char = autoNumber(scheme, n);
        bullet.scheme = scheme;
        bullet.number = n;
      } else if (bu.name === "a:buBlip") {
        bullet.kind = "image";
        const blip = bu.first("a:blip");
        bullet.image = blip ? ctx.image(blip.attrs["r:embed"]) : null;
        if (!bullet.image) bullet.kind = "char";
      }
      if (pb.buFont && pb.buFont !== "tx") {
        const tf = pb.buFont.attrs.typeface;
        bullet.font = ctx.theme ? ctx.theme.font(tf) : tf;
      } else {
        bullet.font = first.style.latin;
      }
      if (bullet.kind === "char" && isSymbolFont(bullet.font)) bullet.char = mapSymbolText(bullet.char, bullet.font);
      if (pb.buClr && pb.buClr !== "tx") bullet.color = colorFrom(pb.buClr, ctx);
      else bullet.color = first.style.fill && first.style.fill.type === "solid" ? first.style.fill.color : null;
      bullet.fill = bullet.color ? null : first.style.fill;
      if (pb.buSz && pb.buSz !== "tx") {
        if (pb.buSz.local === "buSzPct") bullet.size = pct(pb.buSz.attrs.val, 1);
        else bullet.sizePt = pb.buSz.num("val", 1200) / 100 * fontScale;
      }
      bullet.baseSize = first.style.size;
      bullet.bold = first.style.bold;
      para.bullet = bullet;
    }
    if (!(para.bullet && para.bullet.kind === "num")) {
      if (hasText) for (let k = lvl; k < 9; k++) numbering[k] = void 0;
    } else {
      for (let k = lvl + 1; k < 9; k++) numbering[k] = void 0;
    }
    paragraphs.push(para);
  }
  return { body, paragraphs };
}
function flattenRuns(p) {
  const out = [];
  for (const c of p.children) {
    if (c.name === "a:r" || c.name === "a:br" || c.name === "a:fld") out.push(c);
    else if (c.name === "mc:AlternateContent") {
      const fb = c.child("mc:Fallback");
      if (fb) {
        for (const x of fb.children) if (x.name === "a:r" || x.name === "a:br" || x.name === "a:fld") out.push(x);
      }
    } else if (c.name === "a14:m") {
      const t = c.textContent();
      if (t) out.push({ name: "a:r", child: (n) => n === "a:t" ? { text: t } : null, attrs: {}, children: [] });
    }
  }
  return out;
}
function hasVisibleText(tb) {
  if (!tb) return false;
  return tb.paragraphs.some((p) => p.runs.some((r) => r.kind !== "br" && r.text.trim().length));
}
function fontRefInfo(styleNode, ctx) {
  const fr = styleNode && styleNode.child("a:fontRef");
  if (!fr) return null;
  const idx = fr.attr("idx", "none");
  const font = idx === "none" ? null : idx === "major" ? "+mj-lt" : "+mn-lt";
  const colorNode = fr.children.find((c) => COLOR_NODES.has(c.name));
  const color = colorNode ? resolveColorNode(colorNode, ctx) : null;
  const defRPr = {};
  if (font) {
    defRPr.latin = font;
    defRPr.ea = idx === "major" ? "+mj-ea" : "+mn-ea";
    defRPr.cs = idx === "major" ? "+mj-cs" : "+mn-cs";
  }
  if (colorNode) defRPr.fill = { name: "a:solidFill", local: "solidFill", attrs: {}, children: [colorNode], child() {
    return null;
  }, all() {
    return [];
  } };
  return { font, color, style: { def: { defRPr }, lvls: [] } };
}

// src/pptx/theme.js
var SLOTS = ["dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"];
var DEFAULT_SCHEME = {
  dk1: hexToRgb("000000"),
  lt1: hexToRgb("FFFFFF"),
  dk2: hexToRgb("44546A"),
  lt2: hexToRgb("E7E6E6"),
  accent1: hexToRgb("4472C4"),
  accent2: hexToRgb("ED7D31"),
  accent3: hexToRgb("A5A5A5"),
  accent4: hexToRgb("FFC000"),
  accent5: hexToRgb("5B9BD5"),
  accent6: hexToRgb("70AD47"),
  hlink: hexToRgb("0563C1"),
  folHlink: hexToRgb("954F72")
};
function parseFontCollection(node2) {
  const out = { latin: "", ea: "", cs: "", scripts: {} };
  if (!node2) return out;
  for (const c of node2.children) {
    if (c.name === "a:latin") out.latin = c.attrs.typeface || "";
    else if (c.name === "a:ea") out.ea = c.attrs.typeface || "";
    else if (c.name === "a:cs") out.cs = c.attrs.typeface || "";
    else if (c.name === "a:font" && c.attrs.script) out.scripts[c.attrs.script] = c.attrs.typeface || "";
  }
  return out;
}
function parseColorScheme(node2, base = DEFAULT_SCHEME) {
  const scheme = { ...base };
  if (!node2) return scheme;
  for (const slot of SLOTS) {
    const n = node2.child("a:" + slot);
    if (!n) continue;
    const c = n.children.find((x) => COLOR_NODES.has(x.name));
    if (c) scheme[slot] = resolveColorNode(c, { scheme: {}, clrMap: {} });
  }
  return scheme;
}
var Theme = class {
  /** @param {import('../util/xml.js').XNode|null} root a:theme element */
  constructor(root, partName) {
    this.partName = partName || null;
    this.name = root ? root.attr("name", "") : "";
    const el = root ? root.child("a:themeElements") : null;
    this.colorScheme = parseColorScheme(el && el.child("a:clrScheme"));
    const fs = el && el.child("a:fontScheme");
    this.majorFont = parseFontCollection(fs && fs.child("a:majorFont"));
    this.minorFont = parseFontCollection(fs && fs.child("a:minorFont"));
    if (!this.majorFont.latin) this.majorFont.latin = "Calibri Light";
    if (!this.minorFont.latin) this.minorFont.latin = "Calibri";
    const fmt2 = el && el.child("a:fmtScheme");
    const list = (name) => {
      const n = fmt2 && fmt2.child(name);
      return n ? n.children.slice() : [];
    };
    this.fillStyles = list("a:fillStyleLst");
    this.lineStyles = list("a:lnStyleLst");
    this.effectStyles = list("a:effectStyleLst");
    this.bgFillStyles = list("a:bgFillStyleLst");
    this.objectDefaults = root ? root.child("a:objectDefaults") : null;
  }
  /** Resolve a theme font reference like "+mj-lt" or "+mn-ea". */
  font(ref, lang) {
    if (!ref || ref[0] !== "+") return ref;
    const coll = ref.startsWith("+mj") ? this.majorFont : this.minorFont;
    const kind = ref.slice(4);
    let name = kind === "ea" ? coll.ea : kind === "cs" ? coll.cs : coll.latin;
    if (!name && lang) {
      const script = scriptForLang(lang);
      if (script && coll.scripts[script]) name = coll.scripts[script];
    }
    return name || coll.latin;
  }
  /** Font for a theme font collection index ("major" / "minor"). */
  fontByIdx(idx, kind = "latin") {
    const coll = idx === "major" ? this.majorFont : idx === "minor" ? this.minorFont : null;
    if (!coll) return null;
    return coll[kind] || coll.latin;
  }
};
function scriptForLang(lang) {
  const l = lang.toLowerCase();
  if (l.startsWith("ja")) return "Jpan";
  if (l.startsWith("ko")) return "Hang";
  if (l === "zh-cn" || l === "zh-sg" || l.startsWith("zh-hans")) return "Hans";
  if (l.startsWith("zh")) return "Hant";
  if (l.startsWith("ar")) return "Arab";
  if (l.startsWith("he")) return "Hebr";
  if (l.startsWith("th")) return "Thai";
  if (l.startsWith("ru") || l.startsWith("uk") || l.startsWith("bg")) return "Cyrl";
  if (l.startsWith("el")) return "Grek";
  if (l.startsWith("hi")) return "Deva";
  return null;
}

// src/geometry/presets.js
var PRESETS = { "accentBorderCallout1": { "av": "adj1 val 18750;adj2 val -8333;adj3 val 112500;adj4 val -38333", "gd": "y1 */ h adj1 100000;x1 */ w adj2 100000;y2 */ h adj3 100000;x2 */ w adj4 100000", "rect": "l t r b", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 1 0|M l t|L r t|L r b|L l b|Z", "0 0 none 1 0|M x1 t|Z|L x1 b", "0 0 none 1 0|M x1 y1|L x2 y2"] }, "accentBorderCallout2": { "av": "adj1 val 18750;adj2 val -8333;adj3 val 18750;adj4 val -16667;adj5 val 112500;adj6 val -46667", "gd": "y1 */ h adj1 100000;x1 */ w adj2 100000;y2 */ h adj3 100000;x2 */ w adj4 100000;y3 */ h adj5 100000;x3 */ w adj6 100000", "rect": "l t r b", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 1 0|M l t|L r t|L r b|L l b|Z", "0 0 none 1 0|M x1 t|Z|L x1 b", "0 0 none 1 0|M x1 y1|L x2 y2|L x3 y3"] }, "accentBorderCallout3": { "av": "adj1 val 18750;adj2 val -8333;adj3 val 18750;adj4 val -16667;adj5 val 100000;adj6 val -16667;adj7 val 112963;adj8 val -8333", "gd": "y1 */ h adj1 100000;x1 */ w adj2 100000;y2 */ h adj3 100000;x2 */ w adj4 100000;y3 */ h adj5 100000;x3 */ w adj6 100000;y4 */ h adj7 100000;x4 */ w adj8 100000", "rect": "l t r b", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 1 0|M l t|L r t|L r b|L l b|Z", "0 0 none 1 0|M x1 t|Z|L x1 b", "0 0 none 1 0|M x1 y1|L x2 y2|L x3 y3|L x4 y4"] }, "accentCallout1": { "av": "adj1 val 18750;adj2 val -8333;adj3 val 112500;adj4 val -38333", "gd": "y1 */ h adj1 100000;x1 */ w adj2 100000;y2 */ h adj3 100000;x2 */ w adj4 100000", "rect": "l t r b", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 0 0|M l t|L r t|L r b|L l b|Z", "0 0 none 1 0|M x1 t|Z|L x1 b", "0 0 none 1 0|M x1 y1|L x2 y2"] }, "accentCallout2": { "av": "adj1 val 18750;adj2 val -8333;adj3 val 18750;adj4 val -16667;adj5 val 112500;adj6 val -46667", "gd": "y1 */ h adj1 100000;x1 */ w adj2 100000;y2 */ h adj3 100000;x2 */ w adj4 100000;y3 */ h adj5 100000;x3 */ w adj6 100000", "rect": "l t r b", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 0 0|M l t|L r t|L r b|L l b|Z", "0 0 none 1 0|M x1 t|Z|L x1 b", "0 0 none 1 0|M x1 y1|L x2 y2|L x3 y3"] }, "accentCallout3": { "av": "adj1 val 18750;adj2 val -8333;adj3 val 18750;adj4 val -16667;adj5 val 100000;adj6 val -16667;adj7 val 112963;adj8 val -8333", "gd": "y1 */ h adj1 100000;x1 */ w adj2 100000;y2 */ h adj3 100000;x2 */ w adj4 100000;y3 */ h adj5 100000;x3 */ w adj6 100000;y4 */ h adj7 100000;x4 */ w adj8 100000", "rect": "l t r b", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 0 0|M l t|L r t|L r b|L l b|Z", "0 0 none 1 0|M x1 t|Z|L x1 b", "0 0 none 1 0|M x1 y1|L x2 y2|L x3 y3|L x4 y4"] }, "actionButtonBackPrevious": { "gd": "dx2 */ ss 3 8;g9 +- vc 0 dx2;g10 +- vc dx2 0;g11 +- hc 0 dx2;g12 +- hc dx2 0", "rect": "l t r b", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 0 0|M l t|L r t|L r b|L l b|Z|M g11 vc|L g12 g9|L g12 g10|Z", "0 0 darken 0 0|M g11 vc|L g12 g9|L g12 g10|Z", "0 0 none 1 0|M g11 vc|L g12 g9|L g12 g10|Z", "0 0 none 1 1|M l t|L r t|L r b|L l b|Z"] }, "actionButtonBeginning": { "gd": "dx2 */ ss 3 8;g9 +- vc 0 dx2;g10 +- vc dx2 0;g11 +- hc 0 dx2;g12 +- hc dx2 0;g13 */ ss 3 4;g14 */ g13 1 8;g15 */ g13 1 4;g16 +- g11 g14 0;g17 +- g11 g15 0", "rect": "l t r b", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 0 0|M l t|L r t|L r b|L l b|Z|M g17 vc|L g12 g9|L g12 g10|Z|M g16 g9|L g11 g9|L g11 g10|L g16 g10|Z", "0 0 darken 0 0|M g17 vc|L g12 g9|L g12 g10|Z|M g16 g9|L g11 g9|L g11 g10|L g16 g10|Z", "0 0 none 1 0|M g17 vc|L g12 g9|L g12 g10|Z|M g16 g9|L g16 g10|L g11 g10|L g11 g9|Z", "0 0 none 1 1|M l t|L r t|L r b|L l b|Z"] }, "actionButtonBlank": { "rect": "l t r b", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 1 1|M l t|L r t|L r b|L l b|Z"] }, "actionButtonDocument": { "gd": "dx2 */ ss 3 8;g9 +- vc 0 dx2;g10 +- vc dx2 0;dx1 */ ss 9 32;g11 +- hc 0 dx1;g12 +- hc dx1 0;g13 */ ss 3 16;g14 +- g12 0 g13;g15 +- g9 g13 0", "rect": "l t r b", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 0 0|M l t|L r t|L r b|L l b|Z|M g11 g9|L g14 g9|L g12 g15|L g12 g10|L g11 g10|Z", "0 0 darkenLess 0 0|M g11 g9|L g14 g9|L g14 g15|L g12 g15|L g12 g10|L g11 g10|Z", "0 0 darken 0 0|M g14 g9|L g14 g15|L g12 g15|Z", "0 0 none 1 0|M g11 g9|L g14 g9|L g12 g15|L g12 g10|L g11 g10|Z|M g12 g15|L g14 g15|L g14 g9", "0 0 none 1 1|M l t|L r t|L r b|L l b|Z"] }, "actionButtonEnd": { "gd": "dx2 */ ss 3 8;g9 +- vc 0 dx2;g10 +- vc dx2 0;g11 +- hc 0 dx2;g12 +- hc dx2 0;g13 */ ss 3 4;g14 */ g13 3 4;g15 */ g13 7 8;g16 +- g11 g14 0;g17 +- g11 g15 0", "rect": "l t r b", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 0 0|M l t|L r t|L r b|L l b|Z|M g16 vc|L g11 g9|L g11 g10|Z|M g17 g9|L g12 g9|L g12 g10|L g17 g10|Z", "0 0 darken 0 0|M g16 vc|L g11 g9|L g11 g10|Z|M g17 g9|L g12 g9|L g12 g10|L g17 g10|Z", "0 0 none 1 0|M g16 vc|L g11 g10|L g11 g9|Z|M g17 g9|L g12 g9|L g12 g10|L g17 g10|Z", "0 0 none 1 1|M l t|L r t|L r b|L l b|Z"] }, "actionButtonForwardNext": { "gd": "dx2 */ ss 3 8;g9 +- vc 0 dx2;g10 +- vc dx2 0;g11 +- hc 0 dx2;g12 +- hc dx2 0", "rect": "l t r b", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 0 0|M l t|L r t|L r b|L l b|Z|M g12 vc|L g11 g9|L g11 g10|Z", "0 0 darken 0 0|M g12 vc|L g11 g9|L g11 g10|Z", "0 0 none 1 0|M g12 vc|L g11 g10|L g11 g9|Z", "0 0 none 1 1|M l t|L r t|L r b|L l b|Z"] }, "actionButtonHelp": { "gd": "dx2 */ ss 3 8;g9 +- vc 0 dx2;g11 +- hc 0 dx2;g13 */ ss 3 4;g14 */ g13 1 7;g15 */ g13 3 14;g16 */ g13 2 7;g19 */ g13 3 7;g20 */ g13 4 7;g21 */ g13 17 28;g23 */ g13 21 28;g24 */ g13 11 14;g27 +- g9 g16 0;g29 +- g9 g21 0;g30 +- g9 g23 0;g31 +- g9 g24 0;g33 +- g11 g15 0;g36 +- g11 g19 0;g37 +- g11 g20 0;g41 */ g13 1 14;g42 */ g13 3 28", "rect": "l t r b", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 0 0|M l t|L r t|L r b|L l b|Z|M g33 g27|A g16 g16 cd2 cd2|A g14 g15 0 cd4|A g41 g42 3cd4 -5400000|L g37 g30|L g36 g30|L g36 g29|A g14 g15 cd2 cd4|A g41 g42 cd4 -5400000|A g14 g14 0 -10800000|Z|M hc g31|A g42 g42 3cd4 21600000|Z", "0 0 darken 0 0|M g33 g27|A g16 g16 cd2 cd2|A g14 g15 0 cd4|A g41 g42 3cd4 -5400000|L g37 g30|L g36 g30|L g36 g29|A g14 g15 cd2 cd4|A g41 g42 cd4 -5400000|A g14 g14 0 -10800000|Z|M hc g31|A g42 g42 3cd4 21600000|Z", "0 0 none 1 0|M g33 g27|A g16 g16 cd2 cd2|A g14 g15 0 cd4|A g41 g42 3cd4 -5400000|L g37 g30|L g36 g30|L g36 g29|A g14 g15 cd2 cd4|A g41 g42 cd4 -5400000|A g14 g14 0 -10800000|Z|M hc g31|A g42 g42 3cd4 21600000|Z", "0 0 none 1 1|M l t|L r t|L r b|L l b|Z"] }, "actionButtonHome": { "gd": "dx2 */ ss 3 8;g9 +- vc 0 dx2;g10 +- vc dx2 0;g11 +- hc 0 dx2;g12 +- hc dx2 0;g13 */ ss 3 4;g14 */ g13 1 16;g15 */ g13 1 8;g16 */ g13 3 16;g17 */ g13 5 16;g18 */ g13 7 16;g19 */ g13 9 16;g20 */ g13 11 16;g21 */ g13 3 4;g22 */ g13 13 16;g23 */ g13 7 8;g24 +- g9 g14 0;g25 +- g9 g16 0;g26 +- g9 g17 0;g27 +- g9 g21 0;g28 +- g11 g15 0;g29 +- g11 g18 0;g30 +- g11 g19 0;g31 +- g11 g20 0;g32 +- g11 g22 0;g33 +- g11 g23 0", "rect": "l t r b", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 0 0|M l t|L r t|L r b|L l b|Z|M hc g9|L g11 vc|L g28 vc|L g28 g10|L g33 g10|L g33 vc|L g12 vc|L g32 g26|L g32 g24|L g31 g24|L g31 g25|Z", "0 0 darkenLess 0 0|M g32 g26|L g32 g24|L g31 g24|L g31 g25|Z|M g28 vc|L g28 g10|L g29 g10|L g29 g27|L g30 g27|L g30 g10|L g33 g10|L g33 vc|Z", "0 0 darken 0 0|M hc g9|L g11 vc|L g12 vc|Z|M g29 g27|L g30 g27|L g30 g10|L g29 g10|Z", "0 0 none 1 0|M hc g9|L g31 g25|L g31 g24|L g32 g24|L g32 g26|L g12 vc|L g33 vc|L g33 g10|L g28 g10|L g28 vc|L g11 vc|Z|M g31 g25|L g32 g26|M g33 vc|L g28 vc|M g29 g10|L g29 g27|L g30 g27|L g30 g10", "0 0 none 1 1|M l t|L r t|L r b|L l b|Z"] }, "actionButtonInformation": { "gd": "dx2 */ ss 3 8;g9 +- vc 0 dx2;g11 +- hc 0 dx2;g13 */ ss 3 4;g14 */ g13 1 32;g17 */ g13 5 16;g18 */ g13 3 8;g19 */ g13 13 32;g20 */ g13 19 32;g22 */ g13 11 16;g23 */ g13 13 16;g24 */ g13 7 8;g25 +- g9 g14 0;g28 +- g9 g17 0;g29 +- g9 g18 0;g30 +- g9 g23 0;g31 +- g9 g24 0;g32 +- g11 g17 0;g34 +- g11 g19 0;g35 +- g11 g20 0;g37 +- g11 g22 0;g38 */ g13 3 32", "rect": "l t r b", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 0 0|M l t|L r t|L r b|L l b|Z|M hc g9|A dx2 dx2 3cd4 21600000|Z", "0 0 darken 0 0|M hc g9|A dx2 dx2 3cd4 21600000|Z|M hc g25|A g38 g38 3cd4 21600000|M g32 g28|L g32 g29|L g34 g29|L g34 g30|L g32 g30|L g32 g31|L g37 g31|L g37 g30|L g35 g30|L g35 g28|Z", "0 0 lighten 0 0|M hc g25|A g38 g38 3cd4 21600000|M g32 g28|L g35 g28|L g35 g30|L g37 g30|L g37 g31|L g32 g31|L g32 g30|L g34 g30|L g34 g29|L g32 g29|Z", "0 0 none 1 0|M hc g9|A dx2 dx2 3cd4 21600000|Z|M hc g25|A g38 g38 3cd4 21600000|M g32 g28|L g35 g28|L g35 g30|L g37 g30|L g37 g31|L g32 g31|L g32 g30|L g34 g30|L g34 g29|L g32 g29|Z", "0 0 none 1 1|M l t|L r t|L r b|L l b|Z"] }, "actionButtonMovie": { "gd": "dx2 */ ss 3 8;g9 +- vc 0 dx2;g10 +- vc dx2 0;g11 +- hc 0 dx2;g12 +- hc dx2 0;g13 */ ss 3 4;g14 */ g13 1455 21600;g15 */ g13 1905 21600;g16 */ g13 2325 21600;g17 */ g13 16155 21600;g18 */ g13 17010 21600;g19 */ g13 19335 21600;g20 */ g13 19725 21600;g21 */ g13 20595 21600;g22 */ g13 5280 21600;g23 */ g13 5730 21600;g24 */ g13 6630 21600;g25 */ g13 7492 21600;g26 */ g13 9067 21600;g27 */ g13 9555 21600;g28 */ g13 13342 21600;g29 */ g13 14580 21600;g30 */ g13 15592 21600;g31 +- g11 g14 0;g32 +- g11 g15 0;g33 +- g11 g16 0;g34 +- g11 g17 0;g35 +- g11 g18 0;g36 +- g11 g19 0;g37 +- g11 g20 0;g38 +- g11 g21 0;g39 +- g9 g22 0;g40 +- g9 g23 0;g41 +- g9 g24 0;g42 +- g9 g25 0;g43 +- g9 g26 0;g44 +- g9 g27 0;g45 +- g9 g28 0;g46 +- g9 g29 0;g47 +- g9 g30 0;g48 +- g9 g31 0", "rect": "l t r b", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 0 0|M l t|L r t|L r b|L l b|Z|M g11 g39|L g11 g44|L g31 g44|L g32 g43|L g33 g43|L g33 g47|L g35 g47|L g35 g45|L g36 g45|L g38 g46|L g12 g46|L g12 g41|L g38 g41|L g37 g42|L g35 g42|L g35 g41|L g34 g40|L g32 g40|L g31 g39|Z", "0 0 darken 0 0|M g11 g39|L g11 g44|L g31 g44|L g32 g43|L g33 g43|L g33 g47|L g35 g47|L g35 g45|L g36 g45|L g38 g46|L g12 g46|L g12 g41|L g38 g41|L g37 g42|L g35 g42|L g35 g41|L g34 g40|L g32 g40|L g31 g39|Z", "0 0 none 1 0|M g11 g39|L g31 g39|L g32 g40|L g34 g40|L g35 g41|L g35 g42|L g37 g42|L g38 g41|L g12 g41|L g12 g46|L g38 g46|L g36 g45|L g35 g45|L g35 g47|L g33 g47|L g33 g43|L g32 g43|L g31 g44|L g11 g44|Z", "0 0 none 1 1|M l t|L r t|L r b|L l b|Z"] }, "actionButtonReturn": { "gd": "dx2 */ ss 3 8;g9 +- vc 0 dx2;g10 +- vc dx2 0;g11 +- hc 0 dx2;g12 +- hc dx2 0;g13 */ ss 3 4;g14 */ g13 7 8;g15 */ g13 3 4;g16 */ g13 5 8;g17 */ g13 3 8;g18 */ g13 1 4;g19 +- g9 g15 0;g20 +- g9 g16 0;g21 +- g9 g18 0;g22 +- g11 g14 0;g23 +- g11 g15 0;g24 +- g11 g16 0;g25 +- g11 g17 0;g26 +- g11 g18 0;g27 */ g13 1 8", "rect": "l t r b", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 0 0|M l t|L r t|L r b|L l b|Z|M g12 g21|L g23 g9|L hc g21|L g24 g21|L g24 g20|A g27 g27 0 cd4|L g25 g19|A g27 g27 cd4 cd4|L g26 g21|L g11 g21|L g11 g20|A g17 g17 cd2 -5400000|L hc g10|A g17 g17 cd4 -5400000|L g22 g21|Z", "0 0 darken 0 0|M g12 g21|L g23 g9|L hc g21|L g24 g21|L g24 g20|A g27 g27 0 cd4|L g25 g19|A g27 g27 cd4 cd4|L g26 g21|L g11 g21|L g11 g20|A g17 g17 cd2 -5400000|L hc g10|A g17 g17 cd4 -5400000|L g22 g21|Z", "0 0 none 1 0|M g12 g21|L g22 g21|L g22 g20|A g17 g17 0 cd4|L g25 g10|A g17 g17 cd4 cd4|L g11 g21|L g26 g21|L g26 g20|A g27 g27 cd2 -5400000|L hc g19|A g27 g27 cd4 -5400000|L g24 g21|L hc g21|L g23 g9|Z", "0 0 none 1 1|M l t|L r t|L r b|L l b|Z"] }, "actionButtonSound": { "gd": "dx2 */ ss 3 8;g9 +- vc 0 dx2;g10 +- vc dx2 0;g11 +- hc 0 dx2;g12 +- hc dx2 0;g13 */ ss 3 4;g14 */ g13 1 8;g15 */ g13 5 16;g16 */ g13 5 8;g17 */ g13 11 16;g18 */ g13 3 4;g19 */ g13 7 8;g20 +- g9 g14 0;g21 +- g9 g15 0;g22 +- g9 g17 0;g23 +- g9 g19 0;g24 +- g11 g15 0;g25 +- g11 g16 0;g26 +- g11 g18 0", "rect": "l t r b", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 0 0|M l t|L r t|L r b|L l b|Z|M g11 g21|L g11 g22|L g24 g22|L g25 g10|L g25 g9|L g24 g21|Z", "0 0 darken 0 0|M g11 g21|L g11 g22|L g24 g22|L g25 g10|L g25 g9|L g24 g21|Z", "0 0 none 1 0|M g11 g21|L g24 g21|L g25 g9|L g25 g10|L g24 g22|L g11 g22|Z|M g26 g21|L g12 g20|M g26 vc|L g12 vc|M g26 g22|L g12 g23", "0 0 none 1 1|M l t|L r t|L r b|L l b|Z"] }, "arc": { "av": "adj1 val 16200000;adj2 val 0", "gd": "stAng pin 0 adj1 21599999;enAng pin 0 adj2 21599999;sw11 +- enAng 0 stAng;sw12 +- sw11 21600000 0;swAng ?: sw11 sw11 sw12;wt1 sin wd2 stAng;ht1 cos hd2 stAng;dx1 cat2 wd2 ht1 wt1;dy1 sat2 hd2 ht1 wt1;wt2 sin wd2 enAng;ht2 cos hd2 enAng;dx2 cat2 wd2 ht2 wt2;dy2 sat2 hd2 ht2 wt2;x1 +- hc dx1 0;y1 +- vc dy1 0;x2 +- hc dx2 0;y2 +- vc dy2 0;sw0 +- 21600000 0 stAng;da1 +- swAng 0 sw0;g1 max x1 x2;ir ?: da1 r g1;sw1 +- cd4 0 stAng;sw2 +- 27000000 0 stAng;sw3 ?: sw1 sw1 sw2;da2 +- swAng 0 sw3;g5 max y1 y2;ib ?: da2 b g5;sw4 +- cd2 0 stAng;sw5 +- 32400000 0 stAng;sw6 ?: sw4 sw4 sw5;da3 +- swAng 0 sw6;g9 min x1 x2;il ?: da3 l g9;sw7 +- 3cd4 0 stAng;sw8 +- 37800000 0 stAng;sw9 ?: sw7 sw7 sw8;da4 +- swAng 0 sw9;g13 min y1 y2;it ?: da4 t g13;cang1 +- stAng 0 cd4;cang2 +- enAng cd4 0;cang3 +/ cang1 cang2 2", "rect": "il it ir ib", "cxn": "cang1 x1 y1;cang3 hc vc;cang2 x2 y2", "path": ["0 0 norm 0 0|M x1 y1|A wd2 hd2 stAng swAng|L hc vc|Z", "0 0 none 1 1|M x1 y1|A wd2 hd2 stAng swAng"] }, "bentArrow": { "av": "adj1 val 25000;adj2 val 25000;adj3 val 25000;adj4 val 43750", "gd": "a2 pin 0 adj2 50000;maxAdj1 */ a2 2 1;a1 pin 0 adj1 maxAdj1;a3 pin 0 adj3 50000;th */ ss a1 100000;aw2 */ ss a2 100000;th2 */ th 1 2;dh2 +- aw2 0 th2;ah */ ss a3 100000;bw +- r 0 ah;bh +- b 0 dh2;bs min bw bh;maxAdj4 */ 100000 bs ss;a4 pin 0 adj4 maxAdj4;bd */ ss a4 100000;bd3 +- bd 0 th;bd2 max bd3 0;x3 +- th bd2 0;x4 +- r 0 ah;y3 +- dh2 th 0;y4 +- y3 dh2 0;y5 +- dh2 bd 0;y6 +- y3 bd2 0", "rect": "l t r b", "cxn": "3cd4 x4 t;cd4 x4 y4;cd4 th2 b;0 r aw2", "path": ["0 0 norm 1 1|M l b|L l y5|A bd bd cd2 cd4|L x4 dh2|L x4 t|L r aw2|L x4 y4|L x4 y3|L x3 y3|A bd2 bd2 3cd4 -5400000|L th b|Z"] }, "bentConnector2": { "rect": "l t r b", "path": ["0 0 none 1 1|M l t|L r t|L r b"] }, "bentConnector3": { "av": "adj1 val 50000", "gd": "x1 */ w adj1 100000", "rect": "l t r b", "path": ["0 0 none 1 1|M l t|L x1 t|L x1 b|L r b"] }, "bentConnector4": { "av": "adj1 val 50000;adj2 val 50000", "gd": "x1 */ w adj1 100000;x2 +/ x1 r 2;y2 */ h adj2 100000;y1 +/ t y2 2", "rect": "l t r b", "path": ["0 0 none 1 1|M l t|L x1 t|L x1 y2|L r y2|L r b"] }, "bentConnector5": { "av": "adj1 val 50000;adj2 val 50000;adj3 val 50000", "gd": "x1 */ w adj1 100000;x3 */ w adj3 100000;x2 +/ x1 x3 2;y2 */ h adj2 100000;y1 +/ t y2 2;y3 +/ b y2 2", "rect": "l t r b", "path": ["0 0 none 1 1|M l t|L x1 t|L x1 y2|L x3 y2|L x3 b|L r b"] }, "bentUpArrow": { "av": "adj1 val 25000;adj2 val 25000;adj3 val 25000", "gd": "a1 pin 0 adj1 50000;a2 pin 0 adj2 50000;a3 pin 0 adj3 50000;y1 */ ss a3 100000;dx1 */ ss a2 50000;x1 +- r 0 dx1;dx3 */ ss a2 100000;x3 +- r 0 dx3;dx2 */ ss a1 200000;x2 +- x3 0 dx2;x4 +- x3 dx2 0;dy2 */ ss a1 100000;y2 +- b 0 dy2;x0 */ x4 1 2;y3 +/ y2 b 2;y15 +/ y1 b 2", "rect": "l y2 x4 b", "cxn": "3cd4 x3 t;cd2 x1 y1;cd2 l y3;cd4 x0 b;0 x4 y15;0 r y1", "path": ["0 0 norm 1 1|M l y2|L x2 y2|L x2 y1|L x1 y1|L x3 t|L r y1|L x4 y1|L x4 b|L l b|Z"] }, "bevel": { "av": "adj val 12500", "gd": "a pin 0 adj 50000;x1 */ ss a 100000;x2 +- r 0 x1;y2 +- b 0 x1", "rect": "x1 x1 x2 y2", "cxn": "0 r vc;0 x2 vc;cd4 hc b;cd4 hc y2;cd2 l vc;cd2 x1 vc;3cd4 hc t;3cd4 hc x1", "path": ["0 0 norm 0 0|M x1 x1|L x2 x1|L x2 y2|L x1 y2|Z", "0 0 lightenLess 0 0|M l t|L r t|L x2 x1|L x1 x1|Z", "0 0 darkenLess 0 0|M l b|L x1 y2|L x2 y2|L r b|Z", "0 0 lighten 0 0|M l t|L x1 x1|L x1 y2|L l b|Z", "0 0 darken 0 0|M r t|L r b|L x2 y2|L x2 x1|Z", "0 0 none 1 0|M l t|L r t|L r b|L l b|Z|M x1 x1|L x2 x1|L x2 y2|L x1 y2|Z|M l t|L x1 x1|M l b|L x1 y2|M r t|L x2 x1|M r b|L x2 y2"] }, "blockArc": { "av": "adj1 val 10800000;adj2 val 0;adj3 val 25000", "gd": "stAng pin 0 adj1 21599999;istAng pin 0 adj2 21599999;a3 pin 0 adj3 50000;sw11 +- istAng 0 stAng;sw12 +- sw11 21600000 0;swAng ?: sw11 sw11 sw12;iswAng +- 0 0 swAng;wt1 sin wd2 stAng;ht1 cos hd2 stAng;wt3 sin wd2 istAng;ht3 cos hd2 istAng;dx1 cat2 wd2 ht1 wt1;dy1 sat2 hd2 ht1 wt1;dx3 cat2 wd2 ht3 wt3;dy3 sat2 hd2 ht3 wt3;x1 +- hc dx1 0;y1 +- vc dy1 0;x3 +- hc dx3 0;y3 +- vc dy3 0;dr */ ss a3 100000;iwd2 +- wd2 0 dr;ihd2 +- hd2 0 dr;wt2 sin iwd2 istAng;ht2 cos ihd2 istAng;wt4 sin iwd2 stAng;ht4 cos ihd2 stAng;dx2 cat2 iwd2 ht2 wt2;dy2 sat2 ihd2 ht2 wt2;dx4 cat2 iwd2 ht4 wt4;dy4 sat2 ihd2 ht4 wt4;x2 +- hc dx2 0;y2 +- vc dy2 0;x4 +- hc dx4 0;y4 +- vc dy4 0;sw0 +- 21600000 0 stAng;da1 +- swAng 0 sw0;g1 max x1 x2;g2 max x3 x4;g3 max g1 g2;ir ?: da1 r g3;sw1 +- cd4 0 stAng;sw2 +- 27000000 0 stAng;sw3 ?: sw1 sw1 sw2;da2 +- swAng 0 sw3;g5 max y1 y2;g6 max y3 y4;g7 max g5 g6;ib ?: da2 b g7;sw4 +- cd2 0 stAng;sw5 +- 32400000 0 stAng;sw6 ?: sw4 sw4 sw5;da3 +- swAng 0 sw6;g9 min x1 x2;g10 min x3 x4;g11 min g9 g10;il ?: da3 l g11;sw7 +- 3cd4 0 stAng;sw8 +- 37800000 0 stAng;sw9 ?: sw7 sw7 sw8;da4 +- swAng 0 sw9;g13 min y1 y2;g14 min y3 y4;g15 min g13 g14;it ?: da4 t g15;x5 +/ x1 x4 2;y5 +/ y1 y4 2;x6 +/ x3 x2 2;y6 +/ y3 y2 2;cang1 +- stAng 0 cd4;cang2 +- istAng cd4 0;cang3 +/ cang1 cang2 2", "rect": "il it ir ib", "cxn": "cang1 x5 y5;cang2 x6 y6;cang3 hc vc", "path": ["0 0 norm 1 1|M x1 y1|A wd2 hd2 stAng swAng|L x2 y2|A iwd2 ihd2 istAng iswAng|Z"] }, "borderCallout1": { "av": "adj1 val 18750;adj2 val -8333;adj3 val 112500;adj4 val -38333", "gd": "y1 */ h adj1 100000;x1 */ w adj2 100000;y2 */ h adj3 100000;x2 */ w adj4 100000", "rect": "l t r b", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 1 0|M l t|L r t|L r b|L l b|Z", "0 0 none 1 0|M x1 y1|L x2 y2"] }, "borderCallout2": { "av": "adj1 val 18750;adj2 val -8333;adj3 val 18750;adj4 val -16667;adj5 val 112500;adj6 val -46667", "gd": "y1 */ h adj1 100000;x1 */ w adj2 100000;y2 */ h adj3 100000;x2 */ w adj4 100000;y3 */ h adj5 100000;x3 */ w adj6 100000", "rect": "l t r b", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 1 0|M l t|L r t|L r b|L l b|Z", "0 0 none 1 0|M x1 y1|L x2 y2|L x3 y3"] }, "borderCallout3": { "av": "adj1 val 18750;adj2 val -8333;adj3 val 18750;adj4 val -16667;adj5 val 100000;adj6 val -16667;adj7 val 112963;adj8 val -8333", "gd": "y1 */ h adj1 100000;x1 */ w adj2 100000;y2 */ h adj3 100000;x2 */ w adj4 100000;y3 */ h adj5 100000;x3 */ w adj6 100000;y4 */ h adj7 100000;x4 */ w adj8 100000", "rect": "l t r b", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 1 0|M l t|L r t|L r b|L l b|Z", "0 0 none 1 0|M x1 y1|L x2 y2|L x3 y3|L x4 y4"] }, "bracePair": { "av": "adj val 8333", "gd": "a pin 0 adj 25000;x1 */ ss a 100000;x2 */ ss a 50000;x3 +- r 0 x2;x4 +- r 0 x1;y2 +- vc 0 x1;y3 +- vc x1 0;y4 +- b 0 x1;it */ x1 29289 100000;il +- x1 it 0;ir +- r 0 il;ib +- b 0 it", "rect": "il il ir ib", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["0 0 norm 0 0|M x2 b|A x1 x1 cd4 cd4|L x1 y3|A x1 x1 0 -5400000|A x1 x1 cd4 -5400000|L x1 x1|A x1 x1 cd2 cd4|L x3 t|A x1 x1 3cd4 cd4|L x4 y2|A x1 x1 cd2 -5400000|A x1 x1 3cd4 -5400000|L x4 y4|A x1 x1 0 cd4|Z", "0 0 none 1 1|M x2 b|A x1 x1 cd4 cd4|L x1 y3|A x1 x1 0 -5400000|A x1 x1 cd4 -5400000|L x1 x1|A x1 x1 cd2 cd4|M x3 t|A x1 x1 3cd4 cd4|L x4 y2|A x1 x1 cd2 -5400000|A x1 x1 3cd4 -5400000|L x4 y4|A x1 x1 0 cd4"] }, "bracketPair": { "av": "adj val 16667", "gd": "a pin 0 adj 50000;x1 */ ss a 100000;x2 +- r 0 x1;y2 +- b 0 x1;il */ x1 29289 100000;ir +- r 0 il;ib +- b 0 il", "rect": "il il ir ib", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["0 0 norm 0 0|M l x1|A x1 x1 cd2 cd4|L x2 t|A x1 x1 3cd4 cd4|L r y2|A x1 x1 0 cd4|L x1 b|A x1 x1 cd4 cd4|Z", "0 0 none 1 1|M x1 b|A x1 x1 cd4 cd4|L l x1|A x1 x1 cd2 cd4|M x2 t|A x1 x1 3cd4 cd4|L r y2|A x1 x1 0 cd4"] }, "callout1": { "av": "adj1 val 18750;adj2 val -8333;adj3 val 112500;adj4 val -38333", "gd": "y1 */ h adj1 100000;x1 */ w adj2 100000;y2 */ h adj3 100000;x2 */ w adj4 100000", "rect": "l t r b", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 0 0|M l t|L r t|L r b|L l b|Z", "0 0 none 1 0|M x1 y1|L x2 y2"] }, "callout2": { "av": "adj1 val 18750;adj2 val -8333;adj3 val 18750;adj4 val -16667;adj5 val 112500;adj6 val -46667", "gd": "y1 */ h adj1 100000;x1 */ w adj2 100000;y2 */ h adj3 100000;x2 */ w adj4 100000;y3 */ h adj5 100000;x3 */ w adj6 100000", "rect": "l t r b", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 0 0|M l t|L r t|L r b|L l b|Z", "0 0 none 1 0|M x1 y1|L x2 y2|L x3 y3"] }, "callout3": { "av": "adj1 val 18750;adj2 val -8333;adj3 val 18750;adj4 val -16667;adj5 val 100000;adj6 val -16667;adj7 val 112963;adj8 val -8333", "gd": "y1 */ h adj1 100000;x1 */ w adj2 100000;y2 */ h adj3 100000;x2 */ w adj4 100000;y3 */ h adj5 100000;x3 */ w adj6 100000;y4 */ h adj7 100000;x4 */ w adj8 100000", "rect": "l t r b", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 0 0|M l t|L r t|L r b|L l b|Z", "0 0 none 1 0|M x1 y1|L x2 y2|L x3 y3|L x4 y4"] }, "can": { "av": "adj val 25000", "gd": "maxAdj */ 50000 h ss;a pin 0 adj maxAdj;y1 */ ss a 200000;y2 +- y1 y1 0;y3 +- b 0 y1", "rect": "l y2 r y3", "cxn": "3cd4 hc y2;3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["0 0 norm 0 0|M l y1|A wd2 y1 cd2 -10800000|L r y3|A wd2 y1 0 cd2|Z", "0 0 lighten 0 0|M l y1|A wd2 y1 cd2 cd2|A wd2 y1 0 cd2|Z", "0 0 none 1 0|M r y1|A wd2 y1 0 cd2|A wd2 y1 cd2 cd2|L r y3|A wd2 y1 0 cd2|L l y1"] }, "chartPlus": { "path": ["10 10 none 1 0|M 5 0|L 5 10|M 0 5|L 10 5", "10 10 norm 0 1|M 0 0|L 0 10|L 10 10|L 10 0|Z"] }, "chartStar": { "path": ["10 10 none 1 0|M 0 0|L 10 10|M 0 10|L 10 0|M 5 0|L 5 10", "10 10 norm 0 1|M 0 0|L 0 10|L 10 10|L 10 0|Z"] }, "chartX": { "path": ["10 10 none 1 0|M 0 0|L 10 10|M 0 10|L 10 0", "10 10 norm 0 1|M 0 0|L 0 10|L 10 10|L 10 0|Z"] }, "chevron": { "av": "adj val 50000", "gd": "maxAdj */ 100000 w ss;a pin 0 adj maxAdj;x1 */ ss a 100000;x2 +- r 0 x1;x3 */ x2 1 2;dx +- x2 0 x1;il ?: dx x1 l;ir ?: dx x2 r", "rect": "il t ir b", "cxn": "3cd4 x3 t;cd2 x1 vc;cd4 x3 b;0 r vc", "path": ["0 0 norm 1 1|M l t|L x2 t|L r vc|L x2 b|L l b|L x1 vc|Z"] }, "chord": { "av": "adj1 val 2700000;adj2 val 16200000", "gd": "stAng pin 0 adj1 21599999;enAng pin 0 adj2 21599999;sw1 +- enAng 0 stAng;sw2 +- sw1 21600000 0;swAng ?: sw1 sw1 sw2;wt1 sin wd2 stAng;ht1 cos hd2 stAng;dx1 cat2 wd2 ht1 wt1;dy1 sat2 hd2 ht1 wt1;wt2 sin wd2 enAng;ht2 cos hd2 enAng;dx2 cat2 wd2 ht2 wt2;dy2 sat2 hd2 ht2 wt2;x1 +- hc dx1 0;y1 +- vc dy1 0;x2 +- hc dx2 0;y2 +- vc dy2 0;x3 +/ x1 x2 2;y3 +/ y1 y2 2;midAng0 */ swAng 1 2;midAng +- stAng midAng0 cd2;idx cos wd2 2700000;idy sin hd2 2700000;il +- hc 0 idx;ir +- hc idx 0;it +- vc 0 idy;ib +- vc idy 0", "rect": "il it ir ib", "cxn": "stAng x1 y1;enAng x2 y2;midAng x3 y3", "path": ["0 0 norm 1 1|M x1 y1|A wd2 hd2 stAng swAng|Z"] }, "circularArrow": { "av": "adj1 val 12500;adj2 val 1142319;adj3 val 20457681;adj4 val 10800000;adj5 val 12500", "gd": "a5 pin 0 adj5 25000;maxAdj1 */ a5 2 1;a1 pin 0 adj1 maxAdj1;enAng pin 1 adj3 21599999;stAng pin 0 adj4 21599999;th */ ss a1 100000;thh */ ss a5 100000;th2 */ th 1 2;rw1 +- wd2 th2 thh;rh1 +- hd2 th2 thh;rw2 +- rw1 0 th;rh2 +- rh1 0 th;rw3 +- rw2 th2 0;rh3 +- rh2 th2 0;wtH sin rw3 enAng;htH cos rh3 enAng;dxH cat2 rw3 htH wtH;dyH sat2 rh3 htH wtH;xH +- hc dxH 0;yH +- vc dyH 0;rI min rw2 rh2;u1 */ dxH dxH 1;u2 */ dyH dyH 1;u3 */ rI rI 1;u4 +- u1 0 u3;u5 +- u2 0 u3;u6 */ u4 u5 u1;u7 */ u6 1 u2;u8 +- 1 0 u7;u9 sqrt u8;u10 */ u4 1 dxH;u11 */ u10 1 dyH;u12 +/ 1 u9 u11;u13 at2 1 u12;u14 +- u13 21600000 0;u15 ?: u13 u13 u14;u16 +- u15 0 enAng;u17 +- u16 21600000 0;u18 ?: u16 u16 u17;u19 +- u18 0 cd2;u20 +- u18 0 21600000;u21 ?: u19 u20 u18;maxAng abs u21;aAng pin 0 adj2 maxAng;ptAng +- enAng aAng 0;wtA sin rw3 ptAng;htA cos rh3 ptAng;dxA cat2 rw3 htA wtA;dyA sat2 rh3 htA wtA;xA +- hc dxA 0;yA +- vc dyA 0;wtE sin rw1 stAng;htE cos rh1 stAng;dxE cat2 rw1 htE wtE;dyE sat2 rh1 htE wtE;xE +- hc dxE 0;yE +- vc dyE 0;dxG cos thh ptAng;dyG sin thh ptAng;xG +- xH dxG 0;yG +- yH dyG 0;dxB cos thh ptAng;dyB sin thh ptAng;xB +- xH 0 dxB 0;yB +- yH 0 dyB 0;sx1 +- xB 0 hc;sy1 +- yB 0 vc;sx2 +- xG 0 hc;sy2 +- yG 0 vc;rO min rw1 rh1;x1O */ sx1 rO rw1;y1O */ sy1 rO rh1;x2O */ sx2 rO rw1;y2O */ sy2 rO rh1;dxO +- x2O 0 x1O;dyO +- y2O 0 y1O;dO mod dxO dyO 0;q1 */ x1O y2O 1;q2 */ x2O y1O 1;DO +- q1 0 q2;q3 */ rO rO 1;q4 */ dO dO 1;q5 */ q3 q4 1;q6 */ DO DO 1;q7 +- q5 0 q6;q8 max q7 0;sdelO sqrt q8;ndyO */ dyO -1 1;sdyO ?: ndyO -1 1;q9 */ sdyO dxO 1;q10 */ q9 sdelO 1;q11 */ DO dyO 1;dxF1 +/ q11 q10 q4;q12 +- q11 0 q10;dxF2 */ q12 1 q4;adyO abs dyO;q13 */ adyO sdelO 1;q14 */ DO dxO -1;dyF1 +/ q14 q13 q4;q15 +- q14 0 q13;dyF2 */ q15 1 q4;q16 +- x2O 0 dxF1;q17 +- x2O 0 dxF2;q18 +- y2O 0 dyF1;q19 +- y2O 0 dyF2;q20 mod q16 q18 0;q21 mod q17 q19 0;q22 +- q21 0 q20;dxF ?: q22 dxF1 dxF2;dyF ?: q22 dyF1 dyF2;sdxF */ dxF rw1 rO;sdyF */ dyF rh1 rO;xF +- hc sdxF 0;yF +- vc sdyF 0;x1I */ sx1 rI rw2;y1I */ sy1 rI rh2;x2I */ sx2 rI rw2;y2I */ sy2 rI rh2;dxI +- x2I 0 x1I;dyI +- y2I 0 y1I;dI mod dxI dyI 0;v1 */ x1I y2I 1;v2 */ x2I y1I 1;DI +- v1 0 v2;v3 */ rI rI 1;v4 */ dI dI 1;v5 */ v3 v4 1;v6 */ DI DI 1;v7 +- v5 0 v6;v8 max v7 0;sdelI sqrt v8;v9 */ sdyO dxI 1;v10 */ v9 sdelI 1;v11 */ DI dyI 1;dxC1 +/ v11 v10 v4;v12 +- v11 0 v10;dxC2 */ v12 1 v4;adyI abs dyI;v13 */ adyI sdelI 1;v14 */ DI dxI -1;dyC1 +/ v14 v13 v4;v15 +- v14 0 v13;dyC2 */ v15 1 v4;v16 +- x1I 0 dxC1;v17 +- x1I 0 dxC2;v18 +- y1I 0 dyC1;v19 +- y1I 0 dyC2;v20 mod v16 v18 0;v21 mod v17 v19 0;v22 +- v21 0 v20;dxC ?: v22 dxC1 dxC2;dyC ?: v22 dyC1 dyC2;sdxC */ dxC rw2 rI;sdyC */ dyC rh2 rI;xC +- hc sdxC 0;yC +- vc sdyC 0;ist0 at2 sdxC sdyC;ist1 +- ist0 21600000 0;istAng ?: ist0 ist0 ist1;isw1 +- stAng 0 istAng;isw2 +- isw1 0 21600000;iswAng ?: isw1 isw2 isw1;p1 +- xF 0 xC;p2 +- yF 0 yC;p3 mod p1 p2 0;p4 */ p3 1 2;p5 +- p4 0 thh;xGp ?: p5 xF xG;yGp ?: p5 yF yG;xBp ?: p5 xC xB;yBp ?: p5 yC yB;en0 at2 sdxF sdyF;en1 +- en0 21600000 0;en2 ?: en0 en0 en1;sw0 +- en2 0 stAng;sw1 +- sw0 21600000 0;swAng ?: sw0 sw0 sw1;wtI sin rw3 stAng;htI cos rh3 stAng;dxI cat2 rw3 htI wtI;dyI sat2 rh3 htI wtI;xI +- hc dxI 0;yI +- vc dyI 0;aI +- stAng 0 cd4;aA +- ptAng cd4 0;aB +- ptAng cd2 0;idx cos rw1 2700000;idy sin rh1 2700000;il +- hc 0 idx;ir +- hc idx 0;it +- vc 0 idy;ib +- vc idy 0", "rect": "il it ir ib", "cxn": "aI xI yI;ptAng xGp yGp;aA xA yA;aB xBp yBp", "path": ["0 0 norm 1 1|M xE yE|A rw1 rh1 stAng swAng|L xGp yGp|L xA yA|L xBp yBp|L xC yC|A rw2 rh2 istAng iswAng|Z"] }, "cloud": { "gd": "il */ w 2977 21600;it */ h 3262 21600;ir */ w 17087 21600;ib */ h 17337 21600;g27 */ w 67 21600;g28 */ h 21577 21600;g29 */ w 21582 21600;g30 */ h 1235 21600", "rect": "il it ir ib", "cxn": "0 g29 vc;cd4 hc g28;cd2 g27 vc;3cd4 hc g30", "path": ["43200 43200 norm 1 1|M 3900 14370|A 6753 9190 -11429249 7426832|A 5333 7267 -8646143 5396714|A 4365 5945 -8748475 5983381|A 4857 6595 -7859164 7034504|A 5333 7273 -4722533 6541615|A 6775 9220 -2776035 7816140|A 5785 7867 37501 6842000|A 6752 9215 1347096 6910353|A 7720 10543 3974558 4542661|A 4360 5918 -16496525 8804134|A 4345 5945 -14809710 9151131|Z", "43200 43200 none 1 0|M 4693 26177|A 4345 5945 5204520 1585770|M 6928 34899|A 4360 5918 4416628 686848|M 16478 39090|A 6752 9215 8257449 844866|M 28827 34751|A 6752 9215 387196 959901|M 34129 22954|A 5785 7867 -4217541 4255042|M 41798 15354|A 5333 7273 1819082 1665090|M 38324 5426|A 4857 6595 -824660 891534|M 29078 3952|A 4857 6595 -8950887 1091722|M 22141 4720|A 4365 5945 -9809656 1061181|M 14000 5192|A 6753 9190 -4002417 739161|M 4127 15789|A 6753 9190 9459261 711490"] }, "cloudCallout": { "av": "adj1 val -20833;adj2 val 62500", "gd": "dxPos */ w adj1 100000;dyPos */ h adj2 100000;xPos +- hc dxPos 0;yPos +- vc dyPos 0;ht cat2 hd2 dxPos dyPos;wt sat2 wd2 dxPos dyPos;g2 cat2 wd2 ht wt;g3 sat2 hd2 ht wt;g4 +- hc g2 0;g5 +- vc g3 0;g6 +- g4 0 xPos;g7 +- g5 0 yPos;g8 mod g6 g7 0;g9 */ ss 6600 21600;g10 +- g8 0 g9;g11 */ g10 1 3;g12 */ ss 1800 21600;g13 +- g11 g12 0;g14 */ g13 g6 g8;g15 */ g13 g7 g8;g16 +- g14 xPos 0;g17 +- g15 yPos 0;g18 */ ss 4800 21600;g19 */ g11 2 1;g20 +- g18 g19 0;g21 */ g20 g6 g8;g22 */ g20 g7 g8;g23 +- g21 xPos 0;g24 +- g22 yPos 0;g25 */ ss 1200 21600;g26 */ ss 600 21600;x23 +- xPos g26 0;x24 +- g16 g25 0;x25 +- g23 g12 0;il */ w 2977 21600;it */ h 3262 21600;ir */ w 17087 21600;ib */ h 17337 21600;g27 */ w 67 21600;g28 */ h 21577 21600;g29 */ w 21582 21600;g30 */ h 1235 21600;pang at2 dxPos dyPos", "rect": "il it ir ib", "cxn": "cd2 g27 vc;cd4 hc g28;0 g29 vc;3cd4 hc g30;pang xPos yPos", "path": ["43200 43200 norm 1 1|M 3900 14370|A 6753 9190 -11429249 7426832|A 5333 7267 -8646143 5396714|A 4365 5945 -8748475 5983381|A 4857 6595 -7859164 7034504|A 5333 7273 -4722533 6541615|A 6775 9220 -2776035 7816140|A 5785 7867 37501 6842000|A 6752 9215 1347096 6910353|A 7720 10543 3974558 4542661|A 4360 5918 -16496525 8804134|A 4345 5945 -14809710 9151131|Z", "0 0 norm 1 1|M x23 yPos|A g26 g26 0 21600000|Z", "0 0 norm 1 1|M x24 g17|A g25 g25 0 21600000|Z", "0 0 norm 1 1|M x25 g24|A g12 g12 0 21600000|Z", "43200 43200 none 1 0|M 4693 26177|A 4345 5945 5204520 1585770|M 6928 34899|A 4360 5918 4416628 686848|M 16478 39090|A 6752 9215 8257449 844866|M 28827 34751|A 6752 9215 387196 959901|M 34129 22954|A 5785 7867 -4217541 4255042|M 41798 15354|A 5333 7273 1819082 1665090|M 38324 5426|A 4857 6595 -824660 891534|M 29078 3952|A 4857 6595 -8950887 1091722|M 22141 4720|A 4365 5945 -9809656 1061181|M 14000 5192|A 6753 9190 -4002417 739161|M 4127 15789|A 6753 9190 9459261 711490"] }, "corner": { "av": "adj1 val 50000;adj2 val 50000", "gd": "maxAdj1 */ 100000 h ss;maxAdj2 */ 100000 w ss;a1 pin 0 adj1 maxAdj1;a2 pin 0 adj2 maxAdj2;x1 */ ss a2 100000;dy1 */ ss a1 100000;y1 +- b 0 dy1;cx1 */ x1 1 2;cy1 +/ y1 b 2;d +- w 0 h;it ?: d y1 t;ir ?: d r x1", "rect": "l it ir b", "cxn": "0 r cy1;cd4 hc b;cd2 l vc;3cd4 cx1 t", "path": ["0 0 norm 1 1|M l t|L x1 t|L x1 y1|L r y1|L r b|L l b|Z"] }, "cornerTabs": { "gd": "md mod w h 0;dx */ 1 md 20;y1 +- 0 b dx;x1 +- 0 r dx", "rect": "dx dx x1 y1", "cxn": "cd2 l t;cd2 l dx;cd2 l y1;cd2 l b;3cd4 dx t;3cd4 x1 t;cd4 dx b;cd4 x1 b;0 r t;0 r dx;0 r y1;0 r b", "path": ["0 0 norm 1 1|M l t|L dx t|L l dx|Z", "0 0 norm 1 1|M l y1|L dx b|L l b|Z", "0 0 norm 1 1|M x1 t|L r t|L r dx|Z", "0 0 norm 1 1|M r y1|L r b|L x1 b|Z"] }, "cube": { "av": "adj val 25000", "gd": "a pin 0 adj 100000;y1 */ ss a 100000;y4 +- b 0 y1;y2 */ y4 1 2;y3 +/ y1 b 2;x4 +- r 0 y1;x2 */ x4 1 2;x3 +/ y1 r 2", "rect": "l y1 x4 b", "cxn": "3cd4 x3 t;3cd4 x2 y1;cd2 l y3;cd4 x2 b;0 x4 y3;0 r y2", "path": ["0 0 norm 0 0|M l y1|L x4 y1|L x4 b|L l b|Z", "0 0 darkenLess 0 0|M x4 y1|L r t|L r y4|L x4 b|Z", "0 0 lightenLess 0 0|M l y1|L y1 t|L r t|L x4 y1|Z", "0 0 none 1 0|M l y1|L y1 t|L r t|L r y4|L x4 b|L l b|Z|M l y1|L x4 y1|L r t|M x4 y1|L x4 b"] }, "curvedConnector2": { "rect": "l t r b", "path": ["0 0 none 1 1|M l t|C wd2 t r hd2 r b"] }, "curvedConnector3": { "av": "adj1 val 50000", "gd": "x2 */ w adj1 100000;x1 +/ l x2 2;x3 +/ r x2 2;y3 */ h 3 4", "rect": "l t r b", "path": ["0 0 none 1 1|M l t|C x1 t x2 hd4 x2 vc|C x2 y3 x3 b r b"] }, "curvedConnector4": { "av": "adj1 val 50000;adj2 val 50000", "gd": "x2 */ w adj1 100000;x1 +/ l x2 2;x3 +/ r x2 2;x4 +/ x2 x3 2;x5 +/ x3 r 2;y4 */ h adj2 100000;y1 +/ t y4 2;y2 +/ t y1 2;y3 +/ y1 y4 2;y5 +/ b y4 2", "rect": "l t r b", "path": ["0 0 none 1 1|M l t|C x1 t x2 y2 x2 y1|C x2 y3 x4 y4 x3 y4|C x5 y4 r y5 r b"] }, "curvedConnector5": { "av": "adj1 val 50000;adj2 val 50000;adj3 val 50000", "gd": "x3 */ w adj1 100000;x6 */ w adj3 100000;x1 +/ x3 x6 2;x2 +/ l x3 2;x4 +/ x3 x1 2;x5 +/ x6 x1 2;x7 +/ x6 r 2;y4 */ h adj2 100000;y1 +/ t y4 2;y2 +/ t y1 2;y3 +/ y1 y4 2;y5 +/ b y4 2;y6 +/ y5 y4 2;y7 +/ y5 b 2", "rect": "l t r b", "path": ["0 0 none 1 1|M l t|C x2 t x3 y2 x3 y1|C x3 y3 x4 y4 x1 y4|C x5 y4 x6 y6 x6 y5|C x6 y7 x7 b r b"] }, "curvedDownArrow": { "av": "adj1 val 25000;adj2 val 50000;adj3 val 25000", "gd": "maxAdj2 */ 50000 w ss;a2 pin 0 adj2 maxAdj2;a1 pin 0 adj1 100000;th */ ss a1 100000;aw */ ss a2 100000;q1 +/ th aw 4;wR +- wd2 0 q1;q7 */ wR 2 1;q8 */ q7 q7 1;q9 */ th th 1;q10 +- q8 0 q9;q11 sqrt q10;idy */ q11 h q7;maxAdj3 */ 100000 idy ss;a3 pin 0 adj3 maxAdj3;ah */ ss adj3 100000;x3 +- wR th 0;q2 */ h h 1;q3 */ ah ah 1;q4 +- q2 0 q3;q5 sqrt q4;dx */ q5 wR h;x5 +- wR dx 0;x7 +- x3 dx 0;q6 +- aw 0 th;dh */ q6 1 2;x4 +- x5 0 dh;x8 +- x7 dh 0;aw2 */ aw 1 2;x6 +- r 0 aw2;y1 +- b 0 ah;swAng at2 ah dx;mswAng +- 0 0 swAng;iy +- b 0 idy;ix +/ wR x3 2;q12 */ th 1 2;dang2 at2 idy q12;stAng +- 3cd4 swAng 0;stAng2 +- 3cd4 0 dang2;swAng2 +- dang2 0 cd4;swAng3 +- cd4 dang2 0", "rect": "l t r b", "cxn": "3cd4 ix t;cd4 q12 b;cd4 x4 y1;cd4 x6 b;0 x8 y1", "path": ["0 0 norm 0 0|M x6 b|L x4 y1|L x5 y1|A wR h stAng mswAng|L x3 t|A wR h 3cd4 swAng|L x8 y1|Z", "0 0 darkenLess 0 0|M ix iy|A wR h stAng2 swAng2|L l b|A wR h cd2 swAng3|Z", "0 0 none 1 0|M ix iy|A wR h stAng2 swAng2|L l b|A wR h cd2 cd4|L x3 t|A wR h 3cd4 swAng|L x8 y1|L x6 b|L x4 y1|L x5 y1|A wR h stAng mswAng"] }, "curvedLeftArrow": { "av": "adj1 val 25000;adj2 val 50000;adj3 val 25000", "gd": "maxAdj2 */ 50000 h ss;a2 pin 0 adj2 maxAdj2;a1 pin 0 adj1 a2;th */ ss a1 100000;aw */ ss a2 100000;q1 +/ th aw 4;hR +- hd2 0 q1;q7 */ hR 2 1;q8 */ q7 q7 1;q9 */ th th 1;q10 +- q8 0 q9;q11 sqrt q10;idx */ q11 w q7;maxAdj3 */ 100000 idx ss;a3 pin 0 adj3 maxAdj3;ah */ ss a3 100000;y3 +- hR th 0;q2 */ w w 1;q3 */ ah ah 1;q4 +- q2 0 q3;q5 sqrt q4;dy */ q5 hR w;y5 +- hR dy 0;y7 +- y3 dy 0;q6 +- aw 0 th;dh */ q6 1 2;y4 +- y5 0 dh;y8 +- y7 dh 0;aw2 */ aw 1 2;y6 +- b 0 aw2;x1 +- l ah 0;swAng at2 ah dy;mswAng +- 0 0 swAng;ix +- l idx 0;iy +/ hR y3 2;q12 */ th 1 2;dang2 at2 idx q12;swAng2 +- dang2 0 swAng;swAng3 +- swAng dang2 0;stAng3 +- 0 0 dang2", "rect": "l t r b", "cxn": "cd2 l q12;cd2 x1 y4;cd3 l y6;cd4 x1 y8;0 r iy", "path": ["0 0 norm 0 0|M l y6|L x1 y4|L x1 y5|A w hR swAng swAng2|A w hR stAng3 swAng3|L x1 y8|Z", "0 0 darkenLess 0 0|M r y3|A w hR 0 -5400000|L l t|A w hR 3cd4 cd4|Z", "0 0 none 1 0|M r y3|A w hR 0 -5400000|L l t|A w hR 3cd4 cd4|L r y3|A w hR 0 swAng|L x1 y8|L l y6|L x1 y4|L x1 y5|A w hR swAng swAng2"] }, "curvedRightArrow": { "av": "adj1 val 25000;adj2 val 50000;adj3 val 25000", "gd": "maxAdj2 */ 50000 h ss;a2 pin 0 adj2 maxAdj2;a1 pin 0 adj1 a2;th */ ss a1 100000;aw */ ss a2 100000;q1 +/ th aw 4;hR +- hd2 0 q1;q7 */ hR 2 1;q8 */ q7 q7 1;q9 */ th th 1;q10 +- q8 0 q9;q11 sqrt q10;idx */ q11 w q7;maxAdj3 */ 100000 idx ss;a3 pin 0 adj3 maxAdj3;ah */ ss a3 100000;y3 +- hR th 0;q2 */ w w 1;q3 */ ah ah 1;q4 +- q2 0 q3;q5 sqrt q4;dy */ q5 hR w;y5 +- hR dy 0;y7 +- y3 dy 0;q6 +- aw 0 th;dh */ q6 1 2;y4 +- y5 0 dh;y8 +- y7 dh 0;aw2 */ aw 1 2;y6 +- b 0 aw2;x1 +- r 0 ah;swAng at2 ah dy;stAng +- cd2 0 swAng;mswAng +- 0 0 swAng;ix +- r 0 idx;iy +/ hR y3 2;q12 */ th 1 2;dang2 at2 idx q12;swAng2 +- dang2 0 cd4;swAng3 +- cd4 dang2 0;stAng3 +- cd2 0 dang2", "rect": "l t r b", "cxn": "cd2 l iy;cd4 x1 y8;0 r y6;0 x1 y4;0 r q12", "path": ["0 0 norm 0 0|M l hR|A w hR cd2 mswAng|L x1 y4|L r y6|L x1 y8|L x1 y7|A w hR stAng swAng|Z", "0 0 darkenLess 0 0|M r th|A w hR 3cd4 swAng2|A w hR stAng3 swAng3|Z", "0 0 none 1 0|M l hR|A w hR cd2 mswAng|L x1 y4|L r y6|L x1 y8|L x1 y7|A w hR stAng swAng|L l hR|A w hR cd2 cd4|L r th|A w hR 3cd4 swAng2"] }, "curvedUpArrow": { "av": "adj1 val 25000;adj2 val 50000;adj3 val 25000", "gd": "maxAdj2 */ 50000 w ss;a2 pin 0 adj2 maxAdj2;a1 pin 0 adj1 100000;th */ ss a1 100000;aw */ ss a2 100000;q1 +/ th aw 4;wR +- wd2 0 q1;q7 */ wR 2 1;q8 */ q7 q7 1;q9 */ th th 1;q10 +- q8 0 q9;q11 sqrt q10;idy */ q11 h q7;maxAdj3 */ 100000 idy ss;a3 pin 0 adj3 maxAdj3;ah */ ss adj3 100000;x3 +- wR th 0;q2 */ h h 1;q3 */ ah ah 1;q4 +- q2 0 q3;q5 sqrt q4;dx */ q5 wR h;x5 +- wR dx 0;x7 +- x3 dx 0;q6 +- aw 0 th;dh */ q6 1 2;x4 +- x5 0 dh;x8 +- x7 dh 0;aw2 */ aw 1 2;x6 +- r 0 aw2;y1 +- t ah 0;swAng at2 ah dx;mswAng +- 0 0 swAng;iy +- t idy 0;ix +/ wR x3 2;q12 */ th 1 2;dang2 at2 idy q12;swAng2 +- dang2 0 swAng;mswAng2 +- 0 0 swAng2;stAng3 +- cd4 0 swAng;swAng3 +- swAng dang2 0;stAng2 +- cd4 0 dang2", "rect": "l t r b", "cxn": "3cd4 x6 t;3cd4 x4 y1;3cd4 q12 t;cd4 ix b;0 x8 y1", "path": ["0 0 norm 0 0|M x6 t|L x8 y1|L x7 y1|A wR h stAng3 swAng3|A wR h stAng2 swAng2|L x4 y1|Z", "0 0 darkenLess 0 0|M wR b|A wR h cd4 cd4|L th t|A wR h cd2 -5400000|Z", "0 0 none 1 0|M ix iy|A wR h stAng2 swAng2|L x4 y1|L x6 t|L x8 y1|L x7 y1|A wR h stAng3 swAng|L wR b|A wR h cd4 cd4|L th t|A wR h cd2 -5400000"] }, "decagon": { "av": "vf val 105146", "gd": "shd2 */ hd2 vf 100000;dx1 cos wd2 2160000;dx2 cos wd2 4320000;x1 +- hc 0 dx1;x2 +- hc 0 dx2;x3 +- hc dx2 0;x4 +- hc dx1 0;dy1 sin shd2 4320000;dy2 sin shd2 2160000;y1 +- vc 0 dy1;y2 +- vc 0 dy2;y3 +- vc dy2 0;y4 +- vc dy1 0", "rect": "x1 y2 x4 y3", "cxn": "0 x4 y2;0 r vc;0 x4 y3;cd4 x3 y4;cd4 x2 y4;cd2 x1 y3;cd2 l vc;cd2 x1 y2;3cd4 x2 y1;3cd4 x3 y1", "path": ["0 0 norm 1 1|M l vc|L x1 y2|L x2 y1|L x3 y1|L x4 y2|L r vc|L x4 y3|L x3 y4|L x2 y4|L x1 y3|Z"] }, "diagStripe": { "av": "adj val 50000", "gd": "a pin 0 adj 100000;x2 */ w a 100000;x1 */ x2 1 2;x3 +/ x2 r 2;y2 */ h a 100000;y1 */ y2 1 2;y3 +/ y2 b 2", "rect": "l t x3 y3", "cxn": "0 hc vc;cd2 l y3;cd2 x1 y1;3cd4 x3 t", "path": ["0 0 norm 1 1|M l y2|L x2 t|L r t|L l b|Z"] }, "diamond": { "gd": "ir */ w 3 4;ib */ h 3 4", "rect": "wd4 hd4 ir ib", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["0 0 norm 1 1|M l vc|L hc t|L r vc|L hc b|Z"] }, "dodecagon": { "gd": "x1 */ w 2894 21600;x2 */ w 7906 21600;x3 */ w 13694 21600;x4 */ w 18706 21600;y1 */ h 2894 21600;y2 */ h 7906 21600;y3 */ h 13694 21600;y4 */ h 18706 21600", "rect": "x1 y1 x4 y4", "cxn": "0 x4 y1;0 r y2;0 r y3;0 x4 y4;cd4 x3 b;cd4 x2 b;cd2 x1 y4;cd2 l y3;cd2 l y2;cd2 x1 y1;3cd4 x2 t;3cd4 x3 t", "path": ["0 0 norm 1 1|M l y2|L x1 y1|L x2 t|L x3 t|L x4 y1|L r y2|L r y3|L x4 y4|L x3 b|L x2 b|L x1 y4|L l y3|Z"] }, "donut": { "av": "adj val 25000", "gd": "a pin 0 adj 50000;dr */ ss a 100000;iwd2 +- wd2 0 dr;ihd2 +- hd2 0 dr;idx cos wd2 2700000;idy sin hd2 2700000;il +- hc 0 idx;ir +- hc idx 0;it +- vc 0 idy;ib +- vc idy 0", "rect": "il it ir ib", "cxn": "3cd4 hc t;3cd4 il it;cd2 l vc;cd4 il ib;cd4 hc b;cd4 ir ib;0 r vc;3cd4 ir it", "path": ["0 0 norm 1 1|M l vc|A wd2 hd2 cd2 cd4|A wd2 hd2 3cd4 cd4|A wd2 hd2 0 cd4|A wd2 hd2 cd4 cd4|Z|M dr vc|A iwd2 ihd2 cd2 -5400000|A iwd2 ihd2 cd4 -5400000|A iwd2 ihd2 0 -5400000|A iwd2 ihd2 3cd4 -5400000|Z"] }, "doubleWave": { "av": "adj1 val 6250;adj2 val 0", "gd": "a1 pin 0 adj1 12500;a2 pin -10000 adj2 10000;y1 */ h a1 100000;dy2 */ y1 10 3;y2 +- y1 0 dy2;y3 +- y1 dy2 0;y4 +- b 0 y1;y5 +- y4 0 dy2;y6 +- y4 dy2 0;dx1 */ w a2 100000;of2 */ w a2 50000;x1 abs dx1;dx2 ?: of2 0 of2;x2 +- l 0 dx2;dx8 ?: of2 of2 0;x8 +- r 0 dx8;dx3 +/ dx2 x8 6;x3 +- x2 dx3 0;dx4 +/ dx2 x8 3;x4 +- x2 dx4 0;x5 +/ x2 x8 2;x6 +- x5 dx3 0;x7 +/ x6 x8 2;x9 +- l dx8 0;x15 +- r dx2 0;x10 +- x9 dx3 0;x11 +- x9 dx4 0;x12 +/ x9 x15 2;x13 +- x12 dx3 0;x14 +/ x13 x15 2;x16 +- r 0 x1;xAdj +- hc dx1 0;il max x2 x9;ir min x8 x15;it */ h a1 50000;ib +- b 0 it", "rect": "il it ir ib", "cxn": "cd4 x12 y1;cd2 x1 vc;3cd4 x5 y4;0 x16 vc", "path": ["0 0 norm 1 1|M x2 y1|C x3 y2 x4 y3 x5 y1|C x6 y2 x7 y3 x8 y1|L x15 y4|C x14 y6 x13 y5 x12 y4|C x11 y6 x10 y5 x9 y4|Z"] }, "downArrow": { "av": "adj1 val 50000;adj2 val 50000", "gd": "maxAdj2 */ 100000 h ss;a1 pin 0 adj1 100000;a2 pin 0 adj2 maxAdj2;dy1 */ ss a2 100000;y1 +- b 0 dy1;dx1 */ w a1 200000;x1 +- hc 0 dx1;x2 +- hc dx1 0;dy2 */ x1 dy1 wd2;y2 +- y1 dy2 0", "rect": "x1 t x2 y2", "cxn": "3cd4 hc t;cd2 l y1;cd4 hc b;0 r y1", "path": ["0 0 norm 1 1|M l y1|L x1 y1|L x1 t|L x2 t|L x2 y1|L r y1|L hc b|Z"] }, "downArrowCallout": { "av": "adj1 val 25000;adj2 val 25000;adj3 val 25000;adj4 val 64977", "gd": "maxAdj2 */ 50000 w ss;a2 pin 0 adj2 maxAdj2;maxAdj1 */ a2 2 1;a1 pin 0 adj1 maxAdj1;maxAdj3 */ 100000 h ss;a3 pin 0 adj3 maxAdj3;q2 */ a3 ss h;maxAdj4 +- 100000 0 q2;a4 pin 0 adj4 maxAdj4;dx1 */ ss a2 100000;dx2 */ ss a1 200000;x1 +- hc 0 dx1;x2 +- hc 0 dx2;x3 +- hc dx2 0;x4 +- hc dx1 0;dy3 */ ss a3 100000;y3 +- b 0 dy3;y2 */ h a4 100000;y1 */ y2 1 2", "rect": "l t r y2", "cxn": "3cd4 hc t;cd2 l y1;cd4 hc b;0 r y1", "path": ["0 0 norm 1 1|M l t|L r t|L r y2|L x3 y2|L x3 y3|L x4 y3|L hc b|L x1 y3|L x2 y3|L x2 y2|L l y2|Z"] }, "ellipse": { "gd": "idx cos wd2 2700000;idy sin hd2 2700000;il +- hc 0 idx;ir +- hc idx 0;it +- vc 0 idy;ib +- vc idy 0", "rect": "il it ir ib", "cxn": "3cd4 hc t;3cd4 il it;cd2 l vc;cd4 il ib;cd4 hc b;cd4 ir ib;0 r vc;3cd4 ir it", "path": ["0 0 norm 1 1|M l vc|A wd2 hd2 cd2 cd4|A wd2 hd2 3cd4 cd4|A wd2 hd2 0 cd4|A wd2 hd2 cd4 cd4|Z"] }, "ellipseRibbon": { "av": "adj1 val 25000;adj2 val 50000;adj3 val 12500", "gd": "a1 pin 0 adj1 100000;a2 pin 25000 adj2 75000;q10 +- 100000 0 a1;q11 */ q10 1 2;q12 +- a1 0 q11;minAdj3 max 0 q12;a3 pin minAdj3 adj3 a1;dx2 */ w a2 200000;x2 +- hc 0 dx2;x3 +- x2 wd8 0;x4 +- r 0 x3;x5 +- r 0 x2;x6 +- r 0 wd8;dy1 */ h a3 100000;f1 */ 4 dy1 w;q1 */ x3 x3 w;q2 +- x3 0 q1;y1 */ f1 q2 1;cx1 */ x3 1 2;cy1 */ f1 cx1 1;cx2 +- r 0 cx1;q1 */ h a1 100000;dy3 +- q1 0 dy1;q3 */ x2 x2 w;q4 +- x2 0 q3;q5 */ f1 q4 1;y3 +- q5 dy3 0;q6 +- dy1 dy3 y3;q7 +- q6 dy1 0;cy3 +- q7 dy3 0;rh +- b 0 q1;q8 */ dy1 14 16;y2 +/ q8 rh 2;y5 +- q5 rh 0;y6 +- y3 rh 0;cx4 */ x2 1 2;q9 */ f1 cx4 1;cy4 +- q9 rh 0;cx5 +- r 0 cx4;cy6 +- cy3 rh 0;y7 +- y1 dy3 0;cy7 +- q1 q1 y7;y8 +- b 0 dy1", "rect": "x2 q1 x5 y6", "cxn": "3cd4 hc q1;cd2 wd8 y2;cd4 hc b;0 x6 y2", "path": ["0 0 norm 0 0|M l t|Q cx1 cy1 x3 y1|L x2 y3|Q hc cy3 x5 y3|L x4 y1|Q cx2 cy1 r t|L x6 y2|L r rh|Q cx5 cy4 x5 y5|L x5 y6|Q hc cy6 x2 y6|L x2 y5|Q cx4 cy4 l rh|L wd8 y2|Z", "0 0 darkenLess 0 0|M x3 y7|L x3 y1|L x2 y3|Q hc cy3 x5 y3|L x4 y1|L x4 y7|Q hc cy7 x3 y7|Z", "0 0 none 1 0|M l t|Q cx1 cy1 x3 y1|L x2 y3|Q hc cy3 x5 y3|L x4 y1|Q cx2 cy1 r t|L x6 y2|L r rh|Q cx5 cy4 x5 y5|L x5 y6|Q hc cy6 x2 y6|L x2 y5|Q cx4 cy4 l rh|L wd8 y2|Z|M x2 y5|L x2 y3|M x5 y3|L x5 y5|M x3 y1|L x3 y7|M x4 y7|L x4 y1"] }, "ellipseRibbon2": { "av": "adj1 val 25000;adj2 val 50000;adj3 val 12500", "gd": "a1 pin 0 adj1 100000;a2 pin 25000 adj2 75000;q10 +- 100000 0 a1;q11 */ q10 1 2;q12 +- a1 0 q11;minAdj3 max 0 q12;a3 pin minAdj3 adj3 a1;dx2 */ w a2 200000;x2 +- hc 0 dx2;x3 +- x2 wd8 0;x4 +- r 0 x3;x5 +- r 0 x2;x6 +- r 0 wd8;dy1 */ h a3 100000;f1 */ 4 dy1 w;q1 */ x3 x3 w;q2 +- x3 0 q1;u1 */ f1 q2 1;y1 +- b 0 u1;cx1 */ x3 1 2;cu1 */ f1 cx1 1;cy1 +- b 0 cu1;cx2 +- r 0 cx1;q1 */ h a1 100000;dy3 +- q1 0 dy1;q3 */ x2 x2 w;q4 +- x2 0 q3;q5 */ f1 q4 1;u3 +- q5 dy3 0;y3 +- b 0 u3;q6 +- dy1 dy3 u3;q7 +- q6 dy1 0;cu3 +- q7 dy3 0;cy3 +- b 0 cu3;rh +- b 0 q1;q8 */ dy1 14 16;u2 +/ q8 rh 2;y2 +- b 0 u2;u5 +- q5 rh 0;y5 +- b 0 u5;u6 +- u3 rh 0;y6 +- b 0 u6;cx4 */ x2 1 2;q9 */ f1 cx4 1;cu4 +- q9 rh 0;cy4 +- b 0 cu4;cx5 +- r 0 cx4;cu6 +- cu3 rh 0;cy6 +- b 0 cu6;u7 +- u1 dy3 0;y7 +- b 0 u7;cu7 +- q1 q1 u7;cy7 +- b 0 cu7", "rect": "x2 y6 x5 rh", "cxn": "3cd4 hc t;cd2 wd8 y2;cd4 hc rh;0 x6 y2", "path": ["0 0 norm 0 0|M l b|Q cx1 cy1 x3 y1|L x2 y3|Q hc cy3 x5 y3|L x4 y1|Q cx2 cy1 r b|L x6 y2|L r q1|Q cx5 cy4 x5 y5|L x5 y6|Q hc cy6 x2 y6|L x2 y5|Q cx4 cy4 l q1|L wd8 y2|Z", "0 0 darkenLess 0 0|M x3 y7|L x3 y1|L x2 y3|Q hc cy3 x5 y3|L x4 y1|L x4 y7|Q hc cy7 x3 y7|Z", "0 0 none 1 0|M l b|L wd8 y2|L l q1|Q cx4 cy4 x2 y5|L x2 y6|Q hc cy6 x5 y6|L x5 y5|Q cx5 cy4 r q1|L x6 y2|L r b|Q cx2 cy1 x4 y1|L x5 y3|Q hc cy3 x2 y3|L x3 y1|Q cx1 cy1 l b|Z|M x2 y3|L x2 y5|M x5 y5|L x5 y3|M x3 y7|L x3 y1|M x4 y1|L x4 y7"] }, "flowChartAlternateProcess": { "gd": "x2 +- r 0 ssd6;y2 +- b 0 ssd6;il */ ssd6 29289 100000;ir +- r 0 il;ib +- b 0 il", "rect": "il il ir ib", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["0 0 norm 1 1|M l ssd6|A ssd6 ssd6 cd2 cd4|L x2 t|A ssd6 ssd6 3cd4 cd4|L r y2|A ssd6 ssd6 0 cd4|L ssd6 b|A ssd6 ssd6 cd4 cd4|Z"] }, "flowChartCollate": { "gd": "ir */ w 3 4;ib */ h 3 4", "rect": "wd4 hd4 ir ib", "cxn": "3cd4 hc t;3cd4 hc vc;cd4 hc b", "path": ["2 2 norm 1 1|M 0 0|L 2 0|L 1 1|L 2 2|L 0 2|L 1 1|Z"] }, "flowChartConnector": { "gd": "idx cos wd2 2700000;idy sin hd2 2700000;il +- hc 0 idx;ir +- hc idx 0;it +- vc 0 idy;ib +- vc idy 0", "rect": "il it ir ib", "cxn": "3cd4 hc t;3cd4 il it;cd2 l vc;cd4 il ib;cd4 hc b;cd4 ir ib;0 r vc;3cd4 ir it", "path": ["0 0 norm 1 1|M l vc|A wd2 hd2 cd2 cd4|A wd2 hd2 3cd4 cd4|A wd2 hd2 0 cd4|A wd2 hd2 cd4 cd4|Z"] }, "flowChartDecision": { "gd": "ir */ w 3 4;ib */ h 3 4", "rect": "wd4 hd4 ir ib", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["2 2 norm 1 1|M 0 1|L 1 0|L 2 1|L 1 2|Z"] }, "flowChartDelay": { "gd": "idx cos wd2 2700000;idy sin hd2 2700000;ir +- hc idx 0;it +- vc 0 idy;ib +- vc idy 0", "rect": "l it ir ib", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["0 0 norm 1 1|M l t|L hc t|A wd2 hd2 3cd4 cd2|L l b|Z"] }, "flowChartDisplay": { "gd": "x2 */ w 5 6", "rect": "wd6 t x2 b", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["6 6 norm 1 1|M 0 3|L 1 0|L 5 0|A 1 3 3cd4 cd2|L 1 6|Z"] }, "flowChartDocument": { "gd": "y1 */ h 17322 21600;y2 */ h 20172 21600", "rect": "l t r y1", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc y2;0 r vc", "path": ["21600 21600 norm 1 1|M 0 0|L 21600 0|L 21600 17322|C 10800 17322 10800 23922 0 20172|Z"] }, "flowChartExtract": { "gd": "x2 */ w 3 4", "rect": "wd4 vc x2 b", "cxn": "3cd4 hc t;cd2 wd4 vc;cd4 hc b;0 x2 vc", "path": ["2 2 norm 1 1|M 0 2|L 1 0|L 2 2|Z"] }, "flowChartInputOutput": { "gd": "x3 */ w 2 5;x4 */ w 3 5;x5 */ w 4 5;x6 */ w 9 10", "rect": "wd5 t x5 b", "cxn": "3cd4 x4 t;3cd4 hc t;cd2 wd10 vc;cd4 x3 b;cd4 hc b;0 x6 vc", "path": ["5 5 norm 1 1|M 0 5|L 1 0|L 5 0|L 4 5|Z"] }, "flowChartInternalStorage": { "rect": "wd8 hd8 r b", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["1 1 norm 0 0|M 0 0|L 1 0|L 1 1|L 0 1|Z", "8 8 none 1 0|M 1 0|L 1 8|M 0 1|L 8 1", "1 1 none 1 1|M 0 0|L 1 0|L 1 1|L 0 1|Z"] }, "flowChartMagneticDisk": { "gd": "y3 */ h 5 6", "rect": "l hd3 r y3", "cxn": "3cd4 hc hd3;3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["6 6 norm 0 0|M 0 1|A 3 1 cd2 cd2|L 6 5|A 3 1 0 cd2|Z", "6 6 none 1 0|M 6 1|A 3 1 0 cd2", "6 6 none 1 1|M 0 1|A 3 1 cd2 cd2|L 6 5|A 3 1 0 cd2|Z"] }, "flowChartMagneticDrum": { "gd": "x2 */ w 2 3", "rect": "wd6 t x2 b", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 x2 vc;0 r vc", "path": ["6 6 norm 0 0|M 1 0|L 5 0|A 1 3 3cd4 cd2|L 1 6|A 1 3 cd4 cd2|Z", "6 6 none 1 0|M 5 6|A 1 3 cd4 cd2", "6 6 none 1 1|M 1 0|L 5 0|A 1 3 3cd4 cd2|L 1 6|A 1 3 cd4 cd2|Z"] }, "flowChartMagneticTape": { "gd": "idx cos wd2 2700000;idy sin hd2 2700000;il +- hc 0 idx;ir +- hc idx 0;it +- vc 0 idy;ib +- vc idy 0;ang1 at2 w h", "rect": "il it ir ib", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["0 0 norm 1 1|M hc b|A wd2 hd2 cd4 cd4|A wd2 hd2 cd2 cd4|A wd2 hd2 3cd4 cd4|A wd2 hd2 0 ang1|L r ib|L r b|Z"] }, "flowChartManualInput": { "rect": "l hd5 r b", "cxn": "3cd4 hc hd10;cd2 l vc;cd4 hc b;0 r vc", "path": ["5 5 norm 1 1|M 0 1|L 5 0|L 5 5|L 0 5|Z"] }, "flowChartManualOperation": { "gd": "x3 */ w 4 5;x4 */ w 9 10", "rect": "wd5 t x3 b", "cxn": "3cd4 hc t;cd2 wd10 vc;cd4 hc b;0 x4 vc", "path": ["5 5 norm 1 1|M 0 0|L 5 0|L 4 5|L 1 5|Z"] }, "flowChartMerge": { "gd": "x2 */ w 3 4", "rect": "wd4 t x2 vc", "cxn": "3cd4 hc t;cd2 wd4 vc;cd4 hc b;0 x2 vc", "path": ["2 2 norm 1 1|M 0 0|L 2 0|L 1 2|Z"] }, "flowChartMultidocument": { "gd": "y2 */ h 3675 21600;y8 */ h 20782 21600;x3 */ w 9298 21600;x4 */ w 12286 21600;x5 */ w 18595 21600", "rect": "l y2 x5 y8", "cxn": "3cd4 x4 t;cd2 l vc;cd4 x3 y8;0 r vc", "path": ["21600 21600 norm 0 0|M 0 20782|C 9298 23542 9298 18022 18595 18022|L 18595 3675|L 0 3675|Z|M 1532 3675|L 1532 1815|L 20000 1815|L 20000 16252|C 19298 16252 18595 16352 18595 16352|L 18595 3675|Z|M 2972 1815|L 2972 0|L 21600 0|L 21600 14392|C 20800 14392 20000 14467 20000 14467|L 20000 1815|Z", "21600 21600 none 1 0|M 0 3675|L 18595 3675|L 18595 18022|C 9298 18022 9298 23542 0 20782|Z|M 1532 3675|L 1532 1815|L 20000 1815|L 20000 16252|C 19298 16252 18595 16352 18595 16352|M 2972 1815|L 2972 0|L 21600 0|L 21600 14392|C 20800 14392 20000 14467 20000 14467", "21600 21600 none 0 1|M 0 20782|C 9298 23542 9298 18022 18595 18022|L 18595 16352|C 18595 16352 19298 16252 20000 16252|L 20000 14467|C 20000 14467 20800 14392 21600 14392|L 21600 0|L 2972 0|L 2972 1815|L 1532 1815|L 1532 3675|L 0 3675|Z"] }, "flowChartOfflineStorage": { "gd": "x4 */ w 3 4", "rect": "wd4 t x4 vc", "cxn": "0 x4 vc;cd4 hc b;cd2 wd4 vc;3cd4 hc t", "path": ["2 2 norm 0 0|M 0 0|L 2 0|L 1 2|Z", "5 5 none 1 0|M 2 4|L 3 4", "2 2 none 1 1|M 0 0|L 2 0|L 1 2|Z"] }, "flowChartOffpageConnector": { "gd": "y1 */ h 4 5", "rect": "l t r y1", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["10 10 norm 1 1|M 0 0|L 10 0|L 10 8|L 5 10|L 0 8|Z"] }, "flowChartOnlineStorage": { "gd": "x2 */ w 5 6", "rect": "wd6 t x2 b", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 x2 vc", "path": ["6 6 norm 1 1|M 1 0|L 6 0|A 1 3 3cd4 -10800000|L 1 6|A 1 3 cd4 cd2|Z"] }, "flowChartOr": { "gd": "idx cos wd2 2700000;idy sin hd2 2700000;il +- hc 0 idx;ir +- hc idx 0;it +- vc 0 idy;ib +- vc idy 0", "rect": "il it ir ib", "cxn": "3cd4 hc t;3cd4 il it;cd2 l vc;cd4 il ib;cd4 hc b;cd4 ir ib;0 r vc;3cd4 ir it", "path": ["0 0 norm 0 0|M l vc|A wd2 hd2 cd2 cd4|A wd2 hd2 3cd4 cd4|A wd2 hd2 0 cd4|A wd2 hd2 cd4 cd4|Z", "0 0 none 1 0|M hc t|L hc b|M l vc|L r vc", "0 0 none 1 1|M l vc|A wd2 hd2 cd2 cd4|A wd2 hd2 3cd4 cd4|A wd2 hd2 0 cd4|A wd2 hd2 cd4 cd4|Z"] }, "flowChartPredefinedProcess": { "gd": "x2 */ w 7 8", "rect": "wd8 t x2 b", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["1 1 norm 0 0|M 0 0|L 1 0|L 1 1|L 0 1|Z", "8 8 none 1 0|M 1 0|L 1 8|M 7 0|L 7 8", "1 1 none 1 1|M 0 0|L 1 0|L 1 1|L 0 1|Z"] }, "flowChartPreparation": { "gd": "x2 */ w 4 5", "rect": "wd5 t x2 b", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["10 10 norm 1 1|M 0 5|L 2 0|L 8 0|L 10 5|L 8 10|L 2 10|Z"] }, "flowChartProcess": { "rect": "l t r b", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["1 1 norm 1 1|M 0 0|L 1 0|L 1 1|L 0 1|Z"] }, "flowChartPunchedCard": { "rect": "l hd5 r b", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["5 5 norm 1 1|M 0 1|L 1 0|L 5 0|L 5 5|L 0 5|Z"] }, "flowChartPunchedTape": { "gd": "y2 */ h 9 10;ib */ h 4 5", "rect": "l hd5 r ib", "cxn": "3cd4 hc hd10;cd2 l vc;cd4 hc y2;0 r vc", "path": ["20 20 norm 1 1|M 0 2|A 5 2 cd2 -10800000|A 5 2 cd2 cd2|L 20 18|A 5 2 0 -10800000|A 5 2 0 cd2|Z"] }, "flowChartSort": { "gd": "ir */ w 3 4;ib */ h 3 4", "rect": "wd4 hd4 ir ib", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["2 2 norm 0 0|M 0 1|L 1 0|L 2 1|L 1 2|Z", "2 2 none 1 0|M 0 1|L 2 1", "2 2 none 1 1|M 0 1|L 1 0|L 2 1|L 1 2|Z"] }, "flowChartSummingJunction": { "gd": "idx cos wd2 2700000;idy sin hd2 2700000;il +- hc 0 idx;ir +- hc idx 0;it +- vc 0 idy;ib +- vc idy 0", "rect": "il it ir ib", "cxn": "3cd4 hc t;3cd4 il it;cd2 l vc;cd4 il ib;cd4 hc b;cd4 ir ib;0 r vc;3cd4 ir it", "path": ["0 0 norm 0 0|M l vc|A wd2 hd2 cd2 cd4|A wd2 hd2 3cd4 cd4|A wd2 hd2 0 cd4|A wd2 hd2 cd4 cd4|Z", "0 0 none 1 0|M il it|L ir ib|M ir it|L il ib", "0 0 none 1 1|M l vc|A wd2 hd2 cd2 cd4|A wd2 hd2 3cd4 cd4|A wd2 hd2 0 cd4|A wd2 hd2 cd4 cd4|Z"] }, "flowChartTerminator": { "gd": "il */ w 1018 21600;ir */ w 20582 21600;it */ h 3163 21600;ib */ h 18437 21600", "rect": "il it ir ib", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["21600 21600 norm 1 1|M 3475 0|L 18125 0|A 3475 10800 3cd4 cd2|L 3475 21600|A 3475 10800 cd4 cd2|Z"] }, "foldedCorner": { "av": "adj val 16667", "gd": "a pin 0 adj 50000;dy2 */ ss a 100000;dy1 */ dy2 1 5;x1 +- r 0 dy2;x2 +- x1 dy1 0;y2 +- b 0 dy2;y1 +- y2 dy1 0", "rect": "l t r y2", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["0 0 norm 0 0|M l t|L r t|L r y2|L x1 b|L l b|Z", "0 0 darkenLess 0 0|M x1 b|L x2 y1|L r y2|Z", "0 0 none 1 0|M x1 b|L x2 y1|L r y2|L x1 b|L l b|L l t|L r t|L r y2"] }, "frame": { "av": "adj1 val 12500", "gd": "a1 pin 0 adj1 50000;x1 */ ss a1 100000;x4 +- r 0 x1;y4 +- b 0 x1", "rect": "x1 x1 x4 y4", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["0 0 norm 1 1|M l t|L r t|L r b|L l b|Z|M x1 x1|L x1 y4|L x4 y4|L x4 x1|Z"] }, "funnel": { "gd": "d */ ss 1 20;rw2 +- wd2 0 d;rh2 +- hd4 0 d;t1 cos wd2 480000;t2 sin hd4 480000;da at2 t1 t2;2da */ da 2 1;stAng1 +- cd2 0 da;swAng1 +- cd2 2da 0;swAng3 +- cd2 0 2da;rw3 */ wd2 1 4;rh3 */ hd4 1 4;ct1 cos hd4 stAng1;st1 sin wd2 stAng1;m1 mod ct1 st1 0;n1 */ wd2 hd4 m1;dx1 cos n1 stAng1;dy1 sin n1 stAng1;x1 +- hc dx1 0;y1 +- hd4 dy1 0;ct3 cos rh3 da;st3 sin rw3 da;m3 mod ct3 st3 0;n3 */ rw3 rh3 m3;dx3 cos n3 da;dy3 sin n3 da;x3 +- hc dx3 0;vc3 +- b 0 rh3;y2 +- vc3 dy3 0;x2 +- wd2 0 rw2;cd */ cd2 2 1", "rect": "l t r b", "path": ["0 0 norm 1 1|M x1 y1|A wd2 hd4 stAng1 swAng1|L x3 y2|A rw3 rh3 da swAng3|Z|M x2 hd4|A rw2 rh2 cd2 -21600000|Z"] }, "gear6": { "av": "adj1 val 15000;adj2 val 3526", "gd": "a1 pin 0 adj1 20000;a2 pin 0 adj2 5358;th */ ss a1 100000;lFD */ ss a2 100000;th2 */ th 1 2;l2 */ lFD 1 2;l3 +- th2 l2 0;rh +- hd2 0 th;rw +- wd2 0 th;dr +- rw 0 rh;maxr ?: dr rh rw;ha at2 maxr l3;aA1 +- 19800000 0 ha;aD1 +- 19800000 ha 0;ta11 cos rw aA1;ta12 sin rh aA1;bA1 at2 ta11 ta12;cta1 cos rh bA1;sta1 sin rw bA1;ma1 mod cta1 sta1 0;na1 */ rw rh ma1;dxa1 cos na1 bA1;dya1 sin na1 bA1;xA1 +- hc dxa1 0;yA1 +- vc dya1 0;td11 cos rw aD1;td12 sin rh aD1;bD1 at2 td11 td12;ctd1 cos rh bD1;std1 sin rw bD1;md1 mod ctd1 std1 0;nd1 */ rw rh md1;dxd1 cos nd1 bD1;dyd1 sin nd1 bD1;xD1 +- hc dxd1 0;yD1 +- vc dyd1 0;xAD1 +- xA1 0 xD1;yAD1 +- yA1 0 yD1;lAD1 mod xAD1 yAD1 0;a1 at2 yAD1 xAD1;dxF1 sin lFD a1;dyF1 cos lFD a1;xF1 +- xD1 dxF1 0;yF1 +- yD1 dyF1 0;xE1 +- xA1 0 dxF1;yE1 +- yA1 0 dyF1;yC1t sin th a1;xC1t cos th a1;yC1 +- yF1 yC1t 0;xC1 +- xF1 0 xC1t;yB1 +- yE1 yC1t 0;xB1 +- xE1 0 xC1t;aD6 +- 3cd4 ha 0;td61 cos rw aD6;td62 sin rh aD6;bD6 at2 td61 td62;ctd6 cos rh bD6;std6 sin rw bD6;md6 mod ctd6 std6 0;nd6 */ rw rh md6;dxd6 cos nd6 bD6;dyd6 sin nd6 bD6;xD6 +- hc dxd6 0;yD6 +- vc dyd6 0;xA6 +- hc 0 dxd6;xF6 +- xD6 0 lFD;xE6 +- xA6 lFD 0;yC6 +- yD6 0 th;swAng1 +- bA1 0 bD6;aA2 +- 1800000 0 ha;aD2 +- 1800000 ha 0;ta21 cos rw aA2;ta22 sin rh aA2;bA2 at2 ta21 ta22;yA2 +- h 0 yD1;td21 cos rw aD2;td22 sin rh aD2;bD2 at2 td21 td22;yD2 +- h 0 yA1;yC2 +- h 0 yB1;yB2 +- h 0 yC1;xB2 val xC1;swAng2 +- bA2 0 bD1;aD3 +- cd4 ha 0;td31 cos rw aD3;td32 sin rh aD3;bD3 at2 td31 td32;yD3 +- h 0 yD6;yB3 +- h 0 yC6;aD4 +- 9000000 ha 0;td41 cos rw aD4;td42 sin rh aD4;bD4 at2 td41 td42;xD4 +- w 0 xD1;xC4 +- w 0 xC1;xB4 +- w 0 xB1;aD5 +- 12600000 ha 0;td51 cos rw aD5;td52 sin rh aD5;bD5 at2 td51 td52;xD5 +- w 0 xA1;xC5 +- w 0 xB1;xB5 +- w 0 xC1;xCxn1 +/ xB1 xC1 2;yCxn1 +/ yB1 yC1 2;yCxn2 +- b 0 yCxn1;xCxn4 +/ r 0 xCxn1", "rect": "xD5 yA1 xA1 yD2", "cxn": "19800000 xCxn1 yCxn1;1800000 xCxn1 yCxn2;cd4 hc yB3;9000000 xCxn4 yCxn2;12600000 xCxn4 yCxn1;3cd4 hc yC6", "path": ["0 0 norm 1 1|M xA1 yA1|L xB1 yB1|L xC1 yC1|L xD1 yD1|A rw rh bD1 swAng2|L xC1 yB2|L xB1 yC2|L xA1 yD2|A rw rh bD2 swAng1|L xF6 yB3|L xE6 yB3|L xA6 yD3|A rw rh bD3 swAng1|L xB4 yC2|L xC4 yB2|L xD4 yA2|A rw rh bD4 swAng2|L xB5 yC1|L xC5 yB1|L xD5 yA1|A rw rh bD5 swAng1|L xE6 yC6|L xF6 yC6|L xD6 yD6|A rw rh bD6 swAng1|Z"] }, "gear9": { "av": "adj1 val 10000;adj2 val 1763", "gd": "a1 pin 0 adj1 20000;a2 pin 0 adj2 2679;th */ ss a1 100000;lFD */ ss a2 100000;th2 */ th 1 2;l2 */ lFD 1 2;l3 +- th2 l2 0;rh +- hd2 0 th;rw +- wd2 0 th;dr +- rw 0 rh;maxr ?: dr rh rw;ha at2 maxr l3;aA1 +- 18600000 0 ha;aD1 +- 18600000 ha 0;ta11 cos rw aA1;ta12 sin rh aA1;bA1 at2 ta11 ta12;cta1 cos rh bA1;sta1 sin rw bA1;ma1 mod cta1 sta1 0;na1 */ rw rh ma1;dxa1 cos na1 bA1;dya1 sin na1 bA1;xA1 +- hc dxa1 0;yA1 +- vc dya1 0;td11 cos rw aD1;td12 sin rh aD1;bD1 at2 td11 td12;ctd1 cos rh bD1;std1 sin rw bD1;md1 mod ctd1 std1 0;nd1 */ rw rh md1;dxd1 cos nd1 bD1;dyd1 sin nd1 bD1;xD1 +- hc dxd1 0;yD1 +- vc dyd1 0;xAD1 +- xA1 0 xD1;yAD1 +- yA1 0 yD1;lAD1 mod xAD1 yAD1 0;a1 at2 yAD1 xAD1;dxF1 sin lFD a1;dyF1 cos lFD a1;xF1 +- xD1 dxF1 0;yF1 +- yD1 dyF1 0;xE1 +- xA1 0 dxF1;yE1 +- yA1 0 dyF1;yC1t sin th a1;xC1t cos th a1;yC1 +- yF1 yC1t 0;xC1 +- xF1 0 xC1t;yB1 +- yE1 yC1t 0;xB1 +- xE1 0 xC1t;aA2 +- 21000000 0 ha;aD2 +- 21000000 ha 0;ta21 cos rw aA2;ta22 sin rh aA2;bA2 at2 ta21 ta22;cta2 cos rh bA2;sta2 sin rw bA2;ma2 mod cta2 sta2 0;na2 */ rw rh ma2;dxa2 cos na2 bA2;dya2 sin na2 bA2;xA2 +- hc dxa2 0;yA2 +- vc dya2 0;td21 cos rw aD2;td22 sin rh aD2;bD2 at2 td21 td22;ctd2 cos rh bD2;std2 sin rw bD2;md2 mod ctd2 std2 0;nd2 */ rw rh md2;dxd2 cos nd2 bD2;dyd2 sin nd2 bD2;xD2 +- hc dxd2 0;yD2 +- vc dyd2 0;xAD2 +- xA2 0 xD2;yAD2 +- yA2 0 yD2;lAD2 mod xAD2 yAD2 0;a2 at2 yAD2 xAD2;dxF2 sin lFD a2;dyF2 cos lFD a2;xF2 +- xD2 dxF2 0;yF2 +- yD2 dyF2 0;xE2 +- xA2 0 dxF2;yE2 +- yA2 0 dyF2;yC2t sin th a2;xC2t cos th a2;yC2 +- yF2 yC2t 0;xC2 +- xF2 0 xC2t;yB2 +- yE2 yC2t 0;xB2 +- xE2 0 xC2t;swAng1 +- bA2 0 bD1;aA3 +- 1800000 0 ha;aD3 +- 1800000 ha 0;ta31 cos rw aA3;ta32 sin rh aA3;bA3 at2 ta31 ta32;cta3 cos rh bA3;sta3 sin rw bA3;ma3 mod cta3 sta3 0;na3 */ rw rh ma3;dxa3 cos na3 bA3;dya3 sin na3 bA3;xA3 +- hc dxa3 0;yA3 +- vc dya3 0;td31 cos rw aD3;td32 sin rh aD3;bD3 at2 td31 td32;ctd3 cos rh bD3;std3 sin rw bD3;md3 mod ctd3 std3 0;nd3 */ rw rh md3;dxd3 cos nd3 bD3;dyd3 sin nd3 bD3;xD3 +- hc dxd3 0;yD3 +- vc dyd3 0;xAD3 +- xA3 0 xD3;yAD3 +- yA3 0 yD3;lAD3 mod xAD3 yAD3 0;a3 at2 yAD3 xAD3;dxF3 sin lFD a3;dyF3 cos lFD a3;xF3 +- xD3 dxF3 0;yF3 +- yD3 dyF3 0;xE3 +- xA3 0 dxF3;yE3 +- yA3 0 dyF3;yC3t sin th a3;xC3t cos th a3;yC3 +- yF3 yC3t 0;xC3 +- xF3 0 xC3t;yB3 +- yE3 yC3t 0;xB3 +- xE3 0 xC3t;swAng2 +- bA3 0 bD2;aA4 +- 4200000 0 ha;aD4 +- 4200000 ha 0;ta41 cos rw aA4;ta42 sin rh aA4;bA4 at2 ta41 ta42;cta4 cos rh bA4;sta4 sin rw bA4;ma4 mod cta4 sta4 0;na4 */ rw rh ma4;dxa4 cos na4 bA4;dya4 sin na4 bA4;xA4 +- hc dxa4 0;yA4 +- vc dya4 0;td41 cos rw aD4;td42 sin rh aD4;bD4 at2 td41 td42;ctd4 cos rh bD4;std4 sin rw bD4;md4 mod ctd4 std4 0;nd4 */ rw rh md4;dxd4 cos nd4 bD4;dyd4 sin nd4 bD4;xD4 +- hc dxd4 0;yD4 +- vc dyd4 0;xAD4 +- xA4 0 xD4;yAD4 +- yA4 0 yD4;lAD4 mod xAD4 yAD4 0;a4 at2 yAD4 xAD4;dxF4 sin lFD a4;dyF4 cos lFD a4;xF4 +- xD4 dxF4 0;yF4 +- yD4 dyF4 0;xE4 +- xA4 0 dxF4;yE4 +- yA4 0 dyF4;yC4t sin th a4;xC4t cos th a4;yC4 +- yF4 yC4t 0;xC4 +- xF4 0 xC4t;yB4 +- yE4 yC4t 0;xB4 +- xE4 0 xC4t;swAng3 +- bA4 0 bD3;aA5 +- 6600000 0 ha;aD5 +- 6600000 ha 0;ta51 cos rw aA5;ta52 sin rh aA5;bA5 at2 ta51 ta52;td51 cos rw aD5;td52 sin rh aD5;bD5 at2 td51 td52;xD5 +- w 0 xA4;xC5 +- w 0 xB4;xB5 +- w 0 xC4;swAng4 +- bA5 0 bD4;aD6 +- 9000000 ha 0;td61 cos rw aD6;td62 sin rh aD6;bD6 at2 td61 td62;xD6 +- w 0 xA3;xC6 +- w 0 xB3;xB6 +- w 0 xC3;aD7 +- 11400000 ha 0;td71 cos rw aD7;td72 sin rh aD7;bD7 at2 td71 td72;xD7 +- w 0 xA2;xC7 +- w 0 xB2;xB7 +- w 0 xC2;aD8 +- 13800000 ha 0;td81 cos rw aD8;td82 sin rh aD8;bD8 at2 td81 td82;xA8 +- w 0 xD1;xD8 +- w 0 xA1;xC8 +- w 0 xB1;xB8 +- w 0 xC1;aA9 +- 3cd4 0 ha;aD9 +- 3cd4 ha 0;td91 cos rw aD9;td92 sin rh aD9;bD9 at2 td91 td92;ctd9 cos rh bD9;std9 sin rw bD9;md9 mod ctd9 std9 0;nd9 */ rw rh md9;dxd9 cos nd9 bD9;dyd9 sin nd9 bD9;xD9 +- hc dxd9 0;yD9 +- vc dyd9 0;ta91 cos rw aA9;ta92 sin rh aA9;bA9 at2 ta91 ta92;xA9 +- hc 0 dxd9;xF9 +- xD9 0 lFD;xE9 +- xA9 lFD 0;yC9 +- yD9 0 th;swAng5 +- bA9 0 bD8;xCxn1 +/ xB1 xC1 2;yCxn1 +/ yB1 yC1 2;xCxn2 +/ xB2 xC2 2;yCxn2 +/ yB2 yC2 2;xCxn3 +/ xB3 xC3 2;yCxn3 +/ yB3 yC3 2;xCxn4 +/ xB4 xC4 2;yCxn4 +/ yB4 yC4 2;xCxn5 +/ r 0 xCxn4;xCxn6 +/ r 0 xCxn3;xCxn7 +/ r 0 xCxn2;xCxn8 +/ r 0 xCxn1", "rect": "xA8 yD1 xD1 yD3", "cxn": "18600000 xCxn1 yCxn1;21000000 xCxn2 yCxn2;1800000 xCxn3 yCxn3;4200000 xCxn4 yCxn4;6600000 xCxn5 yCxn4;9000000 xCxn6 yCxn3;11400000 xCxn7 yCxn2;13800000 xCxn8 yCxn1;3cd4 hc yC9", "path": ["0 0 norm 1 1|M xA1 yA1|L xB1 yB1|L xC1 yC1|L xD1 yD1|A rw rh bD1 swAng1|L xB2 yB2|L xC2 yC2|L xD2 yD2|A rw rh bD2 swAng2|L xB3 yB3|L xC3 yC3|L xD3 yD3|A rw rh bD3 swAng3|L xB4 yB4|L xC4 yC4|L xD4 yD4|A rw rh bD4 swAng4|L xB5 yC4|L xC5 yB4|L xD5 yA4|A rw rh bD5 swAng3|L xB6 yC3|L xC6 yB3|L xD6 yA3|A rw rh bD6 swAng2|L xB7 yC2|L xC7 yB2|L xD7 yA2|A rw rh bD7 swAng1|L xB8 yC1|L xC8 yB1|L xD8 yA1|A rw rh bD8 swAng5|L xE9 yC9|L xF9 yC9|L xD9 yD9|A rw rh bD9 swAng5|Z"] }, "halfFrame": { "av": "adj1 val 33333;adj2 val 33333", "gd": "maxAdj2 */ 100000 w ss;a2 pin 0 adj2 maxAdj2;x1 */ ss a2 100000;g1 */ h x1 w;g2 +- h 0 g1;maxAdj1 */ 100000 g2 ss;a1 pin 0 adj1 maxAdj1;y1 */ ss a1 100000;dx2 */ y1 w h;x2 +- r 0 dx2;dy2 */ x1 h w;y2 +- b 0 dy2;cx1 */ x1 1 2;cy1 +/ y2 b 2;cx2 +/ x2 r 2;cy2 */ y1 1 2", "rect": "l t r b", "cxn": "0 cx2 cy2;cd4 cx1 cy1;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 1 1|M l t|L r t|L x2 y1|L x1 y1|L x1 y2|L l b|Z"] }, "heart": { "gd": "dx1 */ w 49 48;dx2 */ w 10 48;x1 +- hc 0 dx1;x2 +- hc 0 dx2;x3 +- hc dx2 0;x4 +- hc dx1 0;y1 +- t 0 hd3;il */ w 1 6;ir */ w 5 6;ib */ h 2 3", "rect": "il hd4 ir ib", "cxn": "3cd4 hc hd4;cd4 hc b", "path": ["0 0 norm 1 1|M hc hd4|C x3 y1 x4 hd4 hc b|C x1 hd4 x2 y1 hc hd4|Z"] }, "heptagon": { "av": "hf val 102572;vf val 105210", "gd": "swd2 */ wd2 hf 100000;shd2 */ hd2 vf 100000;svc */ vc  vf 100000;dx1 */ swd2 97493 100000;dx2 */ swd2 78183 100000;dx3 */ swd2 43388 100000;dy1 */ shd2 62349 100000;dy2 */ shd2 22252 100000;dy3 */ shd2 90097 100000;x1 +- hc 0 dx1;x2 +- hc 0 dx2;x3 +- hc 0 dx3;x4 +- hc dx3 0;x5 +- hc dx2 0;x6 +- hc dx1 0;y1 +- svc 0 dy1;y2 +- svc dy2 0;y3 +- svc dy3 0;ib +- b 0 y1", "rect": "x2 y1 x5 ib", "cxn": "0 x5 y1;0 x6 y2;cd4 x4 y3;cd4 x3 y3;cd2 x1 y2;cd2 x2 y1;3cd4 hc t", "path": ["0 0 norm 1 1|M x1 y2|L x2 y1|L hc t|L x5 y1|L x6 y2|L x4 y3|L x3 y3|Z"] }, "hexagon": { "av": "adj val 25000;vf val 115470", "gd": "maxAdj */ 50000 w ss;a pin 0 adj maxAdj;shd2 */ hd2 vf 100000;x1 */ ss a 100000;x2 +- r 0 x1;dy1 sin shd2 3600000;y1 +- vc 0 dy1;y2 +- vc dy1 0;q1 */ maxAdj -1 2;q2 +- a q1 0;q3 ?: q2 4 2;q4 ?: q2 3 2;q5 ?: q2 q1 0;q6 +/ a q5 q1;q7 */ q6 q4 -1;q8 +- q3 q7 0;il */ w q8 24;it */ h q8 24;ir +- r 0 il;ib +- b 0 it", "rect": "il it ir ib", "cxn": "0 r vc;cd4 x2 y2;cd4 x1 y2;cd2 l vc;3cd4 x1 y1;3cd4 x2 y1", "path": ["0 0 norm 1 1|M l vc|L x1 y1|L x2 y1|L r vc|L x2 y2|L x1 y2|Z"] }, "homePlate": { "av": "adj val 50000", "gd": "maxAdj */ 100000 w ss;a pin 0 adj maxAdj;dx1 */ ss a 100000;x1 +- r 0 dx1;ir +/ x1 r 2;x2 */ x1 1 2", "rect": "l t ir b", "cxn": "3cd4 x2 t;cd2 l vc;cd4 x1 b;0 r vc", "path": ["0 0 norm 1 1|M l t|L x1 t|L r vc|L x1 b|L l b|Z"] }, "horizontalScroll": { "av": "adj val 12500", "gd": "a pin 0 adj 25000;ch */ ss a 100000;ch2 */ ch 1 2;ch4 */ ch 1 4;y3 +- ch ch2 0;y4 +- ch ch 0;y6 +- b 0 ch;y7 +- b 0 ch2;y5 +- y6 0 ch2;x3 +- r 0 ch;x4 +- r 0 ch2", "rect": "ch ch x4 y6", "cxn": "cd4 hc ch;cd2 l vc;3cd4 hc y6;0 r vc", "path": ["0 0 norm 0 0|M r ch2|A ch2 ch2 0 cd4|L x4 ch2|A ch4 ch4 0 cd2|L x3 ch|L ch2 ch|A ch2 ch2 3cd4 -5400000|L l y7|A ch2 ch2 cd2 -10800000|L ch y6|L x4 y6|A ch2 ch2 cd4 -5400000|Z|M ch2 y4|A ch2 ch2 cd4 -5400000|A ch4 ch4 0 -10800000|Z", "0 0 darkenLess 0 0|M ch2 y4|A ch2 ch2 cd4 -5400000|A ch4 ch4 0 -10800000|Z|M x4 ch|A ch2 ch2 cd4 -16200000|A ch4 ch4 cd2 -10800000|Z", "0 0 none 1 0|M l y3|A ch2 ch2 cd2 cd4|L x3 ch|L x3 ch2|A ch2 ch2 cd2 cd2|L r y5|A ch2 ch2 0 cd4|L ch y6|L ch y7|A ch2 ch2 0 cd2|Z|M x3 ch|L x4 ch|A ch2 ch2 cd4 -5400000|M x4 ch|L x4 ch2|A ch4 ch4 0 cd2|M ch2 y4|L ch2 y3|A ch4 ch4 cd2 cd2|A ch2 ch2 0 cd2|M ch y3|L ch y6"] }, "irregularSeal1": { "gd": "x5 */ w 4627 21600;x12 */ w 8485 21600;x21 */ w 16702 21600;x24 */ w 14522 21600;y3 */ h 6320 21600;y6 */ h 8615 21600;y9 */ h 13937 21600;y18 */ h 13290 21600", "rect": "x5 y3 x21 y9", "cxn": "3cd4 x24 t;cd2 l y6;cd4 x12 b;0 r y18", "path": ["21600 21600 norm 1 1|M 10800 5800|L 14522 0|L 14155 5325|L 18380 4457|L 16702 7315|L 21097 8137|L 17607 10475|L 21600 13290|L 16837 12942|L 18145 18095|L 14020 14457|L 13247 19737|L 10532 14935|L 8485 21600|L 7715 15627|L 4762 17617|L 5667 13937|L 135 14587|L 3722 11775|L 0 8615|L 4627 7617|L 370 2295|L 7312 6320|L 8352 2295|Z"] }, "irregularSeal2": { "gd": "x2 */ w 9722 21600;x5 */ w 5372 21600;x16 */ w 11612 21600;x19 */ w 14640 21600;y2 */ h 1887 21600;y3 */ h 6382 21600;y8 */ h 12877 21600;y14 */ h 19712 21600;y16 */ h 18842 21600;y17 */ h 15935 21600;y24 */ h 6645 21600", "rect": "x5 y3 x19 y17", "cxn": "3cd4 x2 y2;cd2 l y8;cd4 x16 y16;0 r y24", "path": ["21600 21600 norm 1 1|M 11462 4342|L 14790 0|L 14525 5777|L 18007 3172|L 16380 6532|L 21600 6645|L 16985 9402|L 18270 11290|L 16380 12310|L 18877 15632|L 14640 14350|L 14942 17370|L 12180 15935|L 11612 18842|L 9872 17370|L 8700 19712|L 7527 18125|L 4917 21600|L 4805 18240|L 1285 17825|L 3330 15370|L 0 12877|L 3935 11592|L 1172 8270|L 5372 7817|L 4502 3625|L 8550 6382|L 9722 1887|Z"] }, "leftArrow": { "av": "adj1 val 50000;adj2 val 50000", "gd": "maxAdj2 */ 100000 w ss;a1 pin 0 adj1 100000;a2 pin 0 adj2 maxAdj2;dx2 */ ss a2 100000;x2 +- l dx2 0;dy1 */ h a1 200000;y1 +- vc 0 dy1;y2 +- vc dy1 0;dx1 */ y1 dx2 hd2;x1 +- x2  0 dx1", "rect": "x1 y1 r y2", "cxn": "3cd4 x2 t;cd2 l vc;cd4 x2 b;0 r vc", "path": ["0 0 norm 1 1|M l vc|L x2 t|L x2 y1|L r y1|L r y2|L x2 y2|L x2 b|Z"] }, "leftArrowCallout": { "av": "adj1 val 25000;adj2 val 25000;adj3 val 25000;adj4 val 64977", "gd": "maxAdj2 */ 50000 h ss;a2 pin 0 adj2 maxAdj2;maxAdj1 */ a2 2 1;a1 pin 0 adj1 maxAdj1;maxAdj3 */ 100000 w ss;a3 pin 0 adj3 maxAdj3;q2 */ a3 ss w;maxAdj4 +- 100000 0 q2;a4 pin 0 adj4 maxAdj4;dy1 */ ss a2 100000;dy2 */ ss a1 200000;y1 +- vc 0 dy1;y2 +- vc 0 dy2;y3 +- vc dy2 0;y4 +- vc dy1 0;x1 */ ss a3 100000;dx2 */ w a4 100000;x2 +- r 0 dx2;x3 +/ x2 r 2", "rect": "x2 t r b", "cxn": "3cd4 x3 t;cd2 l vc;cd4 x3 b;0 r vc", "path": ["0 0 norm 1 1|M l vc|L x1 y1|L x1 y2|L x2 y2|L x2 t|L r t|L r b|L x2 b|L x2 y3|L x1 y3|L x1 y4|Z"] }, "leftBrace": { "av": "adj1 val 8333;adj2 val 50000", "gd": "a2 pin 0 adj2 100000;q1 +- 100000 0 a2;q2 min q1 a2;q3 */ q2 1 2;maxAdj1 */ q3 h ss;a1 pin 0 adj1 maxAdj1;y1 */ ss a1 100000;y3 */ h a2 100000;y4 +- y3 y1 0;dx1 cos wd2 2700000;dy1 sin y1 2700000;il +- r 0 dx1;it +- y1 0 dy1;ib +- b dy1 y1", "rect": "il it r ib", "cxn": "cd4 r t;cd2 l y3;3cd4 r b", "path": ["0 0 norm 0 0|M r b|A wd2 y1 cd4 cd4|L hc y4|A wd2 y1 0 -5400000|A wd2 y1 cd4 -5400000|L hc y1|A wd2 y1 cd2 cd4|Z", "0 0 none 1 1|M r b|A wd2 y1 cd4 cd4|L hc y4|A wd2 y1 0 -5400000|A wd2 y1 cd4 -5400000|L hc y1|A wd2 y1 cd2 cd4"] }, "leftBracket": { "av": "adj val 8333", "gd": "maxAdj */ 50000 h ss;a pin 0 adj maxAdj;y1 */ ss a 100000;y2 +- b 0 y1;dx1 cos w 2700000;dy1 sin y1 2700000;il +- r 0 dx1;it +- y1 0 dy1;ib +- b dy1 y1", "rect": "il it r ib", "cxn": "cd4 r t;cd2 l vc;3cd4 r b", "path": ["0 0 norm 0 0|M r b|A w y1 cd4 cd4|L l y1|A w y1 cd2 cd4|Z", "0 0 none 1 1|M r b|A w y1 cd4 cd4|L l y1|A w y1 cd2 cd4"] }, "leftCircularArrow": { "av": "adj1 val 12500;adj2 val -1142319;adj3 val 1142319;adj4 val 10800000;adj5 val 12500", "gd": "a5 pin 0 adj5 25000;maxAdj1 */ a5 2 1;a1 pin 0 adj1 maxAdj1;enAng pin 1 adj3 21599999;stAng pin 0 adj4 21599999;th */ ss a1 100000;thh */ ss a5 100000;th2 */ th 1 2;rw1 +- wd2 th2 thh;rh1 +- hd2 th2 thh;rw2 +- rw1 0 th;rh2 +- rh1 0 th;rw3 +- rw2 th2 0;rh3 +- rh2 th2 0;wtH sin rw3 enAng;htH cos rh3 enAng;dxH cat2 rw3 htH wtH;dyH sat2 rh3 htH wtH;xH +- hc dxH 0;yH +- vc dyH 0;rI min rw2 rh2;u1 */ dxH dxH 1;u2 */ dyH dyH 1;u3 */ rI rI 1;u4 +- u1 0 u3;u5 +- u2 0 u3;u6 */ u4 u5 u1;u7 */ u6 1 u2;u8 +- 1 0 u7;u9 sqrt u8;u10 */ u4 1 dxH;u11 */ u10 1 dyH;u12 +/ 1 u9 u11;u13 at2 1 u12;u14 +- u13 21600000 0;u15 ?: u13 u13 u14;u16 +- u15 0 enAng;u17 +- u16 21600000 0;u18 ?: u16 u16 u17;u19 +- u18 0 cd2;u20 +- u18 0 21600000;u21 ?: u19 u20 u18;u22 abs u21;minAng */ u22 -1 1;u23 abs adj2;a2 */ u23 -1 1;aAng pin minAng a2 0;ptAng +- enAng aAng 0;wtA sin rw3 ptAng;htA cos rh3 ptAng;dxA cat2 rw3 htA wtA;dyA sat2 rh3 htA wtA;xA +- hc dxA 0;yA +- vc dyA 0;wtE sin rw1 stAng;htE cos rh1 stAng;dxE cat2 rw1 htE wtE;dyE sat2 rh1 htE wtE;xE +- hc dxE 0;yE +- vc dyE 0;wtD sin rw2 stAng;htD cos rh2 stAng;dxD cat2 rw2 htD wtD;dyD sat2 rh2 htD wtD;xD +- hc dxD 0;yD +- vc dyD 0;dxG cos thh ptAng;dyG sin thh ptAng;xG +- xH dxG 0;yG +- yH dyG 0;dxB cos thh ptAng;dyB sin thh ptAng;xB +- xH 0 dxB 0;yB +- yH 0 dyB 0;sx1 +- xB 0 hc;sy1 +- yB 0 vc;sx2 +- xG 0 hc;sy2 +- yG 0 vc;rO min rw1 rh1;x1O */ sx1 rO rw1;y1O */ sy1 rO rh1;x2O */ sx2 rO rw1;y2O */ sy2 rO rh1;dxO +- x2O 0 x1O;dyO +- y2O 0 y1O;dO mod dxO dyO 0;q1 */ x1O y2O 1;q2 */ x2O y1O 1;DO +- q1 0 q2;q3 */ rO rO 1;q4 */ dO dO 1;q5 */ q3 q4 1;q6 */ DO DO 1;q7 +- q5 0 q6;q8 max q7 0;sdelO sqrt q8;ndyO */ dyO -1 1;sdyO ?: ndyO -1 1;q9 */ sdyO dxO 1;q10 */ q9 sdelO 1;q11 */ DO dyO 1;dxF1 +/ q11 q10 q4;q12 +- q11 0 q10;dxF2 */ q12 1 q4;adyO abs dyO;q13 */ adyO sdelO 1;q14 */ DO dxO -1;dyF1 +/ q14 q13 q4;q15 +- q14 0 q13;dyF2 */ q15 1 q4;q16 +- x2O 0 dxF1;q17 +- x2O 0 dxF2;q18 +- y2O 0 dyF1;q19 +- y2O 0 dyF2;q20 mod q16 q18 0;q21 mod q17 q19 0;q22 +- q21 0 q20;dxF ?: q22 dxF1 dxF2;dyF ?: q22 dyF1 dyF2;sdxF */ dxF rw1 rO;sdyF */ dyF rh1 rO;xF +- hc sdxF 0;yF +- vc sdyF 0;x1I */ sx1 rI rw2;y1I */ sy1 rI rh2;x2I */ sx2 rI rw2;y2I */ sy2 rI rh2;dxI +- x2I 0 x1I;dyI +- y2I 0 y1I;dI mod dxI dyI 0;v1 */ x1I y2I 1;v2 */ x2I y1I 1;DI +- v1 0 v2;v3 */ rI rI 1;v4 */ dI dI 1;v5 */ v3 v4 1;v6 */ DI DI 1;v7 +- v5 0 v6;v8 max v7 0;sdelI sqrt v8;v9 */ sdyO dxI 1;v10 */ v9 sdelI 1;v11 */ DI dyI 1;dxC1 +/ v11 v10 v4;v12 +- v11 0 v10;dxC2 */ v12 1 v4;adyI abs dyI;v13 */ adyI sdelI 1;v14 */ DI dxI -1;dyC1 +/ v14 v13 v4;v15 +- v14 0 v13;dyC2 */ v15 1 v4;v16 +- x1I 0 dxC1;v17 +- x1I 0 dxC2;v18 +- y1I 0 dyC1;v19 +- y1I 0 dyC2;v20 mod v16 v18 0;v21 mod v17 v19 0;v22 +- v21 0 v20;dxC ?: v22 dxC1 dxC2;dyC ?: v22 dyC1 dyC2;sdxC */ dxC rw2 rI;sdyC */ dyC rh2 rI;xC +- hc sdxC 0;yC +- vc sdyC 0;ist0 at2 sdxC sdyC;ist1 +- ist0 21600000 0;istAng0 ?: ist0 ist0 ist1;isw1 +- stAng 0 istAng0;isw2 +- isw1 21600000 0;iswAng0 ?: isw1 isw1 isw2;istAng +- istAng0 iswAng0 0;iswAng +- 0 0 iswAng0;p1 +- xF 0 xC;p2 +- yF 0 yC;p3 mod p1 p2 0;p4 */ p3 1 2;p5 +- p4 0 thh;xGp ?: p5 xF xG;yGp ?: p5 yF yG;xBp ?: p5 xC xB;yBp ?: p5 yC yB;en0 at2 sdxF sdyF;en1 +- en0 21600000 0;en2 ?: en0 en0 en1;sw0 +- en2 0 stAng;sw1 +- sw0 0 21600000;swAng ?: sw0 sw1 sw0;stAng0 +- stAng swAng 0;swAng0 +- 0 0 swAng;wtI sin rw3 stAng;htI cos rh3 stAng;dxI cat2 rw3 htI wtI;dyI sat2 rh3 htI wtI;xI +- hc dxI 0;yI +- vc dyI 0;aI +- stAng cd4 0;aA +- ptAng 0 cd4;aB +- ptAng cd2 0;idx cos rw1 2700000;idy sin rh1 2700000;il +- hc 0 idx;ir +- hc idx 0;it +- vc 0 idy;ib +- vc idy 0", "rect": "il it ir ib", "cxn": "aI xI yI;ptAng xGp yGp;aA xA yA;aB xBp yBp", "path": ["0 0 norm 1 1|M xE yE|L xD yD|A rw2 rh2 istAng iswAng|L xBp yBp|L xA yA|L xGp yGp|L xF yF|A rw1 rh1 stAng0 swAng0|Z"] }, "leftRightArrow": { "av": "adj1 val 50000;adj2 val 50000", "gd": "maxAdj2 */ 50000 w ss;a1 pin 0 adj1 100000;a2 pin 0 adj2 maxAdj2;x2 */ ss a2 100000;x3 +- r 0 x2;dy */ h a1 200000;y1 +- vc 0 dy;y2 +- vc dy 0;dx1 */ y1 x2 hd2;x1 +- x2 0 dx1;x4 +- x3 dx1 0", "rect": "x1 y1 x4 y2", "cxn": "0 r vc;cd4 x3 b;cd4 x2 b;cd2 l vc;3cd4 x2 t;3cd4 x3 t", "path": ["0 0 norm 1 1|M l vc|L x2 t|L x2 y1|L x3 y1|L x3 t|L r vc|L x3 b|L x3 y2|L x2 y2|L x2 b|Z"] }, "leftRightArrowCallout": { "av": "adj1 val 25000;adj2 val 25000;adj3 val 25000;adj4 val 48123", "gd": "maxAdj2 */ 50000 h ss;a2 pin 0 adj2 maxAdj2;maxAdj1 */ a2 2 1;a1 pin 0 adj1 maxAdj1;maxAdj3 */ 50000 w ss;a3 pin 0 adj3 maxAdj3;q2 */ a3 ss wd2;maxAdj4 +- 100000 0 q2;a4 pin 0 adj4 maxAdj4;dy1 */ ss a2 100000;dy2 */ ss a1 200000;y1 +- vc 0 dy1;y2 +- vc 0 dy2;y3 +- vc dy2 0;y4 +- vc dy1 0;x1 */ ss a3 100000;x4 +- r 0 x1;dx2 */ w a4 200000;x2 +- hc 0 dx2;x3 +- hc dx2 0", "rect": "x2 t x3 b", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["0 0 norm 1 1|M l vc|L x1 y1|L x1 y2|L x2 y2|L x2 t|L x3 t|L x3 y2|L x4 y2|L x4 y1|L r vc|L x4 y4|L x4 y3|L x3 y3|L x3 b|L x2 b|L x2 y3|L x1 y3|L x1 y4|Z"] }, "leftRightCircularArrow": { "av": "adj1 val 12500;adj2 val 1142319;adj3 val 20457681;adj4 val 11942319;adj5 val 12500", "gd": "a5 pin 0 adj5 25000;maxAdj1 */ a5 2 1;a1 pin 0 adj1 maxAdj1;enAng pin 1 adj3 21599999;stAng pin 0 adj4 21599999;th */ ss a1 100000;thh */ ss a5 100000;th2 */ th 1 2;rw1 +- wd2 th2 thh;rh1 +- hd2 th2 thh;rw2 +- rw1 0 th;rh2 +- rh1 0 th;rw3 +- rw2 th2 0;rh3 +- rh2 th2 0;wtH sin rw3 enAng;htH cos rh3 enAng;dxH cat2 rw3 htH wtH;dyH sat2 rh3 htH wtH;xH +- hc dxH 0;yH +- vc dyH 0;rI min rw2 rh2;u1 */ dxH dxH 1;u2 */ dyH dyH 1;u3 */ rI rI 1;u4 +- u1 0 u3;u5 +- u2 0 u3;u6 */ u4 u5 u1;u7 */ u6 1 u2;u8 +- 1 0 u7;u9 sqrt u8;u10 */ u4 1 dxH;u11 */ u10 1 dyH;u12 +/ 1 u9 u11;u13 at2 1 u12;u14 +- u13 21600000 0;u15 ?: u13 u13 u14;u16 +- u15 0 enAng;u17 +- u16 21600000 0;u18 ?: u16 u16 u17;u19 +- u18 0 cd2;u20 +- u18 0 21600000;u21 ?: u19 u20 u18;maxAng abs u21;aAng pin 0 adj2 maxAng;ptAng +- enAng aAng 0;wtA sin rw3 ptAng;htA cos rh3 ptAng;dxA cat2 rw3 htA wtA;dyA sat2 rh3 htA wtA;xA +- hc dxA 0;yA +- vc dyA 0;dxG cos thh ptAng;dyG sin thh ptAng;xG +- xH dxG 0;yG +- yH dyG 0;dxB cos thh ptAng;dyB sin thh ptAng;xB +- xH 0 dxB 0;yB +- yH 0 dyB 0;sx1 +- xB 0 hc;sy1 +- yB 0 vc;sx2 +- xG 0 hc;sy2 +- yG 0 vc;rO min rw1 rh1;x1O */ sx1 rO rw1;y1O */ sy1 rO rh1;x2O */ sx2 rO rw1;y2O */ sy2 rO rh1;dxO +- x2O 0 x1O;dyO +- y2O 0 y1O;dO mod dxO dyO 0;q1 */ x1O y2O 1;q2 */ x2O y1O 1;DO +- q1 0 q2;q3 */ rO rO 1;q4 */ dO dO 1;q5 */ q3 q4 1;q6 */ DO DO 1;q7 +- q5 0 q6;q8 max q7 0;sdelO sqrt q8;ndyO */ dyO -1 1;sdyO ?: ndyO -1 1;q9 */ sdyO dxO 1;q10 */ q9 sdelO 1;q11 */ DO dyO 1;dxF1 +/ q11 q10 q4;q12 +- q11 0 q10;dxF2 */ q12 1 q4;adyO abs dyO;q13 */ adyO sdelO 1;q14 */ DO dxO -1;dyF1 +/ q14 q13 q4;q15 +- q14 0 q13;dyF2 */ q15 1 q4;q16 +- x2O 0 dxF1;q17 +- x2O 0 dxF2;q18 +- y2O 0 dyF1;q19 +- y2O 0 dyF2;q20 mod q16 q18 0;q21 mod q17 q19 0;q22 +- q21 0 q20;dxF ?: q22 dxF1 dxF2;dyF ?: q22 dyF1 dyF2;sdxF */ dxF rw1 rO;sdyF */ dyF rh1 rO;xF +- hc sdxF 0;yF +- vc sdyF 0;x1I */ sx1 rI rw2;y1I */ sy1 rI rh2;x2I */ sx2 rI rw2;y2I */ sy2 rI rh2;dxI +- x2I 0 x1I;dyI +- y2I 0 y1I;dI mod dxI dyI 0;v1 */ x1I y2I 1;v2 */ x2I y1I 1;DI +- v1 0 v2;v3 */ rI rI 1;v4 */ dI dI 1;v5 */ v3 v4 1;v6 */ DI DI 1;v7 +- v5 0 v6;v8 max v7 0;sdelI sqrt v8;v9 */ sdyO dxI 1;v10 */ v9 sdelI 1;v11 */ DI dyI 1;dxC1 +/ v11 v10 v4;v12 +- v11 0 v10;dxC2 */ v12 1 v4;adyI abs dyI;v13 */ adyI sdelI 1;v14 */ DI dxI -1;dyC1 +/ v14 v13 v4;v15 +- v14 0 v13;dyC2 */ v15 1 v4;v16 +- x1I 0 dxC1;v17 +- x1I 0 dxC2;v18 +- y1I 0 dyC1;v19 +- y1I 0 dyC2;v20 mod v16 v18 0;v21 mod v17 v19 0;v22 +- v21 0 v20;dxC ?: v22 dxC1 dxC2;dyC ?: v22 dyC1 dyC2;sdxC */ dxC rw2 rI;sdyC */ dyC rh2 rI;xC +- hc sdxC 0;yC +- vc sdyC 0;wtI sin rw3 stAng;htI cos rh3 stAng;dxI cat2 rw3 htI wtI;dyI sat2 rh3 htI wtI;xI +- hc dxI 0;yI +- vc dyI 0;lptAng +- stAng 0 aAng;wtL sin rw3 lptAng;htL cos rh3 lptAng;dxL cat2 rw3 htL wtL;dyL sat2 rh3 htL wtL;xL +- hc dxL 0;yL +- vc dyL 0;dxK cos thh lptAng;dyK sin thh lptAng;xK +- xI dxK 0;yK +- yI dyK 0;dxJ cos thh lptAng;dyJ sin thh lptAng;xJ +- xI 0 dxJ 0;yJ +- yI 0 dyJ 0;p1 +- xF 0 xC;p2 +- yF 0 yC;p3 mod p1 p2 0;p4 */ p3 1 2;p5 +- p4 0 thh;xGp ?: p5 xF xG;yGp ?: p5 yF yG;xBp ?: p5 xC xB;yBp ?: p5 yC yB;en0 at2 sdxF sdyF;en1 +- en0 21600000 0;en2 ?: en0 en0 en1;od0 +- en2 0 enAng;od1 +- od0 21600000 0;od2 ?: od0 od0 od1;st0 +- stAng 0 od2;st1 +- st0 21600000 0;st2 ?: st0 st0 st1;sw0 +- en2 0 st2;sw1 +- sw0 21600000 0;swAng ?: sw0 sw0 sw1;ist0 at2 sdxC sdyC;ist1 +- ist0 21600000 0;istAng ?: ist0 ist0 ist1;id0 +- istAng 0 enAng;id1 +- id0 0 21600000;id2 ?: id0 id1 id0;ien0 +- stAng 0 id2;ien1 +- ien0 0 21600000;ien2 ?: ien1 ien1 ien0;isw1 +- ien2 0 istAng;isw2 +- isw1 0 21600000;iswAng ?: isw1 isw2 isw1;wtE sin rw1 st2;htE cos rh1 st2;dxE cat2 rw1 htE wtE;dyE sat2 rh1 htE wtE;xE +- hc dxE 0;yE +- vc dyE 0;wtD sin rw2 ien2;htD cos rh2 ien2;dxD cat2 rw2 htD wtD;dyD sat2 rh2 htD wtD;xD +- hc dxD 0;yD +- vc dyD 0;xKp ?: p5 xE xK;yKp ?: p5 yE yK;xJp ?: p5 xD xJ;yJp ?: p5 yD yJ;aL +- lptAng 0 cd4;aA +- ptAng cd4 0;aB +- ptAng cd2 0;aJ +- lptAng cd2 0;idx cos rw1 2700000;idy sin rh1 2700000;il +- hc 0 idx;ir +- hc idx 0;it +- vc 0 idy;ib +- vc idy 0", "rect": "il it ir ib", "cxn": "aL xL yL;lptAng xKp yKp;ptAng xGp yGp;aA xA yA;aB xBp yBp;aJ xJp yJp", "path": ["0 0 norm 1 1|M xL yL|L xKp yKp|L xE yE|A rw1 rh1 st2 swAng|L xGp yGp|L xA yA|L xBp yBp|L xC yC|A rw2 rh2 istAng iswAng|L xJp yJp|Z"] }, "leftRightRibbon": { "av": "adj1 val 50000;adj2 val 50000;adj3 val 16667", "gd": "a3 pin 0 adj3 33333;maxAdj1 +- 100000 0 a3;a1 pin 0 adj1 maxAdj1;w1 +- wd2 0 wd32;maxAdj2 */ 100000 w1 ss;a2 pin 0 adj2 maxAdj2;x1 */ ss a2 100000;x4 +- r 0 x1;dy1 */ h a1 200000;dy2 */ h a3 -200000;ly1 +- vc dy2 dy1;ry4 +- vc dy1 dy2;ly2 +- ly1 dy1 0;ry3 +- b 0 ly2;ly4 */ ly2 2 1;ry1 +- b 0 ly4;ly3 +- ly4 0 ly1;ry2 +- b 0 ly3;hR */ a3 ss 400000;x2 +- hc 0 wd32;x3 +- hc wd32 0;y1 +- ly1 hR 0;y2 +- ry2 0 hR", "rect": "x1 ly1 x4 ry4", "cxn": "0 r ry3;cd4 x4 b;cd4 x1 ly4;cd2 l ly2;3cd4 x1 t;3cd4 x4 ry1", "path": ["0 0 norm 0 0|M l ly2|L x1 t|L x1 ly1|L hc ly1|A wd32 hR 3cd4 cd2|A wd32 hR 3cd4 -10800000|L x4 ry2|L x4 ry1|L r ry3|L x4 b|L x4 ry4|L hc ry4|A wd32 hR cd4 cd4|L x2 ly3|L x1 ly3|L x1 ly4|Z", "0 0 darkenLess 0 0|M x3 y1|A wd32 hR 0 cd4|A wd32 hR 3cd4 -10800000|L x3 ry2|Z", "0 0 none 1 0|M l ly2|L x1 t|L x1 ly1|L hc ly1|A wd32 hR 3cd4 cd2|A wd32 hR 3cd4 -10800000|L x4 ry2|L x4 ry1|L r ry3|L x4 b|L x4 ry4|L hc ry4|A wd32 hR cd4 cd4|L x2 ly3|L x1 ly3|L x1 ly4|Z|M x3 y1|L x3 ry2|M x2 y2|L x2 ly3"] }, "leftRightUpArrow": { "av": "adj1 val 25000;adj2 val 25000;adj3 val 25000", "gd": "a2 pin 0 adj2 50000;maxAdj1 */ a2 2 1;a1 pin 0 adj1 maxAdj1;q1 +- 100000 0 maxAdj1;maxAdj3 */ q1 1 2;a3 pin 0 adj3 maxAdj3;x1 */ ss a3 100000;dx2 */ ss a2 100000;x2 +- hc 0 dx2;x5 +- hc dx2 0;dx3 */ ss a1 200000;x3 +- hc 0 dx3;x4 +- hc dx3 0;x6 +- r 0 x1;dy2 */ ss a2 50000;y2 +- b 0 dy2;y4 +- b 0 dx2;y3 +- y4 0 dx3;y5 +- y4 dx3 0;il */ dx3 x1 dx2;ir +- r 0 il", "rect": "il y3 ir y5", "cxn": "3cd4 hc t;cd2 l y4;cd4 hc y5;0 r y4", "path": ["0 0 norm 1 1|M l y4|L x1 y2|L x1 y3|L x3 y3|L x3 x1|L x2 x1|L hc t|L x5 x1|L x4 x1|L x4 y3|L x6 y3|L x6 y2|L r y4|L x6 b|L x6 y5|L x1 y5|L x1 b|Z"] }, "leftUpArrow": { "av": "adj1 val 25000;adj2 val 25000;adj3 val 25000", "gd": "a2 pin 0 adj2 50000;maxAdj1 */ a2 2 1;a1 pin 0 adj1 maxAdj1;maxAdj3 +- 100000 0 maxAdj1;a3 pin 0 adj3 maxAdj3;x1 */ ss a3 100000;dx2 */ ss a2 50000;x2 +- r 0 dx2;y2 +- b 0 dx2;dx4 */ ss a2 100000;x4 +- r 0 dx4;y4 +- b 0 dx4;dx3 */ ss a1 200000;x3 +- x4 0 dx3;x5 +- x4 dx3 0;y3 +- y4 0 dx3;y5 +- y4 dx3 0;il */ dx3 x1 dx4;cx1 +/ x1 x5 2;cy1 +/ x1 y5 2", "rect": "il y3 x4 y5", "cxn": "3cd4 x4 t;cd2 x2 x1;3cd4 x1 y2;cd2 l y4;cd4 x1 b;cd4 cx1 y5;0 x5 cy1;0 r x1", "path": ["0 0 norm 1 1|M l y4|L x1 y2|L x1 y3|L x3 y3|L x3 x1|L x2 x1|L x4 t|L r x1|L x5 x1|L x5 y5|L x1 y5|L x1 b|Z"] }, "lightningBolt": { "gd": "x1 */ w 5022 21600;x3 */ w 8472 21600;x4 */ w 8757 21600;x5 */ w 10012 21600;x8 */ w 12860 21600;x9 */ w 13917 21600;x11 */ w 16577 21600;y1 */ h 3890 21600;y2 */ h 6080 21600;y4 */ h 7437 21600;y6 */ h 9705 21600;y7 */ h 12007 21600;y10 */ h 14277 21600;y11 */ h 14915 21600", "rect": "x4 y4 x9 y10", "cxn": "3cd4 x3 t;3cd4 l y1;cd2 x1 y6;cd2 x5 y11;cd4 r b;0 x11 y7;0 x8 y2", "path": ["21600 21600 norm 1 1|M 8472 0|L 12860 6080|L 11050 6797|L 16577 12007|L 14767 12877|L 21600 21600|L 10012 14915|L 12222 13987|L 5022 9705|L 7602 8382|L 0 3890|Z"] }, "line": { "cxn": "cd4 l t;3cd4 r b", "path": ["0 0 norm 1 1|M l t|L r b"] }, "lineInv": { "cxn": "cd4 l b;3cd4 r t", "path": ["0 0 norm 1 1|M l b|L r t"] }, "mathDivide": { "av": "adj1 val 23520;adj2 val 5880;adj3 val 11760", "gd": "a1 pin 1000 adj1 36745;ma1 +- 0 0 a1;ma3h +/ 73490 ma1 4;ma3w */ 36745 w h;maxAdj3 min ma3h ma3w;a3 pin 1000 adj3 maxAdj3;m4a3 */ -4 a3 1;maxAdj2 +- 73490 m4a3 a1;a2 pin 0 adj2 maxAdj2;dy1 */ h a1 200000;yg */ h a2 100000;rad */ h a3 100000;dx1 */ w 73490 200000;y3 +- vc 0 dy1;y4 +- vc dy1 0;a +- yg rad 0;y2 +- y3 0 a;y1 +- y2 0 rad;y5 +- b 0 y1;x1 +- hc 0 dx1;x3 +- hc dx1 0;x2 +- hc 0 rad", "rect": "x1 y3 x3 y4", "cxn": "0 x3 vc;cd4 hc y5;cd2 x1 vc;3cd4 hc y1", "path": ["0 0 norm 1 1|M hc y1|A rad rad 3cd4 21600000|Z|M hc y5|A rad rad cd4 21600000|Z|M x1 y3|L x3 y3|L x3 y4|L x1 y4|Z"] }, "mathEqual": { "av": "adj1 val 23520;adj2 val 11760", "gd": "a1 pin 0 adj1 36745;2a1 */ a1 2 1;mAdj2 +- 100000 0 2a1;a2 pin 0 adj2 mAdj2;dy1 */ h a1 100000;dy2 */ h a2 200000;dx1 */ w 73490 200000;y2 +- vc 0 dy2;y3 +- vc dy2 0;y1 +- y2 0 dy1;y4 +- y3 dy1 0;x1 +- hc 0 dx1;x2 +- hc dx1 0;yC1 +/ y1 y2 2;yC2 +/ y3 y4 2", "rect": "x1 y1 x2 y4", "cxn": "0 x2 yC1;0 x2 yC2;cd4 hc y4;cd2 x1 yC1;cd2 x1 yC2;3cd4 hc y1", "path": ["0 0 norm 1 1|M x1 y1|L x2 y1|L x2 y2|L x1 y2|Z|M x1 y3|L x2 y3|L x2 y4|L x1 y4|Z"] }, "mathMinus": { "av": "adj1 val 23520", "gd": "a1 pin 0 adj1 100000;dy1 */ h a1 200000;dx1 */ w 73490 200000;y1 +- vc 0 dy1;y2 +- vc dy1 0;x1 +- hc 0 dx1;x2 +- hc dx1 0", "rect": "x1 y1 x2 y2", "cxn": "0 x2 vc;cd4 hc y2;cd2 x1 vc;3cd4 hc y1", "path": ["0 0 norm 1 1|M x1 y1|L x2 y1|L x2 y2|L x1 y2|Z"] }, "mathMultiply": { "av": "adj1 val 23520", "gd": "a1 pin 0 adj1 51965;th */ ss a1 100000;a at2 w h;sa sin 1 a;ca cos 1 a;ta tan 1 a;dl mod w h 0;rw */ dl 51965 100000;lM +- dl 0 rw;xM */ ca lM 2;yM */ sa lM 2;dxAM */ sa th 2;dyAM */ ca th 2;xA +- xM 0 dxAM;yA +- yM dyAM 0;xB +- xM dxAM 0;yB +- yM 0 dyAM;xBC +- hc 0 xB;yBC */ xBC ta 1;yC +- yBC yB 0;xD +- r 0 xB;xE +- r 0 xA;yFE +- vc 0 yA;xFE */ yFE 1 ta;xF +- xE 0 xFE;xL +- xA xFE 0;yG +- b 0 yA;yH +- b 0 yB;yI +- b 0 yC;xC2 +- r 0 xM;yC3 +- b 0 yM", "rect": "xA yB xE yH", "cxn": "cd2 xM yM;3cd4 xC2 yM;0 xC2 yC3;cd4 xM yC3", "path": ["0 0 norm 1 1|M xA yA|L xB yB|L hc yC|L xD yB|L xE yA|L xF vc|L xE yG|L xD yH|L hc yI|L xB yH|L xA yG|L xL vc|Z"] }, "mathNotEqual": { "av": "adj1 val 23520;adj2 val 6600000;adj3 val 11760", "gd": "a1 pin 0 adj1 50000;crAng pin 4200000 adj2 6600000;2a1 */ a1 2 1;maxAdj3 +- 100000 0 2a1;a3 pin 0 adj3 maxAdj3;dy1 */ h a1 100000;dy2 */ h a3 200000;dx1 */ w 73490 200000;x1 +- hc 0 dx1;x8 +- hc dx1 0;y2 +- vc 0 dy2;y3 +- vc dy2 0;y1 +- y2 0 dy1;y4 +- y3 dy1 0;cadj2 +- crAng 0 cd4;xadj2 tan hd2 cadj2;len mod xadj2 hd2 0;bhw */ len dy1 hd2;bhw2 */ bhw 1 2;x7 +- hc xadj2 bhw2;dx67 */ xadj2 y1 hd2;x6 +- x7 0 dx67;dx57 */ xadj2 y2 hd2;x5 +- x7 0 dx57;dx47 */ xadj2 y3 hd2;x4 +- x7 0 dx47;dx37 */ xadj2 y4 hd2;x3 +- x7 0 dx37;dx27 */ xadj2 2 1;x2 +- x7 0 dx27;rx7 +- x7 bhw 0;rx6 +- x6 bhw 0;rx5 +- x5 bhw 0;rx4 +- x4 bhw 0;rx3 +- x3 bhw 0;rx2 +- x2 bhw 0;dx7 */ dy1 hd2 len;rxt +- x7 dx7 0;lxt +- rx7 0 dx7;rx ?: cadj2 rxt rx7;lx ?: cadj2 x7 lxt;dy3 */ dy1 xadj2 len;dy4 +- 0 0 dy3;ry ?: cadj2 dy3 t;ly ?: cadj2 t dy4;dlx +- w 0 rx;drx +- w 0 lx;dly +- h 0 ry;dry +- h 0 ly;xC1 +/ rx lx 2;xC2 +/ drx dlx 2;yC1 +/ ry ly 2;yC2 +/ y1 y2 2;yC3 +/ y3 y4 2;yC4 +/ dry dly 2", "rect": "x1 y1 x8 y4", "cxn": "0 x8 yC2;0 x8 yC3;cd4 xC2 yC4;cd2 x1 yC2;cd2 x1 yC3;3cd4 xC1 yC1", "path": ["0 0 norm 1 1|M x1 y1|L x6 y1|L lx ly|L rx ry|L rx6 y1|L x8 y1|L x8 y2|L rx5 y2|L rx4 y3|L x8 y3|L x8 y4|L rx3 y4|L drx dry|L dlx dly|L x3 y4|L x1 y4|L x1 y3|L x4 y3|L x5 y2|L x1 y2|Z"] }, "mathPlus": { "av": "adj1 val 23520", "gd": "a1 pin 0 adj1 73490;dx1 */ w 73490 200000;dy1 */ h 73490 200000;dx2 */ ss a1 200000;x1 +- hc 0 dx1;x2 +- hc 0 dx2;x3 +- hc dx2 0;x4 +- hc dx1 0;y1 +- vc 0 dy1;y2 +- vc 0 dx2;y3 +- vc dx2 0;y4 +- vc dy1 0", "rect": "x1 y2 x4 y3", "cxn": "0 x4 vc;cd4 hc y4;cd2 x1 vc;3cd4 hc y1", "path": ["0 0 norm 1 1|M x1 y2|L x2 y2|L x2 y1|L x3 y1|L x3 y2|L x4 y2|L x4 y3|L x3 y3|L x3 y4|L x2 y4|L x2 y3|L x1 y3|Z"] }, "moon": { "av": "adj val 50000", "gd": "a pin 0 adj 87500;g0 */ ss a 100000;g0w */ g0 w ss;g1 +- ss 0 g0;g2 */ g0 g0 g1;g3 */ ss ss g1;g4 */ g3 2 1;g5 +- g4 0 g2;g6 +- g5 0 g0;g6w */ g6 w ss;g7 */ g5 1 2;g8 +- g7 0 g0;dy1 */ g8 hd2 ss;g10h +- vc 0 dy1;g11h +- vc dy1 0;g12 */ g0 9598 32768;g12w */ g12 w ss;g13 +- ss 0 g12;q1 */ ss ss 1;q2 */ g13 g13 1;q3 +- q1 0 q2;q4 sqrt q3;dy4 */ q4 hd2 ss;g15h +- vc 0 dy4;g16h +- vc dy4 0;g17w +- g6w 0 g0w;g18w */ g17w 1 2;dx2p +- g0w g18w w;dx2 */ dx2p -1 1;dy2 */ hd2 -1 1;stAng1 at2 dx2 dy2;enAngp1 at2 dx2 hd2;enAng1 +- enAngp1 0 21600000;swAng1 +- enAng1 0 stAng1", "rect": "g12w g15h g0w g16h", "cxn": "3cd4 r t;cd2 l vc;cd4 r b;0 g0w vc", "path": ["0 0 norm 1 1|M r b|A w hd2 cd4 cd2|A g18w dy1 stAng1 swAng1|Z"] }, "nonIsoscelesTrapezoid": { "av": "adj1 val 25000;adj2 val 25000", "gd": "maxAdj */ 50000 w ss;a1 pin 0 adj1 maxAdj;a2 pin 0 adj2 maxAdj;x1 */ ss a1 200000;x2 */ ss a1 100000;dx3 */ ss a2 100000;x3 +- r 0 dx3;x4 +/ r x3 2;il */ wd3 a1 maxAdj;adjm max a1 a2;it */ hd3 adjm maxAdj;irt */ wd3 a2 maxAdj;ir +- r 0 irt", "rect": "il it ir b", "cxn": "0 x4 vc;cd4 hc b;cd2 x1 vc;3cd4 hc t", "path": ["0 0 norm 1 1|M l b|L x2 t|L x3 t|L r b|Z"] }, "noSmoking": { "av": "adj val 18750", "gd": "a pin 0 adj 50000;dr */ ss a 100000;iwd2 +- wd2 0 dr;ihd2 +- hd2 0 dr;ang at2 w h;ct cos ihd2 ang;st sin iwd2 ang;m mod ct st 0;n */ iwd2 ihd2 m;drd2 */ dr 1 2;dang at2 n drd2;dang2 */ dang 2 1;swAng +- -10800000 dang2 0;t3 at2 w h;stAng1 +- t3 0 dang;stAng2 +- stAng1 0 cd2;ct1 cos ihd2 stAng1;st1 sin iwd2 stAng1;m1 mod ct1 st1 0;n1 */ iwd2 ihd2 m1;dx1 cos n1 stAng1;dy1 sin n1 stAng1;x1 +- hc dx1 0;y1 +- vc dy1 0;x2 +- hc 0 dx1;y2 +- vc 0 dy1;idx cos wd2 2700000;idy sin hd2 2700000;il +- hc 0 idx;ir +- hc idx 0;it +- vc 0 idy;ib +- vc idy 0", "rect": "il it ir ib", "cxn": "3cd4 hc t;3cd4 il it;cd2 l vc;cd4 il ib;cd4 hc b;cd4 ir ib;0 r vc;3cd4 ir it", "path": ["0 0 norm 1 1|M l vc|A wd2 hd2 cd2 cd4|A wd2 hd2 3cd4 cd4|A wd2 hd2 0 cd4|A wd2 hd2 cd4 cd4|Z|M x1 y1|A iwd2 ihd2 stAng1 swAng|Z|M x2 y2|A iwd2 ihd2 stAng2 swAng|Z"] }, "notchedRightArrow": { "av": "adj1 val 50000;adj2 val 50000", "gd": "maxAdj2 */ 100000 w ss;a1 pin 0 adj1 100000;a2 pin 0 adj2 maxAdj2;dx2 */ ss a2 100000;x2 +- r 0 dx2;dy1 */ h a1 200000;y1 +- vc 0 dy1;y2 +- vc dy1 0;x1 */ dy1 dx2 hd2;x3 +- r 0 x1", "rect": "x1 y1 x3 y2", "cxn": "3cd4 x2 t;cd2 x1 vc;cd4 x2 b;0 r vc", "path": ["0 0 norm 1 1|M l y1|L x2 y1|L x2 t|L r vc|L x2 b|L x2 y2|L l y2|L x1 vc|Z"] }, "octagon": { "av": "adj val 29289", "gd": "a pin 0 adj 50000;x1 */ ss a 100000;x2 +- r 0 x1;y2 +- b 0 x1;il */ x1 1 2;ir +- r 0 il;ib +- b 0 il", "rect": "il il ir ib", "cxn": "0 r x1;0 r y2;cd4 x2 b;cd4 x1 b;cd2 l y2;cd2 l x1;3cd4 x1 t;3cd4 x2 t", "path": ["0 0 norm 1 1|M l x1|L x1 t|L x2 t|L r x1|L r y2|L x2 b|L x1 b|L l y2|Z"] }, "parallelogram": { "av": "adj val 25000", "gd": "maxAdj */ 100000 w ss;a pin 0 adj maxAdj;x1 */ ss a 200000;x2 */ ss a 100000;x6 +- r 0 x1;x5 +- r 0 x2;x3 */ x5 1 2;x4 +- r 0 x3;il */ wd2 a maxAdj;q1 */ 5 a maxAdj;q2 +/ 1 q1 12;il */ q2 w 1;it */ q2 h 1;ir +- r 0 il;ib +- b 0 it;q3 */ h hc x2;y1 pin 0 q3 h;y2 +- b 0 y1", "rect": "il it ir ib", "cxn": "3cd4 hc y2;3cd4 x4 t;0 x6 vc;cd4 x3 b;cd4 hc y1;cd2 x1 vc", "path": ["0 0 norm 1 1|M l b|L x2 t|L r t|L x5 b|Z"] }, "pentagon": { "av": "hf val 105146;vf val 110557", "gd": "swd2 */ wd2 hf 100000;shd2 */ hd2 vf 100000;svc */ vc  vf 100000;dx1 cos swd2 1080000;dx2 cos swd2 18360000;dy1 sin shd2 1080000;dy2 sin shd2 18360000;x1 +- hc 0 dx1;x2 +- hc 0 dx2;x3 +- hc dx2 0;x4 +- hc dx1 0;y1 +- svc 0 dy1;y2 +- svc 0 dy2;it */ y1 dx2 dx1", "rect": "x2 it x3 y2", "cxn": "3cd4 hc t;cd2 x1 y1;cd4 x2 y2;cd4 hc b;cd4 x3 y2;0 x4 y1", "path": ["0 0 norm 1 1|M x1 y1|L hc t|L x4 y1|L x3 y2|L x2 y2|Z"] }, "pie": { "av": "adj1 val 0;adj2 val 16200000", "gd": "stAng pin 0 adj1 21599999;enAng pin 0 adj2 21599999;sw1 +- enAng 0 stAng;sw2 +- sw1 21600000 0;swAng ?: sw1 sw1 sw2;wt1 sin wd2 stAng;ht1 cos hd2 stAng;dx1 cat2 wd2 ht1 wt1;dy1 sat2 hd2 ht1 wt1;x1 +- hc dx1 0;y1 +- vc dy1 0;wt2 sin wd2 enAng;ht2 cos hd2 enAng;dx2 cat2 wd2 ht2 wt2;dy2 sat2 hd2 ht2 wt2;x2 +- hc dx2 0;y2 +- vc dy2 0;idx cos wd2 2700000;idy sin hd2 2700000;il +- hc 0 idx;ir +- hc idx 0;it +- vc 0 idy;ib +- vc idy 0", "rect": "il ir it ib", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 1 1|M x1 y1|A wd2 hd2 stAng swAng|L hc vc|Z"] }, "pieWedge": { "gd": "g1 cos w 13500000;g2 sin h 13500000;x1 +- r g1 0;y1 +- b g2 0", "rect": "x1 y1 r b", "cxn": "0 r vc;cd4 hc b", "path": ["0 0 norm 1 1|M l b|A w h cd2 cd4|L r b|Z"] }, "plaque": { "av": "adj val 16667", "gd": "a pin 0 adj 50000;x1 */ ss a 100000;x2 +- r 0 x1;y2 +- b 0 x1;il */ x1 70711 100000;ir +- r 0 il;ib +- b 0 il", "rect": "il il ir ib", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["0 0 norm 1 1|M l x1|A x1 x1 cd4 -5400000|L x2 t|A x1 x1 cd2 -5400000|L r y2|A x1 x1 3cd4 -5400000|L x1 b|A x1 x1 0 -5400000|Z"] }, "plaqueTabs": { "gd": "md mod w h 0;dx */ 1 md 20;y1 +- 0 b dx;x1 +- 0 r dx", "rect": "dx dx x1 y1", "cxn": "cd2 l t;cd2 l dx;cd2 l y1;cd2 l b;3cd4 dx t;3cd4 x1 t;cd4 dx b;cd4 x1 b;0 r t;0 r dx;0 r y1;0 r b", "path": ["0 0 norm 1 1|M l t|L dx t|A dx dx 0 cd4|Z", "0 0 norm 1 1|M l y1|A dx dx 3cd4 cd4|L l b|Z", "0 0 norm 1 1|M r t|L r dx|A dx dx cd4 cd4|Z", "0 0 norm 1 1|M x1 b|A dx dx cd2 cd4|L r b|Z"] }, "plus": { "av": "adj val 25000", "gd": "a pin 0 adj 50000;x1 */ ss a 100000;x2 +- r 0 x1;y2 +- b 0 x1;d +- w 0 h;il ?: d l x1;ir ?: d r x2;it ?: d x1 t;ib ?: d y2 b", "rect": "il it ir ib", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["0 0 norm 1 1|M l x1|L x1 x1|L x1 t|L x2 t|L x2 x1|L r x1|L r y2|L x2 y2|L x2 b|L x1 b|L x1 y2|L l y2|Z"] }, "quadArrow": { "av": "adj1 val 22500;adj2 val 22500;adj3 val 22500", "gd": "a2 pin 0 adj2 50000;maxAdj1 */ a2 2 1;a1 pin 0 adj1 maxAdj1;q1 +- 100000 0 maxAdj1;maxAdj3 */ q1 1 2;a3 pin 0 adj3 maxAdj3;x1 */ ss a3 100000;dx2 */ ss a2 100000;x2 +- hc 0 dx2;x5 +- hc dx2 0;dx3 */ ss a1 200000;x3 +- hc 0 dx3;x4 +- hc dx3 0;x6 +- r 0 x1;y2 +- vc 0 dx2;y5 +- vc dx2 0;y3 +- vc 0 dx3;y4 +- vc dx3 0;y6 +- b 0 x1;il */ dx3 x1 dx2;ir +- r 0 il", "rect": "il y3 ir y4", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["0 0 norm 1 1|M l vc|L x1 y2|L x1 y3|L x3 y3|L x3 x1|L x2 x1|L hc t|L x5 x1|L x4 x1|L x4 y3|L x6 y3|L x6 y2|L r vc|L x6 y5|L x6 y4|L x4 y4|L x4 y6|L x5 y6|L hc b|L x2 y6|L x3 y6|L x3 y4|L x1 y4|L x1 y5|Z"] }, "quadArrowCallout": { "av": "adj1 val 18515;adj2 val 18515;adj3 val 18515;adj4 val 48123", "gd": "a2 pin 0 adj2 50000;maxAdj1 */ a2 2 1;a1 pin 0 adj1 maxAdj1;maxAdj3 +- 50000 0 a2;a3 pin 0 adj3 maxAdj3;q2 */ a3 2 1;maxAdj4 +- 100000 0 q2;a4 pin a1 adj4 maxAdj4;dx2 */ ss a2 100000;dx3 */ ss a1 200000;ah */ ss a3 100000;dx1 */ w a4 200000;dy1 */ h a4 200000;x8 +- r 0 ah;x2 +- hc 0 dx1;x7 +- hc dx1 0;x3 +- hc 0 dx2;x6 +- hc dx2 0;x4 +- hc 0 dx3;x5 +- hc dx3 0;y8 +- b 0 ah;y2 +- vc 0 dy1;y7 +- vc dy1 0;y3 +- vc 0 dx2;y6 +- vc dx2 0;y4 +- vc 0 dx3;y5 +- vc dx3 0", "rect": "x2 y2 x7 y7", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["0 0 norm 1 1|M l vc|L ah y3|L ah y4|L x2 y4|L x2 y2|L x4 y2|L x4 ah|L x3 ah|L hc t|L x6 ah|L x5 ah|L x5 y2|L x7 y2|L x7 y4|L x8 y4|L x8 y3|L r vc|L x8 y6|L x8 y5|L x7 y5|L x7 y7|L x5 y7|L x5 y8|L x6 y8|L hc b|L x3 y8|L x4 y8|L x4 y7|L x2 y7|L x2 y5|L ah y5|L ah y6|Z"] }, "rect": { "rect": "l t r b", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["0 0 norm 1 1|M l t|L r t|L r b|L l b|Z"] }, "ribbon": { "av": "adj1 val 16667;adj2 val 50000", "gd": "a1 pin 0 adj1 33333;a2 pin 25000 adj2 75000;x10 +- r 0 wd8;dx2 */ w a2 200000;x2 +- hc 0 dx2;x9 +- hc dx2 0;x3 +- x2 wd32 0;x8 +- x9 0 wd32;x5 +- x2 wd8 0;x6 +- x9 0 wd8;x4 +- x5 0 wd32;x7 +- x6 wd32 0;y1 */ h a1 200000;y2 */ h a1 100000;y4 +- b 0 y2;y3 */ y4 1 2;hR */ h a1 400000;y5 +- b 0 hR;y6 +- y2 0 hR", "rect": "x2 y2 x9 b", "cxn": "3cd4 hc y2;cd2 wd8 y3;cd4 hc b;0 x10 y3", "path": ["0 0 norm 0 0|M l t|L x4 t|A wd32 hR 3cd4 cd2|L x3 y1|A wd32 hR 3cd4 -10800000|L x8 y2|A wd32 hR cd4 -10800000|L x7 y1|A wd32 hR cd4 cd2|L r t|L x10 y3|L r y4|L x9 y4|L x9 y5|A wd32 hR 0 cd4|L x3 b|A wd32 hR cd4 cd4|L x2 y4|L l y4|L wd8 y3|Z", "0 0 darkenLess 0 0|M x5 hR|A wd32 hR 0 cd4|L x3 y1|A wd32 hR 3cd4 -10800000|L x5 y2|Z|M x6 hR|A wd32 hR cd2 -5400000|L x8 y1|A wd32 hR 3cd4 cd2|L x6 y2|Z", "0 0 none 1 0|M l t|L x4 t|A wd32 hR 3cd4 cd2|L x3 y1|A wd32 hR 3cd4 -10800000|L x8 y2|A wd32 hR cd4 -10800000|L x7 y1|A wd32 hR cd4 cd2|L r t|L x10 y3|L r y4|L x9 y4|L x9 y5|A wd32 hR 0 cd4|L x3 b|A wd32 hR cd4 cd4|L x2 y4|L l y4|L wd8 y3|Z|M x5 hR|L x5 y2|M x6 y2|L x6 hR|M x2 y4|L x2 y6|M x9 y6|L x9 y4"] }, "ribbon2": { "av": "adj1 val 16667;adj2 val 50000", "gd": "a1 pin 0 adj1 33333;a2 pin 25000 adj2 75000;x10 +- r 0 wd8;dx2 */ w a2 200000;x2 +- hc 0 dx2;x9 +- hc dx2 0;x3 +- x2 wd32 0;x8 +- x9 0 wd32;x5 +- x2 wd8 0;x6 +- x9 0 wd8;x4 +- x5 0 wd32;x7 +- x6 wd32 0;dy1 */ h a1 200000;y1 +- b 0 dy1;dy2 */ h a1 100000;y2 +- b 0 dy2;y4 +- t dy2 0;y3 +/ y4 b 2;hR */ h a1 400000;y6 +- b 0 hR;y7 +- y1 0 hR", "rect": "x2 t x9 y2", "cxn": "3cd4 hc t;cd2 wd8 y3;cd4 hc y2;0 x10 y3", "path": ["0 0 norm 0 0|M l b|L x4 b|A wd32 hR cd4 -10800000|L x3 y1|A wd32 hR cd4 cd2|L x8 y2|A wd32 hR 3cd4 cd2|L x7 y1|A wd32 hR 3cd4 -10800000|L r b|L x10 y3|L r y4|L x9 y4|L x9 hR|A wd32 hR 0 -5400000|L x3 t|A wd32 hR 3cd4 -5400000|L x2 y4|L l y4|L wd8 y3|Z", "0 0 darkenLess 0 0|M x5 y6|A wd32 hR 0 -5400000|L x3 y1|A wd32 hR cd4 cd2|L x5 y2|Z|M x6 y6|A wd32 hR cd2 cd4|L x8 y1|A wd32 hR cd4 -10800000|L x6 y2|Z", "0 0 none 1 0|M l b|L wd8 y3|L l y4|L x2 y4|L x2 hR|A wd32 hR cd2 cd4|L x8 t|A wd32 hR 3cd4 cd4|L x9 y4|L x9 y4|L r y4|L x10 y3|L r b|L x7 b|A wd32 hR cd4 cd2|L x8 y1|A wd32 hR cd4 -10800000|L x3 y2|A wd32 hR 3cd4 -10800000|L x4 y1|A wd32 hR 3cd4 cd2|Z|M x5 y2|L x5 y6|M x6 y6|L x6 y2|M x2 y7|L x2 y4|M x9 y4|L x9 y7"] }, "rightArrow": { "av": "adj1 val 50000;adj2 val 50000", "gd": "maxAdj2 */ 100000 w ss;a1 pin 0 adj1 100000;a2 pin 0 adj2 maxAdj2;dx1 */ ss a2 100000;x1 +- r 0 dx1;dy1 */ h a1 200000;y1 +- vc 0 dy1;y2 +- vc dy1 0;dx2 */ y1 dx1 hd2;x2 +- x1 dx2 0", "rect": "l y1 x2 y2", "cxn": "3cd4 x1 t;cd2 l vc;cd4 x1 b;0 r vc", "path": ["0 0 norm 1 1|M l y1|L x1 y1|L x1 t|L r vc|L x1 b|L x1 y2|L l y2|Z"] }, "rightArrowCallout": { "av": "adj1 val 25000;adj2 val 25000;adj3 val 25000;adj4 val 64977", "gd": "maxAdj2 */ 50000 h ss;a2 pin 0 adj2 maxAdj2;maxAdj1 */ a2 2 1;a1 pin 0 adj1 maxAdj1;maxAdj3 */ 100000 w ss;a3 pin 0 adj3 maxAdj3;q2 */ a3 ss w;maxAdj4 +- 100000 0 q2;a4 pin 0 adj4 maxAdj4;dy1 */ ss a2 100000;dy2 */ ss a1 200000;y1 +- vc 0 dy1;y2 +- vc 0 dy2;y3 +- vc dy2 0;y4 +- vc dy1 0;dx3 */ ss a3 100000;x3 +- r 0 dx3;x2 */ w a4 100000;x1 */ x2 1 2", "rect": "l t x2 b", "cxn": "3cd4 x1 t;cd2 l vc;cd4 x1 b;0 r vc", "path": ["0 0 norm 1 1|M l t|L x2 t|L x2 y2|L x3 y2|L x3 y1|L r vc|L x3 y4|L x3 y3|L x2 y3|L x2 b|L l b|Z"] }, "rightBrace": { "av": "adj1 val 8333;adj2 val 50000", "gd": "a2 pin 0 adj2 100000;q1 +- 100000 0 a2;q2 min q1 a2;q3 */ q2 1 2;maxAdj1 */ q3 h ss;a1 pin 0 adj1 maxAdj1;y1 */ ss a1 100000;y3 */ h a2 100000;y2 +- y3 0 y1;y4 +- b 0 y1;dx1 cos wd2 2700000;dy1 sin y1 2700000;ir +- l dx1 0;it +- y1 0 dy1;ib +- b dy1 y1", "rect": "l it ir ib", "cxn": "cd4 l t;cd2 r y3;3cd4 l b", "path": ["0 0 norm 0 0|M l t|A wd2 y1 3cd4 cd4|L hc y2|A wd2 y1 cd2 -5400000|A wd2 y1 3cd4 -5400000|L hc y4|A wd2 y1 0 cd4|Z", "0 0 none 1 1|M l t|A wd2 y1 3cd4 cd4|L hc y2|A wd2 y1 cd2 -5400000|A wd2 y1 3cd4 -5400000|L hc y4|A wd2 y1 0 cd4"] }, "rightBracket": { "av": "adj val 8333", "gd": "maxAdj */ 50000 h ss;a pin 0 adj maxAdj;y1 */ ss a 100000;y2 +- b 0 y1;dx1 cos w 2700000;dy1 sin y1 2700000;ir +- l dx1 0;it +- y1 0 dy1;ib +- b dy1 y1", "rect": "l it ir ib", "cxn": "cd4 l t;3cd4 l b;cd2 r vc", "path": ["0 0 norm 0 0|M l t|A w y1 3cd4 cd4|L r y2|A w y1 0 cd4|Z", "0 0 none 1 1|M l t|A w y1 3cd4 cd4|L r y2|A w y1 0 cd4"] }, "round1Rect": { "av": "adj val 16667", "gd": "a pin 0 adj 50000;dx1 */ ss a 100000;x1 +- r 0 dx1;idx */ dx1 29289 100000;ir +- r 0 idx", "rect": "l t ir b", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["0 0 norm 1 1|M l t|L x1 t|A dx1 dx1 3cd4 cd4|L r b|L l b|Z"] }, "round2DiagRect": { "av": "adj1 val 16667;adj2 val 0", "gd": "a1 pin 0 adj1 50000;a2 pin 0 adj2 50000;x1 */ ss a1 100000;y1 +- b 0 x1;a */ ss a2 100000;x2 +- r 0 a;y2 +- b 0 a;dx1 */ x1 29289 100000;dx2 */ a 29289 100000;d +- dx1 0 dx2;dx ?: d dx1 dx2;ir +- r 0 dx;ib +- b 0 dx", "rect": "dx dx ir ib", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 1 1|M x1 t|L x2 t|A a a 3cd4 cd4|L r y1|A x1 x1 0 cd4|L a b|A a a cd4 cd4|L l x1|A x1 x1 cd2 cd4|Z"] }, "round2SameRect": { "av": "adj1 val 16667;adj2 val 0", "gd": "a1 pin 0 adj1 50000;a2 pin 0 adj2 50000;tx1 */ ss a1 100000;tx2 +- r 0 tx1;bx1 */ ss a2 100000;bx2 +- r 0 bx1;by1 +- b 0 bx1;d +- tx1 0 bx1;tdx */ tx1 29289 100000;bdx */ bx1 29289 100000;il ?: d tdx bdx;ir +- r 0 il;ib +- b 0 bdx", "rect": "il tdx ir ib", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 1 1|M tx1 t|L tx2 t|A tx1 tx1 3cd4 cd4|L r by1|A bx1 bx1 0 cd4|L bx1 b|A bx1 bx1 cd4 cd4|L l tx1|A tx1 tx1 cd2 cd4|Z"] }, "roundRect": { "av": "adj val 16667", "gd": "a pin 0 adj 50000;x1 */ ss a 100000;x2 +- r 0 x1;y2 +- b 0 x1;il */ x1 29289 100000;ir +- r 0 il;ib +- b 0 il", "rect": "il il ir ib", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["0 0 norm 1 1|M l x1|A x1 x1 cd2 cd4|L x2 t|A x1 x1 3cd4 cd4|L r y2|A x1 x1 0 cd4|L x1 b|A x1 x1 cd4 cd4|Z"] }, "rtTriangle": { "gd": "it */ h 7 12;ir */ w 7 12;ib */ h 11 12", "rect": "wd12 it ir ib", "cxn": "3cd4 l t;cd2 l vc;cd4 l b;cd4 hc b;cd4 r b;0 hc vc", "path": ["0 0 norm 1 1|M l b|L l t|L r b|Z"] }, "smileyFace": { "av": "adj val 4653", "gd": "a pin -4653 adj 4653;x1 */ w 4969 21699;x2 */ w 6215 21600;x3 */ w 13135 21600;x4 */ w 16640 21600;y1 */ h 7570 21600;y3 */ h 16515 21600;dy2 */ h a 100000;y2 +- y3 0 dy2;y4 +- y3 dy2 0;dy3 */ h a 50000;y5 +- y4 dy3 0;idx cos wd2 2700000;idy sin hd2 2700000;il +- hc 0 idx;ir +- hc idx 0;it +- vc 0 idy;ib +- vc idy 0;wR */ w 1125 21600;hR */ h 1125 21600", "rect": "il it ir ib", "cxn": "3cd4 hc t;3cd4 il it;cd2 l vc;cd4 il ib;cd4 hc b;cd4 ir ib;0 r vc;3cd4 ir it", "path": ["0 0 norm 0 0|M l vc|A wd2 hd2 cd2 21600000|Z", "0 0 darkenLess 1 0|M x2 y1|A wR hR cd2 21600000|M x3 y1|A wR hR cd2 21600000", "0 0 none 1 0|M x1 y2|Q hc y5 x4 y2", "0 0 none 1 1|M l vc|A wd2 hd2 cd2 21600000|Z"] }, "snip1Rect": { "av": "adj val 16667", "gd": "a pin 0 adj 50000;dx1 */ ss a 100000;x1 +- r 0 dx1;it */ dx1 1 2;ir +/ x1 r 2", "rect": "l it ir b", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 1 1|M l t|L x1 t|L r dx1|L r b|L l b|Z"] }, "snip2DiagRect": { "av": "adj1 val 0;adj2 val 16667", "gd": "a1 pin 0 adj1 50000;a2 pin 0 adj2 50000;lx1 */ ss a1 100000;lx2 +- r 0 lx1;ly1 +- b 0 lx1;rx1 */ ss a2 100000;rx2 +- r 0 rx1;ry1 +- b 0 rx1;d +- lx1 0 rx1;dx ?: d lx1 rx1;il */ dx 1 2;ir +- r 0 il;ib +- b 0 il", "rect": "il il ir ib", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 1 1|M lx1 t|L rx2 t|L r rx1|L r ly1|L lx2 b|L rx1 b|L l ry1|L l lx1|Z"] }, "snip2SameRect": { "av": "adj1 val 16667;adj2 val 0", "gd": "a1 pin 0 adj1 50000;a2 pin 0 adj2 50000;tx1 */ ss a1 100000;tx2 +- r 0 tx1;bx1 */ ss a2 100000;bx2 +- r 0 bx1;by1 +- b 0 bx1;d +- tx1 0 bx1;dx ?: d tx1 bx1;il */ dx 1 2;ir +- r 0 il;it */ tx1 1 2;ib +/ by1 b 2", "rect": "il it ir ib", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 1 1|M tx1 t|L tx2 t|L r tx1|L r by1|L bx2 b|L bx1 b|L l by1|L l tx1|Z"] }, "snipRoundRect": { "av": "adj1 val 16667;adj2 val 16667", "gd": "a1 pin 0 adj1 50000;a2 pin 0 adj2 50000;x1 */ ss a1 100000;dx2 */ ss a2 100000;x2 +- r 0 dx2;il */ x1 29289 100000;ir +/ x2 r 2", "rect": "il il ir b", "cxn": "0 r vc;cd4 hc b;cd2 l vc;3cd4 hc t", "path": ["0 0 norm 1 1|M x1 t|L x2 t|L r dx2|L r b|L l b|L l x1|A x1 x1 cd2 cd4|Z"] }, "squareTabs": { "gd": "md mod w h 0;dx */ 1 md 20;y1 +- 0 b dx;x1 +- 0 r dx", "rect": "dx dx x1 y1", "cxn": "cd2 l t;cd2 l dx;cd2 l y1;cd2 l b;cd2 dx dx;cd2 dx x1;3cd4 dx t;3cd4 x1 t;cd4 dx b;cd4 x1 b;0 r t;0 r dx;0 r y1;0 r b;0 x1 dx;0 x1 y1", "path": ["0 0 norm 1 1|M l t|L dx t|L dx dx|L l dx|Z", "0 0 norm 1 1|M l y1|L dx y1|L dx b|L l b|Z", "0 0 norm 1 1|M x1 t|L r t|L r dx|L x1 dx|Z", "0 0 norm 1 1|M x1 y1|L r y1|L r b|L x1 b|Z"] }, "star10": { "av": "adj val 42533;hf val 105146", "gd": "a pin 0 adj 50000;swd2 */ wd2 hf 100000;dx1 */ swd2 95106 100000;dx2 */ swd2 58779 100000;x1 +- hc 0 dx1;x2 +- hc 0 dx2;x3 +- hc dx2 0;x4 +- hc dx1 0;dy1 */ hd2 80902 100000;dy2 */ hd2 30902 100000;y1 +- vc 0 dy1;y2 +- vc 0 dy2;y3 +- vc dy2 0;y4 +- vc dy1 0;iwd2 */ swd2 a 50000;ihd2 */ hd2 a 50000;sdx1 */ iwd2 80902 100000;sdx2 */ iwd2 30902 100000;sdy1 */ ihd2 95106 100000;sdy2 */ ihd2 58779 100000;sx1 +- hc 0 iwd2;sx2 +- hc 0 sdx1;sx3 +- hc 0 sdx2;sx4 +- hc sdx2 0;sx5 +- hc sdx1 0;sx6 +- hc iwd2 0;sy1 +- vc 0 sdy1;sy2 +- vc 0 sdy2;sy3 +- vc sdy2 0;sy4 +- vc sdy1 0;yAdj +- vc 0 ihd2", "rect": "sx2 sy2 sx5 sy3", "cxn": "0 x4 y2;0 x4 y3;cd4 x3 y4;cd4 hc b;cd4 x2 y4;cd2 x1 y3;cd2 x1 y2;3cd4 x2 y1;3cd4 hc t;3cd4 x3 y1", "path": ["0 0 norm 1 1|M x1 y2|L sx2 sy2|L x2 y1|L sx3 sy1|L hc t|L sx4 sy1|L x3 y1|L sx5 sy2|L x4 y2|L sx6 vc|L x4 y3|L sx5 sy3|L x3 y4|L sx4 sy4|L hc b|L sx3 sy4|L x2 y4|L sx2 sy3|L x1 y3|L sx1 vc|Z"] }, "star12": { "av": "adj val 37500", "gd": "a pin 0 adj 50000;dx1 cos wd2 1800000;dy1 sin hd2 3600000;x1 +- hc 0 dx1;x3 */ w 3 4;x4 +- hc dx1 0;y1 +- vc 0 dy1;y3 */ h 3 4;y4 +- vc dy1 0;iwd2 */ wd2 a 50000;ihd2 */ hd2 a 50000;sdx1 cos iwd2 900000;sdx2 cos iwd2 2700000;sdx3 cos iwd2 4500000;sdy1 sin ihd2 4500000;sdy2 sin ihd2 2700000;sdy3 sin ihd2 900000;sx1 +- hc 0 sdx1;sx2 +- hc 0 sdx2;sx3 +- hc 0 sdx3;sx4 +- hc sdx3 0;sx5 +- hc sdx2 0;sx6 +- hc sdx1 0;sy1 +- vc 0 sdy1;sy2 +- vc 0 sdy2;sy3 +- vc 0 sdy3;sy4 +- vc sdy3 0;sy5 +- vc sdy2 0;sy6 +- vc sdy1 0;yAdj +- vc 0 ihd2", "rect": "sx2 sy2 sx5 sy5", "cxn": "0 x4 hd4;0 r vc;0 x4 y3;cd4 x3 y4;cd4 hc b;cd4 wd4 y4;cd2 x1 y3;cd2 l vc;cd2 x1 hd4;3cd4 wd4 y1;3cd4 hc t;3cd4 x3 y1", "path": ["0 0 norm 1 1|M l vc|L sx1 sy3|L x1 hd4|L sx2 sy2|L wd4 y1|L sx3 sy1|L hc t|L sx4 sy1|L x3 y1|L sx5 sy2|L x4 hd4|L sx6 sy3|L r vc|L sx6 sy4|L x4 y3|L sx5 sy5|L x3 y4|L sx4 sy6|L hc b|L sx3 sy6|L wd4 y4|L sx2 sy5|L x1 y3|L sx1 sy4|Z"] }, "star16": { "av": "adj val 37500", "gd": "a pin 0 adj 50000;dx1 */ wd2 92388 100000;dx2 */ wd2 70711 100000;dx3 */ wd2 38268 100000;dy1 */ hd2 92388 100000;dy2 */ hd2 70711 100000;dy3 */ hd2 38268 100000;x1 +- hc 0 dx1;x2 +- hc 0 dx2;x3 +- hc 0 dx3;x4 +- hc dx3 0;x5 +- hc dx2 0;x6 +- hc dx1 0;y1 +- vc 0 dy1;y2 +- vc 0 dy2;y3 +- vc 0 dy3;y4 +- vc dy3 0;y5 +- vc dy2 0;y6 +- vc dy1 0;iwd2 */ wd2 a 50000;ihd2 */ hd2 a 50000;sdx1 */ iwd2 98079 100000;sdx2 */ iwd2 83147 100000;sdx3 */ iwd2 55557 100000;sdx4 */ iwd2 19509 100000;sdy1 */ ihd2 98079 100000;sdy2 */ ihd2 83147 100000;sdy3 */ ihd2 55557 100000;sdy4 */ ihd2 19509 100000;sx1 +- hc 0 sdx1;sx2 +- hc 0 sdx2;sx3 +- hc 0 sdx3;sx4 +- hc 0 sdx4;sx5 +- hc sdx4 0;sx6 +- hc sdx3 0;sx7 +- hc sdx2 0;sx8 +- hc sdx1 0;sy1 +- vc 0 sdy1;sy2 +- vc 0 sdy2;sy3 +- vc 0 sdy3;sy4 +- vc 0 sdy4;sy5 +- vc sdy4 0;sy6 +- vc sdy3 0;sy7 +- vc sdy2 0;sy8 +- vc sdy1 0;idx cos iwd2 2700000;idy sin ihd2 2700000;il +- hc 0 idx;it +- vc 0 idy;ir +- hc idx 0;ib +- vc idy 0;yAdj +- vc 0 ihd2", "rect": "il it ir ib", "cxn": "0 x5 y2;0 x6 y3;0 r vc;0 x6 y4;0 x5 y5;cd4 x4 y6;cd4 hc b;cd4 x3 y6;cd2 x2 y5;cd2 x1 y4;cd2 l vc;cd2 x1 y3;cd2 x2 y2;3cd4 x3 y1;3cd4 hc t;3cd4 x4 y1", "path": ["0 0 norm 1 1|M l vc|L sx1 sy4|L x1 y3|L sx2 sy3|L x2 y2|L sx3 sy2|L x3 y1|L sx4 sy1|L hc t|L sx5 sy1|L x4 y1|L sx6 sy2|L x5 y2|L sx7 sy3|L x6 y3|L sx8 sy4|L r vc|L sx8 sy5|L x6 y4|L sx7 sy6|L x5 y5|L sx6 sy7|L x4 y6|L sx5 sy8|L hc b|L sx4 sy8|L x3 y6|L sx3 sy7|L x2 y5|L sx2 sy6|L x1 y4|L sx1 sy5|Z"] }, "star24": { "av": "adj val 37500", "gd": "a pin 0 adj 50000;dx1 cos wd2 900000;dx2 cos wd2 1800000;dx3 cos wd2 2700000;dx4 val wd4;dx5 cos wd2 4500000;dy1 sin hd2 4500000;dy2 sin hd2 3600000;dy3 sin hd2 2700000;dy4 val hd4;dy5 sin hd2 900000;x1 +- hc 0 dx1;x2 +- hc 0 dx2;x3 +- hc 0 dx3;x4 +- hc 0 dx4;x5 +- hc 0 dx5;x6 +- hc dx5 0;x7 +- hc dx4 0;x8 +- hc dx3 0;x9 +- hc dx2 0;x10 +- hc dx1 0;y1 +- vc 0 dy1;y2 +- vc 0 dy2;y3 +- vc 0 dy3;y4 +- vc 0 dy4;y5 +- vc 0 dy5;y6 +- vc dy5 0;y7 +- vc dy4 0;y8 +- vc dy3 0;y9 +- vc dy2 0;y10 +- vc dy1 0;iwd2 */ wd2 a 50000;ihd2 */ hd2 a 50000;sdx1 */ iwd2 99144 100000;sdx2 */ iwd2 92388 100000;sdx3 */ iwd2 79335 100000;sdx4 */ iwd2 60876 100000;sdx5 */ iwd2 38268 100000;sdx6 */ iwd2 13053 100000;sdy1 */ ihd2 99144 100000;sdy2 */ ihd2 92388 100000;sdy3 */ ihd2 79335 100000;sdy4 */ ihd2 60876 100000;sdy5 */ ihd2 38268 100000;sdy6 */ ihd2 13053 100000;sx1 +- hc 0 sdx1;sx2 +- hc 0 sdx2;sx3 +- hc 0 sdx3;sx4 +- hc 0 sdx4;sx5 +- hc 0 sdx5;sx6 +- hc 0 sdx6;sx7 +- hc sdx6 0;sx8 +- hc sdx5 0;sx9 +- hc sdx4 0;sx10 +- hc sdx3 0;sx11 +- hc sdx2 0;sx12 +- hc sdx1 0;sy1 +- vc 0 sdy1;sy2 +- vc 0 sdy2;sy3 +- vc 0 sdy3;sy4 +- vc 0 sdy4;sy5 +- vc 0 sdy5;sy6 +- vc 0 sdy6;sy7 +- vc sdy6 0;sy8 +- vc sdy5 0;sy9 +- vc sdy4 0;sy10 +- vc sdy3 0;sy11 +- vc sdy2 0;sy12 +- vc sdy1 0;idx cos iwd2 2700000;idy sin ihd2 2700000;il +- hc 0 idx;it +- vc 0 idy;ir +- hc idx 0;ib +- vc idy 0;yAdj +- vc 0 ihd2", "rect": "il it ir ib", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["0 0 norm 1 1|M l vc|L sx1 sy6|L x1 y5|L sx2 sy5|L x2 y4|L sx3 sy4|L x3 y3|L sx4 sy3|L x4 y2|L sx5 sy2|L x5 y1|L sx6 sy1|L hc t|L sx7 sy1|L x6 y1|L sx8 sy2|L x7 y2|L sx9 sy3|L x8 y3|L sx10 sy4|L x9 y4|L sx11 sy5|L x10 y5|L sx12 sy6|L r vc|L sx12 sy7|L x10 y6|L sx11 sy8|L x9 y7|L sx10 sy9|L x8 y8|L sx9 sy10|L x7 y9|L sx8 sy11|L x6 y10|L sx7 sy12|L hc b|L sx6 sy12|L x5 y10|L sx5 sy11|L x4 y9|L sx4 sy10|L x3 y8|L sx3 sy9|L x2 y7|L sx2 sy8|L x1 y6|L sx1 sy7|Z"] }, "star32": { "av": "adj val 37500", "gd": "a pin 0 adj 50000;dx1 */ wd2 98079 100000;dx2 */ wd2 92388 100000;dx3 */ wd2 83147 100000;dx4 cos wd2 2700000;dx5 */ wd2 55557 100000;dx6 */ wd2 38268 100000;dx7 */ wd2 19509 100000;dy1 */ hd2 98079 100000;dy2 */ hd2 92388 100000;dy3 */ hd2 83147 100000;dy4 sin hd2 2700000;dy5 */ hd2 55557 100000;dy6 */ hd2 38268 100000;dy7 */ hd2 19509 100000;x1 +- hc 0 dx1;x2 +- hc 0 dx2;x3 +- hc 0 dx3;x4 +- hc 0 dx4;x5 +- hc 0 dx5;x6 +- hc 0 dx6;x7 +- hc 0 dx7;x8 +- hc dx7 0;x9 +- hc dx6 0;x10 +- hc dx5 0;x11 +- hc dx4 0;x12 +- hc dx3 0;x13 +- hc dx2 0;x14 +- hc dx1 0;y1 +- vc 0 dy1;y2 +- vc 0 dy2;y3 +- vc 0 dy3;y4 +- vc 0 dy4;y5 +- vc 0 dy5;y6 +- vc 0 dy6;y7 +- vc 0 dy7;y8 +- vc dy7 0;y9 +- vc dy6 0;y10 +- vc dy5 0;y11 +- vc dy4 0;y12 +- vc dy3 0;y13 +- vc dy2 0;y14 +- vc dy1 0;iwd2 */ wd2 a 50000;ihd2 */ hd2 a 50000;sdx1 */ iwd2 99518 100000;sdx2 */ iwd2 95694 100000;sdx3 */ iwd2 88192 100000;sdx4 */ iwd2 77301 100000;sdx5 */ iwd2 63439 100000;sdx6 */ iwd2 47140 100000;sdx7 */ iwd2 29028 100000;sdx8 */ iwd2 9802 100000;sdy1 */ ihd2 99518 100000;sdy2 */ ihd2 95694 100000;sdy3 */ ihd2 88192 100000;sdy4 */ ihd2 77301 100000;sdy5 */ ihd2 63439 100000;sdy6 */ ihd2 47140 100000;sdy7 */ ihd2 29028 100000;sdy8 */ ihd2 9802 100000;sx1 +- hc 0 sdx1;sx2 +- hc 0 sdx2;sx3 +- hc 0 sdx3;sx4 +- hc 0 sdx4;sx5 +- hc 0 sdx5;sx6 +- hc 0 sdx6;sx7 +- hc 0 sdx7;sx8 +- hc 0 sdx8;sx9 +- hc sdx8 0;sx10 +- hc sdx7 0;sx11 +- hc sdx6 0;sx12 +- hc sdx5 0;sx13 +- hc sdx4 0;sx14 +- hc sdx3 0;sx15 +- hc sdx2 0;sx16 +- hc sdx1 0;sy1 +- vc 0 sdy1;sy2 +- vc 0 sdy2;sy3 +- vc 0 sdy3;sy4 +- vc 0 sdy4;sy5 +- vc 0 sdy5;sy6 +- vc 0 sdy6;sy7 +- vc 0 sdy7;sy8 +- vc 0 sdy8;sy9 +- vc sdy8 0;sy10 +- vc sdy7 0;sy11 +- vc sdy6 0;sy12 +- vc sdy5 0;sy13 +- vc sdy4 0;sy14 +- vc sdy3 0;sy15 +- vc sdy2 0;sy16 +- vc sdy1 0;idx cos iwd2 2700000;idy sin ihd2 2700000;il +- hc 0 idx;it +- vc 0 idy;ir +- hc idx 0;ib +- vc idy 0;yAdj +- vc 0 ihd2", "rect": "il it ir ib", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["0 0 norm 1 1|M l vc|L sx1 sy8|L x1 y7|L sx2 sy7|L x2 y6|L sx3 sy6|L x3 y5|L sx4 sy5|L x4 y4|L sx5 sy4|L x5 y3|L sx6 sy3|L x6 y2|L sx7 sy2|L x7 y1|L sx8 sy1|L hc t|L sx9 sy1|L x8 y1|L sx10 sy2|L x9 y2|L sx11 sy3|L x10 y3|L sx12 sy4|L x11 y4|L sx13 sy5|L x12 y5|L sx14 sy6|L x13 y6|L sx15 sy7|L x14 y7|L sx16 sy8|L r vc|L sx16 sy9|L x14 y8|L sx15 sy10|L x13 y9|L sx14 sy11|L x12 y10|L sx13 sy12|L x11 y11|L sx12 sy13|L x10 y12|L sx11 sy14|L x9 y13|L sx10 sy15|L x8 y14|L sx9 sy16|L hc b|L sx8 sy16|L x7 y14|L sx7 sy15|L x6 y13|L sx6 sy14|L x5 y12|L sx5 sy13|L x4 y11|L sx4 sy12|L x3 y10|L sx3 sy11|L x2 y9|L sx2 sy10|L x1 y8|L sx1 sy9|Z"] }, "star4": { "av": "adj val 12500", "gd": "a pin 0 adj 50000;iwd2 */ wd2 a 50000;ihd2 */ hd2 a 50000;sdx cos iwd2 2700000;sdy sin ihd2 2700000;sx1 +- hc 0 sdx;sx2 +- hc sdx 0;sy1 +- vc 0 sdy;sy2 +- vc sdy 0;yAdj +- vc 0 ihd2", "rect": "sx1 sy1 sx2 sy2", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["0 0 norm 1 1|M l vc|L sx1 sy1|L hc t|L sx2 sy1|L r vc|L sx2 sy2|L hc b|L sx1 sy2|Z"] }, "star5": { "av": "adj val 19098;hf val 105146;vf val 110557", "gd": "a pin 0 adj 50000;swd2 */ wd2 hf 100000;shd2 */ hd2 vf 100000;svc */ vc  vf 100000;dx1 cos swd2 1080000;dx2 cos swd2 18360000;dy1 sin shd2 1080000;dy2 sin shd2 18360000;x1 +- hc 0 dx1;x2 +- hc 0 dx2;x3 +- hc dx2 0;x4 +- hc dx1 0;y1 +- svc 0 dy1;y2 +- svc 0 dy2;iwd2 */ swd2 a 50000;ihd2 */ shd2 a 50000;sdx1 cos iwd2 20520000;sdx2 cos iwd2 3240000;sdy1 sin ihd2 3240000;sdy2 sin ihd2 20520000;sx1 +- hc 0 sdx1;sx2 +- hc 0 sdx2;sx3 +- hc sdx2 0;sx4 +- hc sdx1 0;sy1 +- svc 0 sdy1;sy2 +- svc 0 sdy2;sy3 +- svc ihd2 0;yAdj +- svc 0 ihd2", "rect": "sx1 sy1 sx4 sy3", "cxn": "3cd4 hc t;cd2 x1 y1;cd4 x2 y2;cd4 x3 y2;0 x4 y1", "path": ["0 0 norm 1 1|M x1 y1|L sx2 sy1|L hc t|L sx3 sy1|L x4 y1|L sx4 sy2|L x3 y2|L hc sy3|L x2 y2|L sx1 sy2|Z"] }, "star6": { "av": "adj val 28868;hf val 115470", "gd": "a pin 0 adj 50000;swd2 */ wd2 hf 100000;dx1 cos swd2 1800000;x1 +- hc 0 dx1;x2 +- hc dx1 0;y2 +- vc hd4 0;iwd2 */ swd2 a 50000;ihd2 */ hd2 a 50000;sdx2 */ iwd2 1 2;sx1 +- hc 0 iwd2;sx2 +- hc 0 sdx2;sx3 +- hc sdx2 0;sx4 +- hc iwd2 0;sdy1 sin ihd2 3600000;sy1 +- vc 0 sdy1;sy2 +- vc sdy1 0;yAdj +- vc 0 ihd2", "rect": "sx1 sy1 sx4 sy2", "cxn": "0 x2 hd4;0 x2 y2;cd4 hc b;cd2 x1 y2;cd2 x1 hd4;3cd4 hc t", "path": ["0 0 norm 1 1|M x1 hd4|L sx2 sy1|L hc t|L sx3 sy1|L x2 hd4|L sx4 vc|L x2 y2|L sx3 sy2|L hc b|L sx2 sy2|L x1 y2|L sx1 vc|Z"] }, "star7": { "av": "adj val 34601;hf val 102572;vf val 105210", "gd": "a pin 0 adj 50000;swd2 */ wd2 hf 100000;shd2 */ hd2 vf 100000;svc */ vc  vf 100000;dx1 */ swd2 97493 100000;dx2 */ swd2 78183 100000;dx3 */ swd2 43388 100000;dy1 */ shd2 62349 100000;dy2 */ shd2 22252 100000;dy3 */ shd2 90097 100000;x1 +- hc 0 dx1;x2 +- hc 0 dx2;x3 +- hc 0 dx3;x4 +- hc dx3 0;x5 +- hc dx2 0;x6 +- hc dx1 0;y1 +- svc 0 dy1;y2 +- svc dy2 0;y3 +- svc dy3 0;iwd2 */ swd2 a 50000;ihd2 */ shd2 a 50000;sdx1 */ iwd2 97493 100000;sdx2 */ iwd2 78183 100000;sdx3 */ iwd2 43388 100000;sx1 +- hc 0 sdx1;sx2 +- hc 0 sdx2;sx3 +- hc 0 sdx3;sx4 +- hc sdx3 0;sx5 +- hc sdx2 0;sx6 +- hc sdx1 0;sdy1 */ ihd2 90097 100000;sdy2 */ ihd2 22252 100000;sdy3 */ ihd2 62349 100000;sy1 +- svc 0 sdy1;sy2 +- svc 0 sdy2;sy3 +- svc sdy3 0;sy4 +- svc ihd2 0;yAdj +- svc 0 ihd2", "rect": "sx2 sy1 sx5 sy3", "cxn": "0 x5 y1;0 x6 y2;cd4 x4 y3;cd4 x3 y3;cd2 x1 y2;cd2 x2 y1;3cd4 hc t", "path": ["0 0 norm 1 1|M x1 y2|L sx1 sy2|L x2 y1|L sx3 sy1|L hc t|L sx4 sy1|L x5 y1|L sx6 sy2|L x6 y2|L sx5 sy3|L x4 y3|L hc sy4|L x3 y3|L sx2 sy3|Z"] }, "star8": { "av": "adj val 37500", "gd": "a pin 0 adj 50000;dx1 cos wd2 2700000;x1 +- hc 0 dx1;x2 +- hc dx1 0;dy1 sin hd2 2700000;y1 +- vc 0 dy1;y2 +- vc dy1 0;iwd2 */ wd2 a 50000;ihd2 */ hd2 a 50000;sdx1 */ iwd2 92388 100000;sdx2 */ iwd2 38268 100000;sdy1 */ ihd2 92388 100000;sdy2 */ ihd2 38268 100000;sx1 +- hc 0 sdx1;sx2 +- hc 0 sdx2;sx3 +- hc sdx2 0;sx4 +- hc sdx1 0;sy1 +- vc 0 sdy1;sy2 +- vc 0 sdy2;sy3 +- vc sdy2 0;sy4 +- vc sdy1 0;yAdj +- vc 0 ihd2", "rect": "sx1 sy1 sx4 sy4", "cxn": "0 r vc;cd4 x2 y2;cd4 hc b;cd4 x1 y2;cd2 l vc;3cd4 x1 y1;3cd4 hc t;3cd4 x2 y1", "path": ["0 0 norm 1 1|M l vc|L sx1 sy2|L x1 y1|L sx2 sy1|L hc t|L sx3 sy1|L x2 y1|L sx4 sy2|L r vc|L sx4 sy3|L x2 y2|L sx3 sy4|L hc b|L sx2 sy4|L x1 y2|L sx1 sy3|Z"] }, "straightConnector1": { "rect": "l t r b", "path": ["0 0 none 1 1|M l t|L r b"] }, "stripedRightArrow": { "av": "adj1 val 50000;adj2 val 50000", "gd": "maxAdj2 */ 84375 w ss;a1 pin 0 adj1 100000;a2 pin 0 adj2 maxAdj2;x4 */ ss 5 32;dx5 */ ss a2 100000;x5 +- r 0 dx5;dy1 */ h a1 200000;y1 +- vc 0 dy1;y2 +- vc dy1 0;dx6 */ dy1 dx5 hd2;x6 +- r 0 dx6", "rect": "x4 y1 x6 y2", "cxn": "3cd4 x5 t;cd2 l vc;cd4 x5 b;0 r vc", "path": ["0 0 norm 1 1|M l y1|L ssd32 y1|L ssd32 y2|L l y2|Z|M ssd16 y1|L ssd8 y1|L ssd8 y2|L ssd16 y2|Z|M x4 y1|L x5 y1|L x5 t|L r vc|L x5 b|L x5 y2|L x4 y2|Z"] }, "sun": { "av": "adj val 25000", "gd": "a pin 12500 adj 46875;g0 +- 50000 0 a;g1 */ g0 30274 32768;g2 */ g0 12540 32768;g3 +- g1 50000 0;g4 +- g2 50000 0;g5 +- 50000 0 g1;g6 +- 50000 0 g2;g7 */ g0 23170 32768;g8 +- 50000 g7 0;g9 +- 50000 0 g7;g10 */ g5 3 4;g11 */ g6 3 4;g12 +- g10 3662 0;g13 +- g11 3662 0;g14 +- g11 12500 0;g15 +- 100000 0 g10;g16 +- 100000 0 g12;g17 +- 100000 0 g13;g18 +- 100000 0 g14;ox1 */ w 18436 21600;oy1 */ h 3163 21600;ox2 */ w 3163 21600;oy2 */ h 18436 21600;x8 */ w g8 100000;x9 */ w g9 100000;x10 */ w g10 100000;x12 */ w g12 100000;x13 */ w g13 100000;x14 */ w g14 100000;x15 */ w g15 100000;x16 */ w g16 100000;x17 */ w g17 100000;x18 */ w g18 100000;x19 */ w a 100000;wR */ w g0 100000;hR */ h g0 100000;y8 */ h g8 100000;y9 */ h g9 100000;y10 */ h g10 100000;y12 */ h g12 100000;y13 */ h g13 100000;y14 */ h g14 100000;y15 */ h g15 100000;y16 */ h g16 100000;y17 */ h g17 100000;y18 */ h g18 100000", "rect": "x9 y9 x8 y8", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["0 0 norm 1 1|M r vc|L x15 y18|L x15 y14|Z|M ox1 oy1|L x16 y13|L x17 y12|Z|M hc t|L x18 y10|L x14 y10|Z|M ox2 oy1|L x13 y12|L x12 y13|Z|M l vc|L x10 y14|L x10 y18|Z|M ox2 oy2|L x12 y17|L x13 y16|Z|M hc b|L x14 y15|L x18 y15|Z|M ox1 oy2|L x17 y16|L x16 y17|Z|M x19 vc|A wR hR cd2 21600000|Z"] }, "swooshArrow": { "av": "adj1 val 25000;adj2 val 16667", "gd": "a1 pin 1 adj1 75000;maxAdj2 */ 70000 w ss;a2 pin 0 adj2 maxAdj2;ad1 */ h a1 100000;ad2 */ ss a2 100000;xB +- r 0 ad2;yB +- t ssd8 0;alfa */ cd4 1 14;dx0 tan ssd8 alfa;xC +- xB 0 dx0;dx1 tan ad1 alfa;yF +- yB ad1 0;xF +- xB dx1 0;xE +- xF dx0 0;yE +- yF ssd8 0;dy2 +- yE 0 t;dy22 */ dy2 1 2;dy3 */ h 1 20;yD +- t dy22 dy3;dy4 */ hd6 1 1;yP1 +- hd6 dy4 0;xP1 val wd6;dy5 */ hd6 1 2;yP2 +- yF dy5 0;xP2 val wd4", "rect": "l t r b", "cxn": "cd4 l b;3cd4 xC t;0 r yD;cd4 xE yE", "path": ["0 0 norm 1 1|M l b|Q xP1 yP1 xB yB|L xC t|L r yD|L xE yE|L xF yF|Q xP2 yP2 l b|Z"] }, "teardrop": { "av": "adj val 100000", "gd": "a pin 0 adj 200000;r2 sqrt 2;tw */ wd2 r2 1;th */ hd2 r2 1;sw */ tw a 100000;sh */ th a 100000;dx1 cos sw 2700000;dy1 sin sh 2700000;x1 +- hc dx1 0;y1 +- vc 0 dy1;x2 +/ hc x1 2;y2 +/ vc y1 2;idx cos wd2 2700000;idy sin hd2 2700000;il +- hc 0 idx;ir +- hc idx 0;it +- vc 0 idy;ib +- vc idy 0", "rect": "il it ir ib", "cxn": "0 r vc;cd4 ir ib;cd4 hc b;cd4 il ib;cd2 l vc;3cd4 il it;3cd4 hc t;3cd4 x1 y1", "path": ["0 0 norm 1 1|M l vc|A wd2 hd2 cd2 cd4|Q x2 t x1 y1|Q r y2 r vc|A wd2 hd2 0 cd4|A wd2 hd2 cd4 cd4|Z"] }, "trapezoid": { "av": "adj val 25000", "gd": "maxAdj */ 50000 w ss;a pin 0 adj maxAdj;x1 */ ss a 200000;x2 */ ss a 100000;x3 +- r 0 x2;x4 +- r 0 x1;il */ wd3 a maxAdj;it */ hd3 a maxAdj;ir +- r 0 il", "rect": "il it ir b", "cxn": "3cd4 hc t;cd2 x1 vc;cd4 hc b;0 x4 vc", "path": ["0 0 norm 1 1|M l b|L x2 t|L x3 t|L r b|Z"] }, "triangle": { "av": "adj val 50000", "gd": "a pin 0 adj 100000;x1 */ w a 200000;x2 */ w a 100000;x3 +- x1 wd2 0", "rect": "x1 vc x3 b", "cxn": "3cd4 x2 t;cd2 x1 vc;cd4 l b;cd4 x2 b;cd4 r b;0 x3 vc", "path": ["0 0 norm 1 1|M l b|L x2 t|L r b|Z"] }, "upArrowCallout": { "av": "adj1 val 25000;adj2 val 25000;adj3 val 25000;adj4 val 64977", "gd": "maxAdj2 */ 50000 w ss;a2 pin 0 adj2 maxAdj2;maxAdj1 */ a2 2 1;a1 pin 0 adj1 maxAdj1;maxAdj3 */ 100000 h ss;a3 pin 0 adj3 maxAdj3;q2 */ a3 ss h;maxAdj4 +- 100000 0 q2;a4 pin 0 adj4 maxAdj4;dx1 */ ss a2 100000;dx2 */ ss a1 200000;x1 +- hc 0 dx1;x2 +- hc 0 dx2;x3 +- hc dx2 0;x4 +- hc dx1 0;y1 */ ss a3 100000;dy2 */ h a4 100000;y2 +- b 0 dy2;y3 +/ y2 b 2", "rect": "l y2 r b", "cxn": "3cd4 hc t;cd2 l y2;cd4 hc b;0 r y2", "path": ["0 0 norm 1 1|M l y2|L x2 y2|L x2 y1|L x1 y1|L hc t|L x4 y1|L x3 y1|L x3 y2|L r y2|L r b|L l b|Z"] }, "upDownArrow": { "av": "adj1 val 50000;adj2 val 50000", "gd": "maxAdj2 */ 50000 h ss;a1 pin 0 adj1 100000;a2 pin 0 adj2 maxAdj2;y2 */ ss a2 100000;y3 +- b 0 y2;dx1 */ w a1 200000;x1 +- hc 0 dx1;x2 +- hc dx1 0;dy1 */ x1 y2 wd2;y1 +- y2 0 dy1;y4 +- y3 dy1 0", "rect": "x1 y1 x2 y4", "cxn": "3cd4 hc t;cd2 l y2;cd2 x1 vc;cd2 l y3;cd4 hc b;0 r y3;0 x2 vc;0 r y2", "path": ["0 0 norm 1 1|M l y2|L hc t|L r y2|L x2 y2|L x2 y3|L r y3|L hc b|L l y3|L x1 y3|L x1 y2|Z"] }, "upArrow": { "av": "adj1 val 50000;adj2 val 50000", "gd": "maxAdj2 */ 100000 h ss;a1 pin 0 adj1 100000;a2 pin 0 adj2 maxAdj2;dy2 */ ss a2 100000;y2 +- t dy2 0;dx1 */ w a1 200000;x1 +- hc 0 dx1;x2 +- hc dx1 0;dy1 */ x1 dy2 wd2;y1 +- y2  0 dy1", "rect": "x1 y1 x2 b", "cxn": "3cd4 hc t;cd2 l y2;cd4 hc b;0 r y2", "path": ["0 0 norm 1 1|M l y2|L hc t|L r y2|L x2 y2|L x2 b|L x1 b|L x1 y2|Z"] }, "upDownArrowCallout": { "av": "adj1 val 25000;adj2 val 25000;adj3 val 25000;adj4 val 48123", "gd": "maxAdj2 */ 50000 w ss;a2 pin 0 adj2 maxAdj2;maxAdj1 */ a2 2 1;a1 pin 0 adj1 maxAdj1;maxAdj3 */ 50000 h ss;a3 pin 0 adj3 maxAdj3;q2 */ a3 ss hd2;maxAdj4 +- 100000 0 q2;a4 pin 0 adj4 maxAdj4;dx1 */ ss a2 100000;dx2 */ ss a1 200000;x1 +- hc 0 dx1;x2 +- hc 0 dx2;x3 +- hc dx2 0;x4 +- hc dx1 0;y1 */ ss a3 100000;y4 +- b 0 y1;dy2 */ h a4 200000;y2 +- vc 0 dy2;y3 +- vc dy2 0", "rect": "l y2 r y3", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc", "path": ["0 0 norm 1 1|M l y2|L x2 y2|L x2 y1|L x1 y1|L hc t|L x4 y1|L x3 y1|L x3 y2|L r y2|L r y3|L x3 y3|L x3 y4|L x4 y4|L hc b|L x1 y4|L x2 y4|L x2 y3|L l y3|Z"] }, "uturnArrow": { "av": "adj1 val 25000;adj2 val 25000;adj3 val 25000;adj4 val 43750;adj5 val 75000", "gd": "a2 pin 0 adj2 25000;maxAdj1 */ a2 2 1;a1 pin 0 adj1 maxAdj1;q2 */ a1 ss h;q3 +- 100000 0 q2;maxAdj3 */ q3 h ss;a3 pin 0 adj3 maxAdj3;q1 +- a3 a1 0;minAdj5 */ q1 ss h;a5 pin minAdj5 adj5 100000;th */ ss a1 100000;aw2 */ ss a2 100000;th2 */ th 1 2;dh2 +- aw2 0 th2;y5 */ h a5 100000;ah */ ss a3 100000;y4 +- y5 0 ah;x9 +- r 0 dh2;bw */ x9 1 2;bs min bw y4;maxAdj4 */ bs 100000 ss;a4 pin 0 adj4 maxAdj4;bd */ ss a4 100000;bd3 +- bd 0 th;bd2 max bd3 0;x3 +- th bd2 0;x8 +- r 0 aw2;x6 +- x8 0 aw2;x7 +- x6 dh2 0;x4 +- x9 0 bd;x5 +- x7 0 bd2;cx +/ th x7 2", "rect": "l t r b", "cxn": "cd4 x6 y4;cd4 x8 y5;0 r y4;3cd4 cx t;cd4 th2 b", "path": ["0 0 norm 1 1|M l b|L l bd|A bd bd cd2 cd4|L x4 t|A bd bd 3cd4 cd4|L x9 y4|L r y4|L x8 y5|L x6 y4|L x7 y4|L x7 x3|A bd2 bd2 0 -5400000|L x3 th|A bd2 bd2 3cd4 -5400000|L th b|Z"] }, "verticalScroll": { "av": "adj val 12500", "gd": "a pin 0 adj 25000;ch */ ss a 100000;ch2 */ ch 1 2;ch4 */ ch 1 4;x3 +- ch ch2 0;x4 +- ch ch 0;x6 +- r 0 ch;x7 +- r 0 ch2;x5 +- x6 0 ch2;y3 +- b 0 ch;y4 +- b 0 ch2", "rect": "ch ch x6 y4", "cxn": "3cd4 hc t;0 ch vc;cd4 hc b;cd2 x6 vc", "path": ["0 0 norm 0 0|M ch2 b|A ch2 ch2 cd4 -5400000|L ch2 y4|A ch4 ch4 cd4 -10800000|L ch y3|L ch ch2|A ch2 ch2 cd2 cd4|L x7 t|A ch2 ch2 3cd4 cd2|L x6 ch|L x6 y4|A ch2 ch2 0 cd4|Z|M x4 ch2|A ch2 ch2 0 cd4|A ch4 ch4 cd4 cd2|Z", "0 0 darkenLess 0 0|M x4 ch2|A ch2 ch2 0 cd4|A ch4 ch4 cd4 cd2|Z|M ch y4|A ch2 ch2 0 3cd4|A ch4 ch4 3cd4 cd2|Z", "0 0 none 1 0|M ch y3|L ch ch2|A ch2 ch2 cd2 cd4|L x7 t|A ch2 ch2 3cd4 cd2|L x6 ch|L x6 y4|A ch2 ch2 0 cd4|L ch2 b|A ch2 ch2 cd4 cd2|Z|M x3 t|A ch2 ch2 3cd4 cd2|A ch4 ch4 cd4 cd2|L x4 ch2|M x6 ch|L x3 ch|M ch2 y3|A ch4 ch4 3cd4 cd2|L ch y4|M ch2 b|A ch2 ch2 cd4 -5400000|L ch y3"] }, "wave": { "av": "adj1 val 12500;adj2 val 0", "gd": "a1 pin 0 adj1 20000;a2 pin -10000 adj2 10000;y1 */ h a1 100000;dy2 */ y1 10 3;y2 +- y1 0 dy2;y3 +- y1 dy2 0;y4 +- b 0 y1;y5 +- y4 0 dy2;y6 +- y4 dy2 0;dx1 */ w a2 100000;of2 */ w a2 50000;x1 abs dx1;dx2 ?: of2 0 of2;x2 +- l 0 dx2;dx5 ?: of2 of2 0;x5 +- r 0 dx5;dx3 +/ dx2 x5 3;x3 +- x2 dx3 0;x4 +/ x3 x5 2;x6 +- l dx5 0;x10 +- r dx2 0;x7 +- x6 dx3 0;x8 +/ x7 x10 2;x9 +- r 0 x1;xAdj +- hc dx1 0;xAdj2 +- hc 0 dx1;il max x2 x6;ir min x5 x10;it */ h a1 50000;ib +- b 0 it", "rect": "il it ir ib", "cxn": "cd4 xAdj2 y1;cd2 x1 vc;3cd4 xAdj y4;0 x9 vc", "path": ["0 0 norm 1 1|M x2 y1|C x3 y2 x4 y3 x5 y1|L x10 y4|C x8 y6 x7 y5 x6 y4|Z"] }, "wedgeEllipseCallout": { "av": "adj1 val -20833;adj2 val 62500", "gd": "dxPos */ w adj1 100000;dyPos */ h adj2 100000;xPos +- hc dxPos 0;yPos +- vc dyPos 0;sdx */ dxPos h 1;sdy */ dyPos w 1;pang at2 sdx sdy;stAng +- pang 660000 0;enAng +- pang 0 660000;dx1 cos wd2 stAng;dy1 sin hd2 stAng;x1 +- hc dx1 0;y1 +- vc dy1 0;dx2 cos wd2 enAng;dy2 sin hd2 enAng;x2 +- hc dx2 0;y2 +- vc dy2 0;stAng1 at2 dx1 dy1;enAng1 at2 dx2 dy2;swAng1 +- enAng1 0 stAng1;swAng2 +- swAng1 21600000 0;swAng ?: swAng1 swAng1 swAng2;idx cos wd2 2700000;idy sin hd2 2700000;il +- hc 0 idx;ir +- hc idx 0;it +- vc 0 idy;ib +- vc idy 0", "rect": "il it ir ib", "cxn": "3cd4 hc t;3cd4 il it;cd4 il ib;cd4 hc b;cd4 ir ib;0 r vc;3cd4 ir it;pang xPos yPos", "path": ["0 0 norm 1 1|M xPos yPos|L x1 y1|A wd2 hd2 stAng1 swAng|Z"] }, "wedgeRectCallout": { "av": "adj1 val -20833;adj2 val 62500", "gd": "dxPos */ w adj1 100000;dyPos */ h adj2 100000;xPos +- hc dxPos 0;yPos +- vc dyPos 0;dx +- xPos 0 hc;dy +- yPos 0 vc;dq */ dxPos h w;ady abs dyPos;adq abs dq;dz +- ady 0 adq;xg1 ?: dxPos 7 2;xg2 ?: dxPos 10 5;x1 */ w xg1 12;x2 */ w xg2 12;yg1 ?: dyPos 7 2;yg2 ?: dyPos 10 5;y1 */ h yg1 12;y2 */ h yg2 12;t1 ?: dxPos l xPos;xl ?: dz l t1;t2 ?: dyPos x1 xPos;xt ?: dz t2 x1;t3 ?: dxPos xPos r;xr ?: dz r t3;t4 ?: dyPos xPos x1;xb ?: dz t4 x1;t5 ?: dxPos y1 yPos;yl ?: dz y1 t5;t6 ?: dyPos t yPos;yt ?: dz t6 t;t7 ?: dxPos yPos y1;yr ?: dz y1 t7;t8 ?: dyPos yPos b;yb ?: dz t8 b", "rect": "l t r b", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc;cd4 xPos yPos", "path": ["0 0 norm 1 1|M l t|L x1 t|L xt yt|L x2 t|L r t|L r y1|L xr yr|L r y2|L r b|L x2 b|L xb yb|L x1 b|L l b|L l y2|L xl yl|L l y1|Z"] }, "wedgeRoundRectCallout": { "av": "adj1 val -20833;adj2 val 62500;adj3 val 16667", "gd": "dxPos */ w adj1 100000;dyPos */ h adj2 100000;xPos +- hc dxPos 0;yPos +- vc dyPos 0;dq */ dxPos h w;ady abs dyPos;adq abs dq;dz +- ady 0 adq;xg1 ?: dxPos 7 2;xg2 ?: dxPos 10 5;x1 */ w xg1 12;x2 */ w xg2 12;yg1 ?: dyPos 7 2;yg2 ?: dyPos 10 5;y1 */ h yg1 12;y2 */ h yg2 12;t1 ?: dxPos l xPos;xl ?: dz l t1;t2 ?: dyPos x1 xPos;xt ?: dz t2 x1;t3 ?: dxPos xPos r;xr ?: dz r t3;t4 ?: dyPos xPos x1;xb ?: dz t4 x1;t5 ?: dxPos y1 yPos;yl ?: dz y1 t5;t6 ?: dyPos t yPos;yt ?: dz t6 t;t7 ?: dxPos yPos y1;yr ?: dz y1 t7;t8 ?: dyPos yPos b;yb ?: dz t8 b;u1 */ ss adj3 100000;u2 +- r 0 u1;v2 +- b 0 u1;il */ u1 29289 100000;ir +- r 0 il;ib +- b 0 il", "rect": "il il ir ib", "cxn": "3cd4 hc t;cd2 l vc;cd4 hc b;0 r vc;cd4 xPos yPos", "path": ["0 0 norm 1 1|M l u1|A u1 u1 cd2 cd4|L x1 t|L xt yt|L x2 t|L u2 t|A u1 u1 3cd4 cd4|L r y1|L xr yr|L r y2|L r v2|A u1 u1 0 cd4|L x2 b|L xb yb|L x1 b|L u1 b|A u1 u1 cd4 cd4|L l y2|L xl yl|L l y1|Z"] } };

// src/geometry/textwarps.js
var TEXT_WARPS = { "textArchDown": { "av": "adj val 0", "gd": "adval pin 0 adj 21599999;v1 +- 10800000 0 adval;v2 +- 32400000 0 adval;nv1 +- 0 0 v1;stAng ?: nv1 v2 v1;w1 +- 5400000 0 adval;w2 +- 16200000 0 adval;d1 +- adval 0 stAng;d2 +- d1 0 21600000;v3 +- 0 0 10800000;c2 ?: w2 d1 d2;c1 ?: v1 d2 c2;c0 ?: w1 d1 c1;swAng ?: stAng c0 v3;wt1 sin wd2 adj;ht1 cos hd2 adj;dx1 cat2 wd2 ht1 wt1;dy1 sat2 hd2 ht1 wt1;x1 +- hc dx1 0;y1 +- vc dy1 0;wt2 sin wd2 stAng;ht2 cos hd2 stAng;dx2 cat2 wd2 ht2 wt2;dy2 sat2 hd2 ht2 wt2;x2 +- hc dx2 0;y2 +- vc dy2 0", "path": ["0 0 norm 1 1|M x2 y2|A wd2 hd2 stAng swAng"] }, "textArchDownPour": { "av": "adj1 val 0;adj2 val 25000", "gd": "adval pin 0 adj1 21599999;v1 +- 10800000 0 adval;v2 +- 32400000 0 adval;nv1 +- 0 0 v1;stAng ?: nv1 v2 v1;w1 +- 5400000 0 adval;w2 +- 16200000 0 adval;d1 +- adval 0 stAng;d2 +- d1 0 21600000;v3 +- 0 0 10800000;c2 ?: w2 d1 d2;c1 ?: v1 d2 c2;c0 ?: w1 d1 c1;swAng ?: stAng c0 v3;wt1 sin wd2 stAng;ht1 cos hd2 stAng;dx1 cat2 wd2 ht1 wt1;dy1 sat2 hd2 ht1 wt1;x1 +- hc dx1 0;y1 +- vc dy1 0;adval2 pin 0 adj2 99000;ratio */ adval2 1 100000;iwd2 */ wd2 ratio 1;ihd2 */ hd2 ratio 1;wt2 sin iwd2 adval;ht2 cos ihd2 adval;dx2 cat2 iwd2 ht2 wt2;dy2 sat2 ihd2 ht2 wt2;x2 +- hc dx2 0;y2 +- vc dy2 0;wt3 sin iwd2 stAng;ht3 cos ihd2 stAng;dx3 cat2 iwd2 ht3 wt3;dy3 sat2 ihd2 ht3 wt3;x3 +- hc dx3 0;y3 +- vc dy3 0", "path": ["0 0 norm 1 1|M x3 y3|A iwd2 ihd2 stAng swAng", "0 0 norm 1 1|M x1 y1|A wd2 hd2 stAng swAng"] }, "textArchUp": { "av": "adj val cd2", "gd": "adval pin 0 adj 21599999;v1 +- 10800000 0 adval;v2 +- 32400000 0 adval;end ?: v1 v1 v2;w1 +- 5400000 0 adval;w2 +- 16200000 0 adval;d1 +- end 0 adval;d2 +- 21600000 d1 0;c2 ?: w2 d1 d2;c1 ?: v1 d2 c2;swAng ?: w1 d1 c1;wt1 sin wd2 adj;ht1 cos hd2 adj;dx1 cat2 wd2 ht1 wt1;dy1 sat2 hd2 ht1 wt1;x1 +- hc dx1 0;y1 +- vc dy1 0", "path": ["0 0 norm 1 1|M x1 y1|A wd2 hd2 adval swAng"] }, "textArchUpPour": { "av": "adj1 val cd2;adj2 val 50000", "gd": "adval pin 0 adj1 21599999;v1 +- 10800000 0 adval;v2 +- 32400000 0 adval;end ?: v1 v1 v2;w1 +- 5400000 0 adval;w2 +- 16200000 0 adval;d1 +- end 0 adval;d2 +- 21600000 d1 0;c2 ?: w2 d1 d2;c1 ?: v1 d2 c2;swAng ?: w1 d1 c1;wt1 sin wd2 adval;ht1 cos hd2 adval;dx1 cat2 wd2 ht1 wt1;dy1 sat2 hd2 ht1 wt1;x1 +- hc dx1 0;y1 +- vc dy1 0;adval2 pin 0 adj2 99000;ratio */ adval2 1 100000;iwd2 */ wd2 ratio 1;ihd2 */ hd2 ratio 1;wt2 sin iwd2 adval;ht2 cos ihd2 adval;dx2 cat2 iwd2 ht2 wt2;dy2 sat2 ihd2 ht2 wt2;x2 +- hc dx2 0;y2 +- vc dy2 0", "path": ["0 0 norm 1 1|M x1 y1|A wd2 hd2 adval swAng", "0 0 norm 1 1|M x2 y2|A iwd2 ihd2 adval swAng"] }, "textButton": { "av": "adj val 10800000", "gd": "adval pin 0 adj 21599999;bot +- 5400000 0 adval;lef +- 10800000 0 adval;top +- 16200000 0 adval;rig +- 21600000 0 adval;c3 ?: top adval 0;c2 ?: lef 10800000 c3;c1 ?: bot rig c2;stAng ?: adval c1 0;w1 +- 21600000 0 stAng;stAngB ?: stAng w1 0;td1 */ bot 2 1;td2 */ top 2 1;ntd2 +- 0 0 td2;w2 +- 0 0 10800000;c6 ?: top ntd2 w2;c5 ?: lef 10800000 c6;c4 ?: bot td1 c5;v1 ?: adval c4 10800000;swAngT +- 0 0 v1;stT ?: lef stAngB stAng;stB ?: lef stAng stAngB;swT ?: lef v1 swAngT;swB ?: lef swAngT v1;wt1 sin wd2 stT;ht1 cos hd2 stT;dx1 cat2 wd2 ht1 wt1;dy1 sat2 hd2 ht1 wt1;x1 +- hc dx1 0;y1 +- vc dy1 0;wt2 sin wd2 stB;ht2 cos hd2 stB;dx2 cat2 wd2 ht2 wt2;dy2 sat2 hd2 ht2 wt2;x2 +- hc dx2 0;y2 +- vc dy2 0;wt3 sin wd2 adj;ht3 cos hd2 adj;dx3 cat2 wd2 ht3 wt3;dy3 sat2 hd2 ht3 wt3;x3 +- hc dx3 0;y3 +- vc dy3 0", "path": ["0 0 norm 1 1|M x1 y1|A wd2 hd2 stT swT", "0 0 norm 1 1|M l vc|L r vc", "0 0 norm 1 1|M x2 y2|A wd2 hd2 stB swB"] }, "textButtonPour": { "av": "adj1 val cd2;adj2 val 50000", "gd": "adval pin 0 adj1 21599999;bot +- 5400000 0 adval;lef +- 10800000 0 adval;top +- 16200000 0 adval;rig +- 21600000 0 adval;c3 ?: top adval 0;c2 ?: lef 10800000 c3;c1 ?: bot rig c2;stAng ?: adval c1 0;w1 +- 21600000 0 stAng;stAngB ?: stAng w1 0;td1 */ bot 2 1;td2 */ top 2 1;ntd2 +- 0 0 td2;w2 +- 0 0 10800000;c6 ?: top ntd2 w2;c5 ?: lef 10800000 c6;c4 ?: bot td1 c5;v1 ?: adval c4 10800000;swAngT +- 0 0 v1;stT ?: lef stAngB stAng;stB ?: lef stAng stAngB;swT ?: lef v1 swAngT;swB ?: lef swAngT v1;wt1 sin wd2 stT;ht1 cos hd2 stT;dx1 cat2 wd2 ht1 wt1;dy1 sat2 hd2 ht1 wt1;x1 +- hc dx1 0;y1 +- vc dy1 0;wt6 sin wd2 stB;ht6 cos hd2 stB;dx6 cat2 wd2 ht6 wt6;dy6 sat2 hd2 ht6 wt6;x6 +- hc dx6 0;y6 +- vc dy6 0;adval2 pin 40000 adj2 99000;ratio */ adval2 1 100000;iwd2 */ wd2 ratio 1;ihd2 */ hd2 ratio 1;wt2 sin iwd2 stT;ht2 cos ihd2 stT;dx2 cat2 iwd2 ht2 wt2;dy2 sat2 ihd2 ht2 wt2;x2 +- hc dx2 0;y2 +- vc dy2 0;wt5 sin iwd2 stB;ht5 cos ihd2 stB;dx5 cat2 iwd2 ht5 wt5;dy5 sat2 ihd2 ht5 wt5;x5 +- hc dx5 0;y5 +- vc dy5 0;d1 +- hd2 0 ihd2;d12 */ d1 1 2;yu +- vc 0 d12;yd +- vc d12 0;v1 */ d12 d12 1;v2 */ ihd2 ihd2 1;v3 */ v1 1 v2;v4 +- 1 0 v3;v5 */ iwd2 iwd2 1;v6 */ v4 v5 1;v7 sqrt v6;xl +- hc 0 v7;xr +- hc v7 0;wtadj sin iwd2 adj1;htadj cos ihd2 adj1;dxadj cat2 iwd2 htadj wtadj;dyadj sat2 ihd2 htadj wtadj;xadj +- hc dxadj 0;yadj +- vc dyadj 0", "path": ["0 0 norm 1 1|M x1 y1|A wd2 hd2 stT swT", "0 0 norm 1 1|M x2 y2|A iwd2 ihd2 stT swT", "0 0 norm 1 1|M xl yu|L xr yu", "0 0 norm 1 1|M xl yd|L xr yd", "0 0 norm 1 1|M x5 y5|A iwd2 ihd2 stB swB", "0 0 norm 1 1|M x6 y6|A wd2 hd2 stB swB"] }, "textCanDown": { "av": "adj val 14286", "gd": "a pin 0 adj 33333;dy */ a h 100000;y0 +- t dy 0;y1 +- b 0 dy;ncd2 */ cd2 -1 1", "path": ["0 0 norm 1 1|M l t|A wd2 dy cd2 ncd2", "0 0 norm 1 1|M l y1|A wd2 dy cd2 ncd2"] }, "textCanUp": { "av": "adj val 85714", "gd": "a pin 66667 adj 100000;dy1 */ a h 100000;dy +- h 0 dy1;y0 +- t dy1 0;y1 +- t dy 0", "path": ["0 0 norm 1 1|M l y1|A wd2 dy cd2 cd2", "0 0 norm 1 1|M l b|A wd2 dy cd2 cd2"] }, "textCascadeDown": { "av": "adj val 44444", "gd": "a pin 28570 adj 100000;dy */ a h 100000;y1 +- t dy 0;dy2 +- h 0 dy;dy3 */ dy2 1 4;y2 +- t dy3 0", "path": ["0 0 norm 1 1|M l t|L r y2", "0 0 norm 1 1|M l y1|L r b"] }, "textCascadeUp": { "av": "adj val 44444", "gd": "a pin 28570 adj 100000;dy */ a h 100000;y1 +- t dy 0;dy2 +- h 0 dy;dy3 */ dy2 1 4;y2 +- t dy3 0", "path": ["0 0 norm 1 1|M l y2|L r t", "0 0 norm 1 1|M l b|L r y1"] }, "textChevron": { "av": "adj val 25000", "gd": "a pin 0 adj 50000;y */ a h 100000;y1 +- t b y", "path": ["0 0 norm 1 1|M l y|L hc t|L r y", "0 0 norm 1 1|M l b|L hc y1|L r b"] }, "textChevronInverted": { "av": "adj val 75000", "gd": "a pin 50000 adj 100000;y */ a h 100000;y1 +- b 0 y", "path": ["0 0 norm 1 1|M l t|L hc y1|L r t", "0 0 norm 1 1|M l y|L hc b|L r y"] }, "textCircle": { "av": "adj val 10800000", "gd": "adval pin 0 adj 21599999;d0 +- adval 0 10800000;d1 +- 10800000 0 adval;d2 +- 21600000 0 adval;d3 ?: d1 d1 10799999;d4 ?: d0 d2 d3;swAng */ d4 2 1;wt1 sin wd2 adj;ht1 cos hd2 adj;dx1 cat2 wd2 ht1 wt1;dy1 sat2 hd2 ht1 wt1;x1 +- hc dx1 0;y1 +- vc dy1 0", "path": ["0 0 norm 1 1|M x1 y1|A wd2 hd2 adval swAng"] }, "textCirclePour": { "av": "adj1 val cd2;adj2 val 50000", "gd": "adval pin 0 adj1 21599999;d0 +- adval 0 10800000;d1 +- 10800000 0 adval;d2 +- 21600000 0 adval;d3 ?: d1 d1 10799999;d4 ?: d0 d2 d3;swAng */ d4 2 1;wt1 sin wd2 adval;ht1 cos hd2 adval;dx1 cat2 wd2 ht1 wt1;dy1 sat2 hd2 ht1 wt1;x1 +- hc dx1 0;y1 +- vc dy1 0;adval2 pin 0 adj2 99000;ratio */ adval2 1 100000;iwd2 */ wd2 ratio 1;ihd2 */ hd2 ratio 1;wt2 sin iwd2 adval;ht2 cos ihd2 adval;dx2 cat2 iwd2 ht2 wt2;dy2 sat2 ihd2 ht2 wt2;x2 +- hc dx2 0;y2 +- vc dy2 0", "path": ["0 0 norm 1 1|M x1 y1|A wd2 hd2 adval swAng", "0 0 norm 1 1|M x2 y2|A iwd2 ihd2 adval swAng"] }, "textCurveDown": { "av": "adj val 45977", "gd": "a pin 0 adj 56338;dy */ a h 100000;gd1 */ dy 3 4;gd2 */ dy 5 4;gd3 */ dy 3 8;gd4 */ dy 1 8;gd5 +- h 0 gd3;gd6 +- gd4 h 0;y0 +- t dy 0;y1 +- t gd1 0;y2 +- t gd2 0;y3 +- t gd3 0;y4 +- t gd4 0;y5 +- t gd5 0;y6 +- t gd6 0;x1 +- l wd3 0;x2 +- r 0 wd3", "path": ["0 0 norm 1 1|M l t|C x1 y1 x2 y2 r y0", "0 0 norm 1 1|M l y5|C x1 y6 x2 y6 r y5"] }, "textCurveUp": { "av": "adj val 45977", "gd": "a pin 0 adj 56338;dy */ a h 100000;gd1 */ dy 3 4;gd2 */ dy 5 4;gd3 */ dy 3 8;gd4 */ dy 1 8;gd5 +- h 0 gd3;gd6 +- gd4 h 0;y0 +- t dy 0;y1 +- t gd1 0;y2 +- t gd2 0;y3 +- t gd3 0;y4 +- t gd4 0;y5 +- t gd5 0;y6 +- t gd6 0;x1 +- l wd3 0;x2 +- r 0 wd3", "path": ["0 0 norm 1 1|M l y0|C x1 y2 x2 y1 r t", "0 0 norm 1 1|M l y5|C x1 y6 x2 y6 r y5"] }, "textDeflate": { "av": "adj val 18750", "gd": "a pin 0 adj 37500;dy */ a ss 100000;gd0 */ dy 4 3;gd1 +- h 0 gd0;adjY +- t dy 0;y0 +- t gd0 0;y1 +- t gd1 0;x0 +- l wd3 0;x1 +- r 0 wd3", "path": ["0 0 norm 1 1|M l t|C x0 y0 x1 y0 r t", "0 0 norm 1 1|M l b|C x0 y1 x1 y1 r b"] }, "textDeflateBottom": { "av": "adj val 50000", "gd": "a pin 6250 adj 100000;dy */ a ss 100000;dy2 +- h 0 dy;y1 +- t dy 0;cp +- y1 0 dy2", "path": ["0 0 norm 1 1|M l t|L r t", "0 0 norm 1 1|M l b|Q hc cp r b"] }, "textDeflateInflate": { "av": "adj val 35000", "gd": "a pin 5000 adj 95000;dy */ a h 100000;del */ h 5 100;dh1 */ h 45 100;dh2 */ h 55 100;yh +- dy 0 del;yl +- dy del 0;y3 +- yh yh dh1;y4 +- yl yl dh2", "path": ["0 0 norm 1 1|M l t|L r t", "0 0 norm 1 1|M l dh1|Q hc y3 r dh1", "0 0 norm 1 1|M l dh2|Q hc y4 r dh2", "0 0 norm 1 1|M l b|L r b"] }, "textDeflateInflateDeflate": { "av": "adj val 25000", "gd": "a pin 3000 adj 47000;dy */ a h 100000;del */ h 3 100;ey1 */ h 30 100;ey2 */ h 36 100;ey3 */ h 63 100;ey4 */ h 70 100;by +- b 0 dy;yh1 +- dy 0 del;yl1 +- dy del 0;yh2 +- by 0 del;yl2 +- by del 0;y1 +- yh1 yh1 ey1;y2 +- yl1 yl1 ey2;y3 +- yh2 yh2 ey3;y4 +- yl2 yl2 ey4", "path": ["0 0 norm 1 1|M l t|L r t", "0 0 norm 1 1|M l ey1|Q hc y1 r ey1", "0 0 norm 1 1|M l ey2|Q hc y2 r ey2", "0 0 norm 1 1|M l ey3|Q hc y3 r ey3", "0 0 norm 1 1|M l ey4|Q hc y4 r ey4", "0 0 norm 1 1|M l b|L r b"] }, "textDeflateTop": { "av": "adj val 50000", "gd": "a pin 0 adj 93750;dy */ a h 100000;y1 +- t dy 0;cp +- y1 dy 0", "path": ["0 0 norm 1 1|M l t|Q hc cp r t", "0 0 norm 1 1|M l b|L r b"] }, "textDoubleWave1": { "av": "adj1 val 6250;adj2 val 0", "gd": "a1 pin 0 adj1 12500;a2 pin -10000 adj2 10000;y1 */ h a1 100000;dy2 */ y1 10 3;y2 +- y1 0 dy2;y3 +- y1 dy2 0;y4 +- b 0 y1;y5 +- y4 0 dy2;y6 +- y4 dy2 0;of */ w a2 100000;of2 */ w a2 50000;x1 abs of;dx2 ?: of2 0 of2;x2 +- l 0 dx2;dx8 ?: of2 of2 0;x8 +- r 0 dx8;dx3 +/ dx2 x8 6;x3 +- x2 dx3 0;dx4 +/ dx2 x8 3;x4 +- x2 dx4 0;x5 +/ x2 x8 2;x6 +- x5 dx3 0;x7 +/ x6 x8 2;x9 +- l dx8 0;x15 +- r dx2 0;x10 +- x9 dx3 0;x11 +- x9 dx4 0;x12 +/ x9 x15 2;x13 +- x12 dx3 0;x14 +/ x13 x15 2;x16 +- r 0 x1;xAdj +- hc of 0", "path": ["0 0 norm 1 1|M x2 y1|C x3 y2 x4 y3 x5 y1|C x6 y2 x7 y3 x8 y1", "0 0 norm 1 1|M x9 y4|C x10 y5 x11 y6 x12 y4|C x13 y5 x14 y6 x15 y4"] }, "textFadeDown": { "av": "adj val 33333", "gd": "a pin 0 adj 49999;dx */ a w 100000;x1 +- l dx 0;x2 +- r 0 dx", "path": ["0 0 norm 1 1|M l t|L r t", "0 0 norm 1 1|M x1 b|L x2 b"] }, "textFadeLeft": { "av": "adj val 33333", "gd": "a pin 0 adj 49999;dy */ a h 100000;y1 +- t dy 0;y2 +- b 0 dy", "path": ["0 0 norm 1 1|M l y1|L r t", "0 0 norm 1 1|M l y2|L r b"] }, "textFadeRight": { "av": "adj val 33333", "gd": "a pin 0 adj 49999;dy */ a h 100000;y1 +- t dy 0;y2 +- b 0 dy", "path": ["0 0 norm 1 1|M l t|L r y1", "0 0 norm 1 1|M l b|L r y2"] }, "textFadeUp": { "av": "adj val 33333", "gd": "a pin 0 adj 49999;dx */ a w 100000;x1 +- l dx 0;x2 +- r 0 dx", "path": ["0 0 norm 1 1|M x1 t|L x2 t", "0 0 norm 1 1|M l b|L r b"] }, "textInflate": { "av": "adj val 18750", "gd": "a pin 0 adj 20000;dy */ a h 100000;gd */ dy 1 3;gd0 +- 0 0 gd;gd1 +- h 0 gd0;ty +- t dy 0;by +- b 0 dy;y0 +- t gd0 0;y1 +- t gd1 0;x0 +- l wd3 0;x1 +- r 0 wd3", "path": ["0 0 norm 1 1|M l ty|C x0 y0 x1 y0 r ty", "0 0 norm 1 1|M l by|C x0 y1 x1 y1 r by"] }, "textInflateBottom": { "av": "adj val 60000", "gd": "a pin 60000 adj 100000;dy */ a h 100000;ty +- t dy 0", "path": ["0 0 norm 1 1|M l t|L r t", "0 0 norm 1 1|M l ty|Q hc b r ty"] }, "textInflateTop": { "av": "adj val 40000", "gd": "a pin 0 adj 50000;dy */ a h 100000;ty +- t dy 0", "path": ["0 0 norm 1 1|M l ty|Q hc t r ty", "0 0 norm 1 1|M l b|L r b"] }, "textPlain": { "av": "adj val 50000", "gd": "a pin 30000 adj 70000;mid */ a w 100000;midDir +- mid 0 hc;dl +- mid 0 l;dr +- r 0 mid;dl2 */ dl 2 1;dr2 */ dr 2 1;dx ?: midDir dr2 dl2;xr +- l dx 0;xl +- r 0 dx;tlx ?: midDir l xl;trx ?: midDir xr r;blx ?: midDir xl l;brx ?: midDir r xr", "path": ["0 0 norm 1 1|M tlx t|L trx t", "0 0 norm 1 1|M blx b|L brx b"] }, "textRingInside": { "av": "adj val 60000", "gd": "a pin 50000 adj 99000;dy */ a h 100000;y +- t dy 0;r */ dy 1 2;y1 +- t r 0;y2 +- b 0 r", "path": ["0 0 norm 1 1|M l y1|A wd2 r 10800000 21599999", "0 0 norm 1 1|M l y2|A wd2 r 10800000 21599999"] }, "textRingOutside": { "av": "adj val 60000", "gd": "a pin 50000 adj 99000;dy */ a h 100000;y +- t dy 0;r */ dy 1 2;y1 +- t r 0;y2 +- b 0 r", "path": ["0 0 norm 1 1|M l y1|A wd2 r 10800000 -21599999", "0 0 norm 1 1|M l y2|A wd2 r 10800000 -21599999"] }, "textSlantDown": { "av": "adj val 44445", "gd": "a pin 28569 adj 100000;dy */ a h 100000;y1 +- t dy 0;y2 +- b 0 dy", "path": ["0 0 norm 1 1|M l t|L r y2", "0 0 norm 1 1|M l y1|L r b"] }, "textSlantUp": { "av": "adj val 55555", "gd": "a pin 0 adj 71431;dy */ a h 100000;y1 +- t dy 0;y2 +- b 0 dy", "path": ["0 0 norm 1 1|M l y1|L r t", "0 0 norm 1 1|M l b|L r y2"] }, "textStop": { "av": "adj val 25000", "gd": "a pin 14286 adj 50000;dx */ w 1 3;dy */ a h 100000;x1 +- l dx 0;x2 +- r 0 dx;y1 +- t dy 0;y2 +- b 0 dy", "path": ["0 0 norm 1 1|M l y1|L x1 t|L x2 t|L r y1", "0 0 norm 1 1|M l y2|L x1 b|L x2 b|L r y2"] }, "textTriangle": { "av": "adj val 50000", "gd": "a pin 0 adj 100000;y */ a h 100000", "path": ["0 0 norm 1 1|M l y|L hc t|L r y", "0 0 norm 1 1|M l b|L r b"] }, "textTriangleInverted": { "av": "adj val 50000", "gd": "a pin 0 adj 100000;y */ a h 100000", "path": ["0 0 norm 1 1|M l t|L r t", "0 0 norm 1 1|M l y|L hc b|L r y"] }, "textWave1": { "av": "adj1 val 12500;adj2 val 0", "gd": "a1 pin 0 adj1 20000;a2 pin -10000 adj2 10000;y1 */ h a1 100000;dy2 */ y1 10 3;y2 +- y1 0 dy2;y3 +- y1 dy2 0;y4 +- b 0 y1;y5 +- y4 0 dy2;y6 +- y4 dy2 0;of */ w a2 100000;of2 */ w a2 50000;x1 abs of;dx2 ?: of2 0 of2;x2 +- l 0 dx2;dx5 ?: of2 of2 0;x5 +- r 0 dx5;dx3 +/ dx2 x5 3;x3 +- x2 dx3 0;x4 +/ x3 x5 2;x6 +- l dx5 0;x10 +- r dx2 0;x7 +- x6 dx3 0;x8 +/ x7 x10 2;x9 +- r 0 x1;xAdj +- hc of 0", "path": ["0 0 norm 1 1|M x2 y1|C x3 y2 x4 y3 x5 y1", "0 0 norm 1 1|M x6 y4|C x7 y5 x8 y6 x10 y4"] }, "textWave2": { "av": "adj1 val 12500;adj2 val 0", "gd": "a1 pin 0 adj1 20000;a2 pin -10000 adj2 10000;y1 */ h a1 100000;dy2 */ y1 10 3;y2 +- y1 0 dy2;y3 +- y1 dy2 0;y4 +- b 0 y1;y5 +- y4 0 dy2;y6 +- y4 dy2 0;of */ w a2 100000;of2 */ w a2 50000;x1 abs of;dx2 ?: of2 0 of2;x2 +- l 0 dx2;dx5 ?: of2 of2 0;x5 +- r 0 dx5;dx3 +/ dx2 x5 3;x3 +- x2 dx3 0;x4 +/ x3 x5 2;x6 +- l dx5 0;x10 +- r dx2 0;x7 +- x6 dx3 0;x8 +/ x7 x10 2;x9 +- r 0 x1;xAdj +- hc of 0", "path": ["0 0 norm 1 1|M x2 y1|C x3 y3 x4 y2 x5 y1", "0 0 norm 1 1|M x6 y4|C x7 y6 x8 y5 x10 y4"] }, "textWave4": { "av": "adj1 val 6250;adj2 val 0", "gd": "a1 pin 0 adj1 12500;a2 pin -10000 adj2 10000;y1 */ h a1 100000;dy2 */ y1 10 3;y2 +- y1 0 dy2;y3 +- y1 dy2 0;y4 +- b 0 y1;y5 +- y4 0 dy2;y6 +- y4 dy2 0;of */ w a2 100000;of2 */ w a2 50000;x1 abs of;dx2 ?: of2 0 of2;x2 +- l 0 dx2;dx8 ?: of2 of2 0;x8 +- r 0 dx8;dx3 +/ dx2 x8 6;x3 +- x2 dx3 0;dx4 +/ dx2 x8 3;x4 +- x2 dx4 0;x5 +/ x2 x8 2;x6 +- x5 dx3 0;x7 +/ x6 x8 2;x9 +- l dx8 0;x15 +- r dx2 0;x10 +- x9 dx3 0;x11 +- x9 dx4 0;x12 +/ x9 x15 2;x13 +- x12 dx3 0;x14 +/ x13 x15 2;x16 +- r 0 x1;xAdj +- hc of 0", "path": ["0 0 norm 1 1|M x2 y1|C x3 y3 x4 y2 x5 y1|C x6 y3 x7 y2 x8 y1", "0 0 norm 1 1|M x9 y4|C x10 y6 x11 y5 x12 y4|C x13 y6 x14 y5 x15 y4"] } };

// src/geometry/geometry.js
var DEG = Math.PI / 180;
var ANG = 6e4;
function toRad(a) {
  return a / ANG * DEG;
}
function builtins(w, h) {
  const ss = Math.min(w, h);
  const ls = Math.max(w, h);
  return {
    w,
    h,
    l: 0,
    t: 0,
    r: w,
    b: h,
    hc: w / 2,
    vc: h / 2,
    ss,
    ls,
    wd2: w / 2,
    wd3: w / 3,
    wd4: w / 4,
    wd5: w / 5,
    wd6: w / 6,
    wd8: w / 8,
    wd10: w / 10,
    wd12: w / 12,
    wd16: w / 16,
    wd32: w / 32,
    hd2: h / 2,
    hd3: h / 3,
    hd4: h / 4,
    hd5: h / 5,
    hd6: h / 6,
    hd8: h / 8,
    hd10: h / 10,
    hd12: h / 12,
    hd16: h / 16,
    hd32: h / 32,
    ssd2: ss / 2,
    ssd4: ss / 4,
    ssd6: ss / 6,
    ssd8: ss / 8,
    ssd16: ss / 16,
    ssd32: ss / 32,
    cd2: 108e5,
    cd4: 54e5,
    cd8: 27e5,
    "3cd4": 162e5,
    "3cd8": 81e5,
    "5cd8": 135e5,
    "7cd8": 189e5
  };
}
function val(env, tok) {
  if (tok === void 0) return 0;
  const v = env[tok];
  if (v !== void 0) return v;
  const n = Number(tok);
  return Number.isNaN(n) ? 0 : n;
}
function evalFormula(fmla, env) {
  const p = fmla.trim().split(/\s+/);
  const op = p[0];
  const x = val(env, p[1]);
  const y = val(env, p[2]);
  const z = val(env, p[3]);
  switch (op) {
    case "val":
      return x;
    case "*/":
      return z === 0 ? 0 : x * y / z;
    case "+-":
      return x + y - z;
    case "+/":
      return z === 0 ? 0 : (x + y) / z;
    case "?:":
      return x > 0 ? y : z;
    case "abs":
      return Math.abs(x);
    case "at2":
      return Math.atan2(y, x) / DEG * ANG;
    case "cat2":
      return x * Math.cos(Math.atan2(z, y));
    case "sat2":
      return x * Math.sin(Math.atan2(z, y));
    case "cos":
      return x * Math.cos(toRad(y));
    case "sin":
      return x * Math.sin(toRad(y));
    case "tan":
      return x * Math.tan(toRad(y));
    case "max":
      return Math.max(x, y);
    case "min":
      return Math.min(x, y);
    case "mod":
      return Math.sqrt(x * x + y * y + z * z);
    case "pin":
      return y < x ? x : y > z ? z : y;
    case "sqrt":
      return Math.sqrt(Math.max(0, x));
    default:
      return 0;
  }
}
function parseGuideList(s) {
  if (!s) return [];
  return s.split(";").map((g) => {
    const i = g.indexOf(" ");
    return [g.slice(0, i), g.slice(i + 1)];
  });
}
var presetCache = /* @__PURE__ */ new Map();
function presetDef(name, table = PRESETS) {
  const key = (table === PRESETS ? "s:" : "w:") + name;
  if (presetCache.has(key)) return presetCache.get(key);
  const p = Object.prototype.hasOwnProperty.call(table, name) ? table[name] : null;
  if (!p) {
    presetCache.set(key, null);
    return null;
  }
  const def = {
    av: parseGuideList(p.av),
    gd: parseGuideList(p.gd),
    rect: p.rect ? p.rect.split(" ") : null,
    cxn: p.cxn ? p.cxn.split(";").map((c) => c.split(" ")) : [],
    paths: p.path.map((ps) => {
      const parts = ps.split("|");
      const [w, h, fill, stroke, extrusionOk] = parts[0].split(" ");
      return {
        w: Number(w),
        h: Number(h),
        fill,
        stroke: stroke === "1",
        extrusionOk: extrusionOk === "1",
        cmds: parts.slice(1).map((c) => c.split(" "))
      };
    })
  };
  presetCache.set(key, def);
  return def;
}
function hasPreset(name) {
  return !!PRESETS[name];
}
function customGeometryDef(node2) {
  const gl = (n) => n ? n.all("a:gd").map((g) => [g.attrs.name, g.attrs.fmla || "val 0"]) : [];
  const rectN = node2.child("a:rect");
  const def = {
    av: gl(node2.child("a:avLst")),
    gd: gl(node2.child("a:gdLst")),
    rect: rectN ? [rectN.attrs.l || "l", rectN.attrs.t || "t", rectN.attrs.r || "r", rectN.attrs.b || "b"] : null,
    cxn: [],
    paths: []
  };
  const pl = node2.child("a:pathLst");
  for (const p of pl ? pl.all("a:path") : []) {
    const path = {
      w: p.num("w", 0),
      h: p.num("h", 0),
      fill: p.attr("fill", "norm"),
      stroke: p.bool("stroke", true),
      extrusionOk: p.bool("extrusionOk", true),
      cmds: []
    };
    for (const c of p.children) {
      const pts = [];
      for (const pt of c.all("a:pt")) pts.push(pt.attrs.x || "0", pt.attrs.y || "0");
      switch (c.local) {
        case "moveTo":
          path.cmds.push(["M", ...pts]);
          break;
        case "lnTo":
          path.cmds.push(["L", ...pts]);
          break;
        case "cubicBezTo":
          path.cmds.push(["C", ...pts]);
          break;
        case "quadBezTo":
          path.cmds.push(["Q", ...pts]);
          break;
        case "arcTo":
          path.cmds.push(["A", c.attrs.wR || "0", c.attrs.hR || "0", c.attrs.stAng || "0", c.attrs.swAng || "0"]);
          break;
        case "close":
          path.cmds.push(["Z"]);
          break;
        default:
          break;
      }
    }
    def.paths.push(path);
  }
  return def;
}
function parseAvLst(avLst) {
  const out = {};
  if (!avLst) return out;
  for (const gd of avLst.all("a:gd")) {
    const f = (gd.attrs.fmla || "").trim().split(/\s+/);
    if (f[0] === "val") out[gd.attrs.name] = Number(f[1]) || 0;
    else out[gd.attrs.name] = f;
  }
  return out;
}
function arcToBeziers(x0, y0, wR, hR, stAng, swAng, out) {
  if (wR === 0 || hR === 0 || swAng === 0) {
    return [x0, y0];
  }
  const st = toRad(stAng);
  const sw = toRad(swAng);
  const param = (a2) => Math.atan2(wR * Math.sin(a2), hR * Math.cos(a2));
  const t0 = param(st);
  let t1 = param(st + sw);
  let dt = t1 - t0;
  const turns = Math.floor(Math.abs(sw) / (2 * Math.PI) + 1e-9);
  if (sw > 0) {
    while (dt < -1e-9) dt += 2 * Math.PI;
    if (Math.abs(dt) < 1e-9 && turns === 0) dt = 0;
  } else {
    while (dt > 1e-9) dt -= 2 * Math.PI;
  }
  dt += Math.sign(sw) * turns * 2 * Math.PI;
  if (Math.abs(sw) >= 2 * Math.PI - 1e-9 && Math.abs(dt) < 1e-6) dt = Math.sign(sw) * 2 * Math.PI;
  const cx = x0 - wR * Math.cos(t0);
  const cy = y0 - hR * Math.sin(t0);
  const n = Math.max(1, Math.ceil(Math.abs(dt) / (Math.PI / 2) - 1e-9));
  const step = dt / n;
  const k = 4 / 3 * Math.tan(step / 4);
  let a = t0;
  let px = x0;
  let py = y0;
  for (let i = 0; i < n; i++) {
    const b = a + step;
    const cosA = Math.cos(a), sinA = Math.sin(a), cosB = Math.cos(b), sinB = Math.sin(b);
    const ex = cx + wR * cosB;
    const ey = cy + hR * sinB;
    out.push({
      c: "C",
      p: [px - k * wR * sinA, py + k * hR * cosA, ex + k * wR * sinB, ey - k * hR * cosB, ex, ey]
    });
    px = ex;
    py = ey;
    a = b;
  }
  return [px, py];
}
function computeGeometry(def, wEmu, hEmu, adj = {}, scale = 1) {
  const env = builtins(wEmu, hEmu);
  for (const [name, fmla] of def.av) {
    if (adj[name] !== void 0 && !Array.isArray(adj[name])) env[name] = adj[name];
    else if (Array.isArray(adj[name])) env[name] = evalFormula(adj[name].join(" "), env);
    else env[name] = evalFormula(fmla, env);
  }
  for (const k of Object.keys(adj)) if (env[k] === void 0 && !Array.isArray(adj[k])) env[k] = adj[k];
  for (const [name, fmla] of def.gd) env[name] = evalFormula(fmla, env);
  const paths = [];
  for (const p of def.paths) {
    const sx = (p.w ? wEmu / p.w : 1) * scale;
    const sy = (p.h ? hEmu / p.h : 1) * scale;
    const segs = [];
    let cx = 0, cy = 0, startX = 0, startY = 0;
    for (const cmd of p.cmds) {
      const op = cmd[0];
      if (op === "M" || op === "L") {
        cx = val(env, cmd[1]) * sx;
        cy = val(env, cmd[2]) * sy;
        segs.push({ c: op, p: [cx, cy] });
        if (op === "M") {
          startX = cx;
          startY = cy;
        }
      } else if (op === "C") {
        const pts = [];
        for (let i = 1; i < 7; i += 2) pts.push(val(env, cmd[i]) * sx, val(env, cmd[i + 1]) * sy);
        segs.push({ c: "C", p: pts });
        cx = pts[4];
        cy = pts[5];
      } else if (op === "Q") {
        const pts = [];
        for (let i = 1; i < 5; i += 2) pts.push(val(env, cmd[i]) * sx, val(env, cmd[i + 1]) * sy);
        segs.push({ c: "Q", p: pts });
        cx = pts[2];
        cy = pts[3];
      } else if (op === "A") {
        const wR = val(env, cmd[1]) * sx;
        const hR = val(env, cmd[2]) * sy;
        if (!segs.length) segs.push({ c: "M", p: [cx, cy] });
        [cx, cy] = arcToBeziers(cx, cy, wR, hR, val(env, cmd[3]), val(env, cmd[4]), segs);
      } else if (op === "Z") {
        segs.push({ c: "Z", p: [] });
        cx = startX;
        cy = startY;
      }
    }
    paths.push({ segs, fill: p.fill, stroke: p.stroke, extrusionOk: p.extrusionOk });
  }
  let textRect = { l: 0, t: 0, r: wEmu * scale, b: hEmu * scale };
  if (def.rect) {
    textRect = {
      l: val(env, def.rect[0]) * scale,
      t: val(env, def.rect[1]) * scale,
      r: val(env, def.rect[2]) * scale,
      b: val(env, def.rect[3]) * scale
    };
  }
  const cxn = def.cxn.map(([ang, x, y]) => ({ ang: val(env, ang) / ANG, x: val(env, x) * scale, y: val(env, y) * scale }));
  return { paths, textRect, cxn };
}
function presetGeometry(name, wEmu, hEmu, adj, scale) {
  const def = presetDef(name);
  if (!def) return null;
  return computeGeometry(def, wEmu, hEmu, adj, scale);
}
function textWarpGeometry(name, wEmu, hEmu, adj, scale) {
  const def = presetDef(name, TEXT_WARPS);
  if (!def) return null;
  return computeGeometry(def, wEmu, hEmu, adj, scale);
}
function segsToPolyline(segs, steps = 16) {
  const out = [];
  let cx = 0, cy = 0;
  for (const s of segs) {
    const p = s.p;
    if (s.c === "M" || s.c === "L") {
      cx = p[0];
      cy = p[1];
      out.push(cx, cy);
    } else if (s.c === "C") {
      for (let i = 1; i <= steps; i++) {
        const t = i / steps, u = 1 - t;
        out.push(u * u * u * cx + 3 * u * u * t * p[0] + 3 * u * t * t * p[2] + t * t * t * p[4], u * u * u * cy + 3 * u * u * t * p[1] + 3 * u * t * t * p[3] + t * t * t * p[5]);
      }
      cx = p[4];
      cy = p[5];
    } else if (s.c === "Q") {
      for (let i = 1; i <= steps; i++) {
        const t = i / steps, u = 1 - t;
        out.push(u * u * cx + 2 * u * t * p[0] + t * t * p[2], u * u * cy + 2 * u * t * p[1] + t * t * p[3]);
      }
      cx = p[2];
      cy = p[3];
    }
  }
  return out;
}
var fmt = (n) => {
  if (!Number.isFinite(n)) return "0";
  const r = Math.round(n * 100) / 100;
  return Object.is(r, -0) ? "0" : String(r);
};
function segsToSvg(segs, dx = 0, dy = 0) {
  let d = "";
  for (const s of segs) {
    const p = s.p;
    switch (s.c) {
      case "M":
        d += "M" + fmt(p[0] + dx) + " " + fmt(p[1] + dy);
        break;
      case "L":
        d += "L" + fmt(p[0] + dx) + " " + fmt(p[1] + dy);
        break;
      case "C":
        d += "C" + fmt(p[0] + dx) + " " + fmt(p[1] + dy) + " " + fmt(p[2] + dx) + " " + fmt(p[3] + dy) + " " + fmt(p[4] + dx) + " " + fmt(p[5] + dy);
        break;
      case "Q":
        d += "Q" + fmt(p[0] + dx) + " " + fmt(p[1] + dy) + " " + fmt(p[2] + dx) + " " + fmt(p[3] + dy);
        break;
      case "Z":
        d += "Z";
        break;
      default:
        break;
    }
  }
  return d;
}
function pathEnds(segs) {
  if (!segs.length) return null;
  let start = null;
  let startDir = null;
  let last = null;
  let prev = null;
  let endDir = null;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (s.c === "M") {
      if (start === null) start = [s.p[0], s.p[1]];
      prev = [s.p[0], s.p[1]];
      continue;
    }
    if (s.c === "Z") return null;
    const p = s.p;
    const end = [p[p.length - 2], p[p.length - 1]];
    let fx = p[0], fy = p[1];
    if (fx === prev[0] && fy === prev[1] && p.length > 2) {
      fx = p[2];
      fy = p[3];
    }
    if (fx === prev[0] && fy === prev[1] && p.length > 4) {
      fx = p[4];
      fy = p[5];
    }
    if (startDir === null && (fx !== prev[0] || fy !== prev[1])) startDir = [prev[0] - fx, prev[1] - fy];
    let bx = p.length > 2 ? p[p.length - 4] : prev[0];
    let by = p.length > 2 ? p[p.length - 3] : prev[1];
    if (bx === end[0] && by === end[1] && p.length > 4) {
      bx = p[p.length - 6];
      by = p[p.length - 5];
    }
    if (bx === end[0] && by === end[1]) {
      bx = prev[0];
      by = prev[1];
    }
    if (bx !== end[0] || by !== end[1]) endDir = [end[0] - bx, end[1] - by];
    last = end;
    prev = end;
  }
  if (!start || !last) return null;
  return {
    start: { x: start[0], y: start[1], angle: startDir ? Math.atan2(startDir[1], startDir[0]) : Math.PI },
    end: { x: last[0], y: last[1], angle: endDir ? Math.atan2(endDir[1], endDir[0]) : 0 }
  };
}

// src/pptx/tablestyles.js
var IDS = {
  "{2D5ABB26-0587-4C30-8999-92F81FD0307C}": ["Themed1", ""],
  "{3C2FFA5D-87B4-456A-9821-1D502468CF0F}": ["Themed1", "accent1"],
  "{284E427A-3D55-4303-BF80-6455036E1DE7}": ["Themed1", "accent2"],
  "{69C7853C-536D-4A76-A0AE-DD22124D55A5}": ["Themed1", "accent3"],
  "{775DCB02-9BB8-47FD-8907-85C794F793BA}": ["Themed1", "accent4"],
  "{35758FB7-9AC5-4552-8A53-C91805E547FA}": ["Themed1", "accent5"],
  "{08FB837D-C827-4EFA-A057-4D05807E0F7C}": ["Themed1", "accent6"],
  "{5940675A-B579-460E-94D1-54222C63F5DA}": ["Themed2", ""],
  "{D113A9D2-9D6B-4929-AA2D-F23B5EE8CBE7}": ["Themed2", "accent1"],
  "{18603FDC-E32A-4AB5-989C-0864C3EAD2B8}": ["Themed2", "accent2"],
  "{306799F8-075E-4A3A-A7F6-7FBC6576F1A4}": ["Themed2", "accent3"],
  "{E269D01E-BC32-4049-B463-5C60D7B0CCD2}": ["Themed2", "accent4"],
  "{327F97BB-C833-4FB7-BDE5-3F7075034690}": ["Themed2", "accent5"],
  "{638B1855-1B75-4FBE-930C-398BA8C253C6}": ["Themed2", "accent6"],
  "{9D7B26C5-4107-4FEC-AEDC-1716B250A1EF}": ["Light1", ""],
  "{3B4B98B0-60AC-42C2-AFA5-B58CD77FA1E5}": ["Light1", "accent1"],
  "{0E3FDE45-AF77-4B5C-9715-49D594BDF05E}": ["Light1", "accent2"],
  "{C083E6E3-FA7D-4D7B-A595-EF9225AFEA82}": ["Light1", "accent3"],
  "{D27102A9-8310-4765-A935-A1911B00CA55}": ["Light1", "accent4"],
  "{5FD0F851-EC5A-4D38-B0AD-8093EC10F338}": ["Light1", "accent5"],
  "{68D230F3-CF80-4859-8CE7-A43EE81993B5}": ["Light1", "accent6"],
  "{7E9639D4-E3E2-4D34-9284-5A2195B3D0D7}": ["Light2", ""],
  "{69012ECD-51FC-41F1-AA8D-1B2483CD663E}": ["Light2", "accent1"],
  "{72833802-FEF1-4C79-8D5D-14CF1EAF98D9}": ["Light2", "accent2"],
  "{F2DE63D5-997A-4646-A377-4702673A728D}": ["Light2", "accent3"],
  "{17292A2E-F333-43FB-9621-5CBBE7FDCDCB}": ["Light2", "accent4"],
  "{5A111915-BE36-4E01-A7E5-04B1672EAD32}": ["Light2", "accent5"],
  "{912C8C85-51F0-491E-9774-3900AFEF0FD7}": ["Light2", "accent6"],
  "{616DA210-FB5B-4158-B5E0-FEB733F419BA}": ["Light3", ""],
  "{BC89EF96-8CEA-46FF-86C4-4CE0E7609802}": ["Light3", "accent1"],
  "{5DA37D80-6434-44D0-A028-1B22A696006F}": ["Light3", "accent2"],
  "{8799B23B-EC83-4686-B30A-512413B5E67A}": ["Light3", "accent3"],
  "{ED083AE6-46FA-4A59-8FB0-9F97EB10719F}": ["Light3", "accent4"],
  "{BDBED569-4797-4DF1-A0F4-6AAB3CD982D8}": ["Light3", "accent5"],
  "{E8B1032C-EA38-4F05-BA0D-38AFFFC7BED3}": ["Light3", "accent6"],
  "{793D81CF-94F2-401A-BA57-92F5A7B2D0C5}": ["Medium1", ""],
  "{B301B821-A1FF-4177-AEE7-76D212191A09}": ["Medium1", "accent1"],
  "{9DCAF9ED-07DC-4A11-8D7F-57B35C25682E}": ["Medium1", "accent2"],
  "{1FECB4D8-DB02-4DC6-A0A2-4F2EBAE1DC90}": ["Medium1", "accent3"],
  "{1E171933-4619-4E11-9A3F-F7608DF75F80}": ["Medium1", "accent4"],
  "{FABFCF23-3B69-468F-B69F-88F6DE6A72F2}": ["Medium1", "accent5"],
  "{10A1B5D5-9B99-4C35-A422-299274C87663}": ["Medium1", "accent6"],
  "{073A0DAA-6AF3-43AB-8588-CEC1D06C72B9}": ["Medium2", ""],
  "{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}": ["Medium2", "accent1"],
  "{21E4AEA4-8DFA-4A89-87EB-49C32662AFE0}": ["Medium2", "accent2"],
  "{F5AB1C69-6EDB-4FF4-983F-18BD219EF322}": ["Medium2", "accent3"],
  "{00A15C55-8517-42AA-B614-E9B94910E393}": ["Medium2", "accent4"],
  "{7DF18680-E054-41AD-8BC1-D1AEF772440D}": ["Medium2", "accent5"],
  "{93296810-A885-4BE3-A3E7-6D5BEEA58F35}": ["Medium2", "accent6"],
  "{8EC20E35-A176-4012-BC5E-935CFFF8708E}": ["Medium3", ""],
  "{6E25E649-3F16-4E02-A733-19D2CDBF48F0}": ["Medium3", "accent1"],
  "{85BE263C-DBD7-4A20-BB59-AAB30ACAA65A}": ["Medium3", "accent2"],
  "{EB344D84-9AFB-497E-A393-DC336BA19D2E}": ["Medium3", "accent3"],
  "{EB9631B5-78F2-41C9-869B-9F39066F8104}": ["Medium3", "accent4"],
  "{74C1A8A3-306A-4EB7-A6B1-4F7E0EB9C5D6}": ["Medium3", "accent5"],
  "{2A488322-F2BA-4B5B-9748-0D474271808F}": ["Medium3", "accent6"],
  "{D7AC3CCA-C797-4891-BE02-D94E43425B78}": ["Medium4", ""],
  "{69CF1AB2-1976-4502-BF36-3FF5EA218861}": ["Medium4", "accent1"],
  "{8A107856-5554-42FB-B03E-39F5DBC370BA}": ["Medium4", "accent2"],
  "{0505E3EF-67EA-436B-97B2-0124C06EBD24}": ["Medium4", "accent3"],
  "{C4B1156A-380E-4F78-BDF5-A606A8083BF9}": ["Medium4", "accent4"],
  "{22838BEF-8BB2-4498-84A7-C5851F593DF1}": ["Medium4", "accent5"],
  "{16D9F66E-5EB9-4882-86FB-DCBF35E3C3E4}": ["Medium4", "accent6"],
  "{E8034E78-7F5D-4C2E-B375-FC64B27BC917}": ["Dark1", ""],
  "{125E5076-3810-47DD-B79F-674D7AD40C01}": ["Dark1", "accent1"],
  "{37CE84F3-28C3-443E-9E96-99CF82512B78}": ["Dark1", "accent2"],
  "{D03447BB-5D67-496B-8E87-E561075AD55C}": ["Dark1", "accent3"],
  "{E929F9F4-4A8F-4326-A1B4-22849713DDAB}": ["Dark1", "accent4"],
  "{8FD4443E-F989-4FC4-A0C8-D5A2AF1F390B}": ["Dark1", "accent5"],
  "{AF606853-7671-496A-8E4F-DF71F8EC918B}": ["Dark1", "accent6"],
  "{5202B0CA-FC54-4496-8BCA-5EF66A818D29}": ["Dark2", ""],
  "{0660B408-B3CF-4A94-85FC-2B1E0A45F4A2}": ["Dark2", "accent1"],
  "{91EBBBCC-DAD2-459C-BE2E-F6DE35CF9A28}": ["Dark2", "accent3"],
  "{46F890A9-2807-4EBB-B81D-B2AA78EC7F39}": ["Dark2", "accent5"]
};
var clr = (scheme, mod, val3) => {
  const inner = mod ? `<a:${mod} val="${val3}"/>` : "";
  return `<a:schemeClr val="${scheme}">${inner}</a:schemeClr>`;
};
var solid = (c) => `<a:solidFill>${c}</a:solidFill>`;
var ln = (c, w = 12700) => `<a:ln w="${w}" cmpd="sng">${solid(c)}</a:ln>`;
function build(id, desc) {
  let xml = `<a:tblStyle xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" styleId="${id}" styleName="builtin">`;
  if (desc.tblBg) xml += `<a:tblBg>${solid(desc.tblBg)}</a:tblBg>`;
  for (const part of ["wholeTbl", "band1H", "band2H", "band1V", "band2V", "lastCol", "firstCol", "lastRow", "firstRow"]) {
    const p = desc[part];
    if (!p) continue;
    xml += `<a:${part}>`;
    if (p.text || p.bold) {
      xml += `<a:tcTxStyle${p.bold ? ' b="on"' : ""}><a:fontRef idx="minor"><a:prstClr val="black"/></a:fontRef>${p.text || ""}</a:tcTxStyle>`;
    }
    xml += "<a:tcStyle><a:tcBdr>";
    for (const side of ["left", "right", "top", "bottom", "insideH", "insideV"]) {
      if (p[side]) xml += `<a:${side}>${ln(p[side], p[side + "W"])}</a:${side}>`;
    }
    xml += "</a:tcBdr>";
    if (p.fill) xml += `<a:fill>${solid(p.fill)}</a:fill>`;
    xml += "</a:tcStyle>";
    xml += `</a:${part}>`;
  }
  xml += "</a:tblStyle>";
  return xml;
}
function describe(family, accent) {
  const a = accent;
  const all = (c) => ({ left: c, right: c, top: c, bottom: c, insideH: c, insideV: c });
  switch (family) {
    case "Themed1": {
      if (!a) return { wholeTbl: { text: clr("tx1") } };
      const b = clr(a);
      return {
        wholeTbl: { text: clr("dk1"), ...all(b) },
        firstRow: { text: clr("lt1"), bold: true, fill: clr(a), left: b, right: b, top: b, bottom: clr("lt1") },
        lastRow: { bold: true, left: b, right: b, top: b, bottom: b },
        firstCol: { bold: true, left: b, right: b, top: b, bottom: b, insideH: b },
        lastCol: { bold: true, left: b, right: b, top: b, bottom: b, insideH: b },
        band1H: { fill: clr(a, "alpha", 4e4) },
        band1V: { fill: clr(a, "alpha", 4e4) }
      };
    }
    case "Themed2": {
      if (!a) {
        const t2 = clr("tx1", "tint", 5e4);
        return { wholeTbl: { text: clr("tx1"), left: t2, right: t2, top: t2, bottom: t2, insideH: clr("tx1"), insideV: clr("tx1") } };
      }
      const t = clr(a, "tint", 5e4);
      return {
        tblBg: clr(a),
        wholeTbl: { text: clr("lt1"), left: t, right: t, top: t, bottom: t },
        firstRow: { text: clr("lt1"), bold: true, bottom: clr("lt1"), bottomW: 25400 },
        lastRow: { bold: true, top: clr("lt1"), topW: 25400 },
        firstCol: { bold: true, right: clr("lt1") },
        lastCol: { bold: true, left: clr("lt1") },
        band1H: { fill: clr("lt1", "alpha", 2e4) },
        band1V: { fill: clr("lt1", "alpha", 2e4) }
      };
    }
    case "Light1": {
      const c = a || "tx1";
      return {
        wholeTbl: { text: clr("tx1"), top: clr(c), bottom: clr(c) },
        firstRow: { text: clr("tx1"), bold: true, bottom: clr(c) },
        lastRow: { bold: true, top: clr(c) },
        firstCol: { bold: true },
        lastCol: { text: clr("tx1"), bold: true },
        band1H: { fill: clr(c, "alpha", 2e4) },
        band1V: { fill: clr(c, "alpha", 2e4) }
      };
    }
    case "Light2": {
      const c = a || "tx1";
      return {
        wholeTbl: { text: clr("tx1"), left: clr(c), right: clr(c), top: clr(c), bottom: clr(c) },
        firstRow: { text: clr("bg1"), bold: true, fill: clr(c) },
        lastRow: { bold: true, top: clr(c), topW: 38100 },
        firstCol: { bold: true },
        lastCol: { bold: true },
        band1H: { top: clr(c), bottom: clr(c) },
        band1V: { left: clr(c), right: clr(c) },
        band2V: { left: clr(c), right: clr(c) }
      };
    }
    case "Light3": {
      const c = a || "tx1";
      return {
        wholeTbl: { text: clr("tx1"), ...all(clr(c)) },
        firstRow: { text: clr(c), bold: true, bottom: clr(c), bottomW: 25400 },
        lastRow: { bold: true, top: clr(c), topW: 38100 },
        firstCol: { bold: true },
        lastCol: { bold: true },
        band1H: { fill: clr(c, "alpha", 2e4) },
        band1V: { fill: clr(c, "alpha", 2e4) }
      };
    }
    case "Medium1": {
      const c = a || "dk1";
      return {
        wholeTbl: { text: clr("dk1"), fill: clr("lt1"), left: clr(c), right: clr(c), top: clr(c), bottom: clr(c), insideH: clr(c) },
        firstRow: { text: clr("lt1"), bold: true, fill: clr(c) },
        lastRow: { bold: true, fill: clr("lt1"), top: clr(c), topW: 50800 },
        firstCol: { bold: true },
        lastCol: { bold: true },
        band1H: { fill: clr(c, "tint", 2e4) },
        band1V: { fill: clr(c, "tint", 2e4) }
      };
    }
    case "Medium2": {
      const c = a || "dk1";
      const w = clr("lt1");
      return {
        wholeTbl: { text: clr("dk1"), fill: clr(c, "tint", 2e4), ...all(w) },
        band1H: { fill: clr(c, "tint", 4e4) },
        band1V: { fill: clr(c, "tint", 4e4) },
        lastCol: { text: clr("lt1"), bold: true, fill: clr(c) },
        firstCol: { text: clr("lt1"), bold: true, fill: clr(c) },
        lastRow: { text: clr("lt1"), bold: true, fill: clr(c), top: w, topW: 38100 },
        firstRow: { text: clr("lt1"), bold: true, fill: clr(c), bottom: w, bottomW: 38100 }
      };
    }
    case "Medium3": {
      const c = a || "dk1";
      return {
        wholeTbl: { text: clr("dk1"), fill: clr("lt1"), top: clr("dk1"), topW: 25400, bottom: clr("dk1"), bottomW: 25400 },
        band1H: { fill: clr("dk1", "tint", 2e4) },
        band1V: { fill: clr("dk1", "tint", 2e4) },
        lastCol: { text: clr("lt1"), bold: true, fill: clr(c) },
        firstCol: { text: clr("lt1"), bold: true, fill: clr(c) },
        lastRow: { bold: true, fill: clr("lt1"), top: clr("dk1"), topW: 50800 },
        firstRow: { text: clr("lt1"), bold: true, fill: clr(c), bottom: clr("dk1"), bottomW: 25400 }
      };
    }
    case "Medium4": {
      const c = a || "dk1";
      return {
        wholeTbl: { text: clr("dk1"), fill: clr(c, "tint", 2e4), ...all(clr(c)) },
        band1H: { fill: clr(c, "tint", 4e4) },
        band1V: { fill: clr(c, "tint", 4e4) },
        lastCol: { bold: true },
        firstCol: { bold: true },
        lastRow: { bold: true, fill: clr("dk1", "tint", 2e4), top: clr("dk1"), topW: 25400 },
        firstRow: { text: clr(c), bold: true, fill: clr(c, "tint", 2e4) }
      };
    }
    case "Dark1": {
      const c = a || "dk1";
      const mod = a ? "shade" : "tint";
      return {
        wholeTbl: { text: clr("dk1"), fill: clr(c, mod, 2e4) },
        band1H: { fill: clr(c, mod, 4e4) },
        band1V: { fill: clr(c, mod, 4e4) },
        lastCol: { text: clr("lt1"), bold: true, fill: clr(c, mod, 6e4), left: clr("lt1"), leftW: 25400 },
        firstCol: { text: clr("lt1"), bold: true, fill: clr(c, mod, 6e4), right: clr("lt1"), rightW: 25400 },
        lastRow: { text: clr("lt1"), bold: true, fill: clr(c, mod, 2e4), top: clr("lt1"), topW: 25400 },
        firstRow: { text: clr("lt1"), bold: true, fill: clr("dk1"), bottom: clr("lt1"), bottomW: 38100 }
      };
    }
    case "Dark2": {
      const c = a || "dk1";
      const pair = { accent1: "accent2", accent3: "accent4", accent5: "accent6" };
      return {
        wholeTbl: { text: clr("dk1"), fill: clr(c, "tint", 2e4) },
        band1H: { fill: clr(c, "tint", 4e4) },
        band1V: { fill: clr(c, "tint", 4e4) },
        lastCol: { bold: true },
        firstCol: { bold: true },
        lastRow: { bold: true, fill: clr(c, "tint", 2e4), top: clr("dk1"), topW: 25400 },
        firstRow: { text: clr("lt1"), bold: true, fill: clr(pair[a] || "dk1") }
      };
    }
    default:
      return null;
  }
}
function builtinTableStyle(id) {
  if (!id) return null;
  const key = id.toUpperCase();
  const spec = IDS[key];
  if (!spec) return null;
  const desc = describe(spec[0], spec[1]);
  return desc ? build(key, desc) : null;
}
var BUILTIN_TABLE_STYLE_IDS = Object.keys(IDS);

// src/pptx/table.js
var PARTS = ["wholeTbl", "band1H", "band2H", "band1V", "band2V", "lastCol", "firstCol", "lastRow", "seCell", "swCell", "firstRow", "neCell", "nwCell"];
function findStyle(doc, id, tblPr) {
  const inline = tblPr && tblPr.child("a:tableStyle");
  if (inline) return inline;
  if (!id) return null;
  if (!doc.tableStyles) {
    doc.tableStyles = /* @__PURE__ */ new Map();
    const pres = doc.mainPart;
    const r = doc.pkg.relByType(pres, "tableStyles");
    const root = r ? doc.pkg.xml(r.partName) : null;
    if (root) {
      doc.tableStylesDef = root.attr("def", "");
      for (const s of root.all("a:tblStyle")) doc.tableStyles.set(s.attr("styleId", ""), s);
    }
  }
  if (doc.tableStyles.has(id)) return doc.tableStyles.get(id);
  const xml = builtinTableStyle(id);
  if (xml) {
    const node2 = parseXml(xml);
    doc.tableStyles.set(id, node2);
    return node2;
  }
  return null;
}
function stylePart(node2, ctx) {
  if (!node2) return null;
  const out = { fill: void 0, borders: {}, text: null };
  const tcStyle = node2.child("a:tcStyle");
  if (tcStyle) {
    const fillN = tcStyle.child("a:fill");
    if (fillN) out.fill = parseFill(fillN, ctx);
    const fillRef = tcStyle.child("a:fillRef");
    if (fillRef && out.fill === void 0) {
      const idx = fillRef.int("idx", 0);
      const phClr = refColor(fillRef, ctx);
      const n = idx >= 1e3 ? ctx.theme.bgFillStyles[idx - 1001] : ctx.theme.fillStyles[idx - 1];
      out.fill = n ? parseFillNode(n, ctx.with({ phClr })) : phClr ? { type: "solid", color: phClr } : void 0;
    }
    const bdr = tcStyle.child("a:tcBdr");
    if (bdr) {
      for (const side of ["left", "right", "top", "bottom", "insideH", "insideV", "tl2br", "tr2bl"]) {
        const b = bdr.child("a:" + side);
        if (!b) continue;
        const ln2 = b.child("a:ln");
        if (ln2) out.borders[side] = parseLine(ln2, ctx);
        else {
          const lr = b.child("a:lnRef");
          if (lr) {
            const idx = lr.int("idx", 0);
            const phClr = refColor(lr, ctx);
            const n = ctx.theme.lineStyles[idx - 1];
            out.borders[side] = n ? parseLine(n, ctx.with({ phClr })) : null;
          }
        }
      }
    }
  }
  const tx = node2.child("a:tcTxStyle");
  if (tx) {
    const t = {};
    if (tx.attrs.b === "on") t.b = "1";
    if (tx.attrs.b === "off") t.b = "0";
    if (tx.attrs.i === "on") t.i = "1";
    if (tx.attrs.i === "off") t.i = "0";
    const font = tx.child("a:font");
    if (font) {
      const l = font.child("a:latin");
      if (l) t.latin = l.attrs.typeface;
      const ea = font.child("a:ea");
      if (ea) t.ea = ea.attrs.typeface;
    }
    const fr = tx.child("a:fontRef");
    if (fr) {
      const idx = fr.attr("idx", "minor");
      t.latin = idx === "major" ? "+mj-lt" : "+mn-lt";
      t.ea = idx === "major" ? "+mj-ea" : "+mn-ea";
    }
    const cn = colorChild(tx) || fr && colorChild(fr);
    if (cn) t.fill = { name: "a:solidFill", local: "solidFill", attrs: {}, children: [cn], child() {
      return null;
    }, all() {
      return [];
    } };
    out.text = t;
  }
  return out;
}
function cellMargins(tcPr) {
  const g = (k, d) => emu2px(tcPr ? tcPr.num(k, d) : d);
  return { l: g("marL", 91440), r: g("marR", 91440), t: g("marT", 45720), b: g("marB", 45720) };
}
function parseTable(tbl, ctx, doc, el, baseChain = []) {
  const tblPr = tbl.child("a:tblPr");
  const flags = {
    firstRow: tblPr ? tblPr.bool("firstRow", false) : false,
    firstCol: tblPr ? tblPr.bool("firstCol", false) : false,
    lastRow: tblPr ? tblPr.bool("lastRow", false) : false,
    lastCol: tblPr ? tblPr.bool("lastCol", false) : false,
    bandRow: tblPr ? tblPr.bool("bandRow", false) : false,
    bandCol: tblPr ? tblPr.bool("bandCol", false) : false,
    rtl: tblPr ? tblPr.bool("rtl", false) : false
  };
  const styleIdNode = tblPr && tblPr.child("a:tableStyleId");
  const styleId = styleIdNode ? styleIdNode.text.trim() : null;
  const styleNode = findStyle(doc, styleId, tblPr);
  const parts = {};
  if (styleNode) for (const p of PARTS) parts[p] = stylePart(styleNode.child("a:" + p), ctx);
  else if (styleId) ctx.note("missing", "table style " + styleId);
  const tableFill = tblPr ? parseFill(tblPr, ctx) : void 0;
  const bgNode = styleNode && styleNode.child("a:tblBg");
  let tableBg = tableFill;
  if (tableBg === void 0 && bgNode) {
    tableBg = parseFill(bgNode, ctx);
    const fr = bgNode.child("a:fillRef");
    if (tableBg === void 0 && fr) {
      const phClr = refColor(fr, ctx);
      const n = ctx.theme.fillStyles[fr.int("idx", 0) - 1];
      tableBg = n ? parseFillNode(n, ctx.with({ phClr })) : void 0;
    }
  }
  const grid = tbl.child("a:tblGrid");
  const cols = grid ? grid.all("a:gridCol").map((c) => emu2px(c.num("w", 0))) : [];
  const trs = tbl.all("a:tr");
  const nRows = trs.length;
  const nCols = cols.length;
  const rows = [];
  for (let r = 0; r < nRows; r++) {
    const tr = trs[r];
    const row = { h: emu2px(tr.num("h", 0)), cells: [] };
    const tcs = tr.all("a:tc");
    for (let c = 0; c < tcs.length; c++) {
      const tc = tcs[c];
      const tcPr = tc.child("a:tcPr");
      const cell = {
        row: r,
        col: c,
        gridSpan: tc.int("gridSpan", 1),
        rowSpan: tc.int("rowSpan", 1),
        hMerge: tc.bool("hMerge", false),
        vMerge: tc.bool("vMerge", false),
        margins: cellMargins(tcPr),
        anchor: tcPr ? tcPr.attr("anchor", "t") : "t",
        anchorCtr: tcPr ? tcPr.bool("anchorCtr", false) : false,
        vert: tcPr ? tcPr.attr("vert", "horz") : "horz",
        fill: void 0,
        borders: {},
        text: null
      };
      const applied = [];
      const isFirstRow = flags.firstRow && r === 0;
      const isLastRow = flags.lastRow && r === nRows - 1;
      const isFirstCol = flags.firstCol && c === 0;
      const isLastCol = flags.lastCol && c === nCols - 1;
      applied.push("wholeTbl");
      if (flags.bandRow && !isFirstRow && !isLastRow) {
        const idx = r - (flags.firstRow ? 1 : 0);
        applied.push(idx % 2 === 0 ? "band1H" : "band2H");
      }
      if (flags.bandCol && !isFirstCol && !isLastCol) {
        const idx = c - (flags.firstCol ? 1 : 0);
        applied.push(idx % 2 === 0 ? "band1V" : "band2V");
      }
      if (isLastCol) applied.push("lastCol");
      if (isFirstCol) applied.push("firstCol");
      if (isLastRow) applied.push("lastRow");
      if (isFirstRow) applied.push("firstRow");
      if (isLastRow && isLastCol) applied.push("seCell");
      if (isLastRow && isFirstCol) applied.push("swCell");
      if (isFirstRow && isLastCol) applied.push("neCell");
      if (isFirstRow && isFirstCol) applied.push("nwCell");
      const lastR = r + cell.rowSpan - 1 >= nRows - 1;
      const lastC = c + cell.gridSpan - 1 >= nCols - 1;
      let txBag = {};
      for (const name of applied) {
        const p = parts[name];
        if (!p) continue;
        if (p.fill !== void 0) cell.fill = p.fill;
        const b = p.borders;
        const regionTop = name === "lastRow" ? true : r === 0;
        const regionBottom = name === "firstRow" ? true : lastR;
        const regionLeft = name === "lastCol" ? true : c === 0;
        const regionRight = name === "firstCol" ? true : lastC;
        const pick = (outer, inner, isOuter) => isOuter ? b[outer] : b[inner];
        const top = pick("top", "insideH", regionTop);
        const bottom = pick("bottom", "insideH", regionBottom);
        const left = pick("left", "insideV", regionLeft);
        const right = pick("right", "insideV", regionRight);
        if (top !== void 0) cell.borders.t = top;
        if (bottom !== void 0) cell.borders.b = bottom;
        if (left !== void 0) cell.borders.l = left;
        if (right !== void 0) cell.borders.r = right;
        if (b.tl2br !== void 0) cell.borders.tl2br = b.tl2br;
        if (b.tr2bl !== void 0) cell.borders.bl2tr = b.tr2bl;
        if (p.text) txBag = { ...txBag, ...p.text };
      }
      if (tcPr) {
        const f = parseFill(tcPr, ctx);
        if (f !== void 0) cell.fill = f;
        const map = { lnL: "l", lnR: "r", lnT: "t", lnB: "b", lnTlToBr: "tl2br", lnBlToTr: "bl2tr" };
        for (const [k, side] of Object.entries(map)) {
          const ln2 = tcPr.child("a:" + k);
          if (ln2) cell.borders[side] = mergeLines(cell.borders[side], parseLine(ln2, ctx));
        }
      }
      for (const k of Object.keys(cell.borders)) cell.borders[k] = finalizeLine(cell.borders[k]);
      if (cell.fill === void 0) cell.fill = { type: "none" };
      const txBody = tc.child("a:txBody");
      if (txBody) {
        const styleLayer = { def: { defRPr: txBag }, lvls: [] };
        cell.text = parseTextBody(txBody, ctx, {
          chain: [...baseChain, styleLayer],
          bodyChain: [],
          slideNumber: el ? el.slideNumber : void 0
        });
        Object.assign(cell.text.body, {
          lIns: cell.margins.l,
          rIns: cell.margins.r,
          tIns: cell.margins.t,
          bIns: cell.margins.b,
          anchor: cell.anchor,
          anchorCtr: cell.anchorCtr,
          vert: cell.vert,
          wrap: "square"
        });
      }
      row.cells.push(cell);
    }
    rows.push(row);
  }
  return { cols, rows, flags, background: tableBg || null, styleId };
}

// src/chart/parse.js
var PLOT_TYPES = /* @__PURE__ */ new Set([
  "barChart",
  "bar3DChart",
  "lineChart",
  "line3DChart",
  "pieChart",
  "pie3DChart",
  "doughnutChart",
  "ofPieChart",
  "areaChart",
  "area3DChart",
  "scatterChart",
  "bubbleChart",
  "radarChart",
  "stockChart",
  "surfaceChart",
  "surface3DChart"
]);
var val2 = (n, name, def) => {
  const c = n && n.child("c:" + name);
  return c ? c.attr("val", def) : def;
};
var num = (n, name, def) => {
  const v = val2(n, name, void 0);
  if (v === void 0) return def;
  const x = parseFloat(v);
  return Number.isNaN(x) ? def : x;
};
var bool = (n, name, def) => {
  const c = n && n.child("c:" + name);
  if (!c) return def;
  const v = c.attr("val", "1");
  return v === "1" || v === "true";
};
function readData(node2, numeric) {
  if (!node2) return null;
  let cache2 = null;
  let formatCode = null;
  for (const c of node2.children) {
    if (c.local === "numRef" || c.local === "strRef") cache2 = c.child("c:numCache") || c.child("c:strCache");
    else if (c.local === "numLit" || c.local === "strLit") cache2 = c;
    else if (c.local === "multiLvlStrRef") {
      const ml = c.child("c:multiLvlStrCache");
      if (ml) {
        const count2 = num(ml, "ptCount", 0);
        const levels = ml.all("c:lvl").map((lv) => {
          const arr = new Array(count2).fill(null);
          for (const pt of lv.all("c:pt")) {
            const i = pt.int("idx", 0);
            const v = pt.child("c:v");
            if (i < count2) arr[i] = v ? v.text : "";
          }
          return arr;
        });
        return { values: levels[0] || [], levels, formatCode: null, count: count2 };
      }
    } else if (c.local === "v") {
      return { values: [numeric ? parseFloat(c.text) : c.text], formatCode: null, count: 1 };
    }
  }
  if (!cache2) return null;
  const fc = cache2.child("c:formatCode");
  if (fc) formatCode = fc.text;
  const count = num(cache2, "ptCount", 0);
  const pts = cache2.all("c:pt");
  const n = Math.max(count, pts.reduce((m, p) => Math.max(m, p.int("idx", 0) + 1), 0));
  const values = new Array(n).fill(null);
  const fmts = [];
  for (const pt of pts) {
    const i = pt.int("idx", 0);
    const v = pt.child("c:v");
    if (!v) continue;
    if (numeric) {
      const x = parseFloat(v.text);
      values[i] = Number.isNaN(x) ? null : x;
    } else values[i] = v.text;
    if (pt.attrs.formatCode) fmts[i] = pt.attrs.formatCode;
  }
  return { values, formatCode, count: n, pointFormats: fmts.length ? fmts : null };
}
function txStyle(txPr, ctx, base) {
  const out = { ...base || {} };
  if (!txPr) return out;
  const bp = txPr.child("a:bodyPr");
  if (bp) {
    const body = resolveBodyPr(bodyPrBag(bp));
    if (bp.attrs.rot !== void 0 && Math.abs(body.rot) <= 360) out.rot = body.rot;
    if (bp.attrs.vert) out.vert = bp.attrs.vert;
  }
  const p = txPr.child("a:p");
  const ppr = p && p.child("a:pPr");
  const def = ppr && ppr.child("a:defRPr");
  if (def) out.bag = { ...out.bag || {}, ...rPrBag(def) };
  return out;
}
function resolveText(style, ctx, fallbackSize = 10) {
  const bag = style && style.bag || {};
  const r = resolveRunProps(bag, ctx, { defaultSize: fallbackSize });
  return { ...r, rot: style ? style.rot : void 0 };
}
function richText(tx, ctx, baseStyle) {
  const rich = tx && tx.child("c:rich");
  if (!rich) return null;
  const paras = [];
  const lst = rich.child("a:lstStyle");
  void lst;
  const bp = rich.child("a:bodyPr");
  let rot = bp && bp.attrs.rot !== void 0 ? Number(bp.attrs.rot) / 6e4 : void 0;
  if (rot !== void 0 && Math.abs(rot) > 360) rot = void 0;
  for (const p of rich.all("a:p")) {
    const ppr = p.child("a:pPr");
    const defBag = ppr && ppr.child("a:defRPr") ? rPrBag(ppr.child("a:defRPr")) : {};
    const runs = [];
    for (const r of p.children) {
      if (r.name !== "a:r" && r.name !== "a:fld") continue;
      const bag = { ...baseStyle && baseStyle.bag || {}, ...defBag, ...rPrBag(r.child("a:rPr")) };
      const t = r.child("a:t");
      runs.push({ text: t ? t.text : "", style: resolveRunProps(bag, ctx, { defaultSize: 10 }) });
    }
    paras.push({ runs, align: ppr ? ppr.attr("algn", "ctr") : "ctr", defBag });
  }
  return { paras, rot };
}
function spPr(node2, ctx) {
  const sp = node2 && node2.child("c:spPr");
  if (!sp) return { fill: void 0, line: void 0, effects: null };
  const f = parseFill(sp, ctx);
  const ln2 = sp.child("a:ln");
  const line = ln2 ? parseLine(ln2, ctx) : void 0;
  return { fill: f, line, effects: parseEffects(sp.child("a:effectLst"), ctx) };
}
function layoutOf(n) {
  const ml = n && n.path("c:layout", "c:manualLayout");
  if (!ml) return null;
  const v = (k) => num(ml, k, void 0);
  return {
    target: val2(ml, "layoutTarget", "outer"),
    xMode: val2(ml, "xMode", "factor"),
    yMode: val2(ml, "yMode", "factor"),
    wMode: val2(ml, "wMode", "factor"),
    hMode: val2(ml, "hMode", "factor"),
    x: v("x"),
    y: v("y"),
    w: v("w"),
    h: v("h")
  };
}
function parseMarker(m, ctx) {
  if (!m) return null;
  const sp = spPr(m, ctx);
  return { symbol: val2(m, "symbol", "auto"), size: num(m, "size", 5), fill: sp.fill, line: sp.line };
}
function parseDLbls(n, ctx, baseText) {
  const d = n && n.child("c:dLbls");
  if (!d) return null;
  if (bool(d, "delete", false)) return { delete: true };
  const nf = d.child("c:numFmt");
  const sp = spPr(d, ctx);
  const out = {
    showVal: bool(d, "showVal", false),
    showPercent: bool(d, "showPercent", false),
    showCatName: bool(d, "showCatName", false),
    showSerName: bool(d, "showSerName", false),
    showLegendKey: bool(d, "showLegendKey", false),
    showBubbleSize: bool(d, "showBubbleSize", false),
    separator: d.child("c:separator") ? d.child("c:separator").text : null,
    pos: val2(d, "dLblPos", null),
    numFmt: nf ? nf.attr("formatCode", null) : null,
    sourceLinked: nf ? nf.bool("sourceLinked", false) : true,
    text: txStyle(d.child("c:txPr"), ctx, baseText),
    fill: sp.fill,
    line: sp.line,
    points: {}
  };
  for (const dl of d.all("c:dLbl")) {
    const idx = num(dl, "idx", 0);
    if (bool(dl, "delete", false)) {
      out.points[idx] = { delete: true };
      continue;
    }
    const rich = richText(dl.child("c:tx"), ctx, out.text);
    out.points[idx] = {
      showVal: bool(dl, "showVal", out.showVal),
      showPercent: bool(dl, "showPercent", out.showPercent),
      showCatName: bool(dl, "showCatName", out.showCatName),
      showSerName: bool(dl, "showSerName", out.showSerName),
      pos: val2(dl, "dLblPos", out.pos),
      rich,
      layout: layoutOf(dl)
    };
  }
  return out;
}
function parseSeries(s, ctx, plotType, baseText) {
  const sp = spPr(s, ctx);
  const txN = s.child("c:tx");
  let name = null;
  if (txN) {
    const d = readData(txN, false);
    if (d && d.values.length) name = d.values.filter((x) => x !== null).join(" ");
  }
  const ser = {
    idx: num(s, "idx", 0),
    order: num(s, "order", 0),
    name,
    fill: sp.fill,
    line: sp.line,
    effects: sp.effects,
    cat: readData(s.child("c:cat"), false) || readData(s.child("c:xVal"), false),
    val: readData(s.child("c:val"), true) || readData(s.child("c:yVal"), true),
    x: readData(s.child("c:xVal"), true),
    y: readData(s.child("c:yVal"), true),
    size: readData(s.child("c:bubbleSize"), true),
    marker: parseMarker(s.child("c:marker"), ctx),
    smooth: bool(s, "smooth", false),
    explosion: num(s, "explosion", 0),
    invertIfNegative: bool(s, "invertIfNegative", false),
    dLbls: parseDLbls(s, ctx, baseText),
    dPts: {},
    trendlines: [],
    errBars: [],
    shape: val2(s, "shape", null)
  };
  const catNode = s.child("c:cat");
  if (catNode && catNode.child("c:numRef")) {
    const d = readData(catNode, true);
    if (d) ser.cat = { ...d, numeric: true };
  }
  for (const dp of s.all("c:dPt")) {
    const i = num(dp, "idx", 0);
    const p = spPr(dp, ctx);
    ser.dPts[i] = { fill: p.fill, line: p.line, explosion: num(dp, "explosion", void 0), marker: parseMarker(dp.child("c:marker"), ctx), invertIfNegative: bool(dp, "invertIfNegative", void 0) };
  }
  for (const t of s.all("c:trendline")) {
    const p = spPr(t, ctx);
    ser.trendlines.push({
      type: val2(t, "trendlineType", "linear"),
      order: num(t, "order", 2),
      period: num(t, "period", 2),
      forward: num(t, "forward", 0),
      backward: num(t, "backward", 0),
      line: p.line,
      dispRSqr: bool(t, "dispRSqr", false),
      dispEq: bool(t, "dispEq", false),
      intercept: num(t, "intercept", void 0)
    });
  }
  for (const e of s.all("c:errBars")) {
    const p = spPr(e, ctx);
    ser.errBars.push({
      dir: val2(e, "errDir", "y"),
      type: val2(e, "errBarType", "both"),
      valType: val2(e, "errValType", "fixedVal"),
      val: num(e, "val", 1),
      noEndCap: bool(e, "noEndCap", false),
      line: p.line,
      plus: readData(e.child("c:plus"), true),
      minus: readData(e.child("c:minus"), true)
    });
  }
  void plotType;
  return ser;
}
function parseAxis(a, ctx, baseText) {
  const sc = a.child("c:scaling");
  const nf = a.child("c:numFmt");
  const sp = spPr(a, ctx);
  const grid = (name) => {
    const g = a.child("c:" + name);
    if (!g) return null;
    const p = spPr(g, ctx);
    return p.line || {};
  };
  const titleN = a.child("c:title");
  return {
    id: val2(a, "axId", ""),
    kind: a.local.replace("Ax", ""),
    delete: bool(a, "delete", false),
    pos: val2(a, "axPos", "b"),
    orientation: sc ? val2(sc, "orientation", "minMax") : "minMax",
    min: sc ? num(sc, "min", void 0) : void 0,
    max: sc ? num(sc, "max", void 0) : void 0,
    logBase: sc ? num(sc, "logBase", void 0) : void 0,
    majorUnit: num(a, "majorUnit", void 0),
    minorUnit: num(a, "minorUnit", void 0),
    numFmt: nf ? nf.attr("formatCode", "General") : null,
    sourceLinked: nf ? nf.bool("sourceLinked", false) : true,
    majorGridlines: grid("majorGridlines"),
    minorGridlines: grid("minorGridlines"),
    majorTickMark: val2(a, "majorTickMark", "out"),
    minorTickMark: val2(a, "minorTickMark", "none"),
    tickLblPos: val2(a, "tickLblPos", "nextTo"),
    line: sp.line,
    text: txStyle(a.child("c:txPr"), ctx, baseText),
    title: titleN ? parseTitle(titleN, ctx, baseText) : null,
    crossAx: val2(a, "crossAx", ""),
    crosses: val2(a, "crosses", "autoZero"),
    crossesAt: num(a, "crossesAt", void 0),
    crossBetween: val2(a, "crossBetween", null),
    lblOffset: num(a, "lblOffset", 100),
    tickLblSkip: num(a, "tickLblSkip", void 0),
    tickMarkSkip: num(a, "tickMarkSkip", void 0),
    baseTimeUnit: val2(a, "baseTimeUnit", null),
    dispUnits: a.child("c:dispUnits") ? val2(a.child("c:dispUnits"), "builtInUnit", null) : null
  };
}
function parseTitle(t, ctx, baseText) {
  const tx = t.child("c:tx");
  const style = txStyle(t.child("c:txPr"), ctx, baseText);
  let rich = richText(tx, ctx, style);
  let text = null;
  if (!rich && tx) {
    const d = readData(tx, false);
    if (d) text = d.values.join(" ");
  }
  const sp = spPr(t, ctx);
  return { rich, text, style, overlay: bool(t, "overlay", false), layout: layoutOf(t), fill: sp.fill, line: sp.line };
}
function parseChartEx(root, ctx, doc, part) {
  const chart = { kind: "chartex", plots: [], series: [], axes: {}, title: null, legend: null, style: {} };
  const data = /* @__PURE__ */ new Map();
  for (const d of root.find("cx:data")) {
    const id = d.attr("id", "0");
    const entry = { str: [], num: [] };
    for (const sd of d.all("cx:strDim")) {
      const lv = sd.child("cx:lvl");
      entry.str.push({ type: sd.attr("type", "cat"), levels: sd.all("cx:lvl").map((l) => l.all("cx:pt").map((p) => p.text)), values: lv ? lv.all("cx:pt").map((p) => p.text) : [] });
    }
    for (const nd of d.all("cx:numDim")) {
      const lv = nd.child("cx:lvl");
      const vals = [];
      if (lv) for (const p of lv.all("cx:pt")) vals[p.int("idx", vals.length)] = parseFloat(p.text);
      entry.num.push({ type: nd.attr("type", "val"), values: vals, formatCode: lv ? lv.attr("formatCode", null) : null });
    }
    data.set(id, entry);
  }
  const baseText = txStyle(root.child("cx:txPr"), ctx, { bag: {} });
  chart.text = baseText;
  const ch = root.child("cx:chart");
  const titleN = ch && ch.child("cx:title");
  if (titleN) {
    const t = titleN.first("cx:txData");
    const rich = titleN.first("cx:rich");
    let text = t ? t.textContent().trim() : null;
    if (rich) text = rich.all("a:p").map((p) => p.textContent()).join("\n");
    chart.title = { text: text || "Chart Title", rich: null, style: baseText, overlay: titleN.bool("overlay", false), pos: titleN.attr("pos", "t") };
  }
  const plotArea = ch && ch.child("cx:plotArea");
  const region = plotArea && plotArea.child("cx:plotAreaRegion");
  for (const s of region ? region.all("cx:series") : []) {
    const layoutId = s.attr("layoutId", "clusteredColumn");
    const dId = s.child("cx:dataId") ? s.child("cx:dataId").attr("val", "0") : "0";
    const d = data.get(dId) || { str: [], num: [] };
    const txN = s.child("cx:tx");
    const name = txN ? txN.textContent().trim() : null;
    const sp2 = s.child("cx:spPr");
    const lp = s.child("cx:layoutPr");
    const subtotals = lp && lp.child("cx:subtotals") ? lp.child("cx:subtotals").all("cx:idx").map((i) => i.int("val", 0)) : [];
    const dPts = {};
    for (const dp of s.all("cx:dataPt")) {
      const spp = dp.child("cx:spPr");
      dPts[dp.int("idx", 0)] = { fill: spp ? parseFill(spp, ctx) : void 0 };
    }
    chart.series.push({
      layoutId,
      name,
      hidden: s.bool("hidden", false),
      cat: d.str[0] ? { values: d.str[0].values, levels: d.str[0].levels } : null,
      val: d.num[0] ? { values: d.num[0].values, formatCode: d.num[0].formatCode } : null,
      fill: sp2 ? parseFill(sp2, ctx) : void 0,
      line: sp2 && sp2.child("a:ln") ? parseLine(sp2.child("a:ln"), ctx) : void 0,
      dPts,
      subtotals,
      dLbls: s.child("cx:dataLabels") ? { showVal: !!s.child("cx:dataLabels").first("cx:visibility") ? s.child("cx:dataLabels").first("cx:visibility").bool("value", true) : true, pos: s.child("cx:dataLabels").attr("pos", null) } : null,
      binning: lp && lp.child("cx:binning") ? { count: lp.child("cx:binning").first("cx:binCount") ? lp.child("cx:binning").first("cx:binCount").int("val", 0) : 0, size: lp.child("cx:binning").first("cx:binSize") ? lp.child("cx:binning").first("cx:binSize").num("val", 0) : 0 } : null,
      ownerIdx: s.attr("ownerIdx", null)
    });
  }
  chart.plots.push({ type: chart.series.length ? chart.series[0].layoutId : "clusteredColumn", series: chart.series });
  const leg = ch && ch.child("cx:legend");
  chart.legend = leg ? { pos: leg.attr("pos", "b"), overlay: leg.bool("overlay", false), style: baseText, deleted: /* @__PURE__ */ new Set() } : null;
  chart.axes = {};
  for (const ax of plotArea ? plotArea.all("cx:axis") : []) {
    const id = ax.attr("id", "0");
    const hidden = ax.bool("hidden", false);
    chart.axes[id] = { id, kind: ax.child("cx:catScaling") ? "cat" : "val", delete: hidden, majorGridlines: ax.child("cx:majorGridlines") ? {} : null, text: baseText, tickLblPos: ax.child("cx:tickLabels") ? "nextTo" : "none" };
  }
  const sp = root.child("cx:spPr");
  chart.chartArea = { fill: sp ? parseFill(sp, ctx) : void 0, line: sp && sp.child("a:ln") ? parseLine(sp.child("a:ln"), ctx) : void 0 };
  chart.palette = ["accent1", "accent2", "accent3", "accent4", "accent5", "accent6"].map((a) => resolveColorNode({ name: "a:schemeClr", attrs: { val: a }, children: [] }, ctx));
  void doc;
  void part;
  return chart;
}
function parseChartPart(doc, part, ctx, el, isChartEx = false) {
  const root = doc.pkg.xml(part);
  if (!root) return { kind: "empty" };
  const cmo = root.child("c:clrMapOvr");
  if (cmo) ctx = ctx.with({ clrMap: { ...DEFAULT_CLR_MAP, ...cmo.attrs } });
  const to = doc.pkg.relByType(part, "themeOverride");
  if (to) {
    const t2 = doc.pkg.xml(to.partName);
    const cs = t2 && t2.child("a:clrScheme");
    if (cs) {
      const scheme = { ...ctx.scheme };
      for (const c of cs.children) {
        const cn = c.children[0];
        if (cn) scheme[c.local] = resolveColorNode(cn, { scheme: {}, clrMap: {} });
      }
      ctx = ctx.with({ scheme });
    }
  }
  if (isChartEx || root.name.startsWith("cx:")) return parseChartEx(root, ctx, doc, part);
  const chartN = root.child("c:chart");
  if (!chartN) return { kind: "empty" };
  const baseText = txStyle(root.child("c:txPr"), ctx, { bag: {} });
  const chart = {
    kind: "chart",
    style: num(root, "style", 2),
    date1904: bool(root, "date1904", false),
    roundedCorners: bool(root, "roundedCorners", false),
    text: baseText,
    title: null,
    autoTitleDeleted: bool(chartN, "autoTitleDeleted", false),
    plots: [],
    series: [],
    axes: {},
    legend: null,
    plotArea: null,
    chartArea: null,
    dispBlanksAs: val2(chartN, "dispBlanksAs", "gap"),
    view3D: null
  };
  for (const ac of root.all("mc:AlternateContent")) {
    const s = ac.first("c14:style");
    if (s) chart.style = Math.max(1, s.int("val", 102) - 100);
  }
  const t = chartN.child("c:title");
  if (t) chart.title = parseTitle(t, ctx, { bag: { b: "0", ...baseText.bag, sz: baseText.bag && baseText.bag.sz ? String(Math.round(Number(baseText.bag.sz) * 1.2)) : "1400" } });
  const v3 = chartN.child("c:view3D");
  if (v3) chart.view3D = { rotX: num(v3, "rotX", 0), rotY: num(v3, "rotY", 0), rAngAx: bool(v3, "rAngAx", false), depth: num(v3, "depthPercent", 100) };
  const pa = chartN.child("c:plotArea");
  if (pa) {
    const sp2 = spPr(pa, ctx);
    chart.plotArea = { layout: layoutOf(pa), fill: sp2.fill, line: sp2.line };
    for (const c of pa.children) {
      if (PLOT_TYPES.has(c.local)) {
        const plot = {
          type: c.local,
          barDir: val2(c, "barDir", "col"),
          grouping: val2(c, "grouping", c.local.startsWith("bar") ? "clustered" : "standard"),
          varyColors: bool(c, "varyColors", false),
          gapWidth: num(c, "gapWidth", 150),
          overlap: num(c, "overlap", c.child("c:grouping") && /stacked/i.test(val2(c, "grouping", "")) ? 100 : 0),
          holeSize: num(c, "holeSize", 50),
          firstSliceAng: num(c, "firstSliceAng", 0),
          scatterStyle: val2(c, "scatterStyle", "marker"),
          radarStyle: val2(c, "radarStyle", "marker"),
          showMarker: bool(c, "marker", true),
          ofPieType: val2(c, "ofPieType", "pie"),
          secondPieSize: num(c, "secondPieSize", 75),
          splitType: val2(c, "splitType", "auto"),
          splitPos: num(c, "splitPos", void 0),
          bubbleScale: num(c, "bubbleScale", 100),
          showNegBubbles: bool(c, "showNegBubbles", false),
          axIds: c.all("c:axId").map((a) => a.attr("val", "")),
          dLbls: parseDLbls(c, ctx, baseText),
          hiLowLines: c.child("c:hiLowLines") ? spPr(c.child("c:hiLowLines"), ctx).line || {} : null,
          dropLines: c.child("c:dropLines") ? spPr(c.child("c:dropLines"), ctx).line || {} : null,
          serLines: c.child("c:serLines") ? spPr(c.child("c:serLines"), ctx).line || {} : null,
          upDownBars: null,
          series: []
        };
        const udb = c.child("c:upDownBars");
        if (udb) {
          plot.upDownBars = {
            gapWidth: num(udb, "gapWidth", 150),
            up: spPr(udb.child("c:upBars"), ctx),
            down: spPr(udb.child("c:downBars"), ctx)
          };
        }
        for (const s of c.all("c:ser")) {
          const ser = parseSeries(s, ctx, c.local, plot.dLbls ? plot.dLbls.text : baseText);
          ser.plot = plot;
          plot.series.push(ser);
          chart.series.push(ser);
        }
        plot.series.sort((a, b) => a.order - b.order);
        chart.plots.push(plot);
        if (/3D/.test(c.local) && c.local !== "bar3DChart" && c.local !== "pie3DChart") ctx.note("approx", "3D chart rendered in 2D");
        if (/surface/.test(c.local)) ctx.note("approx", "surface chart");
      } else if (/Ax$/.test(c.local)) {
        const ax = parseAxis(c, ctx, baseText);
        chart.axes[ax.id] = ax;
      } else if (c.local === "dTable") {
        chart.dataTable = { horz: bool(c, "showHorzBorder", true), vert: bool(c, "showVertBorder", true), outline: bool(c, "showOutline", true), keys: bool(c, "showKeys", true) };
      }
    }
  }
  const lg = chartN.child("c:legend");
  if (lg) {
    const sp2 = spPr(lg, ctx);
    const deleted = /* @__PURE__ */ new Set();
    for (const le of lg.all("c:legendEntry")) if (bool(le, "delete", false)) deleted.add(num(le, "idx", 0));
    chart.legend = {
      pos: val2(lg, "legendPos", "r"),
      overlay: bool(lg, "overlay", false),
      layout: layoutOf(lg),
      style: txStyle(lg.child("c:txPr"), ctx, baseText),
      fill: sp2.fill,
      line: sp2.line,
      deleted
    };
  }
  const sp = spPr(root, ctx);
  chart.chartArea = { fill: sp.fill, line: sp.line, effects: sp.effects };
  chart.resolveText = null;
  chart.ctx = null;
  attachResolved(chart, ctx);
  void el;
  void finalizeLine;
  void mergeLines;
  return chart;
}
function attachResolved(chart, ctx) {
  const res = (st, size) => resolveText(st, ctx, size);
  chart.textResolved = res(chart.text, 10);
  if (chart.title) {
    chart.title.resolved = res(chart.title.style, 14);
  }
  if (chart.legend) chart.legend.resolved = res(chart.legend.style, 10);
  for (const ax of Object.values(chart.axes)) {
    ax.textResolved = res(ax.text, 10);
    if (ax.title) ax.title.resolved = res(ax.title.style, 10);
  }
  for (const s of chart.series) {
    if (s.dLbls && !s.dLbls.delete) s.dLbls.resolved = res(s.dLbls.text, 10);
  }
  for (const p of chart.plots) if (p.dLbls && !p.dLbls.delete) p.dLbls.resolved = res(p.dLbls.text, 10);
  const accents = ["accent1", "accent2", "accent3", "accent4", "accent5", "accent6"].map((a) => resolveColorNode({ name: "a:schemeClr", attrs: { val: a }, children: [] }, ctx));
  chart.palette = accents;
  chart.tx1 = resolveColorNode({ name: "a:schemeClr", attrs: { val: "tx1" }, children: [] }, ctx);
  chart.bg1 = resolveColorNode({ name: "a:schemeClr", attrs: { val: "bg1" }, children: [] }, ctx);
}

// src/pptx/timing.js
var INDEF = "indefinite";
function parseTime(v) {
  if (v === void 0 || v === null || v === "") return void 0;
  if (v === INDEF) return Infinity;
  const n = Number(v);
  return Number.isNaN(n) ? void 0 : n;
}
function cTnInfo(cTn) {
  if (!cTn) return { dur: void 0, repeat: 1, delay: 0, conds: [] };
  const rc = cTn.attrs.repeatCount;
  const info = {
    id: cTn.attrs.id,
    dur: parseTime(cTn.attrs.dur),
    repeat: rc === INDEF ? Infinity : rc !== void 0 ? Number(rc) / 1e3 : 1,
    repeatDur: parseTime(cTn.attrs.repeatDur),
    autoRev: cTn.bool("autoRev", false),
    accel: cTn.num("accel", 0) / 1e5,
    decel: cTn.num("decel", 0) / 1e5,
    spd: cTn.num("spd", 1e5) / 1e5,
    fill: cTn.attr("fill", null),
    presetClass: cTn.attr("presetClass", null),
    presetID: cTn.int("presetID", null),
    presetSubtype: cTn.int("presetSubtype", null),
    nodeType: cTn.attr("nodeType", null),
    grpId: cTn.attr("grpId", null),
    restart: cTn.attr("restart", null),
    conds: [],
    endConds: [],
    iterate: null
  };
  const st = cTn.child("p:stCondLst");
  for (const c of st ? st.all("p:cond") : []) info.conds.push(cond(c));
  const en = cTn.child("p:endCondLst");
  for (const c of en ? en.all("p:cond") : []) info.endConds.push(cond(c));
  const it = cTn.child("p:iterate");
  if (it) {
    const abs = it.child("p:tmAbs");
    const pc2 = it.child("p:tmPct");
    info.iterate = {
      type: it.attr("type", "el"),
      backwards: it.bool("backwards", false),
      abs: abs ? parseTime(abs.attrs.val) : void 0,
      pct: pc2 ? pc2.num("val", 0) / 1e5 : void 0
    };
  }
  return info;
}
function cond(c) {
  var _a;
  const out = { delay: (_a = parseTime(c.attrs.delay)) != null ? _a : 0, evt: c.attr("evt", null), tn: null, spid: null, rtn: null };
  const tn = c.child("p:tn");
  if (tn) out.tn = tn.attr("val", null);
  const rtn = c.child("p:rtn");
  if (rtn) out.rtn = rtn.attr("val", null);
  const tgt = c.child("p:tgtEl");
  const sp = tgt && tgt.child("p:spTgt");
  if (sp) out.spid = sp.attr("spid", null);
  if (tgt && tgt.child("p:sldTgt")) out.slide = true;
  return out;
}
function targetOf(tgtEl, ctx, para) {
  if (!tgtEl) return null;
  const sp = tgtEl.child("p:spTgt");
  if (sp) {
    const spid = sp.attr("spid", "");
    if (sp.child("p:bg")) return { spid, keys: [spid + ":bg"], kind: "bg" };
    const tx = sp.child("p:txEl");
    if (tx) {
      const pRg = tx.child("p:pRg");
      if (pRg) {
        const st = Math.min(Math.max(pRg.int("st", 0), 0), 1e5), end = Math.min(pRg.int("end", st), st + 999);
        const keys = [];
        for (let i = st; i <= end; i++) keys.push(spid + ":p" + i);
        return { spid, keys, kind: "para", paras: [st, end] };
      }
      const cRg = tx.child("p:charRg");
      if (cRg) return { spid, keys: [spid], kind: "chars", chars: [cRg.int("st", 0), cRg.int("end", 0)] };
    }
    const sub = sp.child("p:subSp");
    if (sub) return { spid, keys: [spid], kind: "sub", sub: sub.attr("spid", "") };
    const ole = sp.child("p:oleChartEl");
    if (ole) return { spid, keys: [spid], kind: "chartEl", chartEl: { type: ole.attr("type", ""), lvl: ole.int("lvl", 0) } };
    const ge = sp.child("p:graphicEl");
    if (ge) return { spid, keys: [spid], kind: "graphicEl" };
    return { spid, keys: [spid], kind: "shape" };
  }
  const snd = tgtEl.child("p:sndTgt");
  if (snd) {
    const media = ctx.mediaRel(snd.attrs["r:embed"], "audio");
    return { kind: "sound", keys: [], sound: media, name: snd.attr("name", "") };
  }
  if (tgtEl.child("p:sldTgt")) return { kind: "slide", keys: ["slide"] };
  void para;
  return null;
}
function attrNames(cBhvr) {
  const l = cBhvr && cBhvr.child("p:attrNameLst");
  return l ? l.all("p:attrName").map((a) => a.text.trim()) : [];
}
function tavValue(valNode, ctx) {
  if (!valNode) return null;
  for (const c of valNode.children) {
    switch (c.local) {
      case "strVal":
        return c.attr("val", "");
      case "fltVal":
        return c.num("val", 0);
      case "intVal":
        return c.int("val", 0);
      case "boolVal":
        return c.attr("val", "false") === "true" || c.attr("val", "0") === "1";
      case "clrVal": {
        const cn = c.children.find((x) => COLOR_NODES.has(x.name));
        return cn ? colorObj(resolveColorNode(cn, ctx)) : null;
      }
      default:
        break;
    }
  }
  return null;
}
function colorObj(c) {
  return c ? { r: Math.round(c.r), g: Math.round(c.g), b: Math.round(c.b), a: c.a } : null;
}
function clrSpec(n, ctx) {
  if (!n) return null;
  const cn = n.children.find((x) => COLOR_NODES.has(x.name));
  if (cn) return { color: colorObj(resolveColorNode(cn, ctx)) };
  const rgb2 = n.child("p:rgb");
  if (rgb2) return { rgb: [rgb2.num("r", 0) / 1e3, rgb2.num("g", 0) / 1e3, rgb2.num("b", 0) / 1e3] };
  const hsl = n.child("p:hsl");
  if (hsl) return { hsl: [hsl.num("h", 0) / 6e4, hsl.num("s", 0) / 1e3, hsl.num("l", 0) / 1e3] };
  return null;
}
function parseMotionPath(s) {
  const toks = String(s || "").replace(/,/g, " ").match(/[MLCZEmlcze]|-?[0-9.]+(?:e[-+]?\d+)?/g) || [];
  const out = [];
  let i = 0;
  let cmd = null;
  while (i < toks.length) {
    const t = toks[i];
    if (/^[A-Za-z]$/.test(t)) {
      cmd = t.toUpperCase();
      i++;
      if (cmd === "Z" || cmd === "E") {
        out.push([cmd === "Z" ? "Z" : "E"]);
        continue;
      }
    }
    if (!cmd) {
      i++;
      continue;
    }
    const need = cmd === "C" ? 6 : 2;
    const nums = toks.slice(i, i + need).map(Number);
    if (nums.length < need || nums.some((x) => Number.isNaN(x))) break;
    out.push([cmd, ...nums]);
    i += need;
    if (cmd === "M") cmd = "L";
  }
  return out.filter((c) => c[0] !== "E");
}
var TimingParser = class {
  constructor(ctx, slide) {
    this.ctx = ctx;
    this.slide = slide;
    this.effectSeq = 0;
    this.spent = 0;
    this.sizes = /* @__PURE__ */ new Map();
  }
  spend(units) {
    this.spent += units;
    if (this.spent > 4e6) throw new Error("time nodes are over the reading budget");
  }
  // The characters of a node and all under it, but for the child list given: its nodes are read one by one.
  size(node2, list) {
    let n = this.sizes.get(node2);
    if (n === void 0) {
      n = node2.name.length + node2.text.length;
      for (const key in node2.attrs) n += key.length + node2.attrs[key].length;
      for (const child of node2.children) if (child !== list) n += this.size(child, list);
      this.sizes.set(node2, n);
    }
    return n;
  }
  /**
   * Flatten a time node into behaviour instances.
   * @param node p:par/p:seq/p:excl/behaviour element
   * @param t0 begin time of the parent (ms, relative to the step)
   * @param wrappers repeat / autoRev wrappers of enclosing containers
   * @param effect enclosing preset effect info
   * @returns {number} end time (ms, may be Infinity)
   */
  walk(node2, t0, wrappers, effect, out) {
    var _a;
    const local = node2.local;
    const group = local === "par" || local === "seq" || local === "excl";
    this.spend(40 + this.size(node2, group ? (_a = node2.child("p:cTn")) == null ? void 0 : _a.child("p:childTnLst") : null) + 100 * wrappers.length);
    if (local === "par" || local === "seq" || local === "excl") {
      const cTn = node2.child("p:cTn");
      const info2 = cTnInfo(cTn);
      const delay = this.delayOf(info2);
      const begin = t0 + delay;
      let eff = effect;
      if (info2.presetClass || info2.nodeType && /Effect$/.test(info2.nodeType)) {
        eff = {
          id: this.effectSeq++,
          cls: info2.presetClass || "custom",
          preset: info2.presetID,
          subtype: info2.presetSubtype,
          nodeType: info2.nodeType,
          grpId: info2.grpId
        };
      }
      const kids = cTn && cTn.child("p:childTnLst") ? cTn.child("p:childTnLst").children : [];
      let wr = wrappers;
      if (this.needsWrap(info2)) {
        let single2 = info2.dur;
        if (single2 === void 0) {
          const saved = this.effectSeq;
          single2 = this.walkChildren(local, kids, begin, wrappers, eff, []) - begin;
          this.effectSeq = saved;
        }
        if (single2 !== Infinity && single2 > 0) {
          wr = [...wrappers, { begin, dur: single2, repeat: info2.repeat, autoRev: info2.autoRev, accel: info2.accel, decel: info2.decel, spd: info2.spd }];
        }
      }
      const startIdx = out.length;
      const end = this.walkChildren(local, kids, begin, wr, eff, out);
      if (info2.iterate && kids.length) this.applyIterate(info2.iterate, out.slice(startIdx), eff);
      const single = info2.dur !== void 0 ? info2.dur : end - begin;
      return begin + this.activeDur(single, info2);
    }
    const b = this.behaviour(node2, effect);
    if (!b) return t0;
    const info = b.info;
    delete b.info;
    this.spend(10 * b.keys.length);
    b.begin = t0 + this.delayOf(info);
    b.wrappers = wrappers;
    out.push(b);
    if (info.iterate) this.applyIterate(info.iterate, [b], effect);
    return b.begin + this.activeDur(b.dur, b);
  }
  delayOf(info) {
    let d = 0;
    for (const c of info.conds) {
      if (c.delay !== Infinity && !c.evt) d = Math.max(d, c.delay);
      else if (c.evt === "onBegin" || c.evt === "begin") d = Math.max(d, c.delay === Infinity ? 0 : c.delay);
    }
    return d;
  }
  activeDur(dur, info) {
    if (dur === void 0) return 0;
    if (dur === Infinity) return Infinity;
    let d = dur / (info.spd || 1);
    if (info.autoRev) d *= 2;
    if (info.repeatDur !== void 0) return info.repeatDur;
    return d * (info.repeat === void 0 ? 1 : info.repeat);
  }
  needsWrap(info) {
    return info.repeat !== void 0 && info.repeat !== 1 || info.autoRev || info.accel || info.decel || info.spd && info.spd !== 1;
  }
  walkChildren(local, kids, begin, wrappers, eff, out) {
    if (local === "seq") {
      let t = begin;
      for (const k of kids) {
        t = this.walk(k, t, wrappers, eff, out);
        if (t === Infinity) break;
      }
      return t;
    }
    let max = begin;
    for (const k of kids) {
      const e = this.walk(k, begin, wrappers, eff, out);
      if (e > max) max = e;
    }
    return max;
  }
  applyIterate(it, items, eff) {
    this.spend(items.length);
    const sel = items.filter((b) => !eff || b.effect === eff.id);
    let base = 0;
    for (const b of sel) if (b.dur !== Infinity) base = Math.max(base, b.dur);
    for (const b of sel) b.iterate = { ...it, base };
  }
  behaviour(node2, effect) {
    const ctx = this.ctx;
    const cBhvr = node2.child("p:cBhvr");
    const cTn = cBhvr ? cBhvr.child("p:cTn") : node2.first("p:cTn");
    const info = cTnInfo(cTn);
    const tgt = targetOf(cBhvr ? cBhvr.child("p:tgtEl") : node2.first("p:tgtEl"), ctx);
    const b = {
      type: null,
      info,
      dur: info.dur !== void 0 ? info.dur : node2.local === "set" ? 1 : 500,
      repeat: info.repeat,
      repeatDur: info.repeatDur,
      autoRev: info.autoRev,
      accel: info.accel,
      decel: info.decel,
      spd: info.spd,
      // SMIL: elements with a duration default to fill="remove"; sets are held.
      fill: info.fill || (node2.local === "set" ? "hold" : "remove"),
      effect: effect ? effect.id : null,
      cls: effect ? effect.cls : null,
      target: tgt ? tgt.kind : null,
      spid: tgt ? tgt.spid : null,
      keys: tgt ? tgt.keys : [],
      additive: cBhvr ? cBhvr.attr("additive", null) : null,
      attrs: attrNames(cBhvr)
    };
    if (tgt && tgt.chartEl) b.chartEl = tgt.chartEl;
    if (tgt && tgt.chars) b.chars = tgt.chars;
    switch (node2.local) {
      case "set": {
        b.type = "set";
        b.to = tavValue(node2.child("p:to"), ctx);
        return b;
      }
      case "anim": {
        b.type = "anim";
        b.calcmode = node2.attr("calcmode", "lin");
        b.valueType = node2.attr("valueType", "num");
        b.by = node2.attrs.by;
        b.from = node2.attrs.from;
        b.to = node2.attrs.to;
        const tl = node2.child("p:tavLst");
        b.tav = tl ? tl.all("p:tav").map((t) => ({
          tm: t.attrs.tm === INDEF || t.attrs.tm === void 0 ? null : t.num("tm", 0) / 1e5,
          val: tavValue(t.child("p:val"), ctx),
          fmla: t.attrs.fmla || null
        })) : [];
        if (b.tav.length && b.tav.some((t) => t.tm === null)) {
          const n = b.tav.length;
          b.tav.forEach((t, i) => {
            if (t.tm === null) t.tm = n > 1 ? i / (n - 1) : 0;
          });
        }
        return b;
      }
      case "animEffect": {
        b.type = "effect";
        b.transition = node2.attr("transition", "in");
        b.filter = node2.attr("filter", "");
        const pr = node2.child("p:progress");
        if (pr) b.progress = tavValue(pr, ctx);
        return b;
      }
      case "animMotion": {
        b.type = "motion";
        b.origin = node2.attr("origin", "layout");
        b.pathEditMode = node2.attr("pathEditMode", "relative");
        b.path = parseMotionPath(node2.attr("path", ""));
        const pt = (n) => n ? [n.num("x", 0) / 1e5, n.num("y", 0) / 1e5] : null;
        b.by = pt(node2.child("p:by"));
        b.from = pt(node2.child("p:from"));
        b.to = pt(node2.child("p:to"));
        b.rAng = node2.num("rAng", 0) / 6e4;
        return b;
      }
      case "animRot": {
        b.type = "rotate";
        b.by = node2.attrs.by !== void 0 ? node2.num("by", 0) / 6e4 : void 0;
        b.from = node2.attrs.from !== void 0 ? node2.num("from", 0) / 6e4 : void 0;
        b.to = node2.attrs.to !== void 0 ? node2.num("to", 0) / 6e4 : void 0;
        return b;
      }
      case "animScale": {
        b.type = "scale";
        const pt = (n) => n ? [n.num("x", 1e5) / 1e5, n.num("y", 1e5) / 1e5] : null;
        b.by = pt(node2.child("p:by"));
        b.from = pt(node2.child("p:from"));
        b.to = pt(node2.child("p:to"));
        b.zoomContents = node2.bool("zoomContents", false);
        return b;
      }
      case "animClr": {
        b.type = "color";
        b.clrSpc = node2.attr("clrSpc", "rgb");
        b.dir = node2.attr("dir", "cw");
        b.by = clrSpec(node2.child("p:by"), ctx);
        b.from = clrSpec(node2.child("p:from"), ctx);
        b.to = clrSpec(node2.child("p:to"), ctx);
        return b;
      }
      case "cmd": {
        b.type = "cmd";
        b.cmdType = node2.attr("type", "call");
        b.cmd = node2.attr("cmd", "");
        return b;
      }
      case "audio":
      case "video": {
        const cm = node2.child("p:cMediaNode");
        const ci = cTnInfo(cm && cm.child("p:cTn"));
        const t2 = targetOf(cm && cm.child("p:tgtEl"), ctx);
        return {
          type: "media",
          info: ci,
          media: node2.local,
          dur: ci.dur !== void 0 ? ci.dur : 0,
          repeat: 1,
          autoRev: false,
          accel: 0,
          decel: 0,
          spd: 1,
          fill: "hold",
          effect: effect ? effect.id : null,
          cls: effect ? effect.cls : null,
          target: t2 ? t2.kind : null,
          spid: t2 ? t2.spid : null,
          keys: t2 ? t2.keys : [],
          sound: t2 && t2.sound ? t2.sound : null,
          vol: cm ? cm.num("vol", 8e4) / 1e5 : 0.8,
          mute: cm ? cm.bool("mute", false) : false,
          numSld: cm ? cm.int("numSld", 1) : 1,
          showWhenStopped: cm ? cm.bool("showWhenStopped", true) : true,
          fullScrn: node2.local === "video" ? node2.bool("fullScrn", false) : false
        };
      }
      default:
        if (node2.local !== "extLst") ctx.note("unsupported", "animation node " + node2.name);
        return null;
    }
  }
  /** Build steps from a sequence's children (click groups). */
  steps(seqCTn, kind) {
    const kids = seqCTn.child("p:childTnLst") ? seqCTn.child("p:childTnLst").children : [];
    const steps = [];
    for (const par of kids) {
      const cTn = par.child("p:cTn");
      const info = cTnInfo(cTn);
      const auto = info.conds.some((c) => (c.evt === "onBegin" || c.evt === "begin") && c.delay !== Infinity) || info.conds.length > 0 && info.conds.every((c) => c.delay !== Infinity && !c.evt);
      const delay = info.conds.reduce((d, c) => c.delay !== Infinity ? Math.max(d, c.delay) : d, 0);
      const behaviours = [];
      const childKids = cTn && cTn.child("p:childTnLst") ? cTn.child("p:childTnLst").children : [];
      let end = 0;
      for (const k of childKids) {
        const e = this.walk(k, 0, [], null, behaviours);
        if (e > end) end = e;
      }
      steps.push({ auto: auto && kind === "main", delay: auto ? delay : 0, behaviours, dur: end });
    }
    return steps;
  }
};
function parseTiming(sld, ctx, slide) {
  const t = sld.child("p:timing") || sld.all("mc:AlternateContent").flatMap((ac) => chooseAlternate(ac)).find((n) => n.name === "p:timing");
  if (!t) return null;
  const parser = new TimingParser(ctx, slide);
  const root = t.path("p:tnLst", "p:par", "p:cTn");
  const result = { main: [], triggers: [], hidden: [], builds: {}, textBuilds: {} };
  if (root) {
    const kids = root.child("p:childTnLst") ? root.child("p:childTnLst").children : [];
    for (const seq of kids) {
      if (seq.local !== "seq") continue;
      const cTn = seq.child("p:cTn");
      if (!cTn) continue;
      const nt = cTn.attr("nodeType", "");
      if (nt === "mainSeq") {
        result.main = parser.steps(cTn, "main");
      } else if (nt === "interactiveSeq") {
        const info = cTnInfo(cTn);
        const trig = info.conds.find((c) => c.spid);
        const bm = info.conds.find((c) => c.evt === "onMediaBookmark");
        result.triggers.push({
          spid: trig ? trig.spid : null,
          evt: trig ? trig.evt : bm ? "bookmark" : null,
          steps: parser.steps(cTn, "trigger")
        });
      }
    }
  }
  const bl = t.child("p:bldLst");
  if (bl) {
    for (const b of bl.children) {
      const spid = b.attr("spid", "");
      if (b.local === "bldP") result.builds[spid] = { type: "p", build: b.attr("build", "whole"), animBg: b.bool("animBg", false), grpId: b.attr("grpId", "0"), rev: b.bool("rev", false) };
      else if (b.local === "bldGraphic") result.builds[spid] = { type: "graphic", asOne: !!b.child("p:bldAsOne") };
      else if (b.local === "bldOleChart" || b.local === "bldDgm") result.builds[spid] = { type: b.local, bld: b.attr("bld", "allAtOnce") };
    }
  }
  const seen = /* @__PURE__ */ new Set();
  const hidden = /* @__PURE__ */ new Set();
  const visit = (steps) => {
    for (const st of steps) {
      const byEffect = /* @__PURE__ */ new Map();
      for (const b of st.behaviours) {
        if (b.effect === null || b.effect === void 0) continue;
        if (!byEffect.has(b.effect)) byEffect.set(b.effect, { begin: b.begin, cls: b.cls, keys: /* @__PURE__ */ new Set() });
        const e = byEffect.get(b.effect);
        e.begin = Math.min(e.begin, b.begin);
        for (const k of b.keys) e.keys.add(k);
      }
      const effects = [...byEffect.values()].sort((a, b) => a.begin - b.begin);
      for (const e of effects) {
        for (const k of e.keys) {
          const spid = k.split(":")[0];
          const isSub = k.includes(":");
          if (seen.has(k) || isSub && seen.has(spid)) continue;
          seen.add(k);
          if (e.cls === "entr") hidden.add(k);
        }
      }
    }
  };
  visit(result.main);
  for (const tr of result.triggers) visit(tr.steps);
  result.hidden = [...hidden];
  for (const st of [...result.main, ...result.triggers.flatMap((x) => x.steps)]) {
    for (const b of st.behaviours) {
      for (const k of b.keys) {
        const m = /^(.+):p(\d+)$/.exec(k);
        if (m) (result.textBuilds[m[1]] || (result.textBuilds[m[1]] = /* @__PURE__ */ new Set())).add(Number(m[2]));
      }
    }
  }
  for (const k of Object.keys(result.textBuilds)) result.textBuilds[k] = [...result.textBuilds[k]].sort((a, b) => a - b);
  if (!result.main.length && !result.triggers.length) return null;
  void slide;
  return result;
}

// src/pptx/transition.js
var SPEED = { fast: 500, med: 750, slow: 1e3 };
var KNOWN = /* @__PURE__ */ new Set([
  // ECMA-376
  "blinds",
  "checker",
  "circle",
  "comb",
  "cover",
  "cut",
  "diamond",
  "dissolve",
  "fade",
  "newsflash",
  "plus",
  "pull",
  "push",
  "random",
  "randomBar",
  "split",
  "strips",
  "wedge",
  "wheel",
  "wipe",
  "zoom",
  // PowerPoint 2010 (p14)
  "vortex",
  "switch",
  "flip",
  "ripple",
  "honeycomb",
  "prism",
  "doors",
  "window",
  "ferris",
  "gallery",
  "conveyor",
  "pan",
  "glitter",
  "warp",
  "flythrough",
  "flash",
  "shred",
  "reveal",
  "wheelReverse",
  // PowerPoint 2013 (p15)
  "prstTrans",
  // PowerPoint 2016+
  "morph"
]);
function fromNode(tr, ctx) {
  const out = {
    type: "none",
    dur: SPEED[tr.attr("spd", "fast")] || 500,
    advClick: tr.attr("advClick", "1") !== "0" && tr.attr("advClick", "true") !== "false",
    advTm: tr.attrs.advTm !== void 0 ? Number(tr.attrs.advTm) : null,
    sound: null,
    loopSound: false,
    stopSound: false
  };
  const p14dur = tr.attrs["p14:dur"];
  if (p14dur !== void 0) out.dur = Number(p14dur);
  for (const c of tr.children) {
    if (c.local === "sndAc") {
      const st = c.child("p:stSnd");
      const snd = st && st.child("p:snd");
      if (snd) {
        out.sound = ctx.mediaRel(snd.attrs["r:embed"], "audio");
        out.loopSound = st.bool("loop", false);
      }
      if (c.child("p:endSnd")) out.stopSound = true;
      continue;
    }
    if (c.local === "extLst") continue;
    const name = c.local;
    if (!KNOWN.has(name)) {
      ctx.note("unsupported", "transition " + c.name);
      out.type = "fade";
      continue;
    }
    out.type = name;
    const a = c.attrs;
    if (a.dir !== void 0) out.dir = a.dir;
    if (a.orient !== void 0) out.orient = a.orient;
    if (a.thruBlk !== void 0) out.thruBlk = a.thruBlk === "1" || a.thruBlk === "true";
    if (a.spokes !== void 0) out.spokes = Number(a.spokes);
    if (a.pattern !== void 0) out.pattern = a.pattern;
    if (a.isContent !== void 0) out.isContent = a.isContent === "1" || a.isContent === "true";
    if (a.isInverted !== void 0) out.isInverted = a.isInverted === "1" || a.isInverted === "true";
    if (a.prst !== void 0) out.prst = a.prst;
    if (a.invX !== void 0) out.invX = a.invX === "1" || a.invX === "true";
    if (a.invY !== void 0) out.invY = a.invY === "1" || a.invY === "true";
    if (a.option !== void 0) out.option = a.option;
    if (name === "prstTrans") out.type = "prst:" + (a.prst || "fallOver");
  }
  if (!tr.children.some((c) => c.local !== "sndAc" && c.local !== "extLst")) {
    out.type = "none";
  }
  return out;
}
function parseTransition(sld, ctx) {
  let tr = sld.child("p:transition");
  for (const ac of sld.all("mc:AlternateContent")) {
    let chosen = null;
    for (const ch of ac.all("mc:Choice")) {
      const req = (ch.attrs.Requires || "").split(/\s+/).filter(Boolean);
      if (req.every((r) => ["p14", "p15", "p159", "p1510", "p1710", "a14"].includes(r))) {
        const t = ch.child("p:transition");
        if (t) {
          chosen = t;
          break;
        }
      }
    }
    if (!chosen) {
      const fb = ac.child("mc:Fallback");
      if (fb) chosen = fb.child("p:transition");
    }
    if (chosen) tr = chosen;
  }
  if (!tr) return null;
  return fromNode(tr, ctx);
}

// src/smartart/engine.js
var EMU = 9525;
var MM = 3.7795;
var PT = 4 / 3;
function node(name, attrs = {}, children = []) {
  const n = new XNode(name, attrs, null);
  for (const c of children) if (c) {
    c.parent = n;
    n.children.push(c);
  }
  return n;
}
function clone(n, rename) {
  const c = new XNode(rename ? rename(n.name) : n.name, { ...n.attrs }, null);
  c.text = n.text;
  for (const ch of n.children) {
    const k = clone(ch, rename);
    k.parent = c;
    c.children.push(k);
  }
  return c;
}
function parseDataModel(root) {
  const pts = /* @__PURE__ */ new Map();
  for (const p of root.find("dgm:pt")) {
    const prSet = p.child("dgm:prSet");
    pts.set(p.attrs.modelId, {
      id: p.attrs.modelId,
      type: p.attr("type", "node"),
      pr: prSet ? prSet.attrs : {},
      prSet,
      spPr: p.child("dgm:spPr"),
      t: p.child("dgm:t")
    });
  }
  const items = /* @__PURE__ */ new Map();
  for (const pt of pts.values()) {
    if (pt.type === "doc" || pt.type === "node" || pt.type === "asst") items.set(pt.id, { kind: "node", type: pt.type, pt, children: [], parent: null });
  }
  const pres = /* @__PURE__ */ new Map();
  for (const pt of pts.values()) {
    if (pt.type === "pres" && pt.pr.presAssocID !== void 0) pres.set(pt.pr.presAssocID + "|" + (pt.pr.presName || ""), pt);
  }
  const cxns = root.find("dgm:cxn").map((c) => ({
    type: c.attr("type", "parOf"),
    src: c.attrs.srcId,
    dest: c.attrs.destId,
    srcOrd: c.int("srcOrd", 0),
    parTrans: c.attrs.parTransId,
    sibTrans: c.attrs.sibTransId
  })).filter((c) => c.type === "parOf").sort((a, b) => a.srcOrd - b.srcOrd);
  for (const c of cxns) {
    const p = items.get(c.src), ch = items.get(c.dest);
    if (!p || !ch || ch.parent) continue;
    ch.parent = p;
    p.children.push(ch);
    const tr = (id, type) => pts.get(id) ? { kind: "trans", type, pt: pts.get(id), owner: ch } : null;
    ch.parTrans = tr(c.parTrans, "parTrans");
    ch.sibTrans = tr(c.sibTrans, "sibTrans");
  }
  let doc = null;
  for (const it of items.values()) if (it.type === "doc") {
    doc = it;
    break;
  }
  return { doc, pts, pres };
}
function matchType(it, t) {
  if (!it) return false;
  switch (t || "all") {
    case "all":
      return true;
    case "node":
      return it.kind === "node" && it.type !== "doc";
    case "asst":
      return it.type === "asst";
    case "nonAsst":
      return it.kind === "node" && it.type === "node";
    case "doc":
      return it.type === "doc";
    case "parTrans":
    case "sibTrans":
      return it.type === t;
    case "norm":
      return it.type === "node";
    case "nonNorm":
      return it.type !== "node";
    default:
      return true;
  }
}
function siblingRow(parent, hideLastTrans) {
  const row = [];
  parent.children.forEach((c, i) => {
    if (c.parTrans) row.push(c.parTrans);
    row.push(c);
    if (c.sibTrans && !(hideLastTrans && i === parent.children.length - 1)) row.push(c.sibTrans);
  });
  return row;
}
function descendants(it, out = []) {
  if (it.kind !== "node") return out;
  for (const c of it.children) {
    out.push(c);
    descendants(c, out);
  }
  return out;
}
function stepAxis(it, axis, type, hideLast) {
  const owner = it.kind === "trans" ? it.owner : it;
  let list;
  switch (axis) {
    case "self":
      list = [it];
      break;
    case "ch":
      if (it.kind !== "node") return [];
      if (type === "sibTrans" || type === "parTrans" || type === "all") list = siblingRow(it, hideLast);
      else list = it.children;
      break;
    case "des":
      list = descendants(it);
      break;
    case "desOrSelf":
      list = [it, ...descendants(it)];
      break;
    case "par":
      list = it.kind === "trans" ? [it.owner.parent] : [it.parent];
      break;
    case "ancst":
    case "ancstOrSelf": {
      list = axis === "ancstOrSelf" ? [it] : [];
      for (let p = owner.parent; p; p = p.parent) list.push(p);
      break;
    }
    case "root": {
      let p = owner;
      while (p.parent) p = p.parent;
      list = [p];
      break;
    }
    case "followSib":
    case "precedSib": {
      const parent = owner.parent;
      if (!parent) return [];
      const row = siblingRow(parent, hideLast);
      const i = row.indexOf(it);
      list = axis === "followSib" ? row.slice(i + 1) : row.slice(0, Math.max(0, i));
      break;
    }
    case "none":
      return [];
    default:
      list = [it];
  }
  return list.filter((x) => matchType(x, type));
}
function select(it, el) {
  if (!it) return [];
  const axes = (el.attrs.axis || "self").split(/\s+/);
  const types = (el.attrs.ptType || "all").split(/\s+/);
  const sts = (el.attrs.st || "").split(/\s+/), cnts = (el.attrs.cnt || "").split(/\s+/), steps = (el.attrs.step || "").split(/\s+/);
  const hideLast = el.attrs.hideLastTrans !== "0" && el.attrs.hideLastTrans !== "false";
  let cur = [it];
  axes.forEach((axis, k) => {
    const next = [];
    for (const c of cur) next.push(...stepAxis(c, axis, types[k] || types[types.length - 1], hideLast));
    let list = next;
    const st = Number(sts[k] || 1), cnt = Number(cnts[k] || 0), step = Number(steps[k] || 1) || 1;
    if (st > 1 || st < 0 || cnt || step !== 1) {
      const out = [];
      let i = st < 0 ? list.length + st : st - 1;
      while (i >= 0 && i < list.length && (!cnt || out.length < cnt)) {
        out.push(list[i]);
        i += step;
      }
      list = out;
    }
    cur = list;
  });
  return cur;
}
function depthOf(it) {
  let d = 0;
  for (let p = it.kind === "trans" ? it.owner : it; p && p.parent; p = p.parent) d++;
  return d;
}
function maxDepth(it) {
  if (it.kind !== "node" || !it.children.length) return 0;
  return 1 + Math.max(...it.children.map(maxDepth));
}
function compare(a, op, b) {
  const na = Number(a), nb = Number(b);
  const num2 = a !== "" && b !== "" && Number.isFinite(na) && Number.isFinite(nb);
  const x = num2 ? na : String(a), y = num2 ? nb : String(b);
  switch (op) {
    case "equ":
      return x === y;
    case "neq":
      return x !== y;
    case "gt":
      return x > y;
    case "lt":
      return x < y;
    case "gte":
      return x >= y;
    case "lte":
      return x <= y;
    default:
      return false;
  }
}
var lnodeSeq = 0;
var LNode = class {
  constructor(name, data, parent) {
    this.id = ++lnodeSeq;
    this.name = name;
    this.data = data;
    this.parent = parent;
    this.alg = { type: "composite", params: {} };
    this.shape = null;
    this.presOf = null;
    this.constrs = [];
    this.rules = [];
    this.children = [];
    this.vars = parent ? { ...parent.vars } : {};
    this.styleLbl = "";
    this.box = { x: 0, y: 0, w: 0, h: 0 };
    this.fixed = {};
  }
};
var VAR_DEFAULTS = { dir: "norm", hierBranch: "std", bulletEnabled: "0", chMax: "-1", chPref: "-1", orgChart: "0", animOne: "one", animLvl: "none", resizeHandles: "rel" };
var Builder = class {
  constructor(dm, layoutDef) {
    this.dm = dm;
    this.named = /* @__PURE__ */ new Map();
    for (const f of layoutDef.find("dgm:forEach")) if (f.attrs.name) this.named.set(f.attrs.name, f);
    this.count = 0;
  }
  vars(el, ln2) {
    for (const v of el.children) ln2.vars[v.local] = v.attr("val", VAR_DEFAULTS[v.local] || "1");
  }
  presVars(ln2) {
    if (!ln2.data || !ln2.data.pt) return;
    const p = this.dm.pres.get(ln2.data.pt.id + "|" + ln2.name);
    const lv = p && p.prSet && p.prSet.child("dgm:presLayoutVars");
    if (lv) this.vars(lv, ln2);
    if (p && (p.pr.custScaleX || p.pr.custScaleY)) ln2.custScale = [Number(p.pr.custScaleX || 1e5) / 1e5, Number(p.pr.custScaleY || 1e5) / 1e5];
  }
  test(cond2, ln2) {
    const it = ln2.data;
    const f = cond2.attrs.func;
    let v;
    switch (f) {
      case "cnt":
        v = select(it, cond2).length;
        break;
      case "pos":
      case "revPos":
      case "posEven":
      case "posOdd": {
        const owner = it && (it.kind === "trans" ? it.owner : it);
        const sibs = owner && owner.parent ? owner.parent.children : [owner];
        const i = sibs.indexOf(owner) + 1;
        v = f === "pos" ? i : f === "revPos" ? sibs.length - i + 1 : f === "posEven" ? i % 2 === 0 ? 1 : 0 : i % 2 === 1 ? 1 : 0;
        break;
      }
      case "depth":
        v = it ? depthOf(it) : 0;
        break;
      case "maxDepth":
        v = it ? maxDepth(it) : 0;
        break;
      case "var":
        v = ln2.vars[cond2.attrs.arg] !== void 0 ? ln2.vars[cond2.attrs.arg] : VAR_DEFAULTS[cond2.attrs.arg] || "";
        break;
      default:
        v = 0;
    }
    return compare(v, cond2.attrs.op || "equ", cond2.attrs.val !== void 0 ? cond2.attrs.val : "");
  }
  /** Apply the content of a layoutNode-like element to ln. */
  content(el, ln2) {
    for (const c of el.children) {
      switch (c.local) {
        case "varLst":
          this.vars(c, ln2);
          this.presVars(ln2);
          break;
        // user settings win
        case "alg":
          ln2.alg = { type: c.attr("type", "composite"), params: Object.fromEntries(c.all("dgm:param").map((p) => [p.attrs.type, p.attrs.val])) };
          break;
        case "shape":
          ln2.shape = {
            type: c.attr("type", ""),
            rot: c.num("rot", 0),
            hideGeom: c.bool("hideGeom", false),
            zOrderOff: c.int("zOrderOff", 0),
            adj: c.child("dgm:adjLst") ? c.child("dgm:adjLst").all("dgm:adj").map((a) => [a.int("idx", 1), a.num("val", 0)]) : []
          };
          break;
        case "presOf":
          ln2.presOf = c;
          break;
        case "constrLst":
          ln2.constrs.push(...c.all("dgm:constr").map((k) => ({
            type: k.attrs.type,
            for: k.attr("for", "self"),
            forName: k.attrs.forName || "",
            ptType: k.attrs.ptType || "",
            refType: k.attr("refType", "none"),
            refFor: k.attr("refFor", "self"),
            refForName: k.attrs.refForName || "",
            refPtType: k.attrs.refPtType || "",
            op: k.attr("op", "none"),
            fact: k.num("fact", 1),
            val: k.num("val", 0),
            // op="equ" without a value or reference only asks for equal values.
            equal: k.attrs.op === "equ" && k.attrs.val === void 0 && !k.attrs.refType
          })));
          break;
        case "ruleLst":
          ln2.rules.push(...c.all("dgm:rule").map((r) => r.attrs));
          break;
        case "choose": {
          let done = false;
          for (const br of c.children) {
            if (br.local === "if" && !done && this.test(br, ln2)) {
              this.content(br, ln2);
              done = true;
            } else if (br.local === "else" && !done) {
              this.content(br, ln2);
              done = true;
            }
          }
          break;
        }
        case "forEach": {
          const def = c.attrs.ref ? this.named.get(c.attrs.ref) || c : c;
          for (const it of select(ln2.data, def)) {
            const saved = ln2.data;
            ln2.data = it;
            this.content(def, ln2);
            ln2.data = saved;
          }
          break;
        }
        case "layoutNode": {
          if (++this.count > 2e3) break;
          const k = new LNode(c.attr("name", ""), ln2.data, ln2);
          k.styleLbl = c.attr("styleLbl", "");
          k.chOrder = c.attr("chOrder", "b");
          this.presVars(k);
          this.content(c, k);
          ln2.children.push(k);
          break;
        }
        default:
          break;
      }
    }
  }
  build(layoutDef) {
    const top = layoutDef.child("dgm:layoutNode");
    const root = new LNode(top ? top.attr("name", "") : "", this.dm.doc, null);
    if (top) {
      this.presVars(root);
      this.content(top, root);
    }
    return root;
  }
};
var DIMENSIONS = /* @__PURE__ */ new Set([
  "w",
  "h",
  "l",
  "t",
  "r",
  "b",
  "ctrX",
  "ctrY",
  "wOff",
  "hOff",
  "sp",
  "sibSp",
  "secSibSp",
  "begPad",
  "endPad",
  "lMarg",
  "rMarg",
  "tMarg",
  "bMarg",
  "connDist",
  "diam",
  "bendDist",
  "stemThick",
  "alignOff",
  "hArH",
  "wArH",
  "userA",
  "userB"
]);
function nodeType(ln2) {
  return ln2.data ? ln2.data.type : "";
}
function applies(c, child) {
  if (c.forName && c.forName !== child.name) return false;
  if (c.ptType && !matchType(child.data, c.ptType)) return false;
  return true;
}
function constraintsFor(ln2, type) {
  const out = [];
  for (const c of ln2.constrs) if (c.type === type && c.for === "self") out.push([c, ln2]);
  if (ln2.parent) {
    for (const c of ln2.parent.constrs) if (c.type === type && (c.for === "ch" || c.for === "des") && applies(c, ln2)) out.push([c, ln2.parent]);
  }
  for (let a = ln2.parent && ln2.parent.parent; a; a = a.parent) {
    for (const c of a.constrs) if (c.type === type && c.for === "des" && applies(c, ln2)) out.push([c, a]);
  }
  return out;
}
function findDes(ln2, name, ptType) {
  for (const k of ln2.children) {
    if ((!name || k.name === name) && (!ptType || matchType(k.data, ptType))) return k;
    const d = findDes(k, name, ptType);
    if (d) return d;
  }
  return null;
}
function cval(ln2, type, seen = /* @__PURE__ */ new Set()) {
  if (ln2.fixed[type] !== void 0) return ln2.fixed[type];
  const key = ln2.id + ":" + type;
  if (seen.has(key)) return void 0;
  seen.add(key);
  let eq, lo = -Infinity, hi = Infinity;
  for (const [c, owner] of constraintsFor(ln2, type)) {
    if (c.equal) continue;
    const v = evalConstr(c, owner, ln2, seen);
    if (v === void 0 || !Number.isFinite(v)) continue;
    if (c.op === "lte") hi = Math.min(hi, v);
    else if (c.op === "gte") lo = Math.max(lo, v);
    else if (eq === void 0 && !(v === 0 && c.refType === "none" && (type === "w" || type === "h"))) eq = v;
  }
  seen.delete(key);
  if (eq === void 0) {
    if (hi < Infinity) eq = hi;
    else if (lo > -Infinity) eq = lo;
    else return void 0;
  }
  return Math.max(lo, Math.min(hi, eq));
}
function evalConstr(c, owner, target, seen) {
  const dim = DIMENSIONS.has(c.type);
  if (c.refType === "none") return c.val * (dim ? MM : 1);
  let ref;
  let refNode = owner;
  if (c.refFor === "ch") refNode = owner.children.find((k) => (!c.refForName || k.name === c.refForName) && (!c.refPtType || matchType(k.data, c.refPtType)));
  else if (c.refFor === "des") refNode = findDes(owner, c.refForName, c.refPtType);
  if (!refNode) return c.val ? c.val * (dim ? MM : 1) : void 0;
  if (c.refType === "w" || c.refType === "h") {
    ref = refNode === owner && refNode !== target && (owner.box.w || owner.box.h) ? owner.box[c.refType] : sizeOf(refNode, c.refType, seen);
  } else {
    ref = cval(refNode, c.refType, seen);
    if (ref === void 0) ref = DEFAULTS[c.refType];
    if (ref !== void 0 && dim && !DIMENSIONS.has(c.refType)) ref *= PT;
  }
  if (ref === void 0 || !Number.isFinite(ref)) return void 0;
  return ref * c.fact;
}
var DEFAULTS = { primFontSz: 65, secFontSz: 65 * 0.78 };
function sizeOf(ln2, dim, seen = /* @__PURE__ */ new Set()) {
  const v = cval(ln2, dim, seen);
  if (v !== void 0 && Number.isFinite(v)) return v;
  if (ln2.box[dim]) return ln2.box[dim];
  return ln2.parent ? ln2.parent.box[dim] : 0;
}
function visibleKids(ln2) {
  return ln2.children;
}
function place(ln2, x, y, w, h) {
  ln2.box = { x, y, w: Math.max(0, w), h: Math.max(0, h) };
}
function layoutComposite(ln2) {
  for (const k of visibleKids(ln2)) {
    const g = (t2) => {
      const v = cval(k, t2);
      return v !== void 0 && Number.isFinite(v) ? v : void 0;
    };
    let w = g("w"), h = g("h");
    const l = g("l"), t = g("t"), r = g("r"), b = g("b"), cx = g("ctrX"), cy = g("ctrY");
    if (w === void 0) w = l !== void 0 && r !== void 0 ? r - l : ln2.box.w;
    if (h === void 0) h = t !== void 0 && b !== void 0 ? b - t : ln2.box.h;
    const x = l !== void 0 ? l : r !== void 0 ? r - w : cx !== void 0 ? cx - w / 2 : 0;
    const y = t !== void 0 ? t : b !== void 0 ? b - h : cy !== void 0 ? cy - h / 2 : 0;
    k.fixed.w = w;
    k.fixed.h = h;
    place(k, ln2.box.x + x, ln2.box.y + y, w, h);
  }
  fitChildren(ln2);
}
function fitChildren(ln2) {
  const kids = ln2.children;
  if (!kids.length) return;
  const x0 = Math.min(...kids.map((k) => k.box.x)), y0 = Math.min(...kids.map((k) => k.box.y));
  const x1 = Math.max(...kids.map((k) => k.box.x + k.box.w)), y1 = Math.max(...kids.map((k) => k.box.y + k.box.h));
  const s = Math.min(1, ln2.box.w / Math.max(1e-6, x1 - Math.min(x0, ln2.box.x)), ln2.box.h / Math.max(1e-6, y1 - Math.min(y0, ln2.box.y)));
  if (s >= 0.999 || !(s > 0)) return;
  for (const k of kids) {
    k.box = { x: ln2.box.x + (k.box.x - ln2.box.x) * s, y: ln2.box.y + (k.box.y - ln2.box.y) * s, w: k.box.w * s, h: k.box.h * s };
    k.fixed.w = k.box.w;
    k.fixed.h = k.box.h;
  }
}
function isEmpty(ln2) {
  if (ln2.emptyCache !== void 0) return ln2.emptyCache;
  const drawn = ln2.shape && ln2.shape.type && ln2.shape.type !== "none" && !ln2.shape.hideGeom;
  const text = ln2.alg.type === "tx" && textOf(ln2).length > 0;
  ln2.emptyCache = ln2.alg.type !== "sp" && !drawn && !text && ln2.children.every(isEmpty);
  return ln2.emptyCache;
}
function layoutLin(ln2) {
  const p = ln2.alg.params;
  const dir = p.linDir || "fromL";
  const horiz = dir === "fromL" || dir === "fromR";
  const rev = dir === "fromR" || dir === "fromB";
  const kids = visibleKids(ln2);
  if (!kids.length) return;
  const along = horiz ? "w" : "h", across = horiz ? "h" : "w";
  const A = ln2.box[along], C = ln2.box[across];
  const sp = cval(ln2, "sp") || 0;
  const beg = cval(ln2, "begPad") || 0, end = cval(ln2, "endPad") || 0;
  let sizes = kids.map((k) => isEmpty(k) ? 0 : sizeOf(k, along));
  const total = sizes.reduce((a, b) => a + b, 0) + sp * (kids.length - 1) + beg + end;
  const s = total > 0 ? Math.min(1, A / total) : 1;
  sizes = sizes.map((v) => v * s);
  kids.forEach((k, i) => {
    k.fixed[along] = sizes[i];
  });
  const crossSizes = kids.map((k) => Math.min(C, sizeOf(k, across)));
  const used = sizes.reduce((a, b) => a + b, 0) + (sp * (kids.length - 1) + beg + end) * s;
  let pos = (A - used) / 2 + beg * s;
  const align = horiz ? p.nodeVertAlign || "mid" : p.nodeHorzAlign || "ctr";
  kids.forEach((k, i) => {
    const a = sizes[i], c = crossSizes[i];
    const off = align === "t" || align === "l" ? 0 : align === "b" || align === "r" ? C - c : (C - c) / 2;
    const at = rev ? A - pos - a : pos;
    if (horiz) place(k, ln2.box.x + at, ln2.box.y + off, a, c);
    else place(k, ln2.box.x + off, ln2.box.y + at, c, a);
    k.fixed[across] = c;
    pos += a + sp * s;
  });
}
function layoutSnake(ln2) {
  const p = ln2.alg.params;
  const kids = visibleKids(ln2);
  const nodes = kids.filter((k) => k.alg.type !== "sp" && nodeType(k) !== "sibTrans");
  const n = nodes.length;
  if (!n) return;
  const W = ln2.box.w, H = ln2.box.h;
  const nw = sizeOf(nodes[0], "w"), nh = sizeOf(nodes[0], "h");
  let sp = cval(ln2, "sp");
  if (sp === void 0) sp = 0;
  const vertical = p.flowDir === "column";
  let best = { s: 0, cols: 1 };
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const c = vertical ? rows : cols, r = vertical ? cols : rows;
    const s2 = Math.min(W / (c * nw + (c - 1) * sp), H / (r * nh + (r - 1) * sp));
    if (s2 > best.s + 1e-9) best = { s: s2, cols };
  }
  const s = best.s;
  const rowsN = Math.ceil(n / best.cols);
  const cw = nw * s, ch = nh * s, gap = sp * s;
  const gridW = (vertical ? rowsN : best.cols) * cw + ((vertical ? rowsN : best.cols) - 1) * gap;
  const gridH = (vertical ? best.cols : rowsN) * ch + ((vertical ? best.cols : rowsN) - 1) * gap;
  const ox = ln2.box.x + (W - gridW) / 2, oy = ln2.box.y + (H - gridH) / 2;
  const fromRight = (p.grDir || "tL").endsWith("R"), fromBottom = (p.grDir || "tL").startsWith("b");
  const snake = p.contDir === "revDir";
  nodes.forEach((k, i) => {
    let line = Math.floor(i / best.cols), pos = i % best.cols;
    const inLine = Math.min(best.cols, n - line * best.cols);
    if (snake && line % 2 === 1) pos = inLine - 1 - pos;
    const shift = p.off === "off" ? 0 : (best.cols - inLine) * ((vertical ? ch : cw) + gap) / 2;
    let col = pos, row = line;
    if (vertical) {
      col = line;
      row = pos;
    }
    let x = vertical ? col * (cw + gap) : col * (cw + gap) + shift;
    let y = vertical ? row * (ch + gap) + shift : row * (ch + gap);
    if (fromRight) x = gridW - x - cw;
    if (fromBottom) y = gridH - y - ch;
    k.fixed.w = cw;
    k.fixed.h = ch;
    place(k, ox + x, oy + y, cw, ch);
  });
  const others = kids.filter((k) => !nodes.includes(k));
  others.forEach((k, i) => {
    const a = nodes[i], b = nodes[i + 1];
    if (!a || !b || k.alg.type === "sp") {
      place(k, 0, 0, 0, 0);
      return;
    }
    connectBetween(k, a.box, b.box);
  });
}
function connectBetween(k, a, b) {
  const ax = a.x + a.w / 2, ay = a.y + a.h / 2, bx = b.x + b.w / 2, by = b.y + b.h / 2;
  const horiz = Math.abs(bx - ax) >= Math.abs(by - ay);
  const gap = horiz ? Math.abs(bx - ax) - (a.w + b.w) / 2 : Math.abs(by - ay) - (a.h + b.h) / 2;
  const len = Math.max(2, gap * 0.6);
  const th = Math.max(2, Math.min(len * 0.8, (horiz ? a.h : a.w) * 0.3));
  k.rot = Math.atan2(by - ay, bx - ax) * 180 / Math.PI;
  const mx = (ax + bx) / 2 + (horiz ? (a.w - b.w) / 4 * Math.sign(bx - ax) : 0);
  const my = (ay + by) / 2 + (horiz ? 0 : (a.h - b.h) / 4 * Math.sign(by - ay));
  k.fixed.w = len;
  k.fixed.h = th;
  place(k, mx - len / 2, my - th / 2, len, th);
}
function layoutCycle(ln2) {
  const p = ln2.alg.params;
  const kids = visibleKids(ln2);
  let nodes = kids.filter((k) => k.alg.type !== "conn" && k.alg.type !== "sp" && nodeType(k) !== "sibTrans");
  const conns = kids.filter((k) => !nodes.includes(k));
  const W = ln2.box.w, H = ln2.box.h;
  const cx = ln2.box.x + W / 2, cy = ln2.box.y + H / 2;
  let center = null;
  if (p.ctrShpMap === "fNode" && nodes.length) {
    center = nodes[0];
    nodes = nodes.slice(1);
  }
  const n = nodes.length;
  if (!n && !center) return;
  const st = Number(p.stAng || 0), span = Number(p.spanAng || 360);
  const nw = n ? sizeOf(nodes[0], "w") : 0, nh = n ? sizeOf(nodes[0], "h") : 0;
  const step = n > 1 ? span >= 360 ? 360 / n : span / (n - 1) : 0;
  let size = Math.max(nw, nh);
  let r = Math.min(W, H) / 2 - size / 2;
  if (n > 1) {
    const chord = 2 * r * Math.sin(Math.PI * step / 360);
    if (chord < size * 1.1) {
      const k = Math.min(W, H) / 2 / (size / 2 + size * 1.1 / (2 * Math.sin(Math.PI * step / 360)));
      size *= k;
      r = Math.min(W, H) / 2 - size / 2;
    }
  }
  const sw = nw ? size * nw / Math.max(nw, nh) : 0, sh = nh ? size * nh / Math.max(nw, nh) : 0;
  const centers = [];
  nodes.forEach((k, i) => {
    const a = (st + i * step) * Math.PI / 180;
    const x = cx + r * Math.sin(a), y = cy - r * Math.cos(a);
    centers.push([x, y, a]);
    k.fixed.w = sw;
    k.fixed.h = sh;
    place(k, x - sw / 2, y - sh / 2, sw, sh);
  });
  if (center) {
    const cs = Math.max(0, r * 2 - size) * 0.9;
    center.fixed.w = cs;
    center.fixed.h = cs;
    place(center, cx - cs / 2, cy - cs / 2, cs, cs);
  }
  conns.forEach((k, i) => {
    if (i >= centers.length || i === centers.length - 1 && span < 360) {
      place(k, 0, 0, 0, 0);
      return;
    }
    const [x0, y0, a0] = centers[i];
    const [x1, y1] = centers[(i + 1) % centers.length];
    void a0;
    const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
    const dist = Math.hypot(x1 - x0, y1 - y0);
    const len = Math.max(0, dist - size) * 0.6;
    const th = Math.min(len * 0.6, size * 0.25);
    k.rot = Math.atan2(y1 - y0, x1 - x0) * 180 / Math.PI;
    k.fixed.w = len;
    k.fixed.h = th;
    place(k, mx - len / 2, my - th / 2, len, th);
  });
}
function layoutPyra(ln2) {
  const p = ln2.alg.params;
  const kids = visibleKids(ln2).filter((k) => k.alg.type !== "sp" && nodeType(k) !== "sibTrans");
  const n = kids.length;
  if (!n) return;
  const W = ln2.box.w, H = ln2.box.h;
  const h = H / n;
  const lvlName = p.pyraLvlNode || "level";
  const acct = /* @__PURE__ */ new Set([p.pyraAcctBkgdNode || "acctBkgd", p.pyraAcctTxNode || "acctTx"]);
  kids.forEach((k, i) => {
    const y = ln2.box.y + i * h;
    const bottom = W * (i + 1) / n, mid = W * (i + 0.5) / n;
    place(k, ln2.box.x, y, W, h);
    k.childrenPlaced = true;
    const shapes = k.children.length ? k.children : [k];
    for (const c of shapes) {
      if (acct.has(c.name)) {
        place(c, 0, 0, 0, 0);
        continue;
      }
      const isLevel = c.name === lvlName || c.shape && c.shape.type === "trapezoid";
      const w = isLevel ? bottom : mid;
      place(c, ln2.box.x + (W - w) / 2, y, w, h);
      c.fixed.w = w;
      c.fixed.h = h;
      if (isLevel) c.pyraInset = W / (2 * n);
    }
  });
}
var isHier = (k) => k.alg.type === "hierRoot" || k.alg.type === "hierChild";
function hierParts(ln2) {
  const kids = ln2.children.filter((k) => k.alg.type !== "conn" && k.alg.type !== "sp");
  const comp = kids.find((k) => !isHier(k));
  const asst = (k) => k.children.some((c) => c.data && c.data.type === "asst");
  const subs = kids.filter((k) => k.alg.type === "hierChild").sort((a, b) => (asst(b) ? 1 : 0) - (asst(a) ? 1 : 0));
  return { comp, subs };
}
function hierNat(ln2) {
  var _a, _b;
  if (ln2.nat) return ln2.nat;
  let nat;
  if (ln2.alg.type === "hierRoot") {
    const { comp, subs } = hierParts(ln2);
    const r = comp ? hierNat(comp) : { w: 0, h: 0 };
    let w = r.w, h = r.h;
    const sp = (_a = cval(ln2, "sp")) != null ? _a : r.h * 0.4;
    for (const c of subs) {
      const m = hierNat(c);
      if (!m.w && !m.h) continue;
      const hang = (c.alg.params.linDir || "fromL") === "fromT";
      w = Math.max(w, hang ? r.w * 0.3 + m.w : m.w);
      h += sp + m.h;
    }
    nat = { w, h, sp };
  } else if (ln2.alg.type === "hierChild") {
    const items = ln2.children.filter((k) => k.alg.type === "hierRoot").map(hierNat).filter((m) => m.w || m.h);
    const horiz = !["fromT", "fromB"].includes(ln2.alg.params.linDir || "fromL");
    const sib = (_b = cval(ln2, "sibSp")) != null ? _b : items.length ? (horiz ? items[0].w : items[0].h) * 0.2 : 0;
    if (!items.length) nat = { w: 0, h: 0, sib };
    else if (horiz) nat = { w: items.reduce((a, m) => a + m.w, 0) + sib * (items.length - 1), h: Math.max(...items.map((m) => m.h)), sib };
    else nat = { w: Math.max(...items.map((m) => m.w)), h: items.reduce((a, m) => a + m.h, 0) + sib / 2 * (items.length - 1), sib: sib / 2 };
  } else {
    const w = cval(ln2, "w"), h = cval(ln2, "h");
    nat = { w: Number.isFinite(w) && w > 0 ? w : 100, h: Number.isFinite(h) && h > 0 ? h : 60 };
    const cs = [ln2, ...ln2.children].find((k) => k.custScale);
    if (cs) nat = { w: nat.w * cs.custScale[0], h: nat.h * cs.custScale[1] };
  }
  ln2.nat = nat;
  return nat;
}
function hierPlace(ln2, x, y, s) {
  const m = hierNat(ln2);
  place(ln2, x, y, m.w * s, m.h * s);
  if (ln2.alg.type === "hierRoot") {
    const { comp, subs } = hierParts(ln2);
    const r = comp ? hierNat(comp) : { w: 0, h: 0 };
    const align = ln2.alg.params.hierAlign || "tCtrCh";
    let yy = y + (r.h + m.sp) * s;
    if (comp) {
      const cx = align === "tL" || align === "lT" ? x : align === "tR" ? x + (m.w - r.w) * s : x + (m.w - r.w) * s / 2;
      place(comp, cx, y, r.w * s, r.h * s);
      comp.fixed.w = r.w * s;
      comp.fixed.h = r.h * s;
      layout(comp);
    }
    for (const c of subs) {
      const cm = hierNat(c);
      if (!cm.w && !cm.h) {
        place(c, 0, 0, 0, 0);
        continue;
      }
      const hang = (c.alg.params.linDir || "fromL") === "fromT";
      const cx = hang ? x + r.w * 0.3 * s : x + (m.w - cm.w) * s / 2;
      hierPlace(c, cx, yy, s);
      c.parentComp = comp;
      yy += (cm.h + m.sp) * s;
    }
    return;
  }
  if (ln2.alg.type === "hierChild") {
    const horiz = !["fromT", "fromB"].includes(ln2.alg.params.linDir || "fromL");
    let pos = 0;
    let lastConn = null;
    for (const k of ln2.children) {
      if (k.alg.type === "conn") {
        lastConn = k;
        place(k, 0, 0, 0, 0);
        continue;
      }
      if (k.alg.type !== "hierRoot") {
        place(k, 0, 0, 0, 0);
        continue;
      }
      const km = hierNat(k);
      if (!km.w && !km.h) continue;
      if (horiz) hierPlace(k, x + pos * s, y, s);
      else hierPlace(k, x, y + pos * s, s);
      pos += (horiz ? km.w : km.h) + m.sib;
      if (lastConn) {
        lastConn.connTo = k;
        lastConn.connHang = !horiz;
        lastConn.connOwner = ln2;
        lastConn = null;
      }
    }
    return;
  }
  ln2.fixed.w = m.w * s;
  ln2.fixed.h = m.h * s;
  layout(ln2);
}
function hierConnectors(ln2) {
  for (const k of ln2.children) hierConnectors(k);
  if (!ln2.connTo || !ln2.connOwner || !ln2.connOwner.parentComp) return;
  const p = ln2.connOwner.parentComp.box;
  const { comp } = hierParts(ln2.connTo);
  if (!comp) return;
  const c = comp.box;
  let pts;
  if (ln2.connHang) {
    const vx = p.x + Math.min(p.w * 0.15, (c.x - p.x) / 2);
    pts = [[vx, p.y + p.h], [vx, c.y + c.h / 2], [c.x, c.y + c.h / 2]];
  } else {
    const my = (p.y + p.h + c.y) / 2;
    pts = [[p.x + p.w / 2, p.y + p.h], [p.x + p.w / 2, my], [c.x + c.w / 2, my], [c.x + c.w / 2, c.y]];
  }
  const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
  const bx = Math.min(...xs), by = Math.min(...ys);
  place(ln2, bx, by, Math.max(...xs) - bx, Math.max(...ys) - by);
  ln2.connPath = pts.map(([px, py]) => [px - bx, py - by]);
}
function layoutHier(ln2) {
  const m = hierNat(ln2);
  const s = Math.min(ln2.box.w / Math.max(1e-6, m.w), ln2.box.h / Math.max(1e-6, m.h));
  const box = { ...ln2.box };
  hierPlace(ln2, box.x + (box.w - m.w * s) / 2, box.y + (box.h - m.h * s) / 2, s);
  hierConnectors(ln2);
}
function layout(ln2) {
  if (ln2.childrenPlaced) {
    for (const k of ln2.children) layout(k);
    return;
  }
  switch (ln2.alg.type) {
    case "lin":
      layoutLin(ln2);
      break;
    case "snake":
      layoutSnake(ln2);
      break;
    case "cycle":
      layoutCycle(ln2);
      break;
    case "pyra":
      layoutPyra(ln2);
      break;
    case "hierRoot":
    case "hierChild":
      layoutHier(ln2);
      return;
    // places the whole subtree
    case "tx":
    case "sp":
    case "conn":
      break;
    default:
      layoutComposite(ln2);
  }
  for (const k of ln2.children) if (!(k.alg.type === "hierRoot" || k.alg.type === "hierChild") || k.box.w) layout(k);
}
function styleLabel(ln2, dm) {
  const p = ln2.data && ln2.data.pt ? dm.pres.get(ln2.data.pt.id + "|" + ln2.name) : null;
  return {
    lbl: p && p.pr.presStyleLbl || ln2.styleLbl || (ln2.alg.type === "conn" ? "sibTrans2D1" : "node1"),
    idx: p && p.pr.presStyleIdx !== void 0 ? Number(p.pr.presStyleIdx) : null,
    cnt: p && p.pr.presStyleCnt !== void 0 ? Number(p.pr.presStyleCnt) : null,
    pres: p
  };
}
function toHsl({ r, g, b }) {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min, sat = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, sat, l];
}
function fromHsl(h, sat, l) {
  const k = (n) => (n + h / 30) % 12, a = sat * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0), f(8), f(4)].map((v) => Math.round(v * 255));
}
function pickColor(list, idx, cnt, ctx) {
  var _a, _b, _c;
  if (!list) return null;
  const cols = list.children.filter((c) => /Clr$/.test(c.local));
  if (!cols.length) return null;
  const meth = list.attr("meth", "span");
  if (meth === "span" && cols.length > 1) {
    const a = ctx.color(cols[0]), b = ctx.color(cols[cols.length - 1]);
    if (a && b) {
      const t = cnt > 1 ? Math.max(0, Math.min(1, idx / (cnt - 1))) : 0;
      const [h0, s0, l0] = toHsl(a), [h1, s1, l1] = toHsl(b);
      let dh = h1 - h0;
      if (list.attr("hueDir", "cw") === "cw") {
        if (dh < 0) dh += 360;
      } else if (dh > 0) dh -= 360;
      const rgb2 = fromHsl((h0 + dh * t + 360) % 360, s0 + (s1 - s0) * t, l0 + (l1 - l0) * t);
      const hex = rgb2.map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase();
      const alpha = ((_a = a.a) != null ? _a : 1) + (((_b = b.a) != null ? _b : 1) - ((_c = a.a) != null ? _c : 1)) * t;
      return node("a:srgbClr", { val: hex }, alpha < 1 ? [node("a:alpha", { val: String(Math.round(alpha * 1e5)) })] : []);
    }
  }
  return clone(cols[(meth === "span" ? Math.min(idx, cols.length - 1) : idx) % cols.length]);
}
function findLbl(root, name) {
  if (!root) return null;
  for (const l of root.all("dgm:styleLbl")) if (l.attrs.name === name) return l;
  return null;
}
var FILLS = /* @__PURE__ */ new Set(["noFill", "solidFill", "gradFill", "blipFill", "pattFill", "grpFill"]);
function setProp(kids, c) {
  const same = (k) => k.local === c.local || FILLS.has(k.local) && FILLS.has(c.local);
  const i = kids.findIndex(same);
  if (i >= 0) kids[i] = c;
  else kids.push(c);
}
function textOf(ln2) {
  if (!ln2.presOf || !ln2.data || ln2.alg.type !== "tx") return [];
  const items = select(ln2.data, ln2.presOf);
  const out = [];
  const base = depthOf(ln2.data);
  const first = items.length ? depthOf(items[0]) - base : 0;
  const stBullet = Number(ln2.alg.params.stBulletLvl || 0);
  for (const it of items) {
    const t = it.pt && it.pt.t;
    if (!t) continue;
    const lvl = Math.max(0, depthOf(it) - base - first);
    for (const p of t.all("a:p")) out.push({ p, lvl, bullet: (stBullet ? lvl + first >= stBullet : lvl > 0) && ln2.vars.bulletEnabled !== "0" });
  }
  return out;
}
function fitFont(lines, w, h, max, min) {
  const words = lines.map(({ p, lvl }) => ({ text: p.textContent(), lvl }));
  if (!words.some((l) => l.text.trim())) return max;
  for (let sz = max; sz >= min; sz -= sz > 20 ? 1 : 0.5) {
    const px = sz * PT;
    let total = 0;
    let ok = true;
    for (const l of words) {
      const fs = l.lvl ? px * 0.78 : px;
      const avail = Math.max(1, w - (l.lvl ? fs * 1.2 : 0));
      let lineW = 0, count = 1;
      for (const word of l.text.split(/\s+/)) {
        const ww = word.length * fs * 0.58;
        if (ww > avail) ok = false;
        if (lineW && lineW + fs * 0.25 + ww > avail) {
          count++;
          lineW = ww;
        } else lineW += (lineW ? fs * 0.25 : 0) + ww;
      }
      total += count * fs * 1.2;
    }
    if (ok && total <= h) return sz;
  }
  return min;
}
var SHAPE_ALIAS = { conn: "rightArrow", none: "", "": "" };
function adjNodes(prst, adj) {
  if (!adj.length) return [];
  const single = adj.length === 1 && ["roundRect", "snip1Rect", "round1Rect", "octagon", "plaque", "can", "cube", "bevel", "donut", "foldedCorner", "frame", "hexagon", "chevron", "homePlate", "parallelogram", "trapezoid", "triangle", "plus", "sun", "moon", "smileyFace", "teardrop", "flowChartOffpageConnector"].includes(prst);
  return adj.map(([i, v]) => node("a:gd", { name: single && i === 1 ? "adj" : "adj" + i, fmla: "val " + Math.round(v * 1e5) }));
}
function layoutDiagram(parts, w, h, ctx) {
  if (!parts.data || !parts.layout) return null;
  const dm = parseDataModel(parts.data);
  if (!dm.doc) return null;
  const def = parts.layout.name.endsWith("layoutDef") ? parts.layout : parts.layout.first("dgm:layoutDef");
  if (!def) return null;
  const root = new Builder(dm, def).build(def);
  place(root, 0, 0, w, h);
  layout(root);
  const shapes = [];
  const walk = (ln2) => {
    var _a;
    if (ln2.box.w > 0.5 || ln2.box.h > 0.5 || ln2.connPath) {
      const type = ln2.shape ? (_a = SHAPE_ALIAS[ln2.shape.type]) != null ? _a : ln2.shape.type : "";
      const lines = textOf(ln2);
      if (type && !ln2.shape.hideGeom || lines.length) shapes.push({ ln: ln2, type, lines });
    }
    for (const k of ln2.children) walk(k);
  };
  walk(root);
  const fonts = /* @__PURE__ */ new Map();
  for (const s of shapes) {
    if (!s.lines.length) continue;
    const prim = cval(s.ln, "primFontSz") || 65;
    const rule = s.ln.rules.find((r) => r.type === "primFontSz");
    const min = rule && Number.isFinite(Number(rule.val)) ? Number(rule.val) : 5;
    const marg = 0.3 * prim * PT * 0.2;
    const size = fitFont(s.lines, s.ln.box.w - 2 * marg, s.ln.box.h - 2 * marg, prim, Math.min(min, prim));
    fonts.set(s.ln.name, Math.min(fonts.has(s.ln.name) ? fonts.get(s.ln.name) : Infinity, size));
  }
  const counts = /* @__PURE__ */ new Map();
  for (const s of shapes) counts.set(s.ln.name, (counts.get(s.ln.name) || 0) + 1);
  const seen = /* @__PURE__ */ new Map();
  const tree = node("dsp:spTree", {}, [node("dsp:nvGrpSpPr", {}, [node("dsp:cNvPr", { id: "0", name: "" }), node("dsp:cNvGrpSpPr")]), node("dsp:grpSpPr")]);
  let id = 1;
  for (const s of shapes) {
    const { ln: ln2 } = s;
    const st = styleLabel(ln2, dm);
    const order = seen.get(ln2.name) || 0;
    seen.set(ln2.name, order + 1);
    const idx = st.idx !== null ? st.idx : order;
    const cnt = st.cnt !== null ? st.cnt : counts.get(ln2.name);
    const colors = findLbl(parts.colors, st.lbl);
    const quick = findLbl(parts.style, st.lbl);
    const fillClr = colors && pickColor(colors.child("dgm:fillClrLst"), idx, cnt, ctx);
    const linClr = colors && pickColor(colors.child("dgm:linClrLst"), idx, cnt, ctx);
    const txClr = colors && pickColor(colors.child("dgm:txFillClrLst"), idx, cnt, ctx);
    const qs = quick && quick.child("dgm:style");
    const ref = (name, clr2, def2) => {
      const q = qs && qs.child("a:" + name);
      const n = node("a:" + name, { idx: q ? q.attr("idx", def2) : def2 });
      const c = clr2 || (q && q.children[0] ? clone(q.children[0]) : null);
      if (c) {
        c.parent = n;
        n.children.push(c);
      }
      return n;
    };
    const style = node("dsp:style", {}, [ref("lnRef", linClr, "2"), ref("fillRef", fillClr, "1"), ref("effectRef", null, "0"), ref("fontRef", txClr, "minor")]);
    if (style.children[3]) style.children[3].attrs.idx = qs && qs.child("a:fontRef") && qs.child("a:fontRef").attrs.idx || "minor";
    const b = ln2.box;
    const rot = (ln2.shape ? ln2.shape.rot : 0) + (ln2.rot || 0);
    const quarter = !ln2.rot && Math.abs((rot % 180 + 180) % 180 - 90) < 1;
    const fw = quarter ? b.h : b.w, fh = quarter ? b.w : b.h;
    const fx = b.x + (b.w - fw) / 2, fy = b.y + (b.h - fh) / 2;
    const emu = (v) => String(Math.round(v * EMU));
    const xfrm = node("a:xfrm", rot ? { rot: String(Math.round(rot * 6e4)) } : {}, [
      node("a:off", { x: emu(fx), y: emu(fy) }),
      node("a:ext", { cx: emu(fw), cy: emu(fh) })
    ]);
    const upright = rot && s.lines.length && (ln2.alg.params.autoTxRot || "upr") !== "none";
    const txXfrm = upright ? node("dsp:txXfrm", { rot: String(Math.round(-rot * 6e4)) }, [node("a:off", { x: emu(b.x), y: emu(b.y) }), node("a:ext", { cx: emu(b.w), cy: emu(b.h) })]) : null;
    const spKids = [xfrm];
    let prst = s.type && !ln2.shape.hideGeom ? s.type : "rect";
    if (ln2.connPath) prst = "";
    if (ln2.pyraInset !== void 0 && prst === "trapezoid") {
      ln2.shape.adj = [[1, ln2.pyraInset / Math.max(1e-6, Math.min(b.w, b.h))]];
    }
    if (ln2.connPath) {
      const w2 = Math.max(1, Math.round(b.w * EMU)), hh = Math.max(1, Math.round(b.h * EMU));
      const pt = ([px, py]) => node("a:pt", { x: String(Math.round(px * EMU)), y: String(Math.round(py * EMU)) });
      spKids.push(node("a:custGeom", {}, [
        node("a:avLst"),
        node("a:gdLst"),
        node("a:ahLst"),
        node("a:cxnLst"),
        node("a:rect", { l: "0", t: "0", r: "r", b: "b" }),
        node("a:pathLst", {}, [node("a:path", { w: String(w2), h: String(hh), fill: "none" }, [node("a:moveTo", {}, [pt(ln2.connPath[0])]), ...ln2.connPath.slice(1).map((q) => node("a:lnTo", {}, [pt(q)]))])])
      ]));
      spKids.push(node("a:noFill"));
    } else spKids.push(node("a:prstGeom", { prst }, [node("a:avLst", {}, ln2.shape ? adjNodes(prst, ln2.shape.adj) : [])]));
    const hidden = !s.type || ln2.shape.hideGeom;
    if (hidden) spKids.push(node("a:noFill"), node("a:ln", {}, [node("a:noFill")]));
    const own = !hidden && ln2.presOf && ln2.data && ln2.data.pt && select(ln2.data, ln2.presOf).includes(ln2.data) ? ln2.data.pt.spPr : null;
    for (const custom of [own, st.pres && st.pres.spPr]) {
      if (custom) {
        for (const c of custom.children) if (c.local !== "xfrm" && !/Geom$/.test(c.local)) setProp(spKids, clone(c));
      }
    }
    const spPr2 = node("dsp:spPr", {}, spKids);
    let txBody = null;
    if (s.lines.length) {
      const size = fonts.get(ln2.name) || 18;
      const marg = Math.round(size * 0.3 * 0.25 * 12700);
      const listed = s.lines.some((l) => l.bullet);
      const para = s.lines.map(({ p, lvl, bullet }) => {
        const c = clone(p);
        let pPr = c.child("a:pPr");
        if (!pPr) {
          pPr = node("a:pPr");
          pPr.parent = c;
          c.children.unshift(pPr);
        }
        const ta = ln2.alg.params.parTxLTRAlign;
        if (pPr.attrs.algn === void 0) pPr.attrs.algn = listed ? "l" : ta === "l" ? "l" : ta === "r" ? "r" : "ctr";
        if (lvl) pPr.attrs.lvl = String(Math.min(8, lvl));
        if (bullet) {
          pPr.attrs.marL = String(Math.round((lvl + 1) * size * 0.75 * 12700));
          pPr.attrs.indent = String(Math.round(-size * 0.75 * 12700));
          if (!pPr.child("a:buChar")) {
            const bu = node("a:buChar", { char: "\u2022" });
            bu.parent = pPr;
            pPr.children.push(bu);
          }
        }
        const fsz = String(Math.round((lvl ? size * 0.78 : size) * 100));
        for (const r of c.all("a:r")) {
          let rPr = r.child("a:rPr");
          if (!rPr) {
            rPr = node("a:rPr");
            rPr.parent = r;
            r.children.unshift(rPr);
          }
          if (rPr.attrs.sz === void 0) rPr.attrs.sz = fsz;
        }
        let end = c.child("a:endParaRPr");
        if (!end) {
          end = node("a:endParaRPr");
          end.parent = c;
          c.children.push(end);
        }
        if (end.attrs.sz === void 0) end.attrs.sz = fsz;
        return c;
      });
      const anchor = ln2.alg.params.txAnchorVert === "t" ? "t" : ln2.alg.params.txAnchorVert === "b" ? "b" : "ctr";
      txBody = node("dsp:txBody", {}, [
        node("a:bodyPr", { wrap: "square", lIns: String(marg), tIns: String(marg), rIns: String(marg), bIns: String(marg), anchor, anchorCtr: "0", spcCol: "0" }, [node("a:noAutofit")]),
        node("a:lstStyle"),
        ...para
      ]);
    }
    const sp = node("dsp:sp", { modelId: ln2.data && ln2.data.pt ? ln2.data.pt.id : String(id) }, [
      node("dsp:nvSpPr", {}, [node("dsp:cNvPr", { id: String(id++), name: ln2.name }), node("dsp:cNvSpPr")]),
      spPr2,
      style,
      txBody,
      txXfrm
    ]);
    tree.children.push(sp);
    sp.parent = tree;
  }
  return tree;
}

// src/pptx/slide.js
var SUPPORTED_MC = /* @__PURE__ */ new Set(["p14", "p15", "p159", "p1510", "p1710", "a14", "a15", "a16", "a1611", "asvg", "adec", "c14", "c15", "c16", "c16r3", "p188", "thm15", "v", "o", "cx", "aink", "am3d", "pc", "ac"]);
function chooseAlternate(node2, prefer = {}) {
  for (const ch of node2.all("mc:Choice")) {
    const req = (ch.attrs.Requires || "").split(/\s+/).filter(Boolean);
    if (!req.every((r) => SUPPORTED_MC.has(r))) continue;
    if (req.includes("a14") && ch.first("a14:m")) continue;
    if (req.includes("am3d") && !prefer.model3d) continue;
    if (req.includes("aink") && !prefer.ink) continue;
    if (req.includes("cx") && prefer.chartex === false) continue;
    return ch.children;
  }
  const fb = node2.child("mc:Fallback");
  return fb ? fb.children : [];
}
function pc(node2, local) {
  if (!node2) return null;
  for (const c of node2.children) {
    if (c.local === local && (c.name[0] === "p" || c.name.startsWith("dsp:") || c.name.startsWith("a:"))) return c;
  }
  return null;
}
function parseXfrm(x) {
  if (!x) return null;
  const off = x.child("a:off");
  const ext = x.child("a:ext");
  const chOff = x.child("a:chOff");
  const chExt = x.child("a:chExt");
  return {
    x: off ? off.num("x", 0) : 0,
    y: off ? off.num("y", 0) : 0,
    cx: ext ? ext.num("cx", 0) : 0,
    cy: ext ? ext.num("cy", 0) : 0,
    chx: chOff ? chOff.num("x", 0) : 0,
    chy: chOff ? chOff.num("y", 0) : 0,
    chcx: chExt ? chExt.num("cx", 0) : 0,
    chcy: chExt ? chExt.num("cy", 0) : 0,
    rot: x.num("rot", 0) / 6e4,
    flipH: x.bool("flipH", false),
    flipV: x.bool("flipV", false),
    hasOff: !!off
  };
}
function nonVisual(node2) {
  for (const c of node2.children) {
    if (/^nv[A-Za-z]*Pr$/.test(c.local)) return c;
  }
  return null;
}
function cNvPrOf(node2) {
  const nv = nonVisual(node2);
  return nv ? pc(nv, "cNvPr") : null;
}
function phOf(node2) {
  const nv = nonVisual(node2);
  const nvPr = nv && pc(nv, "nvPr");
  const ph = nvPr && nvPr.child("p:ph");
  if (!ph) return null;
  return {
    type: ph.attr("type", "obj"),
    idx: ph.attrs.idx !== void 0 ? String(ph.attrs.idx) : null,
    hasCustomPrompt: ph.bool("hasCustomPrompt", false),
    orient: ph.attr("orient", "horz"),
    sz: ph.attr("sz", "full")
  };
}
var TITLE_TYPES = /* @__PURE__ */ new Set(["title", "ctrTitle"]);
var BODY_TYPES = /* @__PURE__ */ new Set(["body", "subTitle", "obj"]);
var OTHER_TYPES = /* @__PURE__ */ new Set(["dt", "ftr", "sldNum", "hdr"]);
function masterType(type) {
  if (TITLE_TYPES.has(type)) return "title";
  if (OTHER_TYPES.has(type)) return type;
  return "body";
}
var SlideBase = class {
  constructor(doc, part, kind) {
    this.doc = doc;
    this.part = part;
    this.kind = kind;
    this.root = doc.pkg.xml(part);
    this.cSld = this.root ? this.root.child("p:cSld") : null;
    this.spTree = this.cSld ? this.cSld.child("p:spTree") : null;
    this.name = this.cSld ? this.cSld.attr("name", "") : "";
    this.showMasterSp = this.root ? this.root.bool("showMasterSp", true) : true;
    this.byIdx = /* @__PURE__ */ new Map();
    this.byType = /* @__PURE__ */ new Map();
    if (this.spTree) this._index(this.spTree);
  }
  _index(tree) {
    for (const c of tree.children) {
      if (c.name === "mc:AlternateContent") {
        for (const x of chooseAlternate(c)) this._indexNode(x);
        continue;
      }
      this._indexNode(c);
    }
  }
  _indexNode(c) {
    const ph = phOf(c);
    if (!ph) return;
    if (ph.idx !== null && !this.byIdx.has(ph.idx)) this.byIdx.set(ph.idx, c);
    if (!this.byType.has(ph.type)) this.byType.set(ph.type, c);
  }
  /** Find the placeholder matching a child placeholder (layout lookup). */
  findPlaceholder(ph, isMaster) {
    if (!ph) return null;
    if (isMaster) {
      const t = masterType(ph.type);
      return this.byType.get(t) || (t === "title" ? this.byType.get("ctrTitle") : null) || null;
    }
    if (ph.idx !== null && ph.idx !== "0" && this.byIdx.has(ph.idx)) {
      const n2 = this.byIdx.get(ph.idx);
      return n2;
    }
    let n = this.byType.get(ph.type);
    if (!n && ph.type === "title") n = this.byType.get("ctrTitle");
    if (!n && ph.type === "ctrTitle") n = this.byType.get("title");
    if (!n && ph.type === "subTitle") n = this.byType.get("body");
    if (!n && ph.type === "obj") n = this.byType.get("body");
    if (!n && ph.idx !== null && this.byIdx.has(ph.idx)) n = this.byIdx.get(ph.idx);
    return n || null;
  }
};
var Master = class extends SlideBase {
  constructor(doc, part) {
    super(doc, part, "master");
    const themeRel = doc.pkg.relByType(part, "theme");
    this.theme = doc.theme(themeRel ? themeRel.partName : null);
    const cm = this.root && this.root.child("p:clrMap");
    this.clrMap = cm ? { ...DEFAULT_CLR_MAP, ...cm.attrs } : { ...DEFAULT_CLR_MAP };
    const tx = this.root && this.root.child("p:txStyles");
    this.titleStyle = listStyle(tx && tx.child("p:titleStyle"));
    this.bodyStyle = listStyle(tx && tx.child("p:bodyStyle"));
    this.otherStyle = listStyle(tx && tx.child("p:otherStyle"));
    this.hf = this.root && this.root.child("p:hf");
  }
  textStyleFor(phType) {
    if (!phType) return this.otherStyle;
    if (TITLE_TYPES.has(phType)) return this.titleStyle;
    if (BODY_TYPES.has(phType)) return this.bodyStyle;
    if (OTHER_TYPES.has(phType)) return this.otherStyle;
    return this.bodyStyle;
  }
};
var Layout = class extends SlideBase {
  constructor(doc, part) {
    super(doc, part, "layout");
    const mr = doc.pkg.relByType(part, "slideMaster");
    this.master = mr ? doc.master(mr.partName) : null;
    this.type = this.root ? this.root.attr("type", "cust") : "cust";
    this.clrMapOvr = this.root && this.root.child("p:clrMapOvr");
  }
};
function clrMapFrom(ovr, base) {
  if (!ovr) return base;
  const o = ovr.child("a:overrideClrMapping");
  if (o) return { ...DEFAULT_CLR_MAP, ...o.attrs };
  return base;
}
var SlideBuilder = class {
  constructor(doc, info) {
    this.doc = doc;
    this.info = info;
    this.part = info.part;
    this.root = doc.pkg.xml(info.part);
    const lr = doc.pkg.relByType(info.part, "slideLayout");
    this.layout = lr ? doc.layout(lr.partName) : null;
    this.master = this.layout ? this.layout.master : null;
    if (!this.master && doc.masters.size) this.master = doc.masters.values().next().value;
    const theme = this.master ? this.master.theme : doc.theme(null);
    let clrMap = this.master ? this.master.clrMap : { ...DEFAULT_CLR_MAP };
    if (this.layout) clrMap = clrMapFrom(this.layout.clrMapOvr, clrMap);
    clrMap = clrMapFrom(this.root && this.root.child("p:clrMapOvr"), clrMap);
    this.baseCtx = new Ctx(doc, info.part).with({ theme, scheme: theme.colorScheme, clrMap });
    this.idSeq = 0;
  }
  ctxFor(part) {
    return this.baseCtx.with({ part });
  }
  build() {
    const doc = this.doc;
    const sld = this.root;
    const slide = {
      index: this.info.index,
      number: this.info.number,
      part: this.part,
      hidden: sld ? sld.attr("show", "1") === "0" : false,
      name: sld && sld.child("p:cSld") ? sld.child("p:cSld").attr("name", "") : "",
      layoutName: this.layout ? this.layout.name : "",
      layoutType: this.layout ? this.layout.type : "",
      background: null,
      elements: [],
      timing: null,
      transition: null,
      notes: null
    };
    if (!sld) {
      doc.diag.add("error", "slide part missing: " + this.part);
      return slide;
    }
    slide.background = this.background();
    const showMasterSp = sld.bool("showMasterSp", true);
    const layoutShowMaster = this.layout ? this.layout.showMasterSp : true;
    if (showMasterSp && layoutShowMaster && this.master && this.master.spTree) {
      slide.elements.push(...this.tree(this.master.spTree, this.ctxFor(this.master.part), { layer: "master", base: this.master }));
    }
    if (showMasterSp && this.layout && this.layout.spTree) {
      slide.elements.push(...this.tree(this.layout.spTree, this.ctxFor(this.layout.part), { layer: "layout", base: this.layout }));
    }
    const spTree = sld.path("p:cSld", "p:spTree");
    if (spTree) slide.elements.push(...this.tree(spTree, this.baseCtx, { layer: "slide" }));
    const controls = sld.path("p:cSld", "p:controls");
    if (controls) slide.elements.push(...this.controls(controls, this.baseCtx));
    try {
      slide.transition = parseTransition(sld, this.baseCtx);
    } catch (e) {
      doc.diag.add("error", "transition: " + e.message, this.part);
    }
    try {
      slide.timing = parseTiming(sld, this.baseCtx, slide);
    } catch (e) {
      doc.diag.add("error", "timing: " + e.message, this.part);
    }
    slide.notes = this.notes();
    return slide;
  }
  background() {
    const chain = [[this.root, this.part], [this.layout && this.layout.root, this.layout && this.layout.part], [this.master && this.master.root, this.master && this.master.part]];
    for (const [root, part] of chain) {
      const bg = root && root.path("p:cSld", "p:bg");
      if (!bg) continue;
      const ctx = this.ctxFor(part);
      const bgPr = bg.child("p:bgPr");
      if (bgPr) {
        const f = parseFill(bgPr, ctx);
        const fx = parseEffects(bgPr.child("a:effectLst"), ctx);
        return { fill: f || { type: "none" }, effects: fx };
      }
      const ref = bg.child("p:bgRef");
      if (ref) return { fill: fillFromRef(ref, ctx) || { type: "none" } };
    }
    return { fill: { type: "solid", color: { r: 255, g: 255, b: 255, a: 1 } } };
  }
  notes() {
    const r = this.doc.pkg.relByType(this.part, "notesSlide");
    if (!r) return null;
    const root = this.doc.pkg.xml(r.partName);
    if (!root) return null;
    const tree = root.path("p:cSld", "p:spTree");
    if (!tree) return null;
    const out = [];
    for (const sp of tree.all("p:sp")) {
      const ph = phOf(sp);
      if (!ph || ph.type !== "body") continue;
      const tx = sp.child("p:txBody");
      if (!tx) continue;
      for (const p of tx.all("a:p")) {
        let line = "";
        for (const r22 of p.children) {
          if (r22.name === "a:r" || r22.name === "a:fld") line += (r22.child("a:t") || { text: "" }).text;
          else if (r22.name === "a:br") line += "\n";
        }
        out.push(line);
      }
    }
    const text = out.join("\n").trim();
    return text || null;
  }
  /** Parse a shape tree (spTree / grpSp). */
  tree(tree, ctx, o) {
    const out = [];
    for (const c of tree.children) {
      if (c.name === "mc:AlternateContent") {
        for (const x of chooseAlternate(c, this.doc.options.alternate || {})) {
          const el2 = this.element(x, ctx, o);
          if (el2) out.push(el2);
        }
        continue;
      }
      const el = this.element(c, ctx, o);
      if (el) out.push(el);
    }
    return out;
  }
  element(node2, ctx, o) {
    const local = node2.local;
    try {
      switch (local) {
        case "sp":
          return this.shape(node2, ctx, o, false);
        case "cxnSp":
          return this.shape(node2, ctx, o, true);
        case "pic":
          return this.picture(node2, ctx, o);
        case "grpSp":
          return this.group(node2, ctx, o);
        case "graphicFrame":
          return this.graphicFrame(node2, ctx, o);
        case "contentPart":
          return this.contentPart(node2, ctx, o);
        case "nvGrpSpPr":
        case "grpSpPr":
        case "extLst":
        case "txXfrm":
          return null;
        default:
          if (node2.name.startsWith("p:") || node2.name.startsWith("dsp:")) ctx.note("unsupported", "element " + node2.name);
          return null;
      }
    } catch (e) {
      ctx.note("error", node2.name + ": " + (e && e.message));
      if (this.doc.options.strict) throw e;
      return null;
    }
  }
  /** Common non-visual info and the placeholder inheritance chain. */
  common(node2, ctx, o) {
    const cNvPr = cNvPrOf(node2) || { attrs: {}, child: () => null, bool: () => false, attr: (k, d) => d };
    const ph = phOf(node2);
    const el = {
      id: cNvPr.attrs.id || "",
      name: cNvPr.attrs.name || "",
      descr: cNvPr.attrs.descr || cNvPr.attrs.title || "",
      hidden: cNvPr.attrs.hidden === "1" || cNvPr.attrs.hidden === "true",
      layer: o.layer,
      ph,
      domId: "s" + this.info.index + "-" + o.layer[0] + "-" + String(cNvPr.attrs.id || "x").replace(/[^A-Za-z0-9_-]/g, "") + "-" + this.idSeq++
    };
    const hl = cNvPr.child && cNvPr.child("a:hlinkClick");
    if (hl) el.link = parseHyperlink(hl, ctx);
    const hov = cNvPr.child && cNvPr.child("a:hlinkHover");
    if (hov) el.hover = parseHyperlink(hov, ctx);
    const chain = [{ node: node2, ctx }];
    if (ph && o.layer !== "master") {
      if (o.layer === "slide" && this.layout) {
        const ln2 = this.layout.findPlaceholder(ph, false);
        if (ln2) chain.push({ node: ln2, ctx: this.ctxFor(this.layout.part), kind: "layout" });
        const lph = ln2 ? phOf(ln2) : ph;
        const mn = this.master && this.master.findPlaceholder(lph || ph, true);
        if (mn) chain.push({ node: mn, ctx: this.ctxFor(this.master.part), kind: "master" });
      } else if (o.layer === "layout" && this.master) {
        const mn = this.master.findPlaceholder(ph, true);
        if (mn) chain.push({ node: mn, ctx: this.ctxFor(this.master.part), kind: "master" });
      }
    }
    return { el, chain };
  }
  /** Resolve transform from the chain. */
  transform(chain, spPrName = "spPr") {
    for (const { node: node2 } of chain) {
      const spPr2 = pc(node2, spPrName);
      const x = spPr2 && spPr2.child("a:xfrm");
      if (x && x.child("a:ext")) return parseXfrm(x);
    }
    return null;
  }
  applyXfrm(el, xf, o) {
    const map = o.map || ((v) => v);
    if (!xf) {
      el.x = 0;
      el.y = 0;
      el.w = 0;
      el.h = 0;
      el.rot = 0;
      el.flipH = false;
      el.flipV = false;
      return;
    }
    const m = map({ x: xf.x, y: xf.y, cx: xf.cx, cy: xf.cy });
    el.x = emu2px(m.x);
    el.y = emu2px(m.y);
    el.w = emu2px(m.cx);
    el.h = emu2px(m.cy);
    el.wEmu = m.cx;
    el.hEmu = m.cy;
    el.rot = xf.rot;
    el.flipH = xf.flipH;
    el.flipV = xf.flipV;
  }
  geometry(chain, el, spPrName = "spPr") {
    for (const { node: node2 } of chain) {
      const spPr2 = pc(node2, spPrName);
      if (!spPr2) continue;
      const prst = spPr2.child("a:prstGeom");
      if (prst) {
        const name = prst.attr("prst", "rect");
        const adj = parseAvLst(prst.child("a:avLst"));
        let g = presetGeometry(name, el.wEmu || 0, el.hEmu || 0, adj, 1 / 9525);
        if (!g) {
          if (!hasPreset(name)) this.doc.diag.add("unsupported", "preset geometry " + name, this.part);
          g = presetGeometry("rect", el.wEmu || 0, el.hEmu || 0, {}, 1 / 9525);
        }
        return { name, adj, ...g };
      }
      const cust = spPr2.child("a:custGeom");
      if (cust) {
        const def = customGeometryDef(cust);
        return { name: "custom", ...computeGeometry(def, el.wEmu || 0, el.hEmu || 0, {}, 1 / 9525) };
      }
    }
    return { name: "rect", ...presetGeometry("rect", el.wEmu || 0, el.hEmu || 0, {}, 1 / 9525) };
  }
  /** Visual properties (fill, line, effects) from spPr chain and style. */
  visual(chain, el, spPrName = "spPr") {
    const levels = chain.map(({ node: node2, ctx }) => ({ spPr: pc(node2, spPrName), style: pc(node2, "style"), ctx }));
    const first = levels.find((l) => l.style);
    const style = first ? first.style : null;
    const styleCtx = first ? first.ctx : null;
    let fill;
    for (const l of levels) {
      const f = l.spPr ? parseFill(l.spPr, l.ctx) : void 0;
      if (f !== void 0) {
        fill = f;
        break;
      }
      if (l.style) {
        fill = fillFromRef(l.style.child("a:fillRef"), l.ctx);
        if (fill !== void 0) break;
      }
    }
    if (fill && fill.type === "grad" && !fill.stops.length) {
      let base = style ? fillFromRef(style.child("a:fillRef"), styleCtx) : void 0;
      if (!base || base.type !== "grad") {
        for (const l of levels.slice(1)) {
          const f = l.spPr ? parseFill(l.spPr, l.ctx) : void 0;
          if (f && f.type === "grad" && f.stops.length) {
            base = f;
            break;
          }
        }
      }
      if (base && base.type === "grad") fill = { ...fill, stops: base.stops };
      else if (base && base.type === "solid") fill = base;
    }
    const parts = [];
    for (let i = levels.length - 1; i >= 0; i--) {
      const l = levels[i];
      if (l.style) parts.push(lineFromRef(l.style.child("a:lnRef"), l.ctx));
      if (l.spPr && l.spPr.child("a:ln")) parts.push(parseLine(l.spPr.child("a:ln"), l.ctx));
    }
    const line = finalizeLine(mergeLines(...parts));
    let effects;
    for (const l of levels) {
      const sp = l.spPr;
      if (sp && sp.child("a:effectLst")) {
        effects = parseEffects(sp.child("a:effectLst"), l.ctx);
        break;
      }
      if (sp && sp.child("a:effectDag")) {
        effects = null;
        l.ctx.note("approx", "effectDag");
        break;
      }
      if (l.style) {
        effects = effectsFromRef(l.style.child("a:effectRef"), l.ctx);
        if (effects !== void 0) break;
      }
    }
    for (const { node: node2, ctx } of chain) {
      const spPr2 = pc(node2, spPrName);
      const sp3d = spPr2 && spPr2.child("a:sp3d");
      if (sp3d) {
        el.sp3d = {
          bevelT: sp3d.child("a:bevelT") ? { w: emu2px(sp3d.child("a:bevelT").num("w", 76200)), h: emu2px(sp3d.child("a:bevelT").num("h", 76200)), prst: sp3d.child("a:bevelT").attr("prst", "circle") } : null,
          extrusionH: emu2px(sp3d.num("extrusionH", 0)),
          material: sp3d.attr("prstMaterial", "warmMatte")
        };
        if (el.sp3d.bevelT || el.sp3d.extrusionH) ctx.note("approx", "3D shape properties");
        break;
      }
    }
    el.fill = fill || { type: "none" };
    el.line = line;
    el.effects = effects || null;
    el.style = style;
    el.styleCtx = styleCtx;
  }
  /** Text body with the full inheritance chain. */
  text(chain, el, o, ctx) {
    const own = chain[0].node;
    const txBody = pc(own, "txBody");
    if (!txBody) return null;
    const doc = this.doc;
    const ph = el.ph;
    const lists = [doc.defaultTextStyle];
    const master = this.master;
    if (master && (ph || o.layer !== "slide")) {
      lists.push(ph ? master.textStyleFor(ph.type) : master.otherStyle);
    }
    const bodyChain = [];
    for (let i = chain.length - 1; i >= 1; i--) {
      const tb = pc(chain[i].node, "txBody");
      if (!tb) continue;
      lists.push(listStyle(tb.child("a:lstStyle")));
      bodyChain.push(bodyPrBag(tb.child("a:bodyPr")));
    }
    const fontRef = el.style ? fontRefInfo(el.style, el.styleCtx || ctx) : null;
    return parseTextBody(txBody, ctx, {
      chain: lists,
      bodyChain,
      fontRef,
      slideNumber: this.info.number,
      liveDates: doc.options.liveDates !== false
    });
  }
  shape(node2, ctx, o, isConnector) {
    const { el, chain } = this.common(node2, ctx, o);
    if (el.hidden && !this.doc.options.includeHidden) return null;
    if (el.ph && o.layer !== "slide") return null;
    el.kind = "shape";
    el.connector = isConnector;
    const xf = this.transform(chain);
    this.applyXfrm(el, xf, o);
    el.geom = this.geometry(chain, el);
    this.visual(chain, el);
    if (/^(1|true)$/.test(node2.attrs.useBgFill || "")) el.fill = { type: "bg" };
    if (!isConnector) {
      el.text = this.text(chain, el, o, ctx);
      const txXfrm = node2.child("dsp:txXfrm");
      if (txXfrm && el.text) {
        const t = parseXfrm(txXfrm);
        const m = (o.map || ((v) => v))({ x: t.x, y: t.y, cx: t.cx, cy: t.cy });
        const w = emu2px(m.cx), h = emu2px(m.cy);
        const dx = emu2px(m.x) + w / 2 - (el.x + el.w / 2), dy = emu2px(m.y) + h / 2 - (el.y + el.h / 2);
        const a = -(el.rot || 0) * Math.PI / 180;
        let lx = dx * Math.cos(a) - dy * Math.sin(a), ly = dx * Math.sin(a) + dy * Math.cos(a);
        if (el.flipH) lx = -lx;
        if (el.flipV) ly = -ly;
        el.textBox = { x: el.w / 2 + lx - w / 2, y: el.h / 2 + ly - h / 2, w, h, rot: t.rot || 0 };
      }
      if (el.text && !hasVisibleText(el.text) && el.ph && el.fill.type === "none" && !el.line) {
        return null;
      }
    }
    return el;
  }
  picture(node2, ctx, o) {
    const { el, chain } = this.common(node2, ctx, o);
    if (el.hidden && !this.doc.options.includeHidden) return null;
    if (el.ph && o.layer !== "slide") return null;
    el.kind = "pic";
    const xf = this.transform(chain);
    this.applyXfrm(el, xf, o);
    el.geom = this.geometry(chain, el);
    this.visual(chain, el);
    const bf = pc(node2, "blipFill");
    el.blip = bf ? parseBlipFill(bf, ctx) : null;
    const nv = nonVisual(node2);
    const nvPr = nv && pc(nv, "nvPr");
    if (nvPr) {
      const media = this.mediaInfo(nvPr, ctx);
      if (media) el.media = media;
    }
    if (!el.blip || !el.blip.image) {
      if (!el.media) ctx.note("missing", "picture without image");
    }
    return el;
  }
  mediaInfo(nvPr, ctx) {
    let kind = null;
    let src = null;
    const vf = nvPr.child("a:videoFile") || nvPr.child("a:quickTimeFile");
    const af = nvPr.child("a:audioFile") || nvPr.child("a:wavAudioFile");
    const cd = nvPr.child("a:audioCd");
    let p14 = null;
    for (const e of nvPr.find("p14:media")) p14 = e;
    if (p14) {
      src = ctx.mediaRel(p14.attrs["r:embed"] || p14.attrs["r:link"], vf ? "video" : "audio");
    }
    if (vf) {
      kind = "video";
      if (!src) src = ctx.mediaRel(vf.attrs["r:link"] || vf.attrs["r:embed"], "video");
    } else if (af) {
      kind = "audio";
      if (!src) src = ctx.mediaRel(af.attrs["r:link"] || af.attrs["r:embed"] || af.attrs["r:embed"], "audio");
    } else if (cd) {
      ctx.note("unsupported", "audio CD");
      return null;
    }
    if (!kind) return null;
    if (src && src.mime && src.mime.startsWith("audio/") && kind === "video") kind = "audio";
    const out = { kind, src };
    if (p14) {
      const trim = p14.child("p14:trim");
      if (trim) out.trim = { st: trim.num("st", 0), end: trim.num("end", 0) };
      const fade = p14.child("p14:fade");
      if (fade) out.fade = { in: fade.num("in", 0), out: fade.num("out", 0) };
    }
    if (!src) ctx.note("missing", kind + " source");
    return out;
  }
  group(node2, ctx, o) {
    const { el } = this.common(node2, ctx, o);
    if (el.hidden && !this.doc.options.includeHidden) return null;
    el.kind = "group";
    const gpr = pc(node2, "grpSpPr");
    const xf = parseXfrm(gpr && gpr.child("a:xfrm"));
    this.applyXfrm(el, xf, o);
    const sub = { ...o };
    if (xf) {
      const sx = xf.chcx ? (el.wEmu || 0) / xf.chcx : xf.cx ? (el.wEmu || 0) / xf.cx : 1;
      const sy = xf.chcy ? (el.hEmu || 0) / xf.chcy : xf.cy ? (el.hEmu || 0) / xf.cy : 1;
      sub.map = (r) => ({
        x: (r.x - xf.chx) * sx,
        y: (r.y - xf.chy) * sy,
        cx: r.cx * sx,
        cy: r.cy * sy
      });
    } else {
      sub.map = (r) => r;
    }
    const gf = gpr ? parseFill(gpr, ctx) : void 0;
    let gctx = ctx;
    if (gf !== void 0) gctx = ctx.with({ groupFill: gf });
    el.effects = gpr && gpr.child("a:effectLst") ? parseEffects(gpr.child("a:effectLst"), ctx) : null;
    el.children = this.tree(node2, gctx, sub);
    return el;
  }
  graphicFrame(node2, ctx, o) {
    const { el, chain } = this.common(node2, ctx, o);
    if (el.hidden && !this.doc.options.includeHidden) return null;
    if (el.ph && o.layer !== "slide") return null;
    let xfNode = pc(node2, "xfrm");
    let xf = xfNode ? parseXfrm(xfNode) : null;
    if (!xf || !xf.cx && !xf.cy && !xf.hasOff) {
      for (const { node: n } of chain.slice(1)) {
        const sp = pc(n, "spPr");
        const x2 = sp && sp.child("a:xfrm") || pc(n, "xfrm");
        if (x2) {
          xf = parseXfrm(x2);
          break;
        }
      }
    }
    this.applyXfrm(el, xf, o);
    const gd = node2.path("a:graphic", "a:graphicData");
    if (!gd) return null;
    const uri = gd.attr("uri", "");
    if (uri.endsWith("/table")) {
      const tbl = gd.child("a:tbl");
      if (!tbl) return null;
      el.kind = "table";
      el.slideNumber = this.info.number;
      el.table = parseTable(tbl, ctx, this.doc, el, [this.doc.defaultTextStyle, this.master ? this.master.otherStyle : null]);
      return el;
    }
    if (uri.endsWith("/chart")) {
      const c = gd.child("c:chart");
      const r = c && ctx.rel(c.attrs["r:id"]);
      if (!r || !this.doc.pkg.has(r.partName)) {
        ctx.note("missing", "chart part");
        return null;
      }
      el.kind = "chart";
      el.chart = parseChartPart(this.doc, r.partName, this.baseCtx.with({ part: r.partName }), el);
      return el;
    }
    if (uri.indexOf("chartex") >= 0) {
      const c = gd.first("cx:chart");
      const r = c && ctx.rel(c.attrs["r:id"]);
      if (!r || !this.doc.pkg.has(r.partName)) return null;
      el.kind = "chart";
      el.chart = parseChartPart(this.doc, r.partName, this.baseCtx.with({ part: r.partName }), el, true);
      return el;
    }
    if (uri.endsWith("/diagram")) return this.diagram(gd, ctx, o, el);
    if (uri.endsWith("/ole")) return this.ole(gd, ctx, o, el, chain);
    if (uri.endsWith("/lockedCanvas")) {
      const lc = gd.child("lc:lockedCanvas");
      if (!lc) return null;
      return this.lockedCanvas(lc, ctx, o, el);
    }
    const pic = gd.first("p:pic") || gd.first("pic:pic");
    if (pic) {
      const p = this.picture(pic, ctx, { ...o, map: null });
      if (p) {
        p.x = el.x;
        p.y = el.y;
        p.w = el.w;
        p.h = el.h;
        return p;
      }
    }
    ctx.note("unsupported", "graphic data " + uri);
    return null;
  }
  ole(gd, ctx, o, el, chain) {
    let ole = gd.child("p:oleObj");
    if (!ole) {
      const ac = gd.child("mc:AlternateContent");
      if (ac) {
        for (const x of chooseAlternate(ac)) if (x.local === "oleObj") ole = x;
        if (!ole || !ole.child("p:pic")) {
          for (const branch of ac.children) {
            const o2 = branch.children.find((x) => x.local === "oleObj" && x.child("p:pic"));
            if (o2) {
              ole = o2;
              break;
            }
          }
        }
      }
    }
    if (!ole) return null;
    const pic = ole.child("p:pic");
    let blip = null;
    if (pic) {
      const bf = pic.child("p:blipFill");
      blip = bf ? parseBlipFill(bf, ctx) : null;
    } else if (ole.attrs.spid) {
      const image = this.vmlImage(ole.attrs.spid, ctx);
      if (image) blip = { type: "blip", image, srcRect: null, rotWithShape: true, dpi: 0, alpha: 1, effects: [] };
      else ctx.note("approx", "OLE object without picture preview");
    }
    el.kind = "pic";
    el.ole = { progId: ole.attr("progId", ""), name: ole.attr("name", "") };
    el.geom = { name: "rect", ...presetGeometry("rect", el.wEmu || 0, el.hEmu || 0, {}, 1 / 9525) };
    el.fill = { type: "none" };
    el.line = null;
    if (pic) {
      const spPr2 = pic.child("p:spPr");
      if (spPr2 && spPr2.child("a:ln")) el.line = finalizeLine(parseLine(spPr2.child("a:ln"), ctx));
    }
    el.effects = null;
    el.blip = blip;
    void chain;
    return el;
  }
  /** Preview picture of a legacy object: the VML shape with the given spid. */
  vmlImage(spid, ctx) {
    const shape = this.vmlShape(spid, ctx);
    return shape ? shape.image : null;
  }
  /** VML shape by spid: its preview image and CSS-like position in px. */
  vmlShape(spid, ctx) {
    const pkg = this.doc.pkg;
    const ids = /^\d+$/.test(spid) ? ["_x0000_s" + spid, spid] : [spid];
    for (const r of [...pkg.relsByType(ctx.part, "vmlDrawing"), ...pkg.relsByType(ctx.part, "legacyDrawing")]) {
      if (r.external || !pkg.has(r.partName)) continue;
      const vml = pkg.text(r.partName);
      for (const id of ids) {
        const q = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const m = new RegExp(`<v:shape\\b[^>]*\\b(?:id|o:spid)=["']${q}["'][\\s\\S]*?</v:shape>`).exec(vml);
        if (!m) continue;
        const img = /<v:imagedata\b[^>]*\b(?:o:relid|r:id)=["']([^"']+)["']/.exec(m[0]);
        const style = /\bstyle=(["'])([\s\S]*?)\1/.exec(m[0]);
        const box = {};
        const UNIT = { pt: 4 / 3, px: 1, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, emu: 1 / 9525 };
        for (const decl of (style ? style[2] : "").split(";")) {
          const [k, val3] = decl.split(":").map((t) => (t || "").trim());
          const mm = /^(-?[\d.]+)([a-z]*)$/.exec(val3 || "");
          if (mm && ["left", "top", "width", "height", "margin-left", "margin-top"].includes(k)) box[k] = Number(mm[1]) * (UNIT[mm[2] || "emu"] || 1);
        }
        return { image: img ? ctx.with({ part: r.partName }).image(img[1]) : null, box };
      }
    }
    return null;
  }
  /** ActiveX controls: shown with their preview picture. */
  controls(node2, ctx) {
    var _a, _b, _c, _d, _e, _f;
    const out = [];
    const list = [];
    for (const c of node2.children) {
      if (c.local === "control") list.push(c);
      else if (c.local === "AlternateContent") {
        for (const x of chooseAlternate(c)) if (x.local === "control") list.push(x);
      }
    }
    for (const c of list) {
      const pic = c.child("p:pic");
      if (pic) {
        const el = this.picture(pic, ctx, { layer: "slide" });
        if (el) out.push(el);
        continue;
      }
      const vml = c.attrs.spid ? this.vmlShape(c.attrs.spid, ctx) : null;
      if (!vml || !vml.image) {
        ctx.note("approx", "ActiveX control without picture preview");
        continue;
      }
      const b = vml.box;
      const x = (_b = (_a = b.left) != null ? _a : b["margin-left"]) != null ? _b : 0, y = (_d = (_c = b.top) != null ? _c : b["margin-top"]) != null ? _d : 0;
      const w = (_e = b.width) != null ? _e : emu2px(Number(c.attrs.imgW || 0)), h = (_f = b.height) != null ? _f : emu2px(Number(c.attrs.imgH || 0));
      out.push({
        kind: "pic",
        id: c.attrs.spid,
        name: c.attrs.name || "",
        descr: "",
        hidden: false,
        layer: "slide",
        ph: null,
        domId: "s" + this.info.index + "-s-" + String(c.attrs.spid).replace(/[^A-Za-z0-9_-]/g, "") + "-" + this.idSeq++,
        x,
        y,
        w,
        h,
        wEmu: w * 9525,
        hEmu: h * 9525,
        rot: 0,
        flipH: false,
        flipV: false,
        geom: { name: "rect", ...presetGeometry("rect", w * 9525, h * 9525, {}, 1 / 9525) },
        fill: { type: "none" },
        line: null,
        effects: null,
        blip: { type: "blip", image: vml.image, srcRect: null, rotWithShape: true, dpi: 0, alpha: 1, effects: [] },
        control: { name: c.attrs.name || "" }
      });
    }
    return out;
  }
  diagram(gd, ctx, o, el) {
    const relIds = gd.child("dgm:relIds");
    if (!relIds) return null;
    const dataRel = ctx.rel(relIds.attrs["r:dm"]);
    let drawingPart = null;
    if (dataRel && !dataRel.external) {
      const data = this.doc.pkg.xml(dataRel.partName);
      const ext = data && data.first("dsp:dataModelExt");
      if (ext) {
        const dr = ctx.rel(ext.attrs.relId);
        if (dr) drawingPart = dr.partName;
      }
    }
    if (!drawingPart) {
      const all = this.doc.pkg.relsByType(ctx.part, "diagramDrawing");
      if (all.length === 1) drawingPart = all[0].partName;
    }
    const drawing = drawingPart && this.doc.pkg.xml(drawingPart);
    let tree = drawing && drawing.first("dsp:spTree");
    let dctx = ctx.with({ part: drawingPart });
    if (!tree || !tree.children.some((c) => c.local === "sp" || c.local === "grpSp") || this.doc.options.smartArtEngine) {
      const part = (id) => {
        const r = id && ctx.rel(id);
        return r && !r.external ? this.doc.pkg.xml(r.partName) : null;
      };
      try {
        tree = layoutDiagram({
          data: part(relIds.attrs["r:dm"]),
          layout: part(relIds.attrs["r:lo"]),
          style: part(relIds.attrs["r:qs"]),
          colors: part(relIds.attrs["r:cs"])
        }, el.w, el.h, ctx);
      } catch (e) {
        ctx.note("error", "SmartArt layout: " + e.message);
        tree = null;
      }
      if (!tree || !tree.children.some((c) => c.local === "sp")) {
        ctx.note("approx", "SmartArt without pre-rendered drawing (text only)");
        return this.diagramTextFallback(dataRel, ctx, el);
      }
      ctx.note("approx", "SmartArt laid out from its layout definition");
      dctx = ctx.with({ part: dataRel ? dataRel.partName : ctx.part });
    }
    el.kind = "group";
    el.smartArt = true;
    el.children = this.tree(tree, dctx, { ...o, map: (r) => r, layer: o.layer });
    return el;
  }
  diagramTextFallback(dataRel, ctx, el) {
    const data = dataRel && this.doc.pkg.xml(dataRel.partName);
    if (!data) return null;
    const lines = [];
    for (const pt of data.find("dgm:pt")) {
      const t = pt.child("dgm:t");
      if (!t) continue;
      const s = t.all("a:p").map((p) => p.textContent()).join(" ").trim();
      if (s) lines.push(s);
    }
    el.kind = "shape";
    el.geom = { name: "rect", ...presetGeometry("rect", el.wEmu || 0, el.hEmu || 0, {}, 1 / 9525) };
    el.fill = { type: "none" };
    el.line = null;
    el.effects = null;
    el.text = {
      body: { lIns: 4, tIns: 4, rIns: 4, bIns: 4, anchor: "ctr", anchorCtr: false, wrap: "square", vert: "horz", rot: 0, upright: false, numCol: 1, spcCol: 0, autofit: { type: "none", fontScale: 1, lnSpcReduction: 0 }, warp: "textNoShape" },
      paragraphs: lines.map((t, i) => ({
        index: i,
        lvl: 0,
        align: "center",
        marL: 0,
        marR: 0,
        indent: 0,
        rtl: false,
        defTab: 96,
        lnSpc: null,
        spcBef: null,
        spcAft: null,
        tabs: [],
        bullet: null,
        runs: [{ kind: "text", text: t, style: { size: 14, bold: false, italic: false, latin: ctx.theme.minorFont.latin, fill: { type: "solid", color: ctx.color({ name: "a:schemeClr", attrs: { val: "tx1" }, children: [] }) }, cap: "none", spacing: 0, baseline: 0 } }],
        endStyle: { size: 14 }
      }))
    };
    return el;
  }
  lockedCanvas(lc, ctx, o, el) {
    el.kind = "group";
    const gpr = lc.child("a:grpSpPr");
    const xf = parseXfrm(gpr && gpr.child("a:xfrm"));
    const sub = { ...o };
    if (xf && xf.chcx && xf.chcy) {
      const sx = (el.wEmu || xf.cx) / xf.chcx;
      const sy = (el.hEmu || xf.cy) / xf.chcy;
      sub.map = (r) => ({ x: (r.x - xf.chx) * sx, y: (r.y - xf.chy) * sy, cx: r.cx * sx, cy: r.cy * sy });
    } else sub.map = (r) => r;
    el.children = [];
    for (const c of lc.children) {
      const local = c.local;
      if (local === "sp" || local === "cxnSp") {
        const s = this.lockedShape(c, ctx, sub);
        if (s) el.children.push(s);
      } else if (local === "pic") {
        const p = this.picture(c, ctx, sub);
        if (p) el.children.push(p);
      } else if (local === "grpSp") {
        const g = this.group(c, ctx, sub);
        if (g) el.children.push(g);
      }
    }
    return el;
  }
  lockedShape(node2, ctx, o) {
    const el = this.shape(node2, ctx, o, node2.local === "cxnSp");
    if (!el) return null;
    const txSp = node2.child("a:txSp");
    if (txSp && txSp.child("a:txBody")) {
      el.text = parseTextBody(txSp.child("a:txBody"), ctx, { chain: [this.doc.defaultTextStyle], slideNumber: this.info.number });
    }
    return el;
  }
  contentPart(node2, ctx, o) {
    void o;
    ctx.note("unsupported", "ink content part (without fallback)");
    return null;
  }
};
function makeDocHelpers(doc) {
  doc.masters = /* @__PURE__ */ new Map();
  doc.layouts = /* @__PURE__ */ new Map();
  doc.themes = /* @__PURE__ */ new Map();
  doc.master = (part) => {
    if (!doc.masters.has(part)) doc.masters.set(part, new Master(doc, part));
    return doc.masters.get(part);
  };
  doc.layout = (part) => {
    if (!doc.layouts.has(part)) doc.layouts.set(part, new Layout(doc, part));
    return doc.layouts.get(part);
  };
  doc.theme = (part) => {
    const key = part || "#default";
    if (!doc.themes.has(key)) {
      const root = part ? doc.pkg.xml(part) : null;
      doc.themes.set(key, new Theme(root, part));
    }
    return doc.themes.get(key);
  };
}

// src/pptx/presentation.js
function loadPresentation(data, options = {}) {
  const t0 = Date.now();
  const pkg = new OpcPackage(data);
  const diag = new Diagnostics();
  const doc = { pkg, diag, options, media: new MediaRegistry(pkg) };
  makeDocHelpers(doc);
  const main = pkg.mainPart();
  if (!main) throw new Error("Not a PowerPoint presentation (presentation part not found)");
  doc.mainPart = main;
  const pres = pkg.xml(main);
  if (!pres) throw new Error("Presentation part is not readable");
  const sldSz = pres.child("p:sldSz");
  const width = emu2px(sldSz ? sldSz.num("cx", 9144e3) : 9144e3);
  const height = emu2px(sldSz ? sldSz.num("cy", 6858e3) : 6858e3);
  doc.slideSize = { width, height };
  doc.defaultTextStyle = listStyle(pres.child("p:defaultTextStyle"));
  const masterIds = pres.child("p:sldMasterIdLst");
  for (const m of masterIds ? masterIds.all("p:sldMasterId") : []) {
    const r = pkg.rel(main, m.attrs["r:id"]);
    if (r && pkg.has(r.partName)) doc.master(r.partName);
  }
  const slideInfos = [];
  const sldIdLst = pres.child("p:sldIdLst");
  let number = pres.int("firstSlideNum", 1);
  for (const s of sldIdLst ? sldIdLst.all("p:sldId") : []) {
    const r = pkg.rel(main, s.attrs["r:id"]);
    if (!r || !pkg.has(r.partName)) {
      diag.add("missing", "slide part " + (r ? r.partName : s.attrs["r:id"]));
      continue;
    }
    slideInfos.push({ part: r.partName, index: slideInfos.length, number: number++, sldId: s.attrs.id });
  }
  const sections = [];
  for (const sec of pres.find("p14:section")) {
    const ids = sec.find("p14:sldId").map((x) => x.attrs.id);
    sections.push({ name: sec.attr("name", ""), slides: slideInfos.filter((s) => ids.includes(s.sldId)).map((s) => s.index) });
  }
  const customShows = [];
  const csl = pres.child("p:custShowLst");
  for (const cs of csl ? csl.all("p:custShow") : []) {
    const parts = [];
    for (const sld of cs.find("p:sld")) {
      const r = pkg.rel(main, sld.attrs["r:id"]);
      if (r) {
        const info = slideInfos.find((s) => s.part === r.partName);
        if (info) parts.push(info.index);
      }
    }
    customShows.push({ id: cs.int("id", 0), name: cs.attr("name", ""), slides: parts });
  }
  const show = { loop: false, kiosk: false, useTimings: true, showNarration: true, showAnimation: true };
  const pp = pkg.relByType(main, "presProps");
  const presProps = pp ? pkg.xml(pp.partName) : null;
  const showPr = presProps && presProps.child("p:showPr");
  if (showPr) {
    show.loop = showPr.bool("loop", false);
    show.useTimings = showPr.bool("useTimings", true);
    show.showNarration = showPr.bool("showNarration", true);
    show.showAnimation = showPr.bool("showAnimation", true);
    show.kiosk = !!showPr.child("p:kiosk");
    const kiosk = showPr.child("p:kiosk");
    if (kiosk) show.restart = kiosk.int("restart", 3e5);
  }
  const fonts = [];
  const efl = pres.child("p:embeddedFontLst");
  for (const ef of efl ? efl.all("p:embeddedFont") : []) {
    const f = ef.child("p:font");
    if (!f) continue;
    const face = { typeface: f.attr("typeface", ""), variants: {} };
    for (const v of ["regular", "bold", "italic", "boldItalic"]) {
      const n = ef.child("p:" + v);
      if (!n) continue;
      const r = pkg.rel(main, n.attrs["r:id"]);
      if (r && pkg.has(r.partName)) face.variants[v] = r.partName;
    }
    fonts.push(face);
  }
  const props = {};
  const coreRel = pkg.relByType("/", "core-properties");
  const core = coreRel ? pkg.xml(coreRel.partName) : null;
  if (core) {
    for (const k of ["dc:title", "dc:creator", "dc:subject", "cp:keywords", "dc:description", "cp:lastModifiedBy", "dcterms:created", "dcterms:modified"]) {
      const n = core.child(k);
      if (n && n.text.trim()) props[k.split(":")[1]] = n.text.trim();
    }
  }
  const thumbRel = pkg.relByType("/", "thumbnail");
  const only = options.slides ? new Set(options.slides) : null;
  const slides = [];
  for (const info of slideInfos) {
    if (only && !only.has(info.index)) continue;
    try {
      slides.push(new SlideBuilder(doc, info).build());
    } catch (e) {
      diag.add("error", "slide " + (info.index + 1) + ": " + e.message, info.part);
      if (options.strict) throw e;
      slides.push({ index: info.index, number: info.number, part: info.part, elements: [], background: null, error: e.message });
    }
  }
  const partToIndex = new Map(slideInfos.map((s) => [s.part, s.index]));
  const resolveLinks = (els) => {
    for (const el of els) {
      for (const l of [el.link, el.hover]) if (l && l.slidePart) l.slide = partToIndex.has(l.slidePart) ? partToIndex.get(l.slidePart) : null;
      if (el.text) for (const p of el.text.paragraphs) for (const r of p.runs) {
        for (const l of [r.link, r.hover]) if (l && l.slidePart) l.slide = partToIndex.has(l.slidePart) ? partToIndex.get(l.slidePart) : null;
      }
      if (el.children) resolveLinks(el.children);
      if (el.table) for (const row of el.table.rows) for (const c of row.cells) {
        if (c.text) {
          for (const p of c.text.paragraphs) for (const r of p.runs) if (r.link && r.link.slidePart) r.link.slide = partToIndex.get(r.link.slidePart);
        }
      }
    }
  };
  for (const s of slides) resolveLinks(s.elements || []);
  return {
    width,
    height,
    slides,
    slideCount: slideInfos.length,
    sections,
    customShows,
    show,
    fonts,
    props,
    thumbnail: thumbRel && pkg.has(thumbRel.partName) ? doc.media.part(thumbRel.partName) : null,
    media: doc.media,
    diagnostics: diag,
    parseTime: Date.now() - t0
  };
}

// src/util/base64.js
var CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function toBase64(bytes) {
  if (typeof Buffer !== "undefined" && Buffer.from) {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  }
  const n = bytes.length;
  const parts = [];
  const CHUNK = 3 * 4096;
  for (let start = 0; start < n; start += CHUNK) {
    const end = Math.min(n, start + CHUNK);
    let s = "";
    let i = start;
    for (; i + 2 < end; i += 3) {
      const v = bytes[i] << 16 | bytes[i + 1] << 8 | bytes[i + 2];
      s += CHARS[v >> 18] + CHARS[v >> 12 & 63] + CHARS[v >> 6 & 63] + CHARS[v & 63];
    }
    if (i < end) {
      const rem = end - i;
      const v = bytes[i] << 16 | (rem > 1 ? bytes[i + 1] << 8 : 0);
      s += CHARS[v >> 18] + CHARS[v >> 12 & 63] + (rem > 1 ? CHARS[v >> 6 & 63] : "=") + "=";
    }
    parts.push(s);
  }
  return parts.join("");
}

// src/util/emf.js
var esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
var f2 = (n) => Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
function rgb(c) {
  const r = c & 255, g = c >> 8 & 255, b = c >> 16 & 255;
  return "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
}
var HATCH = {
  0: "M0 4H8",
  1: "M4 0V8",
  2: "M0 0L8 8",
  3: "M0 8L8 0",
  4: "M0 4H8M4 0V8",
  5: "M0 0L8 8M0 8L8 0"
};
var CHARSETS = {
  0: "windows-1252",
  1: "windows-1252",
  128: "shift_jis",
  129: "euc-kr",
  134: "gbk",
  136: "big5",
  161: "windows-1253",
  162: "windows-1254",
  163: "windows-1258",
  177: "windows-1255",
  178: "windows-1256",
  186: "windows-1257",
  204: "windows-1251",
  222: "windows-874",
  238: "windows-1250"
};
var decoders = {};
var FACE_CODEPAGES = [
  [/yahei|simsun|simhei|nsimsun|kaiti|fangsong|dengxian|宋体|黑体/i, "gbk"],
  [/mingliu|jhenghei|細明體|新細明體/i, "big5"],
  [/gothic|mincho|meiryo|ms ui gothic|ｍｓ/i, "shift_jis"],
  [/malgun|gulim|batang|dotum|gungsuh|굴림|바탕/i, "euc-kr"]
];
function decodeAnsi(buf, charset, dx = [], face = "") {
  let enc = CHARSETS[charset];
  if (charset === 1) {
    for (const [re, cp] of FACE_CODEPAGES) if (re.test(face)) {
      enc = cp;
      break;
    }
  }
  let dec = null;
  if (enc) {
    try {
      dec = decoders[enc] || (decoders[enc] = new TextDecoder(enc));
    } catch {
      dec = null;
    }
  }
  if (!dec) return { str: Array.from(buf, (c) => String.fromCharCode(c)).join(""), dx };
  const str = dec.decode(buf);
  if (!dx.length || str.length === buf.length) return { str, dx };
  const lead = enc === "shift_jis" ? (b) => b >= 129 && b <= 159 || b >= 224 && b <= 252 : (b) => b >= 129 && b <= 254;
  const merged = [];
  for (let i = 0; i < buf.length; i++) {
    if (lead(buf[i]) && i + 1 < buf.length) {
      merged.push((dx[i] || 0) + (dx[i + 1] || 0));
      i++;
    } else merged.push(dx[i] || 0);
  }
  return { str, dx: merged.length === str.length ? merged : [] };
}
var DC = class _DC {
  constructor() {
    this.wOrg = [0, 0];
    this.wExt = [1, 1];
    this.vOrg = [0, 0];
    this.vExt = [1, 1];
    this.mapMode = 1;
    this.xf = [1, 0, 0, 1, 0, 0];
    this.pen = { style: 0, width: 1, color: 0 };
    this.brush = { style: 0, color: 16777215 };
    this.font = { height: -12, weight: 400, italic: false, underline: false, strike: false, charset: 0, face: "Arial", escapement: 0 };
    this.textColor = 0;
    this.bkColor = 16777215;
    this.bkMode = 2;
    this.textAlign = 0;
    this.fillMode = 1;
    this.pos = [0, 0];
    this.clip = null;
    this.arcDir = 1;
  }
  clone() {
    const d = new _DC();
    Object.assign(d, this);
    d.wOrg = [...this.wOrg];
    d.wExt = [...this.wExt];
    d.vOrg = [...this.vOrg];
    d.vExt = [...this.vExt];
    d.xf = [...this.xf];
    d.pos = [...this.pos];
    return d;
  }
};
var Renderer = class {
  constructor() {
    this.dc = new DC();
    this.stack = [];
    this.objects = [];
    this.out = [];
    this.defs = [];
    this.id = 0;
    this.path = null;
    this.clipId = null;
  }
  // Logical -> device coordinates.
  pt(x, y) {
    const d = this.dc;
    const m = d.xf;
    const wx = m[0] * x + m[2] * y + m[4];
    const wy = m[1] * x + m[3] * y + m[5];
    if (this.identity) return [wx, wy];
    if (d.mapMode === 1) return [wx - d.wOrg[0] + d.vOrg[0], wy - d.wOrg[1] + d.vOrg[1]];
    const sx = d.wExt[0] ? d.vExt[0] / d.wExt[0] : 1;
    const sy = d.wExt[1] ? d.vExt[1] / d.wExt[1] : 1;
    return [(wx - d.wOrg[0]) * sx + d.vOrg[0], (wy - d.wOrg[1]) * sy + d.vOrg[1]];
  }
  scale() {
    const d = this.dc;
    const m = d.xf;
    let sx = Math.hypot(m[0], m[1]), sy = Math.hypot(m[2], m[3]);
    if (this.identity) return [sx, sy];
    if (d.mapMode !== 1) {
      sx *= d.wExt[0] ? Math.abs(d.vExt[0] / d.wExt[0]) : 1;
      sy *= d.wExt[1] ? Math.abs(d.vExt[1] / d.wExt[1]) : 1;
    }
    return [sx, sy];
  }
  strokeAttr() {
    const p = this.dc.pen;
    if (!p || p.style === 5) return 'stroke="none"';
    const w = Math.max(p.width * this.scale()[0], 1);
    let a = `stroke="${rgb(p.color)}" stroke-width="${f2(w)}"`;
    const style = p.style & 15;
    if (style === 1) a += ` stroke-dasharray="${f2(w * 3)} ${f2(w)}"`;
    else if (style === 2) a += ` stroke-dasharray="${f2(w)} ${f2(w)}"`;
    else if (style === 3) a += ` stroke-dasharray="${f2(w * 3)} ${f2(w)} ${f2(w)} ${f2(w)}"`;
    else if (style === 4) a += ` stroke-dasharray="${f2(w * 3)} ${f2(w)} ${f2(w)} ${f2(w)} ${f2(w)} ${f2(w)}"`;
    const cap = p.style >> 8 & 15;
    a += cap === 1 ? ' stroke-linecap="square"' : cap === 2 ? ' stroke-linecap="butt"' : ' stroke-linecap="round"';
    const join = p.style >> 12 & 15;
    a += join === 1 ? ' stroke-linejoin="bevel"' : join === 2 ? ' stroke-linejoin="miter"' : ' stroke-linejoin="round"';
    return a;
  }
  fillAttr() {
    const b = this.dc.brush;
    const rule = this.dc.fillMode === 2 ? ' fill-rule="nonzero"' : ' fill-rule="evenodd"';
    if (!b || b.style === 1) return 'fill="none"';
    if (b.style === 2 && HATCH[b.hatch] !== void 0) {
      const id = "h" + this.id++;
      const bg = this.dc.bkMode === 2 ? `<rect width="8" height="8" fill="${rgb(this.dc.bkColor)}"/>` : "";
      this.defs.push(`<pattern id="${id}" patternUnits="userSpaceOnUse" width="8" height="8">${bg}<path d="${HATCH[b.hatch]}" stroke="${rgb(b.color)}" stroke-width="1"/></pattern>`);
      return `fill="url(#${id})"${rule}`;
    }
    if (b.style === 3 && b.image) {
      const id = "b" + this.id++;
      this.defs.push(`<pattern id="${id}" patternUnits="userSpaceOnUse" width="${b.w}" height="${b.h}"><image href="${b.image}" width="${b.w}" height="${b.h}"/></pattern>`);
      return `fill="url(#${id})"${rule}`;
    }
    return `fill="${rgb(b.color)}"${rule}`;
  }
  emit(el) {
    this.out.push(this.clipId ? el.replace(/^<(\w+)/, `<$1 clip-path="url(#${this.clipId})"`) : el);
  }
  shape(d, fill = true, stroke = true) {
    if (!d) return;
    if (this.path) {
      this.path.push(d);
      return;
    }
    this.emit(`<path d="${d}" ${fill ? this.fillAttr() : 'fill="none"'} ${stroke ? this.strokeAttr() : 'stroke="none"'}/>`);
  }
  poly(pts, close, fill, stroke) {
    if (pts.length < 2) return;
    let d = "M" + pts.map((p) => f2(p[0]) + " " + f2(p[1])).join("L");
    if (close) d += "Z";
    this.shape(d, fill, stroke);
  }
  bezier(start, pts, close, fill, stroke, continueFrom) {
    let d = continueFrom ? "" : `M${f2(start[0])} ${f2(start[1])}`;
    for (let i = 0; i + 2 < pts.length; i += 3) d += `C${f2(pts[i][0])} ${f2(pts[i][1])} ${f2(pts[i + 1][0])} ${f2(pts[i + 1][1])} ${f2(pts[i + 2][0])} ${f2(pts[i + 2][1])}`;
    if (close) d += "Z";
    return d;
  }
  // Fill a rectangle according to a ternary raster operation; only the
  // operations that do not depend on the destination are representable.
  ropRect(rop, l, t, r, b) {
    const op = rop >>> 16 & 255;
    if (op === 170) return;
    const d = this.rectPath(l, t, r, b);
    if (op === 0 || op === 255) this.emit(`<path d="${d}" fill="${op ? "#ffffff" : "#000000"}" stroke="none"/>`);
    else if (op === 240 || op === 204) this.shape(d, true, false);
  }
  rectPath(l, t, r, b) {
    const p = [this.pt(l, t), this.pt(r, t), this.pt(r, b), this.pt(l, b)];
    return "M" + p.map((q) => f2(q[0]) + " " + f2(q[1])).join("L") + "Z";
  }
  ellipsePath(l, t, r, b) {
    const [x0, y0] = this.pt(l, t), [x1, y1] = this.pt(r, b);
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = Math.abs(x1 - x0) / 2, ry = Math.abs(y1 - y0) / 2;
    return `M${f2(cx - rx)} ${f2(cy)}A${f2(rx)} ${f2(ry)} 0 1 0 ${f2(cx + rx)} ${f2(cy)}A${f2(rx)} ${f2(ry)} 0 1 0 ${f2(cx - rx)} ${f2(cy)}Z`;
  }
  arcPath(l, t, r, b, xs, ys, xe, ye, kind) {
    const [x0, y0] = this.pt(l, t), [x1, y1] = this.pt(r, b);
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = Math.abs(x1 - x0) / 2, ry = Math.abs(y1 - y0) / 2;
    const [sx, sy] = this.pt(xs, ys), [ex, ey] = this.pt(xe, ye);
    let a0 = Math.atan2((sy - cy) / (ry || 1), (sx - cx) / (rx || 1));
    let a1 = Math.atan2((ey - cy) / (ry || 1), (ex - cx) / (rx || 1));
    let sweep = a0 - a1;
    if (sweep <= 0) sweep += Math.PI * 2;
    const P = (a) => [cx + rx * Math.cos(a), cy + ry * Math.sin(a)];
    const [px, py] = P(a0), [qx, qy] = P(a1);
    const large = sweep > Math.PI ? 1 : 0;
    let d = `M${f2(px)} ${f2(py)}A${f2(rx)} ${f2(ry)} 0 ${large} 0 ${f2(qx)} ${f2(qy)}`;
    if (kind === "chord") d += "Z";
    else if (kind === "pie") d += `L${f2(cx)} ${f2(cy)}Z`;
    return { d, end: [qx, qy], start: [px, py] };
  }
  text(x, y, str, opts = {}) {
    if (!str) return;
    const d = this.dc;
    const f = d.font;
    const cp = !opts.device && d.textAlign & 1;
    if (cp) {
      [x, y] = d.pos;
      const adv = opts.dx && opts.dx.length ? opts.dx.reduce((a, b) => a + b, 0) : Math.abs(f.height) * 0.5 * str.length;
      d.pos = [x + adv, y];
    }
    let family = esc(f.face);
    if (isSymbolFont(f.face)) {
      str = mapSymbolText(str, f.face);
      family = /^symbol$/i.test(f.face) ? "serif" : "sans-serif";
    }
    const [px, py] = opts.device ? [x, y] : this.pt(x, y);
    const sy = this.scale()[1];
    const size = Math.max(1, Math.abs(f.height) * sy * (f.height > 0 ? 0.85 : 1));
    const align = d.textAlign;
    const anchor = (align & 6) === 6 ? "middle" : align & 2 ? "end" : "start";
    const baseline = (align & 24) === 24 ? "alphabetic" : align & 8 ? "text-after-edge" : "text-before-edge";
    let attrs = `x="${f2(px)}" y="${f2(py)}" font-family="${family}" font-size="${f2(size)}" fill="${rgb(d.textColor)}" text-anchor="${anchor}" dominant-baseline="${baseline}"`;
    if (f.weight >= 600) attrs += ' font-weight="bold"';
    if (f.italic) attrs += ' font-style="italic"';
    const deco = [f.underline ? "underline" : "", f.strike ? "line-through" : ""].filter(Boolean).join(" ");
    if (deco) attrs += ` text-decoration="${deco}"`;
    if (f.escapement) attrs += ` transform="rotate(${f2(-f.escapement / 10)} ${f2(px)} ${f2(py)})"`;
    if (opts.dx && opts.dx.length === [...str].length && opts.dx.some((v) => v)) {
      const xs = [];
      let cx = px;
      for (const v of opts.dx) {
        xs.push(f2(cx));
        cx += v * this.scale()[0];
      }
      attrs = attrs.replace(/^x="[^"]*"/, `x="${xs.join(" ")}"`);
    }
    this.emit(`<text ${attrs} xml:space="preserve">${esc(str)}</text>`);
  }
  image(dib, x, y, w, h) {
    const url = dibToDataUrl(dib);
    if (!url) return;
    const [x0, y0] = this.pt(x, y);
    const [x1, y1] = this.pt(x + w, y + h);
    const X = Math.min(x0, x1), Y = Math.min(y0, y1);
    let tr = "";
    if (x1 < x0 || y1 < y0) tr = ` transform="translate(${f2(x1 < x0 ? 2 * X + Math.abs(x1 - x0) : 0)} ${f2(y1 < y0 ? 2 * Y + Math.abs(y1 - y0) : 0)}) scale(${x1 < x0 ? -1 : 1} ${y1 < y0 ? -1 : 1})"`;
    this.emit(`<image href="${url}" x="${f2(X)}" y="${f2(Y)}" width="${f2(Math.abs(x1 - x0))}" height="${f2(Math.abs(y1 - y0))}" preserveAspectRatio="none"${tr}/>`);
  }
  setClipRect(l, t, r, b) {
    const id = "c" + this.id++;
    this.defs.push(`<clipPath id="${id}"><path d="${this.rectPath(l, t, r, b)}"/></clipPath>`);
    this.clipId = id;
  }
};
function dibToDataUrl(dib) {
  if (!dib || dib.length < 40) return null;
  const v = new DataView(dib.buffer, dib.byteOffset, dib.byteLength);
  const hdr = v.getUint32(0, true);
  if (hdr < 12) return null;
  let bpp, clrUsed = 0, compression = 0;
  if (hdr === 12) bpp = v.getUint16(10, true);
  else {
    bpp = v.getUint16(14, true);
    compression = v.getUint32(16, true);
    clrUsed = v.getUint32(32, true);
  }
  if (compression === 4 || compression === 5) {
    const bits = dib.subarray(hdr);
    return `data:${compression === 4 ? "image/jpeg" : "image/png"};base64,${toBase64(bits)}`;
  }
  let palette = 0;
  if (bpp <= 8) palette = (clrUsed || 1 << bpp) * (hdr === 12 ? 3 : 4);
  if (compression === 3 && hdr === 40) palette = 12;
  const file = new Uint8Array(14 + dib.length);
  const fv = new DataView(file.buffer);
  file[0] = 66;
  file[1] = 77;
  fv.setUint32(2, file.length, true);
  fv.setUint32(10, 14 + hdr + palette, true);
  file.set(dib, 14);
  return "data:image/bmp;base64," + toBase64(file);
}
function parseEmf(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const R = new Renderer();
  const n = bytes.length;
  let bounds = null;
  let p = 0;
  let ops = 0;
  const pts32 = (off, count) => {
    const out = [];
    for (let i = 0; i < count && off + i * 8 + 8 <= n; i++) out.push(R.pt(v.getInt32(off + i * 8, true), v.getInt32(off + i * 8 + 4, true)));
    return out;
  };
  const pts16 = (off, count) => {
    const out = [];
    for (let i = 0; i < count && off + i * 4 + 4 <= n; i++) out.push(R.pt(v.getInt16(off + i * 4, true), v.getInt16(off + i * 4 + 2, true)));
    return out;
  };
  const utf16 = (off, chars) => {
    let s = "";
    for (let i = 0; i < chars && off + i * 2 + 2 <= n; i++) s += String.fromCharCode(v.getUint16(off + i * 2, true));
    return s;
  };
  while (p + 8 <= n && ops++ < 5e5) {
    const type = v.getUint32(p, true);
    const size = v.getUint32(p + 4, true);
    if (size < 8 || p + size > n) break;
    const d = p + 8;
    const dc = R.dc;
    switch (type) {
      case 1: {
        const l = v.getInt32(d, true), t = v.getInt32(d + 4, true), r = v.getInt32(d + 8, true), b = v.getInt32(d + 12, true);
        const fl = v.getInt32(d + 16, true), ft = v.getInt32(d + 20, true), fr = v.getInt32(d + 24, true), fb = v.getInt32(d + 28, true);
        const devW = v.getInt32(d + 64, true), devH = v.getInt32(d + 68, true);
        const mmW = v.getInt32(d + 72, true), mmH = v.getInt32(d + 76, true);
        if (mmW > 0 && mmH > 0 && fr > fl && fb > ft) {
          const ppmx = devW / mmW, ppmy = devH / mmH;
          bounds = { x: fl / 100 * ppmx, y: ft / 100 * ppmy, w: (fr - fl) / 100 * ppmx, h: (fb - ft) / 100 * ppmy };
        } else bounds = { x: l, y: t, w: r - l + 1, h: b - t + 1 };
        break;
      }
      case 14:
        p = n;
        continue;
      // EOF
      case 9:
        dc.wExt = [v.getInt32(d, true), v.getInt32(d + 4, true)];
        break;
      case 10:
        dc.wOrg = [v.getInt32(d, true), v.getInt32(d + 4, true)];
        break;
      case 11:
        dc.vExt = [v.getInt32(d, true), v.getInt32(d + 4, true)];
        break;
      case 12:
        dc.vOrg = [v.getInt32(d, true), v.getInt32(d + 4, true)];
        break;
      case 17:
        dc.mapMode = v.getUint32(d, true);
        break;
      case 18:
        dc.bkMode = v.getUint32(d, true);
        break;
      case 19:
        dc.fillMode = v.getUint32(d, true);
        break;
      case 22:
        dc.textAlign = v.getUint32(d, true);
        break;
      case 24:
        dc.textColor = v.getUint32(d, true);
        break;
      case 25:
        dc.bkColor = v.getUint32(d, true);
        break;
      case 27:
        dc.pos = [v.getInt32(d, true), v.getInt32(d + 4, true)];
        if (R.path) R.path.push(`M${R.pt(...dc.pos).map(f2).join(" ")}`);
        break;
      case 30:
        R.setClipRect(v.getInt32(d, true), v.getInt32(d + 4, true), v.getInt32(d + 8, true), v.getInt32(d + 12, true));
        break;
      case 33:
        R.stack.push({ dc: dc.clone(), clip: R.clipId });
        break;
      case 34: {
        const rel = v.getInt32(d, true);
        let s = null;
        for (let k = 0; k < Math.max(1, -rel); k++) s = R.stack.pop() || s;
        if (s) {
          R.dc = s.dc;
          R.clipId = s.clip;
        }
        break;
      }
      case 35:
        dc.xf = [0, 4, 8, 12, 16, 20].map((o) => v.getFloat32(d + o, true));
        break;
      case 36: {
        const m = [0, 4, 8, 12, 16, 20].map((o) => v.getFloat32(d + o, true));
        const mode = v.getUint32(d + 24, true);
        const a = dc.xf;
        const mul = (x, y) => [x[0] * y[0] + x[1] * y[2], x[0] * y[1] + x[1] * y[3], x[2] * y[0] + x[3] * y[2], x[2] * y[1] + x[3] * y[3], x[4] * y[0] + x[5] * y[2] + y[4], x[4] * y[1] + x[5] * y[3] + y[5]];
        if (mode === 1) dc.xf = [1, 0, 0, 1, 0, 0];
        else if (mode === 2) dc.xf = mul(m, a);
        else if (mode === 3) dc.xf = mul(a, m);
        else if (mode === 4) dc.xf = m;
        break;
      }
      case 37: {
        const ih = v.getUint32(d, true);
        if (ih & 2147483648) {
          const s = ih & 2147483647;
          if (s === 0) dc.brush = { style: 0, color: 16777215 };
          else if (s === 1) dc.brush = { style: 0, color: 12632256 };
          else if (s === 2) dc.brush = { style: 0, color: 8421504 };
          else if (s === 3) dc.brush = { style: 0, color: 4210752 };
          else if (s === 4) dc.brush = { style: 0, color: 0 };
          else if (s === 5) dc.brush = { style: 1 };
          else if (s === 6) dc.pen = { style: 0, width: 1, color: 16777215 };
          else if (s === 7) dc.pen = { style: 0, width: 1, color: 0 };
          else if (s === 8) dc.pen = { style: 5 };
        } else {
          const o = R.objects[ih];
          if (o) {
            if (o.kind === "pen") dc.pen = o;
            else if (o.kind === "brush") dc.brush = o;
            else if (o.kind === "font") dc.font = o;
          }
        }
        break;
      }
      case 38: {
        const ih = v.getUint32(d, true);
        R.objects[ih] = { kind: "pen", style: v.getUint32(d + 4, true), width: v.getInt32(d + 8, true) || 1, color: v.getUint32(d + 16, true) };
        break;
      }
      case 95: {
        const ih = v.getUint32(d, true);
        const off = d + 20;
        R.objects[ih] = { kind: "pen", style: v.getUint32(off, true) & 65535 | v.getUint32(off, true) & 61440, width: v.getUint32(off + 4, true) || 1, color: v.getUint32(off + 12, true) };
        if (v.getUint32(off + 8, true) === 1) R.objects[ih].style = 5;
        break;
      }
      case 39: {
        const ih = v.getUint32(d, true);
        R.objects[ih] = { kind: "brush", style: v.getUint32(d + 4, true), color: v.getUint32(d + 8, true), hatch: v.getUint32(d + 12, true) };
        break;
      }
      case 93:
      case 94: {
        const ih = v.getUint32(d, true);
        const offBmi = v.getUint32(d + 8, true), cbBmi = v.getUint32(d + 12, true), offBits = v.getUint32(d + 16, true), cbBits = v.getUint32(d + 20, true);
        const dib = new Uint8Array(cbBmi + cbBits);
        dib.set(bytes.subarray(p + offBmi, p + offBmi + cbBmi), 0);
        dib.set(bytes.subarray(p + offBits, p + offBits + cbBits), cbBmi);
        const w = Math.abs(v.getInt32(p + offBmi + 4, true)) || 8, h = Math.abs(v.getInt32(p + offBmi + 8, true)) || 8;
        R.objects[ih] = { kind: "brush", style: 3, image: dibToDataUrl(dib), w, h, color: 0 };
        break;
      }
      case 82: {
        const ih = v.getUint32(d, true);
        const lf = d + 4;
        R.objects[ih] = {
          kind: "font",
          height: v.getInt32(lf, true),
          escapement: v.getInt32(lf + 8, true),
          weight: v.getInt32(lf + 16, true),
          italic: bytes[lf + 20] !== 0,
          underline: bytes[lf + 21] !== 0,
          strike: bytes[lf + 22] !== 0,
          charset: bytes[lf + 23],
          face: utf16(lf + 28, 32).replace(/\0.*$/, "") || "Arial"
        };
        break;
      }
      case 40:
        delete R.objects[v.getUint32(d, true)];
        break;
      case 59:
        R.path = [];
        break;
      case 60:
        break;
      case 61:
        if (R.path) R.path.push("Z");
        break;
      case 68:
        R.path = null;
        break;
      case 62:
      case 63:
      case 64: {
        const pathD = R.path ? R.path.join("") : "";
        R.path = null;
        if (pathD) R.shape(pathD, type !== 64, type !== 62);
        break;
      }
      case 67: {
        if (R.path && R.path.length) {
          const id = "c" + R.id++;
          R.defs.push(`<clipPath id="${id}"><path d="${R.path.join("")}"/></clipPath>`);
          R.clipId = id;
        }
        R.path = null;
        break;
      }
      case 75: {
        const mode = v.getUint32(d + 4, true);
        if (mode === 5 || v.getUint32(d, true) === 0) R.clipId = null;
        break;
      }
      case 2:
      case 3:
      case 4:
      case 5:
      case 6:
      case 85:
      case 86:
      case 87:
      case 88:
      case 89: {
        const is16 = type >= 85;
        const count = v.getUint32(d + 16, true);
        const pts = is16 ? pts16(d + 20, count) : pts32(d + 20, count);
        const kind = is16 ? type - 83 : type;
        if (kind === 3) R.poly(pts, true, true, true);
        else if (kind === 4) R.poly(pts, false, false, true);
        else if (kind === 2) R.shape(R.bezier(pts[0], pts.slice(1), false), false, true);
        else if (kind === 5 || kind === 6) {
          const start = R.pt(...dc.pos);
          let pd;
          if (kind === 5) pd = R.bezier(start, pts, false, false, true, !!R.path);
          else pd = (R.path ? "" : `M${f2(start[0])} ${f2(start[1])}`) + pts.map((q) => `L${f2(q[0])} ${f2(q[1])}`).join("");
          if (R.path) R.path.push(pd);
          else R.shape(pd, false, true);
          const last = is16 ? [v.getInt16(d + 20 + (count - 1) * 4, true), v.getInt16(d + 22 + (count - 1) * 4, true)] : [v.getInt32(d + 20 + (count - 1) * 8, true), v.getInt32(d + 24 + (count - 1) * 8, true)];
          if (count) dc.pos = last;
        }
        break;
      }
      case 7:
      case 8:
      case 90:
      case 91: {
        const is16 = type >= 90;
        const polys = v.getUint32(d + 16, true);
        let off = d + 24 + polys * 4;
        let pd = "";
        for (let k = 0; k < polys; k++) {
          const c = v.getUint32(d + 24 + k * 4, true);
          const pts = is16 ? pts16(off, c) : pts32(off, c);
          off += c * (is16 ? 4 : 8);
          if (pts.length) pd += "M" + pts.map((q) => f2(q[0]) + " " + f2(q[1])).join("L") + (type === 8 || type === 91 ? "Z" : "");
        }
        const closed = type === 8 || type === 91;
        R.shape(pd, closed, true);
        break;
      }
      case 54: {
        const x = v.getInt32(d, true), y = v.getInt32(d + 4, true);
        const a = R.pt(...dc.pos), b = R.pt(x, y);
        if (R.path) R.path.push(`L${f2(b[0])} ${f2(b[1])}`);
        else R.emit(`<path d="M${f2(a[0])} ${f2(a[1])}L${f2(b[0])} ${f2(b[1])}" fill="none" ${R.strokeAttr()}/>`);
        dc.pos = [x, y];
        break;
      }
      case 42:
        R.shape(R.ellipsePath(v.getInt32(d, true), v.getInt32(d + 4, true), v.getInt32(d + 8, true), v.getInt32(d + 12, true)));
        break;
      case 43:
        R.shape(R.rectPath(v.getInt32(d, true), v.getInt32(d + 4, true), v.getInt32(d + 8, true), v.getInt32(d + 12, true)));
        break;
      case 44: {
        const l = v.getInt32(d, true), t = v.getInt32(d + 4, true), r = v.getInt32(d + 8, true), b = v.getInt32(d + 12, true);
        const cw = v.getInt32(d + 16, true) / 2, ch = v.getInt32(d + 20, true) / 2;
        const [x0, y0] = R.pt(l, t), [x1, y1] = R.pt(r, b);
        const [sx, sy] = R.scale();
        const rx = Math.min(Math.abs(cw * sx), Math.abs(x1 - x0) / 2), ry = Math.min(Math.abs(ch * sy), Math.abs(y1 - y0) / 2);
        const X = Math.min(x0, x1), Y = Math.min(y0, y1), W = Math.abs(x1 - x0), H = Math.abs(y1 - y0);
        R.shape(`M${f2(X + rx)} ${f2(Y)}H${f2(X + W - rx)}A${f2(rx)} ${f2(ry)} 0 0 1 ${f2(X + W)} ${f2(Y + ry)}V${f2(Y + H - ry)}A${f2(rx)} ${f2(ry)} 0 0 1 ${f2(X + W - rx)} ${f2(Y + H)}H${f2(X + rx)}A${f2(rx)} ${f2(ry)} 0 0 1 ${f2(X)} ${f2(Y + H - ry)}V${f2(Y + ry)}A${f2(rx)} ${f2(ry)} 0 0 1 ${f2(X + rx)} ${f2(Y)}Z`);
        break;
      }
      case 45:
      case 46:
      case 47:
      case 55: {
        const a = [0, 4, 8, 12, 16, 20, 24, 28].map((o) => v.getInt32(d + o, true));
        const kind = type === 46 ? "chord" : type === 47 ? "pie" : "arc";
        const res = R.arcPath(...a, kind);
        if (type === 55) {
          const cur = R.pt(...dc.pos);
          const pd = `M${f2(cur[0])} ${f2(cur[1])}L${f2(res.start[0])} ${f2(res.start[1])}` + res.d.replace(/^M[^A]*/, "");
          if (R.path) R.path.push(pd.replace(/^M[^L]*/, ""));
          else R.shape(pd, false, true);
        } else R.shape(res.d, kind !== "arc", true);
        break;
      }
      case 83:
      case 84: {
        const emr = d + 28;
        const x = v.getInt32(emr, true), y = v.getInt32(emr + 4, true);
        const chars = v.getUint32(emr + 8, true);
        const offStr = v.getUint32(emr + 12, true);
        const offDx = v.getUint32(emr + 36, true);
        let dx = [];
        if (offDx) for (let i = 0; i < chars && p + offDx + i * 4 + 4 <= n; i++) dx.push(v.getInt32(p + offDx + i * 4, true));
        let str;
        if (type === 84) str = utf16(p + offStr, chars);
        else ({ str, dx } = decodeAnsi(bytes.subarray(p + offStr, Math.min(p + offStr + chars, n)), dc.font.charset, dx, dc.font.face));
        R.text(x, y, str.replace(/\0+$/, ""), { dx });
        break;
      }
      case 81:
      case 77:
      case 76:
      case 80:
      case 114:
      case 116: {
        let xDest, yDest, cxDest, cyDest, offBmi, cbBmi, offBits, cbBits;
        if (type === 81) {
          xDest = v.getInt32(d + 16, true);
          yDest = v.getInt32(d + 20, true);
          offBmi = v.getUint32(d + 40, true);
          cbBmi = v.getUint32(d + 44, true);
          offBits = v.getUint32(d + 48, true);
          cbBits = v.getUint32(d + 52, true);
          cxDest = v.getInt32(d + 64, true);
          cyDest = v.getInt32(d + 68, true);
        } else if (type === 80) {
          xDest = v.getInt32(d + 16, true);
          yDest = v.getInt32(d + 20, true);
          cxDest = v.getInt32(d + 32, true);
          cyDest = v.getInt32(d + 36, true);
          offBmi = v.getUint32(d + 40, true);
          cbBmi = v.getUint32(d + 44, true);
          offBits = v.getUint32(d + 48, true);
          cbBits = v.getUint32(d + 52, true);
        } else {
          xDest = v.getInt32(d + 16, true);
          yDest = v.getInt32(d + 20, true);
          cxDest = v.getInt32(d + 24, true);
          cyDest = v.getInt32(d + 28, true);
          const ob = d + 76;
          offBmi = v.getUint32(ob, true);
          cbBmi = v.getUint32(ob + 4, true);
          offBits = v.getUint32(ob + 8, true);
          cbBits = v.getUint32(ob + 12, true);
        }
        const rop = type === 81 ? v.getUint32(d + 60, true) : type === 76 || type === 77 ? v.getUint32(d + 32, true) : 13369376;
        if ((rop >>> 16 & 255) === 170) break;
        if (cbBmi && offBmi && p + offBmi + cbBmi <= n && p + offBits + cbBits <= n) {
          const dib = new Uint8Array(cbBmi + cbBits);
          dib.set(bytes.subarray(p + offBmi, p + offBmi + cbBmi), 0);
          dib.set(bytes.subarray(p + offBits, p + offBits + cbBits), cbBmi);
          R.image(dib, xDest, yDest, cxDest, cyDest);
        } else if (type === 76 && cxDest && cyDest) {
          R.ropRect(v.getUint32(d + 32, true), xDest, yDest, xDest + cxDest, yDest + cyDest);
        }
        break;
      }
      case 118: {
        const nVer = v.getUint32(d + 16, true), nTri = v.getUint32(d + 20, true), mode = v.getUint32(d + 24, true);
        const verts = [];
        for (let i = 0; i < nVer; i++) {
          const o = d + 28 + i * 16;
          verts.push({ x: v.getInt32(o, true), y: v.getInt32(o + 4, true), c: "#" + [8, 10, 12].map((k) => (v.getUint16(o + k, true) >> 8).toString(16).padStart(2, "0")).join("") });
        }
        if (mode !== 2) {
          for (let i = 0; i < nTri; i++) {
            const o = d + 28 + nVer * 16 + i * 8;
            const a = verts[v.getUint32(o, true)], b = verts[v.getUint32(o + 4, true)];
            if (!a || !b) continue;
            const id = "g" + R.id++;
            const [x0, y0] = R.pt(a.x, a.y), [x1, y1] = R.pt(b.x, b.y);
            R.defs.push(`<linearGradient id="${id}" x1="0" y1="0" x2="${mode === 0 ? 1 : 0}" y2="${mode === 0 ? 0 : 1}"><stop offset="0" stop-color="${a.c}"/><stop offset="1" stop-color="${b.c}"/></linearGradient>`);
            R.emit(`<rect x="${f2(Math.min(x0, x1))}" y="${f2(Math.min(y0, y1))}" width="${f2(Math.abs(x1 - x0))}" height="${f2(Math.abs(y1 - y0))}" fill="url(#${id})"/>`);
          }
        }
        break;
      }
      default:
        break;
    }
    p += size;
  }
  if (!bounds) return null;
  return { R, bounds };
}
function parseWmf(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = bytes.length;
  let p = 0;
  let bounds = null;
  let inch = 1440;
  if (v.getUint32(0, true) === 2596720087) {
    const l = v.getInt16(6, true), t = v.getInt16(8, true), r = v.getInt16(10, true), b = v.getInt16(12, true);
    inch = v.getUint16(14, true) || 1440;
    bounds = { l, t, r, b };
    p = 22;
  }
  const headerSize = v.getUint16(p + 2, true) * 2;
  p += headerSize;
  const R = new Renderer();
  R.identity = true;
  let firstWindow = null;
  const embedded = { chunks: [], size: 0 };
  const objects = [];
  const addObject = (o) => {
    let i = 0;
    while (objects[i]) i++;
    objects[i] = o;
  };
  const pts16 = (off, count) => {
    const out = [];
    for (let i = 0; i < count && off + i * 4 + 4 <= n; i++) out.push(R.pt(v.getInt16(off + i * 4, true), v.getInt16(off + i * 4 + 2, true)));
    return out;
  };
  let ops = 0;
  while (p + 6 <= n && ops++ < 5e5) {
    const size = v.getUint32(p, true) * 2;
    const fn = v.getUint16(p + 4, true);
    if (size < 6 || p + size > n) break;
    const d = p + 6;
    const s16 = (k) => v.getInt16(d + k * 2, true);
    const dc = R.dc;
    if (!firstWindow && R.out.length) firstWindow = { org: [...dc.wOrg], ext: [...dc.wExt] };
    switch (fn) {
      case 0:
        p = n;
        continue;
      case 1565: {
        const h = s16(2), w = s16(3), y = s16(4), x = s16(5);
        R.ropRect(v.getUint32(d, true), x, y, x + w, y + h);
        break;
      }
      case 523:
        dc.wOrg = [s16(1), s16(0)];
        break;
      case 524:
        dc.wExt = [s16(1), s16(0)];
        break;
      case 525:
        dc.vOrg = [s16(1), s16(0)];
        break;
      case 526:
        dc.vExt = [s16(1), s16(0)];
        break;
      case 259:
        break;
      // SETMAPMODE (anisotropic mapping assumed)
      case 258:
        dc.bkMode = s16(0);
        break;
      case 262:
        dc.fillMode = s16(0);
        break;
      case 302:
        dc.textAlign = v.getUint16(d, true);
        break;
      case 521:
        dc.textColor = v.getUint32(d, true);
        break;
      case 513:
        dc.bkColor = v.getUint32(d, true);
        break;
      case 30:
        R.stack.push({ dc: dc.clone(), clip: R.clipId });
        break;
      case 295: {
        const s = R.stack.pop();
        if (s) {
          R.dc = s.dc;
          R.clipId = s.clip;
        }
        break;
      }
      case 762:
        addObject({ kind: "pen", style: v.getUint16(d, true), width: s16(1) || 1, color: v.getUint32(d + 6, true) });
        break;
      case 764:
        addObject({ kind: "brush", style: v.getUint16(d, true), color: v.getUint32(d + 2, true), hatch: v.getUint16(d + 6, true) });
        break;
      case 763: {
        let end = d + 18;
        while (end < d + 50 && end < p + size && bytes[end]) end++;
        const charset = bytes[d + 13];
        const face = decodeAnsi(bytes.subarray(d + 18, end), charset).str;
        addObject({ kind: "font", height: s16(0), escapement: s16(2), weight: s16(4), italic: bytes[d + 10] !== 0, underline: bytes[d + 11] !== 0, strike: bytes[d + 12] !== 0, charset, face: face || "Arial" });
        break;
      }
      case 247:
      case 322:
      case 505:
        addObject({ kind: "other" });
        break;
      case 301: {
        const o = objects[v.getUint16(d, true)];
        if (o) {
          if (o.kind === "pen") dc.pen = o;
          else if (o.kind === "brush") dc.brush = o;
          else if (o.kind === "font") dc.font = o;
        }
        break;
      }
      case 496:
        objects[v.getUint16(d, true)] = void 0;
        break;
      case 532:
        dc.pos = [s16(1), s16(0)];
        break;
      case 531: {
        const a = R.pt(...dc.pos), b = R.pt(s16(1), s16(0));
        R.emit(`<path d="M${f2(a[0])} ${f2(a[1])}L${f2(b[0])} ${f2(b[1])}" fill="none" ${R.strokeAttr()}/>`);
        dc.pos = [s16(1), s16(0)];
        break;
      }
      case 804:
        R.poly(pts16(d + 2, s16(0)), true, true, true);
        break;
      case 805:
        R.poly(pts16(d + 2, s16(0)), false, false, true);
        break;
      case 1336: {
        const polys = s16(0);
        let off = d + 2 + polys * 2;
        let pd = "";
        for (let k = 0; k < polys; k++) {
          const c = v.getUint16(d + 2 + k * 2, true);
          const pts = pts16(off, c);
          off += c * 4;
          if (pts.length) pd += "M" + pts.map((q) => f2(q[0]) + " " + f2(q[1])).join("L") + "Z";
        }
        R.shape(pd);
        break;
      }
      case 1051:
        R.shape(R.rectPath(s16(3), s16(2), s16(1), s16(0)));
        break;
      case 1048:
        R.shape(R.ellipsePath(s16(3), s16(2), s16(1), s16(0)));
        break;
      case 1564: {
        const [x0, y0] = R.pt(s16(5), s16(4)), [x1, y1] = R.pt(s16(3), s16(2));
        const [sx, sy] = R.scale();
        const rx = Math.abs(s16(1) * sx) / 2, ry = Math.abs(s16(0) * sy) / 2;
        R.emit(`<rect x="${f2(Math.min(x0, x1))}" y="${f2(Math.min(y0, y1))}" width="${f2(Math.abs(x1 - x0))}" height="${f2(Math.abs(y1 - y0))}" rx="${f2(rx)}" ry="${f2(ry)}" ${R.fillAttr()} ${R.strokeAttr()}/>`);
        break;
      }
      case 2071:
      case 2074:
      case 2096: {
        const kind = fn === 2074 ? "pie" : fn === 2096 ? "chord" : "arc";
        const res = R.arcPath(s16(7), s16(6), s16(5), s16(4), s16(3), s16(2), s16(1), s16(0), kind);
        R.shape(res.d, kind !== "arc", true);
        break;
      }
      case 1313: {
        const len = s16(0);
        const { str } = decodeAnsi(bytes.subarray(d + 2, Math.min(d + 2 + len, p + size)), dc.font.charset, [], dc.font.face);
        const o = d + 2 + len + (len & 1);
        R.text(v.getInt16(o + 2, true), v.getInt16(o, true), str);
        break;
      }
      case 2610: {
        const y = s16(0), x = s16(1), len = s16(2), opts = v.getUint16(d + 6, true);
        let o = d + 8 + (opts & 6 ? 8 : 0);
        const raw = bytes.subarray(o, Math.min(o + len, p + size));
        o += len + (len & 1);
        const adv = [];
        for (let i = 0; i < len && o + i * 2 + 2 <= p + size; i++) adv.push(v.getInt16(o + i * 2, true));
        const { str, dx } = decodeAnsi(raw, dc.font.charset, adv, dc.font.face);
        R.text(x, y, str, { dx });
        break;
      }
      case 3907: {
        const dib = bytes.subarray(d + 22, p + size);
        R.image(dib, s16(10), s16(9), s16(8), s16(7));
        break;
      }
      case 2881: {
        const dib = bytes.subarray(d + 20, p + size);
        R.image(dib, s16(9), s16(8), s16(7), s16(6));
        break;
      }
      case 2368: {
        const dib = bytes.subarray(d + 16, p + size);
        R.image(dib, s16(7), s16(6), s16(5), s16(4));
        break;
      }
      case 1046:
        R.setClipRect(s16(3), s16(2), s16(1), s16(0));
        break;
      case 300:
        if (!v.getUint16(d, true)) R.clipId = null;
        break;
      // SELECTCLIPREGION(null)
      case 1574: {
        if (v.getUint16(d, true) === 15 && size >= 44 && v.getUint32(d + 4, true) === 1128680791 && v.getUint32(d + 8, true) === 1) {
          const cur = v.getUint32(d + 26, true);
          embedded.size = v.getUint32(d + 34, true);
          embedded.chunks.push(bytes.subarray(d + 38, Math.min(d + 38 + cur, p + size)));
        }
        break;
      }
      default:
        break;
    }
    p += size;
  }
  if (embedded.chunks.length) {
    const total = embedded.chunks.reduce((a, c) => a + c.length, 0);
    if (total >= embedded.size && embedded.size > 88) {
      const emf2 = new Uint8Array(total);
      let o = 0;
      for (const c of embedded.chunks) {
        emf2.set(c, o);
        o += c.length;
      }
      const res = parseEmf(emf2.subarray(0, embedded.size));
      if (res && res.R.out.length) return res;
    }
  }
  let box;
  if (bounds) {
    const [x0, y0] = R.pt(bounds.l, bounds.t), [x1, y1] = R.pt(bounds.r, bounds.b);
    box = { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
  } else {
    const win = firstWindow || { org: R.dc.wOrg, ext: R.dc.wExt };
    box = { x: win.org[0], y: win.org[1], w: Math.abs(win.ext[0]) || 100, h: Math.abs(win.ext[1]) || 100 };
  }
  void inch;
  return { R, bounds: box };
}
function emfToSvg(bytes, mime) {
  try {
    let res;
    const isEmf = bytes.length > 44 && bytes[0] === 1 && bytes[40] === 32 && bytes[41] === 69 && bytes[42] === 77 && bytes[43] === 70;
    if (isEmf || mime === "image/x-emf") res = parseEmf(bytes);
    else res = parseWmf(bytes);
    if (!res || !res.bounds || !(res.bounds.w > 0) || !(res.bounds.h > 0)) return null;
    const { R, bounds: b } = res;
    if (!R.out.length) return null;
    return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="${f2(b.x)} ${f2(b.y)} ${f2(b.w)} ${f2(b.h)}" width="${f2(b.w)}" height="${f2(b.h)}" preserveAspectRatio="none">${R.defs.length ? "<defs>" + R.defs.join("") + "</defs>" : ""}${R.out.join("")}</svg>`;
  } catch (e) {
    return null;
  }
}

// src/util/tiff.js
function lzw(src, expected) {
  const out = new Uint8Array(expected);
  let o = 0;
  let pos = 0, bits = 0, buf = 0;
  let codeLen = 9;
  let dict = [];
  const reset = () => {
    dict = [];
    for (let i = 0; i < 256; i++) dict.push([i]);
    dict.push(null, null);
    codeLen = 9;
  };
  reset();
  let prev = null;
  for (; ; ) {
    while (bits < codeLen) {
      if (pos >= src.length) return out.subarray(0, o);
      buf = buf << 8 | src[pos++];
      bits += 8;
    }
    const code = buf >>> bits - codeLen & (1 << codeLen) - 1;
    bits -= codeLen;
    if (code === 257) break;
    if (code === 256) {
      reset();
      prev = null;
      continue;
    }
    let entry;
    if (code < dict.length && dict[code]) entry = dict[code];
    else if (prev) entry = prev.concat(prev[0]);
    else break;
    for (let i = 0; i < entry.length && o < expected; i++) out[o++] = entry[i];
    if (prev) dict.push(prev.concat(entry[0]));
    prev = entry;
    if (dict.length + 1 >= 1 << codeLen && codeLen < 12) codeLen++;
    if (o >= expected) break;
  }
  return out.subarray(0, o);
}
function packBits(src, expected) {
  const out = new Uint8Array(expected);
  let i = 0, o = 0;
  while (i < src.length && o < expected) {
    const n = src[i++] << 24 >> 24;
    if (n >= 0) {
      for (let k = 0; k <= n && i < src.length && o < expected; k++) out[o++] = src[i++];
    } else if (n !== -128) {
      const v = src[i++];
      for (let k = 0; k < 1 - n && o < expected; k++) out[o++] = v;
    }
  }
  return out;
}
function decodeTiff(b) {
  if (b.length < 8) return null;
  const le = b[0] === 73 && b[1] === 73;
  if (!le && !(b[0] === 77 && b[1] === 77)) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u16 = (o) => v.getUint16(o, le), u32 = (o) => v.getUint32(o, le);
  if (u16(2) !== 42) return null;
  const ifd = u32(4);
  if (ifd + 2 > b.length) return null;
  const SIZES = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 16: 8 };
  const tags = {};
  const n = u16(ifd);
  for (let i = 0; i < n; i++) {
    const e = ifd + 2 + i * 12;
    if (e + 12 > b.length) break;
    const tag = u16(e), type = u16(e + 2), count = u32(e + 4);
    const size = (SIZES[type] || 1) * count;
    const off = size <= 4 ? e + 8 : u32(e + 8);
    const vals = [];
    for (let k = 0; k < Math.min(count, 1 << 20); k++) {
      const p = off + k * (SIZES[type] || 1);
      if (p + (SIZES[type] || 1) > b.length) break;
      vals.push(type === 3 ? u16(p) : type === 4 || type === 16 ? u32(p) : type === 5 ? u32(p) / (u32(p + 4) || 1) : b[p]);
    }
    tags[tag] = vals;
  }
  const one = (t, d) => tags[t] && tags[t].length ? tags[t][0] : d;
  const W = one(256, 0), H = one(257, 0);
  if (!W || !H || W * H > 64e6) return null;
  const bps = tags[258] || [1];
  const bits = bps[0];
  const comp = one(259, 1);
  const photo = one(262, 1);
  const spp = one(277, 1);
  const planar = one(284, 1);
  const predictor = one(317, 1);
  const extra = tags[338] || [];
  if (![1, 5, 8, 32773, 32946].includes(comp)) return null;
  if (planar !== 1 && spp > 1) return null;
  const tiled = !!tags[322];
  const tw = tiled ? one(322, W) : W;
  const th = tiled ? one(323, H) : one(278, H);
  const offsets = tiled ? tags[324] : tags[273];
  const counts = tiled ? tags[325] : tags[279];
  if (!offsets || !counts) return null;
  const rowBytes = Math.ceil(tw * spp * bits / 8);
  const chunkBytes = rowBytes * th;
  const across = tiled ? Math.ceil(W / tw) : 1;
  if (W * H > 33554432 || offsets.length > (tiled ? across * Math.ceil(H / th) : Math.ceil(H / th))) return null;
  const samples = new Uint16Array(W * H * spp);
  const maxv = (1 << bits) - 1;
  for (let c = 0; c < offsets.length; c++) {
    const raw = b.subarray(offsets[c], Math.min(b.length, offsets[c] + counts[c]));
    let data;
    if (comp === 1) data = raw;
    else if (comp === 5) data = lzw(raw, chunkBytes);
    else if (comp === 32773) data = packBits(raw, chunkBytes);
    else {
      try {
        data = inflateRaw(raw.subarray(2), Math.max(chunkBytes, 1));
      } catch (e) {
        return null;
      }
    }
    const x0 = tiled ? c % across * tw : 0;
    const y0 = tiled ? Math.floor(c / across) * th : c * th;
    for (let y = 0; y < th && y0 + y < H; y++) {
      const row = y * rowBytes;
      const vals = new Uint16Array(tw * spp);
      for (let i = 0; i < tw * spp; i++) {
        if (bits === 8) vals[i] = data[row + i] || 0;
        else if (bits === 16) vals[i] = le ? data[row + i * 2] | data[row + i * 2 + 1] << 8 : data[row + i * 2] << 8 | data[row + i * 2 + 1];
        else {
          const bit = i * bits;
          const byte = data[row + (bit >> 3)] || 0;
          vals[i] = byte >> 8 - bits - (bit & 7) & maxv;
        }
      }
      if (predictor === 2) for (let i = spp; i < tw * spp; i++) vals[i] = vals[i] + vals[i - spp] & maxv;
      for (let x = 0; x < tw && x0 + x < W; x++) {
        for (let s = 0; s < spp; s++) samples[((y0 + y) * W + x0 + x) * spp + s] = vals[x * spp + s];
      }
    }
  }
  const rgba = new Uint8Array(W * H * 4);
  const to8 = (val3) => bits === 8 ? val3 : bits === 16 ? val3 >> 8 : Math.round(val3 * 255 / maxv);
  const cmap = tags[320];
  const alphaIdx = spp > (photo === 2 ? 3 : photo === 5 ? 4 : 1) ? photo === 2 ? 3 : photo === 5 ? 4 : 1 : -1;
  const premultiplied = extra[0] === 1;
  for (let p = 0; p < W * H; p++) {
    const s = p * spp, o = p * 4;
    let r, g, bl;
    if (photo === 2) {
      r = to8(samples[s]);
      g = to8(samples[s + 1]);
      bl = to8(samples[s + 2]);
    } else if (photo === 3 && cmap) {
      const n3 = cmap.length / 3, i = samples[s];
      r = cmap[i] >> 8;
      g = cmap[n3 + i] >> 8;
      bl = cmap[2 * n3 + i] >> 8;
    } else if (photo === 5) {
      const k = 255 - to8(samples[s + 3]);
      r = (255 - to8(samples[s])) * k / 255;
      g = (255 - to8(samples[s + 1])) * k / 255;
      bl = (255 - to8(samples[s + 2])) * k / 255;
    } else {
      const gray = to8(samples[s]);
      r = g = bl = photo === 0 ? 255 - gray : gray;
    }
    let a = alphaIdx >= 0 ? to8(samples[s + alphaIdx]) : 255;
    if (premultiplied && a > 0 && a < 255) {
      r = r * 255 / a;
      g = g * 255 / a;
      bl = bl * 255 / a;
    }
    rgba[o] = Math.min(255, r);
    rgba[o + 1] = Math.min(255, g);
    rgba[o + 2] = Math.min(255, bl);
    rgba[o + 3] = a;
  }
  return { width: W, height: H, rgba };
}

// src/util/deflate.js
var LEN_BASE2 = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
var LEN_EXTRA2 = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
var DIST_BASE2 = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
var DIST_EXTRA2 = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
var CL_ORDER2 = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
var LEN_CODE = new Uint8Array(259);
for (let c = 0; c < 29; c++) for (let l = LEN_BASE2[c]; l < (c < 28 ? LEN_BASE2[c + 1] : 259); l++) LEN_CODE[l] = c;
function distCode(d) {
  let lo = 0, hi = 29;
  while (lo < hi) {
    const mid = lo + hi + 1 >> 1;
    if (DIST_BASE2[mid] <= d) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}
var BitWriter = class {
  constructor(size) {
    this.buf = new Uint8Array(Math.max(1024, size));
    this.pos = 0;
    this.bit = 0;
    this.acc = 0;
  }
  ensure(n) {
    if (this.pos + n < this.buf.length) return;
    const nb = new Uint8Array(Math.max(this.buf.length * 2, this.pos + n + 1024));
    nb.set(this.buf.subarray(0, this.pos));
    this.buf = nb;
  }
  /** Write `n` bits of `v`, least significant first. */
  bits(v, n) {
    this.acc |= v << this.bit;
    this.bit += n;
    while (this.bit >= 8) {
      this.ensure(1);
      this.buf[this.pos++] = this.acc & 255;
      this.acc >>>= 8;
      this.bit -= 8;
    }
  }
  /** Write a Huffman code (stored MSB first). */
  code(c, n) {
    let r = 0;
    for (let i = 0; i < n; i++) {
      r = r << 1 | c & 1;
      c >>= 1;
    }
    this.bits(r, n);
  }
  align() {
    if (this.bit > 0) this.bits(0, 8 - this.bit);
  }
  bytes() {
    this.align();
    return this.buf.subarray(0, this.pos);
  }
};
function codeLengths(freq, maxBits) {
  const n = freq.length;
  const lens = new Uint8Array(n);
  const used = [];
  for (let i2 = 0; i2 < n; i2++) if (freq[i2]) used.push(i2);
  if (used.length === 0) return lens;
  if (used.length === 1) {
    lens[used[0]] = 1;
    lens[used[0] === 0 ? 1 : 0] = 1;
    return lens;
  }
  let nodes = used.map((s) => ({ f: freq[s], s, l: null, r: null }));
  nodes.sort((a, b) => a.f - b.f);
  const queue = [];
  let i = 0;
  const take = () => i < nodes.length && (!queue.length || nodes[i].f <= queue[0].f) ? nodes[i++] : queue.shift();
  while (nodes.length - i + queue.length > 1) {
    const a = take(), b = take();
    queue.push({ f: a.f + b.f, s: -1, l: a, r: b });
  }
  const root = queue[0] || nodes[i];
  const walk = (nd, d) => {
    if (nd.s >= 0) {
      lens[nd.s] = Math.max(1, d);
      return;
    }
    walk(nd.l, d + 1);
    walk(nd.r, d + 1);
  };
  walk(root, 0);
  let over = false;
  for (const s of used) if (lens[s] > maxBits) {
    lens[s] = maxBits;
    over = true;
  }
  if (over) {
    const kraft = () => used.reduce((a, s) => a + 2 ** (maxBits - lens[s]), 0);
    let k = kraft();
    const limit = 2 ** maxBits;
    const order = used.slice().sort((a, b) => freq[a] - freq[b]);
    while (k > limit) {
      for (const s of order) {
        if (lens[s] < maxBits) {
          k -= 2 ** (maxBits - lens[s] - 1);
          lens[s]++;
          if (k <= limit) break;
        }
      }
    }
    while (k < limit) {
      let changed = false;
      for (let j = order.length - 1; j >= 0 && k < limit; j--) {
        const s = order[j];
        const gain = 2 ** (maxBits - lens[s]);
        if (lens[s] > 1 && k + gain <= limit) {
          lens[s]--;
          k += gain;
          changed = true;
        }
      }
      if (!changed) break;
    }
  }
  return lens;
}
function canonical(lens) {
  const max = Math.max(0, ...lens);
  const blCount = new Uint16Array(max + 1);
  for (const l of lens) if (l) blCount[l]++;
  const next = new Uint16Array(max + 2);
  let code = 0;
  for (let b = 1; b <= max; b++) {
    code = code + blCount[b - 1] << 1;
    next[b] = code;
  }
  const codes = new Uint16Array(lens.length);
  for (let s = 0; s < lens.length; s++) if (lens[s]) codes[s] = next[lens[s]]++;
  return codes;
}
function rleLengths(lens) {
  const out = [];
  for (let i = 0; i < lens.length; ) {
    const v = lens[i];
    let run = 1;
    while (i + run < lens.length && lens[i + run] === v) run++;
    let left = run;
    if (v === 0) {
      while (left >= 11) {
        const k = Math.min(138, left);
        out.push([18, k - 11, 7]);
        left -= k;
      }
      if (left >= 3) {
        out.push([17, left - 3, 3]);
        left = 0;
      }
    } else {
      out.push([v, 0, 0]);
      left--;
      while (left >= 3) {
        const k = Math.min(6, left);
        out.push([16, k - 3, 2]);
        left -= k;
      }
    }
    while (left-- > 0) out.push([v, 0, 0]);
    i += run;
  }
  return out;
}
function writeBlock(w, syms, final) {
  const lf = new Uint32Array(286), df = new Uint32Array(30);
  for (const s of syms) {
    if (s < 256) lf[s]++;
    else {
      lf[257 + LEN_CODE[s >>> 16 & 511]]++;
      df[distCode(s & 65535)]++;
    }
  }
  lf[256] = 1;
  const ll = codeLengths(lf, 15), dl = codeLengths(df, 15);
  if (!dl.some((x) => x)) dl[0] = 1;
  let hlit = 286;
  while (hlit > 257 && !ll[hlit - 1]) hlit--;
  let hdist = 30;
  while (hdist > 1 && !dl[hdist - 1]) hdist--;
  const all = new Uint8Array(hlit + hdist);
  all.set(ll.subarray(0, hlit), 0);
  all.set(dl.subarray(0, hdist), hlit);
  const rle = rleLengths(all);
  const cf = new Uint32Array(19);
  for (const [s] of rle) cf[s]++;
  const cl = codeLengths(cf, 7);
  let hclen = 19;
  while (hclen > 4 && !cl[CL_ORDER2[hclen - 1]]) hclen--;
  const lc = canonical(ll), dc = canonical(dl), cc = canonical(cl);
  w.bits(final ? 1 : 0, 1);
  w.bits(2, 2);
  w.bits(hlit - 257, 5);
  w.bits(hdist - 1, 5);
  w.bits(hclen - 4, 4);
  for (let i = 0; i < hclen; i++) w.bits(cl[CL_ORDER2[i]], 3);
  for (const [s, extra, n] of rle) {
    w.code(cc[s], cl[s]);
    if (n) w.bits(extra, n);
  }
  for (const s of syms) {
    if (s < 256) {
      w.code(lc[s], ll[s]);
      continue;
    }
    const len = s >>> 16 & 511, dist = s & 65535;
    const c = LEN_CODE[len];
    w.code(lc[257 + c], ll[257 + c]);
    if (LEN_EXTRA2[c]) w.bits(len - LEN_BASE2[c], LEN_EXTRA2[c]);
    const d = distCode(dist);
    w.code(dc[d], dl[d]);
    if (DIST_EXTRA2[d]) w.bits(dist - DIST_BASE2[d], DIST_EXTRA2[d]);
  }
  w.code(lc[256], ll[256]);
}
function deflateRaw(data) {
  const n = data.length;
  const w = new BitWriter((n >> 1) + 64);
  const HBITS = 15, HSIZE = 1 << HBITS, WMASK = 32767;
  const head = new Int32Array(HSIZE).fill(-1);
  const prev = new Int32Array(32768);
  const hash = (i2) => (data[i2] << 10 ^ data[i2 + 1] << 5 ^ data[i2 + 2]) & HSIZE - 1;
  let syms = [];
  const BLOCK = 1 << 16;
  let i = 0;
  while (i < n) {
    let bestLen = 0, bestDist = 0;
    if (i + 2 < n) {
      const h = hash(i);
      let j = head[h], chain = 48;
      const maxLen = Math.min(258, n - i);
      while (j >= 0 && i - j <= 32768 && chain-- > 0) {
        if (data[j + bestLen] === data[i + bestLen] && data[j] === data[i]) {
          let l = 0;
          while (l < maxLen && data[j + l] === data[i + l]) l++;
          if (l > bestLen) {
            bestLen = l;
            bestDist = i - j;
            if (l === maxLen) break;
          }
        }
        const pj = prev[j & WMASK];
        if (pj >= j) break;
        j = pj;
      }
      prev[i & WMASK] = head[h];
      head[h] = i;
    }
    if (bestLen >= 3) {
      syms.push(bestLen << 16 | bestDist);
      for (let k = 1; k < bestLen; k++) {
        const p = i + k;
        if (p + 2 < n) {
          const h = hash(p);
          prev[p & WMASK] = head[h];
          head[h] = p;
        }
      }
      i += bestLen;
    } else {
      syms.push(data[i]);
      i++;
    }
    if (syms.length >= BLOCK) {
      writeBlock(w, syms, false);
      syms = [];
    }
  }
  writeBlock(w, syms, true);
  return w.bytes();
}
function adler32(data) {
  let a = 1, b = 0;
  for (let i = 0; i < data.length; ) {
    const end = Math.min(data.length, i + 3800);
    for (; i < end; i++) {
      a += data[i];
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  return (b << 16 | a) >>> 0;
}
function zlibCompress(data) {
  const body = deflateRaw(data);
  const out = new Uint8Array(body.length + 6);
  out[0] = 120;
  out[1] = 156;
  out.set(body, 2);
  const a = adler32(data);
  out[out.length - 4] = a >>> 24;
  out[out.length - 3] = a >>> 16 & 255;
  out[out.length - 2] = a >>> 8 & 255;
  out[out.length - 1] = a & 255;
  return out;
}

// src/util/png.js
var CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 3988292384 ^ c >>> 1 : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes, start, end) {
  let c = 4294967295;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ c >>> 8;
  return (c ^ 4294967295) >>> 0;
}
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  v.setUint32(8 + data.length, crc32(out, 4, 8 + data.length));
  return out;
}
function encodePng(w, h, rgba) {
  let opaque = true;
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) {
    opaque = false;
    break;
  }
  const bpp = opaque ? 3 : 4;
  const stride = w * bpp;
  const raw = new Uint8Array((stride + 1) * h);
  const cur = new Uint8Array(stride), prev = new Uint8Array(stride), cand = new Uint8Array(stride);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = (y * w + x) * 4, d = x * bpp;
      cur[d] = rgba[s];
      cur[d + 1] = rgba[s + 1];
      cur[d + 2] = rgba[s + 2];
      if (bpp === 4) cur[d + 3] = rgba[s + 3];
    }
    let best = 0, bestScore = Infinity;
    const out = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let f = 0; f < 5; f++) {
      let score = 0;
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
        let p;
        switch (f) {
          case 0:
            p = 0;
            break;
          case 1:
            p = a;
            break;
          case 2:
            p = b;
            break;
          case 3:
            p = a + b >> 1;
            break;
          default: {
            const pa = Math.abs(b - c), pb = Math.abs(a - c), pc2 = Math.abs(a + b - 2 * c);
            p = pa <= pb && pa <= pc2 ? a : pb <= pc2 ? b : c;
          }
        }
        const v = cur[i] - p & 255;
        cand[i] = v;
        score += v < 128 ? v : 256 - v;
        if (score >= bestScore) break;
      }
      if (score < bestScore) {
        bestScore = score;
        best = f;
        out.set(cand);
      }
    }
    raw[y * (stride + 1)] = best;
    prev.set(cur);
  }
  const ihdr = new Uint8Array(13);
  const hv = new DataView(ihdr.buffer);
  hv.setUint32(0, w);
  hv.setUint32(4, h);
  ihdr[8] = 8;
  ihdr[9] = opaque ? 2 : 6;
  const sig = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
  const parts = [sig, chunk("IHDR", ihdr), chunk("IDAT", zlibCompress(raw)), chunk("IEND", new Uint8Array(0))];
  const total = parts.reduce((a, p) => a + p.length, 0);
  const png2 = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    png2.set(p, o);
    o += p.length;
  }
  return png2;
}

// src/util/webimage.js
function toWebImage(bytes, mime) {
  if (!bytes) return null;
  if (mime === "image/x-emf" || mime === "image/x-wmf") {
    const svg2 = emfToSvg(bytes, mime);
    return svg2 ? { bytes: new TextEncoder().encode(svg2), mime: "image/svg+xml", ext: "svg" } : null;
  }
  if (mime === "image/tiff") {
    let img = null;
    try {
      img = decodeTiff(bytes);
    } catch (e) {
      img = null;
    }
    return img ? { bytes: encodePng(img.width, img.height, img.rgba), mime: "image/png", ext: "png" } : null;
  }
  return null;
}

// src/render/context.js
var RenderContext = class {
  /**
   * @param {object} pres presentation model
   * @param {object} opts
   *   mediaUrl(media) => string  custom media URL resolver
   *   idPrefix: prefix for generated ids (default "pp")
   */
  constructor(pres, opts = {}) {
    this.pres = pres;
    this.opts = opts;
    this.prefix = opts.idPrefix || "pp";
    this.seq = 0;
    this.urls = /* @__PURE__ */ new Map();
    this.slide = null;
  }
  uid(kind = "d") {
    return this.prefix + "-" + kind + (this.seq++).toString(36);
  }
  /** URL for a media descriptor (data URI by default), escaped for use in attributes. */
  url(media) {
    if (!media) return "";
    if (media.external) return "";
    if (this.urls.has(media.id)) return this.urls.get(media.id);
    let url;
    if (this.opts.mediaUrl) url = this.opts.mediaUrl(media, this.pres.media);
    if (!url) {
      let bytes = this.pres.media.bytes(media.id);
      let mime = media.mime;
      if (this.opts.convertMetafiles !== false) {
        const web = toWebImage(bytes, mime);
        if (web) ({ bytes, mime } = web);
      }
      const type = String(mime).split(";")[0].trim();
      url = bytes && /^[a-z]+\/[a-z0-9.+-]+$/i.test(type) ? "data:" + type + ";base64," + toBase64(bytes) : "";
    } else url = /^(data:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+\/=]*|blob:[^\s'"<>()\\]*)$/i.test(url) ? escapeXml(url) : "";
    this.urls.set(media.id, url);
    return url;
  }
};

// src/render/paint.js
var PATTERNS = {
  horz: [255, 0, 0, 0, 0, 0, 0, 0],
  vert: [128, 128, 128, 128, 128, 128, 128, 128],
  ltHorz: [255, 0, 0, 0, 255, 0, 0, 0],
  ltVert: [136, 136, 136, 136, 136, 136, 136, 136],
  dkHorz: [255, 255, 0, 0, 255, 255, 0, 0],
  dkVert: [204, 204, 204, 204, 204, 204, 204, 204],
  narHorz: [255, 0, 255, 0, 255, 0, 255, 0],
  narVert: [170, 170, 170, 170, 170, 170, 170, 170],
  dashHorz: [240, 0, 0, 0, 15, 0, 0, 0],
  dashVert: [128, 128, 128, 128, 8, 8, 8, 8],
  cross: [255, 128, 128, 128, 128, 128, 128, 128],
  dnDiag: [128, 64, 32, 16, 8, 4, 2, 1],
  upDiag: [1, 2, 4, 8, 16, 32, 64, 128],
  ltDnDiag: [136, 68, 34, 17, 136, 68, 34, 17],
  ltUpDiag: [17, 34, 68, 136, 17, 34, 68, 136],
  dkDnDiag: [204, 102, 51, 153, 204, 102, 51, 153],
  dkUpDiag: [51, 102, 204, 153, 51, 102, 204, 153],
  wdDnDiag: [193, 224, 112, 56, 28, 14, 7, 131],
  wdUpDiag: [131, 7, 14, 28, 56, 112, 224, 193],
  dashDnDiag: [136, 68, 34, 17, 0, 0, 0, 0],
  dashUpDiag: [17, 34, 68, 136, 0, 0, 0, 0],
  diagCross: [129, 66, 36, 24, 24, 36, 66, 129],
  smCheck: [204, 204, 51, 51, 204, 204, 51, 51],
  lgCheck: [240, 240, 240, 240, 15, 15, 15, 15],
  smGrid: [255, 136, 136, 136, 255, 136, 136, 136],
  lgGrid: [255, 128, 128, 128, 128, 128, 128, 128],
  dotGrid: [170, 0, 128, 0, 128, 0, 128, 0],
  smConfetti: [128, 4, 64, 2, 32, 1, 16, 8],
  lgConfetti: [140, 12, 192, 200, 49, 48, 3, 19],
  horzBrick: [255, 128, 128, 128, 255, 8, 8, 8],
  diagBrick: [128, 64, 32, 16, 24, 36, 66, 129],
  solidDmnd: [8, 28, 62, 127, 62, 28, 8, 0],
  openDmnd: [128, 65, 34, 20, 8, 20, 34, 65],
  dotDmnd: [128, 0, 34, 0, 8, 0, 34, 0],
  plaid: [170, 85, 170, 85, 240, 240, 240, 240],
  sphere: [119, 137, 143, 143, 119, 152, 248, 248],
  weave: [136, 84, 34, 69, 136, 20, 34, 81],
  divot: [0, 32, 16, 32, 0, 4, 8, 4],
  shingle: [3, 132, 72, 48, 12, 2, 1, 1],
  wave: [0, 24, 164, 66, 0, 24, 164, 66],
  trellis: [255, 102, 255, 153, 255, 102, 255, 153],
  zigZag: [129, 66, 36, 24, 129, 66, 36, 24]
};
var BAYER = [
  [0, 32, 8, 40, 2, 34, 10, 42],
  [48, 16, 56, 24, 50, 18, 58, 26],
  [12, 44, 4, 36, 14, 46, 6, 38],
  [60, 28, 52, 20, 62, 30, 54, 22],
  [3, 35, 11, 43, 1, 33, 9, 41],
  [51, 19, 59, 27, 49, 17, 57, 25],
  [15, 47, 7, 39, 13, 45, 5, 37],
  [63, 31, 55, 23, 61, 29, 53, 21]
];
function patternBits(prst) {
  if (PATTERNS[prst]) return PATTERNS[prst];
  const m = /^pct(\d+)$/.exec(prst || "");
  const pct2 = m ? Number(m[1]) : 50;
  const rows = [];
  for (let y = 0; y < 8; y++) {
    let b = 0;
    for (let x = 0; x < 8; x++) if (BAYER[y][x] < pct2 / 100 * 64) b |= 128 >> x;
    rows.push(b);
  }
  return rows;
}
function patternSvgMarkup(fill) {
  const bits = patternBits(fill.prst);
  let d = "";
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) if (bits[y] & 128 >> x) d += `M${x} ${y}h1v1h-1z`;
  }
  return `<rect width="8" height="8" fill="${css(fill.bg)}"/>` + (d ? `<path d="${d}" fill="${css(fill.fg)}"/>` : "");
}
function stopsMarkup(stops, reverse = false) {
  const list = reverse ? stops.map((s) => ({ pos: 1 - s.pos, color: s.color })).reverse() : stops;
  return list.map((s) => {
    const a = s.color.a === void 0 ? 1 : s.color.a;
    return `<stop offset="${r4(Math.max(0, Math.min(1, s.pos)))}" stop-color="${css({ ...s.color, a: 1 })}"${a < 1 ? ` stop-opacity="${r4(a)}"` : ""}/>`;
  }).join("");
}
function rectGradient(id, fill, w, h, x0, y0, x1, y1, rc, defs) {
  const cl = (v, m) => Math.max(0, Math.min(m, v));
  x0 = cl(x0, w);
  x1 = cl(x1, w);
  y0 = cl(y0, h);
  y1 = cl(y1, h);
  if (x1 < x0) x0 = x1 = (x0 + x1) / 2;
  if (y1 < y0) y0 = y1 = (y0 + y1) / 2;
  const ah = (x0 + w - x1) / 2, av = (y0 + h - y1) / 2;
  if (ah > av && ah > 0) {
    const k = av / ah;
    x0 *= k;
    x1 = w - (w - x1) * k;
  } else if (av > ah && av > 0) {
    const k = ah / av;
    y0 *= k;
    y1 = h - (h - y1) * k;
  }
  const stops = stopsMarkup(fill.stops);
  const band = (pts, gx1, gy1, gx2, gy2) => {
    const gid = rc.uid("g");
    defs.push(`<linearGradient id="${gid}" gradientUnits="userSpaceOnUse" x1="${r2(gx1)}" y1="${r2(gy1)}" x2="${r2(gx2)}" y2="${r2(gy2)}">${stops}</linearGradient>`);
    return `<path d="M${pts.map((p) => r2(p[0]) + " " + r2(p[1])).join("L")}Z" fill="url(#${gid})" stroke="url(#${gid})" stroke-width="0.75"/>`;
  };
  const first = fill.stops.reduce((a, b) => b.pos < a.pos ? b : a, fill.stops[0]);
  const fa = first.color.a === void 0 ? 1 : first.color.a;
  let body = "";
  if (x0 > 0) body += band([[0, 0], [x0, y0], [x0, y1], [0, h]], x0, 0, 0, 0);
  if (x1 < w) body += band([[w, 0], [x1, y0], [x1, y1], [w, h]], x1, 0, w, 0);
  if (y0 > 0) body += band([[0, 0], [w, 0], [x1, y0], [x0, y0]], 0, y0, 0, 0);
  if (y1 < h) body += band([[0, h], [w, h], [x1, y1], [x0, y1]], 0, y1, 0, h);
  if (x1 > x0 && y1 > y0) body += `<rect x="${r2(x0)}" y="${r2(y0)}" width="${r2(x1 - x0)}" height="${r2(y1 - y0)}" fill="${css({ ...first.color, a: 1 })}"${fa < 1 ? ` fill-opacity="${r4(fa)}"` : ""}/>`;
  return `<pattern id="${id}" patternUnits="userSpaceOnUse" x="0" y="0" width="${r2(Math.max(w, 0.01))}" height="${r2(Math.max(h, 0.01))}">${body}</pattern>`;
}
function linearVector(angle, w, h, scaled) {
  const t = angle * Math.PI / 180;
  const c = Math.cos(t), s = Math.sin(t);
  if (scaled) {
    const L2 = (Math.abs(c) + Math.abs(s)) / 2;
    return { x1: (0.5 - c * L2) * w, y1: (0.5 - s * L2) * h, x2: (0.5 + c * L2) * w, y2: (0.5 + s * L2) * h };
  }
  const L = (Math.abs(w * c) + Math.abs(h * s)) / 2;
  return { x1: w / 2 - c * L, y1: h / 2 - s * L, x2: w / 2 + c * L, y2: h / 2 + s * L };
}
function imageFilter(effects, rc) {
  if (!effects || !effects.length) return null;
  const id = rc.uid("if");
  let f = `<filter id="${id}" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">`;
  let last = "SourceGraphic";
  let n = 0;
  const step = () => "r" + n++;
  for (const e of effects) {
    const out = step();
    switch (e.type) {
      case "grayscale":
        f += `<feColorMatrix in="${last}" type="saturate" values="0" result="${out}"/>`;
        break;
      case "biLevel": {
        const g = step();
        f += `<feColorMatrix in="${last}" type="matrix" values="0.2126 0.7152 0.0722 0 0 0.2126 0.7152 0.0722 0 0 0.2126 0.7152 0.0722 0 0 0 0 0 1 0" result="${g}"/>`;
        const steps = 50;
        const k = Math.round(e.thresh * steps);
        const tv = Array.from({ length: steps }, (_, i) => i < k ? 0 : 1).join(" ");
        f += `<feComponentTransfer in="${g}" result="${out}"><feFuncR type="discrete" tableValues="${tv}"/><feFuncG type="discrete" tableValues="${tv}"/><feFuncB type="discrete" tableValues="${tv}"/></feComponentTransfer>`;
        break;
      }
      case "lum": {
        const c = Math.max(-0.99, Math.min(0.99, e.contrast));
        const slope = c >= 0 ? 1 / (1 - c) : 1 + c;
        const intercept = 0.5 - 0.5 * slope + e.bright;
        const fn = `type="linear" slope="${r4(slope)}" intercept="${r4(intercept)}"`;
        f += `<feComponentTransfer in="${last}" result="${out}"><feFuncR ${fn}/><feFuncG ${fn}/><feFuncB ${fn}/></feComponentTransfer>`;
        break;
      }
      case "duotone": {
        const g = step();
        f += `<feColorMatrix in="${last}" type="matrix" values="0.2126 0.7152 0.0722 0 0 0.2126 0.7152 0.0722 0 0 0.2126 0.7152 0.0722 0 0 0 0 0 1 0" result="${g}"/>`;
        const ch = (k) => `${r4(e.c1[k] / 255)} ${r4(e.c2[k] / 255)}`;
        f += `<feComponentTransfer in="${g}" result="${out}"><feFuncR type="table" tableValues="${ch("r")}"/><feFuncG type="table" tableValues="${ch("g")}"/><feFuncB type="table" tableValues="${ch("b")}"/></feComponentTransfer>`;
        break;
      }
      case "clrChange": {
        const tol = 6;
        const table = (v) => Array.from({ length: 256 }, (_, i) => Math.abs(i - v) <= tol ? 0 : 1).join(" ");
        const m = step();
        f += `<feComponentTransfer in="${last}" result="${m}"><feFuncR type="discrete" tableValues="${table(Math.round(e.from.r))}"/><feFuncG type="discrete" tableValues="${table(Math.round(e.from.g))}"/><feFuncB type="discrete" tableValues="${table(Math.round(e.from.b))}"/><feFuncA type="identity"/></feComponentTransfer>`;
        const mask = step();
        const keep = e.to && e.to.a !== void 0 ? e.to.a : 0;
        f += `<feColorMatrix in="${m}" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 ${1 - keep} ${1 - keep} ${1 - keep} 0 ${keep}" result="${mask}"/>`;
        f += `<feComposite in="${last}" in2="${mask}" operator="in" result="${out}"/>`;
        break;
      }
      case "clrRepl": {
        const c = e.color;
        f += `<feColorMatrix in="${last}" type="matrix" values="0 0 0 0 ${r4(c.r / 255)} 0 0 0 0 ${r4(c.g / 255)} 0 0 0 0 ${r4(c.b / 255)} 0 0 0 1 0" result="${out}"/>`;
        break;
      }
      case "hsl": {
        const g = step();
        f += `<feColorMatrix in="${last}" type="hueRotate" values="${r2(e.hue)}" result="${g}"/>`;
        f += `<feColorMatrix in="${g}" type="saturate" values="${r4(Math.max(0, 1 + e.sat))}" result="${out}"/>`;
        break;
      }
      case "tint": {
        f += `<feColorMatrix in="${last}" type="saturate" values="${r4(Math.max(0, 1 - e.amt))}" result="${out}"/>`;
        break;
      }
      case "blur":
        f += `<feGaussianBlur in="${last}" stdDeviation="${r2(e.rad / 2)}" result="${out}"/>`;
        break;
      case "alphaInv":
        f += `<feColorMatrix in="${last}" type="matrix" values="1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 -1 1" result="${out}"/>`;
        break;
      default:
        n--;
        continue;
    }
    last = out;
  }
  f += "</filter>";
  if (last === "SourceGraphic") return null;
  return { id, markup: f };
}
function blipRect(fill, w, h) {
  const fr = fill.stretch || { l: 0, t: 0, r: 0, b: 0 };
  const fx = fr.l * w, fy = fr.t * h;
  const fw = w * (1 - fr.l - fr.r), fh = h * (1 - fr.t - fr.b);
  const sr = fill.srcRect || { l: 0, t: 0, r: 0, b: 0 };
  const vw = 1 - sr.l - sr.r || 1;
  const vh = 1 - sr.t - sr.b || 1;
  const iw = fw / vw, ih = fh / vh;
  return { x: fx - sr.l * iw, y: fy - sr.t * ih, w: iw, h: ih, clip: { x: fx, y: fy, w: fw, h: fh } };
}
function blipImageMarkup(fill, w, h, rc, defs) {
  const href = rc.url(fill.image);
  if (!href) return "";
  const filt = imageFilter(fill.effects, rc);
  if (filt) defs.push(filt.markup);
  const op = fill.alpha < 1 ? ` opacity="${r4(fill.alpha)}"` : "";
  const fa = filt ? ` filter="url(#${filt.id})"` : "";
  if (fill.tile && fill.image) {
    return null;
  }
  const b = blipRect(fill, w, h);
  return `<image href="${href}" x="${r2(b.x)}" y="${r2(b.y)}" width="${r2(b.w)}" height="${r2(b.h)}" preserveAspectRatio="none"${op}${fa}/>`;
}
function tilePattern(fill, w, h, rc, defs) {
  const href = rc.url(fill.image);
  const img = fill.image || {};
  const t = fill.tile;
  const nw = img.width ? img.width * 96 / (img.dpiX || 96) : 64;
  const nh = img.height ? img.height * 96 / (img.dpiY || 96) : 64;
  const tw = Math.max(1, nw * t.sx);
  const th = Math.max(1, nh * t.sy);
  const al = t.algn || "tl";
  let ax = 0, ay = 0;
  if (/r$/.test(al)) ax = w - tw;
  else if (al === "t" || al === "b" || al === "ctr") ax = (w - tw) / 2;
  if (/^b/.test(al)) ay = h - th;
  else if (al === "l" || al === "r" || al === "ctr") ay = (h - th) / 2;
  const fx = t.flip === "x" || t.flip === "xy";
  const fy = t.flip === "y" || t.flip === "xy";
  const pw = tw * (fx ? 2 : 1), ph = th * (fy ? 2 : 1);
  const id = rc.uid("pt");
  const filt = imageFilter(fill.effects, rc);
  if (filt) defs.push(filt.markup);
  const op = fill.alpha < 1 ? ` opacity="${r4(fill.alpha)}"` : "";
  const fa = filt ? ` filter="url(#${filt.id})"` : "";
  const im = (tr) => `<image href="${href}" width="${r2(tw)}" height="${r2(th)}" preserveAspectRatio="none"${op}${fa}${tr ? ` transform="${tr}"` : ""}/>`;
  let body = im("");
  if (fx) body += im(`translate(${r2(2 * tw)} 0) scale(-1 1)`);
  if (fy) body += im(`translate(0 ${r2(2 * th)}) scale(1 -1)`);
  if (fx && fy) body += im(`translate(${r2(2 * tw)} ${r2(2 * th)}) scale(-1 -1)`);
  defs.push(`<pattern id="${id}" patternUnits="userSpaceOnUse" x="${r2(ax + t.tx)}" y="${r2(ay + t.ty)}" width="${r2(pw)}" height="${r2(ph)}">${body}</pattern>`);
  return `url(#${id})`;
}
function svgPaint(fill, w, h, rc, defs, o = {}) {
  if (!fill || fill.type === "none" || fill.type === "grad" && !fill.stops.length) return { paint: "none" };
  switch (fill.type) {
    case "solid": {
      const a = fill.color.a === void 0 ? 1 : fill.color.a;
      return { paint: css({ ...fill.color, a: 1 }), opacity: a < 1 ? a : void 0 };
    }
    case "grad": {
      const id = rc.uid("g");
      if (fill.path) {
        const ftr = fill.fillToRect || { l: 0, t: 0, r: 0, b: 0 };
        const fx0 = ftr.l * w, fy0 = ftr.t * h, fx1 = (1 - ftr.r) * w, fy1 = (1 - ftr.b) * h;
        const cx = (fx0 + fx1) / 2, cy = (fy0 + fy1) / 2;
        if (fill.path === "circle") {
          const r = Math.max(Math.hypot(cx, cy), Math.hypot(w - cx, cy), Math.hypot(cx, h - cy), Math.hypot(w - cx, h - cy)) || 1;
          defs.push(`<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${r2(cx)}" cy="${r2(cy)}" r="${r2(r)}">${stopsMarkup(fill.stops)}</radialGradient>`);
        } else if (fill.path === "shape" && o.round) {
          const rx = Math.max(cx, w - cx) || 1, ry = Math.max(cy, h - cy) || 1;
          defs.push(`<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1" gradientTransform="translate(${r2(cx)} ${r2(cy)}) scale(${r2(rx)} ${r2(ry)})">${stopsMarkup(fill.stops)}</radialGradient>`);
        } else {
          defs.push(rectGradient(id, fill, w, h, fx0, fy0, fx1, fy1, rc, defs));
        }
        return { paint: `url(#${id})` };
      }
      let ang = fill.angle || 0;
      if (!fill.rotWithShape && o.rot) ang -= o.rot;
      const v = linearVector(ang, w, h, fill.scaled);
      defs.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${r2(v.x1)}" y1="${r2(v.y1)}" x2="${r2(v.x2)}" y2="${r2(v.y2)}">${stopsMarkup(fill.stops)}</linearGradient>`);
      return { paint: `url(#${id})` };
    }
    case "patt": {
      const id = rc.uid("p");
      defs.push(`<pattern id="${id}" patternUnits="userSpaceOnUse" width="8" height="8">${patternSvgMarkup(fill)}</pattern>`);
      return { paint: `url(#${id})` };
    }
    case "blip": {
      if (!fill.image) return { paint: "none" };
      if (fill.tile) return { paint: tilePattern(fill, w, h, rc, defs) };
      const id = rc.uid("b");
      const img = blipImageMarkup(fill, w, h, rc, defs);
      defs.push(`<pattern id="${id}" patternUnits="userSpaceOnUse" x="0" y="0" width="${r2(Math.max(w, 0.01))}" height="${r2(Math.max(h, 0.01))}">${img}</pattern>`);
      return { paint: `url(#${id})` };
    }
    default:
      return { paint: "none" };
  }
}
function cssBackground(fill, rc, w = 100, h = 100) {
  if (!fill || fill.type === "none" || fill.type === "grad" && !fill.stops.length) return "";
  switch (fill.type) {
    case "solid":
      return css(fill.color);
    case "grad": {
      const stops = fill.stops.map((s) => `${css(s.color)} ${r2(s.pos * 100)}%`).join(",");
      if (fill.path) {
        const ftr = fill.fillToRect || { l: 0, t: 0, r: 0, b: 0 };
        const cx = (ftr.l + 1 - ftr.r) / 2 * 100, cy = (ftr.t + 1 - ftr.b) / 2 * 100;
        return `radial-gradient(${fill.path === "circle" ? "circle" : "ellipse"} farthest-corner at ${r2(cx)}% ${r2(cy)}%,${stops})`;
      }
      return `linear-gradient(${r2((fill.angle || 0) + 90)}deg,${stops})`;
    }
    case "patt": {
      const svg2 = `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8">${patternSvgMarkup(fill)}</svg>`;
      return `url('data:image/svg+xml,${encodeURIComponent(svg2).replace(/'/g, "%27")}')`;
    }
    case "blip": {
      const u = rc.url(fill.image);
      if (!u) return "";
      if (fill.tile) return `url('${u}')`;
      return `url('${u}') center/100% 100% no-repeat`;
    }
    default:
      return "";
  }
}
function fillColor(fill) {
  if (!fill) return null;
  if (fill.type === "solid") return fill.color;
  if (fill.type === "grad" && fill.stops.length) return fill.stops[0].color;
  if (fill.type === "patt") return fill.fg;
  return null;
}

// src/render/shape.js
var DASHES = {
  solid: null,
  dot: [1, 3],
  dash: [4, 3],
  lgDash: [8, 3],
  dashDot: [4, 3, 1, 3],
  lgDashDot: [8, 3, 1, 3],
  lgDashDotDot: [8, 3, 1, 3, 1, 3],
  sysDash: [3, 1],
  sysDot: [1, 1],
  sysDashDot: [3, 1, 1, 1],
  sysDashDotDot: [3, 1, 1, 1, 1, 1]
};
var CAPS = { flat: "butt", rnd: "round", sq: "square" };
function strokeAttrs(line, paint) {
  let s = ` stroke="${paint.paint}" stroke-width="${r2(line.w)}"`;
  if (paint.opacity !== void 0) s += ` stroke-opacity="${r4(paint.opacity)}"`;
  s += ` stroke-linecap="${CAPS[line.cap] || "butt"}" stroke-linejoin="${line.join === "miter" ? "miter" : line.join === "bevel" ? "bevel" : "round"}"`;
  if (line.join === "miter") s += ` stroke-miterlimit="${r2(Math.max(1, line.miterLimit))}"`;
  const pat = line.dash === "custom" ? (line.custDash || []).flat() : DASHES[line.dash];
  if (pat && pat.length) {
    const capped = line.cap === "rnd" || line.cap === "sq";
    const arr = pat.map((v, i) => {
      const len = v * line.w;
      if (!capped) return Math.max(0.01, len);
      return i % 2 === 0 ? Math.max(0.01, len - line.w) : len + line.w;
    });
    s += ` stroke-dasharray="${arr.map(r2).join(" ")}"`;
  }
  return s;
}
var END_SIZE = { sm: 2, med: 3, lg: 5 };
function arrowShape(end, lw) {
  const base = Math.max(lw, 2.65);
  const W = END_SIZE[end.w] * base;
  const L = END_SIZE[end.len] * base;
  switch (end.type) {
    case "triangle":
      return { kind: "fill", d: `M0 0L${r2(-L)} ${r2(-W / 2)}L${r2(-L)} ${r2(W / 2)}Z`, back: L * 0.5 };
    case "stealth":
      return { kind: "fill", d: `M0 0L${r2(-L)} ${r2(-W / 2)}L${r2(-L * 0.6)} 0L${r2(-L)} ${r2(W / 2)}Z`, back: L * 0.5 };
    case "diamond":
      return { kind: "fill", d: `M${r2(L / 2)} 0L0 ${r2(-W / 2)}L${r2(-L / 2)} 0L0 ${r2(W / 2)}Z`, back: 0 };
    case "oval":
      return { kind: "fill", d: `M${r2(L / 2)} 0A${r2(L / 2)} ${r2(W / 2)} 0 1 0 ${r2(-L / 2)} 0A${r2(L / 2)} ${r2(W / 2)} 0 1 0 ${r2(L / 2)} 0Z`, back: 0 };
    case "arrow":
      return { kind: "stroke", d: `M${r2(-L)} ${r2(-W / 2)}L0 0L${r2(-L)} ${r2(W / 2)}`, back: Math.min(lw / 2, L * 0.3) };
    default:
      return null;
  }
}
function shorten(segs, atEnd, dist) {
  if (dist <= 0 || !segs.length) return segs;
  const out = segs.map((s) => ({ c: s.c, p: s.p.slice() }));
  if (atEnd) {
    let i = out.length - 1;
    while (i > 0 && out[i].c === "Z") i--;
    const s = out[i];
    if (!s || s.c === "M") return out;
    const p = s.p;
    const n = p.length;
    const ex = p[n - 2], ey = p[n - 1];
    let px, py;
    if (n >= 4) {
      px = p[n - 4];
      py = p[n - 3];
    } else {
      const prev = out[i - 1].p;
      px = prev[prev.length - 2];
      py = prev[prev.length - 1];
    }
    const len = Math.hypot(ex - px, ey - py);
    if (len < 1e-6) return out;
    const k = Math.min(dist, len * 0.9) / len;
    const dx = (ex - px) * k, dy = (ey - py) * k;
    p[n - 2] -= dx;
    p[n - 1] -= dy;
    if (n >= 4 && s.c !== "L") {
      p[n - 4] -= dx;
      p[n - 3] -= dy;
    }
  } else {
    const m = out[0];
    const s = out[1];
    if (!m || m.c !== "M" || !s || s.c === "Z") return out;
    const sx = m.p[0], sy = m.p[1];
    const nx = s.p[0], ny = s.p[1];
    const len = Math.hypot(nx - sx, ny - sy);
    if (len < 1e-6) return out;
    const k = Math.min(dist, len * 0.9) / len;
    const dx = (nx - sx) * k, dy = (ny - sy) * k;
    m.p[0] += dx;
    m.p[1] += dy;
    if (s.c !== "L") {
      s.p[0] += dx;
      s.p[1] += dy;
    }
  }
  return out;
}
function arrowMarkup(end, pt, angle, line, paint) {
  const sh = arrowShape(end, line.w);
  if (!sh) return "";
  const tr = `translate(${r2(pt.x)} ${r2(pt.y)}) rotate(${r2(angle * 180 / Math.PI)})`;
  const op = paint.opacity !== void 0 ? ` fill-opacity="${r4(paint.opacity)}" stroke-opacity="${r4(paint.opacity)}"` : "";
  if (sh.kind === "fill") return `<path d="${sh.d}" transform="${tr}" fill="${paint.paint}" stroke="none"${op}/>`;
  return `<path d="${sh.d}" transform="${tr}" fill="none" stroke="${paint.paint}" stroke-width="${r2(line.w)}" stroke-linejoin="miter" stroke-linecap="round"${op}/>`;
}
var DARKEN = { darken: ["#000", 0.4], darkenLess: ["#000", 0.2], lighten: ["#fff", 0.4], lightenLess: ["#fff", 0.2] };
function effectFilters(fx, w, h, rc, defs, o) {
  const res = { before: "", filter: null, innerFilter: null, reflection: null };
  if (!fx) return res;
  const pad = 4 + (o.lineW || 0) + Math.max(
    fx.outerShadow ? fx.outerShadow.blur * 2 + fx.outerShadow.dist : 0,
    fx.glow ? fx.glow.rad * 2 : 0,
    fx.blur ? fx.blur.rad * 2 : 0
  );
  const region = `filterUnits="userSpaceOnUse" x="${r2(-pad - w * 0.5)}" y="${r2(-pad - h * 0.5)}" width="${r2(w * 2 + 2 * pad)}" height="${r2(h * 2 + 2 * pad)}"`;
  let f = "";
  let last = "SourceGraphic";
  let alpha = "SourceAlpha";
  if (fx.softEdge && fx.softEdge.rad > 0) {
    const r = fx.softEdge.rad;
    f += `<feMorphology in="SourceAlpha" operator="erode" radius="${r2(r / 2)}" result="se1"/><feGaussianBlur in="se1" stdDeviation="${r2(r / 2.5)}" result="se2"/><feComposite in="SourceGraphic" in2="se2" operator="in" result="se3"/>`;
    last = "se3";
    alpha = "se2";
  }
  if (fx.blur && fx.blur.rad > 0) {
    f += `<feGaussianBlur in="${last}" stdDeviation="${r2(fx.blur.rad / 2)}" result="bl"/>`;
    last = "bl";
  }
  if (fx.innerShadow) {
    const s = fx.innerShadow;
    const off = rotateOffset(s.dx, s.dy, o);
    f += `<feComponentTransfer in="${alpha}" result="is1"><feFuncA type="table" tableValues="1 0"/></feComponentTransfer>`;
    f += `<feGaussianBlur in="is1" stdDeviation="${r2(s.blur / 2)}" result="is2"/><feOffset in="is2" dx="${r2(off.dx)}" dy="${r2(off.dy)}" result="is3"/>`;
    f += `<feFlood flood-color="${css({ ...s.color, a: 1 })}" flood-opacity="${r4(s.color.a)}" result="is4"/><feComposite in="is4" in2="is3" operator="in" result="is5"/><feComposite in="is5" in2="${alpha}" operator="in" result="is6"/>`;
    f += `<feMerge result="is7"><feMergeNode in="${last}"/><feMergeNode in="is6"/></feMerge>`;
    last = "is7";
  }
  if (fx.glow && fx.glow.rad > 0) {
    const g = fx.glow;
    f += `<feMorphology in="${alpha}" operator="dilate" radius="${r2(g.rad / 3)}" result="gl1"/><feGaussianBlur in="gl1" stdDeviation="${r2(g.rad / 2.5)}" result="gl2"/>`;
    f += `<feFlood flood-color="${css({ ...g.color, a: 1 })}" flood-opacity="${r4(g.color.a)}" result="gl3"/><feComposite in="gl3" in2="gl2" operator="in" result="gl4"/>`;
    f += `<feMerge result="gl5"><feMergeNode in="gl4"/><feMergeNode in="${last}"/></feMerge>`;
    last = "gl5";
  }
  if (f) {
    const id = rc.uid("fx");
    defs.push(`<filter id="${id}" ${region} color-interpolation-filters="sRGB">${f}</filter>`);
    res.filter = id;
  }
  if (fx.outerShadow && o.geomId) {
    const s = fx.outerShadow;
    const id = rc.uid("sh");
    const sb = Math.max(0, s.blur / 2);
    defs.push(`<filter id="${id}" ${region} color-interpolation-filters="sRGB"><feGaussianBlur in="SourceAlpha" stdDeviation="${r2(sb)}" result="a"/><feFlood flood-color="${css({ ...s.color, a: 1 })}" flood-opacity="${r4(s.color.a)}"/><feComposite in2="a" operator="in"/></filter>`);
    const off = s.rotWithShape === false ? rotateOffset(s.dx, s.dy, o) : rotateOffset(s.dx, s.dy, o);
    let tr = `translate(${r2(off.dx)} ${r2(off.dy)})`;
    if (s.sx !== 1 || s.sy !== 1 || s.kx || s.ky) {
      const [ax, ay] = anchorPoint(s.algn, w, h);
      const kx = Math.tan(s.kx * Math.PI / 180);
      const ky = Math.tan(s.ky * Math.PI / 180);
      tr += ` translate(${r2(ax)} ${r2(ay)}) matrix(${r4(s.sx)} ${r4(ky * s.sy)} ${r4(kx * s.sx)} ${r4(s.sy)} 0 0) translate(${r2(-ax)} ${r2(-ay)})`;
    }
    res.before = `<g class="pp-shadow" filter="url(#${id})" transform="${tr}"><use href="#${o.geomId}"/></g>`;
  }
  if (fx.reflection && o.geomId) res.reflection = fx.reflection;
  return res;
}
function anchorPoint(algn, w, h) {
  switch (algn) {
    case "tl":
      return [0, 0];
    case "t":
      return [w / 2, 0];
    case "tr":
      return [w, 0];
    case "l":
      return [0, h / 2];
    case "ctr":
      return [w / 2, h / 2];
    case "r":
      return [w, h / 2];
    case "bl":
      return [0, h];
    case "br":
      return [w, h];
    case "b":
    default:
      return [w / 2, h];
  }
}
function rotateOffset(dx, dy, o) {
  let x = dx, y = dy;
  if (o.rot) {
    const t = -o.rot * Math.PI / 180;
    const c = Math.cos(t), s = Math.sin(t);
    [x, y] = [x * c - y * s, x * s + y * c];
  }
  if (o.flipH) x = -x;
  if (o.flipV) y = -y;
  return { dx: x, dy: y };
}
function reflectionMarkup(rf, w, h, geomId, rc, defs) {
  const mid = rc.uid("rm");
  const gid = rc.uid("rg");
  const total = h;
  defs.push(`<linearGradient id="${gid}" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="${r2(total)}"><stop offset="${r4(rf.stPos)}" stop-color="#fff" stop-opacity="${r4(rf.stA)}"/><stop offset="${r4(Math.max(rf.stPos + 1e-3, rf.endPos))}" stop-color="#fff" stop-opacity="${r4(rf.endA)}"/></linearGradient>`);
  defs.push(`<mask id="${mid}" maskUnits="userSpaceOnUse" x="${r2(-w)}" y="${r2(-h)}" width="${r2(w * 3)}" height="${r2(h * 3)}"><rect x="${r2(-w)}" y="0" width="${r2(w * 3)}" height="${r2(h)}" fill="url(#${gid})"/></mask>`);
  let blur = "";
  if (rf.blur > 0) {
    const fid = rc.uid("rb");
    defs.push(`<filter id="${fid}" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="${r2(rf.blur / 2)}"/></filter>`);
    blur = ` filter="url(#${fid})"`;
  }
  const sy = Math.abs(rf.sy || 1);
  return `<g transform="translate(0 ${r2(h + rf.dist)})"><g mask="url(#${mid})"><g${blur} transform="scale(${r4(rf.sx || 1)} ${r4(-sy)}) translate(0 ${r2(-h)})"><use href="#${geomId}"/></g></g></g>`;
}
function backgroundPaint(el, rc, defs) {
  const bg = rc.slide && rc.slide.background && rc.slide.background.fill;
  if (!bg || bg.type === "none") return { paint: "#ffffff" };
  const { width: W, height: H } = rc.pres;
  const p = svgPaint(bg, W, H, rc, defs, {});
  if (p.paint === "none" || bg.type === "solid") return p;
  const id = rc.uid("bg");
  const o = rc.origin || { x: 0, y: 0 };
  defs.push(`<pattern id="${id}" patternUnits="userSpaceOnUse" x="${r2(-(o.x + el.x))}" y="${r2(-(o.y + el.y))}" width="${r2(W)}" height="${r2(H)}"><rect width="${r2(W)}" height="${r2(H)}" fill="${p.paint}"${p.opacity !== void 0 ? ` fill-opacity="${p.opacity}"` : ""}/></pattern>`);
  return { paint: `url(#${id})` };
}
function geometrySvg(el, rc, o = {}) {
  const w = Math.max(el.w, 0);
  const h = Math.max(el.h, 0);
  const geom = el.geom;
  if (!geom) return "";
  const defs = [];
  const rot = el.rot || 0;
  const fill = o.blip || el.fill;
  const line = el.line;
  const round = /^(ellipse|donut|pie|chord|arc|blockArc|flowChartConnector|flowChartOffpageConnector|smileyFace|noSmoking|sun|moon|cloud|teardrop)$/.test(geom.name || "");
  const linePaint = line ? svgPaint(line.fill, w, h, rc, defs, { rot, round }) : null;
  const fillPaint = fill && fill.type === "bg" ? backgroundPaint(el, rc, defs) : svgPaint(fill, w, h, rc, defs, { rot, round });
  const geomId = rc.uid("ge");
  let body = "";
  let strokes = "";
  const hasFill = fillPaint.paint !== "none";
  for (const p of geom.paths) {
    let segs = p.segs;
    if (!segs.length) continue;
    const ends = line && p.stroke && (line.head || line.tail) ? pathEnds(segs) : null;
    let arrows = "";
    if (ends) {
      if (line.tail) {
        const sh2 = arrowShape(line.tail, line.w);
        if (sh2) {
          segs = shorten(segs, true, sh2.back);
          arrows += arrowMarkup(line.tail, ends.end, ends.end.angle, line, linePaint);
        }
      }
      if (line.head) {
        const sh2 = arrowShape(line.head, line.w);
        if (sh2) {
          segs = shorten(segs, false, sh2.back);
          arrows += arrowMarkup(line.head, ends.start, ends.start.angle, line, linePaint);
        }
      }
    }
    const d = segsToSvg(segs);
    const dFill = segsToSvg(p.segs);
    if (p.fill !== "none" && hasFill) {
      const op = fillPaint.opacity !== void 0 ? ` fill-opacity="${r4(fillPaint.opacity)}"` : "";
      body += `<path d="${dFill}" fill="${fillPaint.paint}"${op} stroke="none"/>`;
      const dk = DARKEN[p.fill];
      if (dk) body += `<path d="${dFill}" fill="${dk[0]}" fill-opacity="${dk[1]}" stroke="none"/>`;
    }
    if (line && p.stroke) strokes += compoundStroke(d, line, linePaint, rc, defs) + arrows;
  }
  if (o.blip && !hasFill && o.blip.image) {
    body += blipImageMarkup(o.blip, w, h, rc, defs) || "";
  }
  if (!body && !strokes) return "";
  const fxr = effectFilters(el.effects, w, h, rc, defs, { geomId, rot, flipH: el.flipH, flipV: el.flipV, lineW: line ? line.w : 0 });
  let content = `<g id="${geomId}">${body}${strokes}</g>`;
  if (fxr.filter) content = `<g filter="url(#${fxr.filter})">${content}</g>`;
  let refl = "";
  if (fxr.reflection) refl = reflectionMarkup(fxr.reflection, w, h, geomId, rc, defs);
  const sw = r2(Math.max(w, 1)), sh = r2(Math.max(h, 1));
  return `<svg class="pp-geom" width="${sw}" height="${sh}" viewBox="0 0 ${sw} ${sh}" overflow="visible" aria-hidden="true">${defs.length ? "<defs>" + defs.join("") + "</defs>" : ""}${refl}${fxr.before}${content}</svg>`;
}
function compoundStroke(d, line, paint, rc, defs) {
  const base = `<path d="${d}" fill="none"${strokeAttrs(line, paint)}/>`;
  if (!line.cmpd || line.cmpd === "sng") return base;
  const id = rc.uid("cm");
  const w = line.w;
  let mask;
  const sw = (k) => `stroke-width="${r2(w * k)}" stroke-linecap="${CAPS[line.cap] || "butt"}" stroke-linejoin="round"`;
  if (line.cmpd === "tri") {
    mask = `<path d="${d}" fill="none" stroke="#fff" ${sw(1)}/><path d="${d}" fill="none" stroke="#000" ${sw(0.6)}/><path d="${d}" fill="none" stroke="#fff" ${sw(0.2)}/>`;
  } else {
    mask = `<path d="${d}" fill="none" stroke="#fff" ${sw(1)}/><path d="${d}" fill="none" stroke="#000" ${sw(1 / 3)}/>`;
  }
  defs.push(`<mask id="${id}" maskUnits="userSpaceOnUse" x="-10000" y="-10000" width="20000" height="20000">${mask}</mask>`);
  return `<g mask="url(#${id})">${base}</g>`;
}

// src/render/fonts.js
var SUBSTITUTES = {
  "calibri": ["Carlito"],
  "calibri light": ["Calibri", "Carlito"],
  "cambria": ["Caladea"],
  "cambria math": ["Cambria Math", "STIX Two Math", "Caladea"],
  "arial": ["Liberation Sans", "Arimo", "Helvetica"],
  "helvetica": ["Arial", "Liberation Sans"],
  "arial narrow": ["Liberation Sans Narrow"],
  "arial black": ["Arial", "Liberation Sans"],
  "times new roman": ["Liberation Serif", "Tinos", "Times"],
  "times": ["Times New Roman", "Liberation Serif"],
  "courier new": ["Liberation Mono", "Cousine", "Courier"],
  "courier": ["Courier New", "Liberation Mono"],
  "verdana": ["DejaVu Sans"],
  "tahoma": ["DejaVu Sans"],
  "segoe ui": ["Segoe UI", "system-ui", "Noto Sans", "DejaVu Sans"],
  "segoe ui light": ["Segoe UI", "system-ui"],
  "segoe ui semibold": ["Segoe UI", "system-ui"],
  "century gothic": ["URW Gothic", "Avant Garde"],
  "georgia": ["Gelasio"],
  "garamond": ["EB Garamond"],
  "consolas": ["Inconsolata", "DejaVu Sans Mono"],
  "lucida console": ["DejaVu Sans Mono"],
  "gill sans mt": ["Gill Sans"],
  "trebuchet ms": ["DejaVu Sans"],
  "franklin gothic book": ["Libre Franklin"],
  "aptos": ["Aptos", "Carlito"],
  "aptos display": ["Aptos", "Carlito"],
  "symbol": ["OpenSymbol"],
  "wingdings": ["OpenSymbol"],
  // CJK.
  "\u5FAE\u8EDF\u6B63\u9ED1\u9AD4": ["Microsoft JhengHei", "PingFang TC", "Noto Sans CJK TC", "WenQuanYi Zen Hei"],
  "microsoft jhenghei": ["\u5FAE\u8EDF\u6B63\u9ED1\u9AD4", "PingFang TC", "Noto Sans CJK TC", "WenQuanYi Zen Hei"],
  "\u5FAE\u8F6F\u96C5\u9ED1": ["Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "WenQuanYi Zen Hei"],
  "microsoft yahei": ["\u5FAE\u8F6F\u96C5\u9ED1", "PingFang SC", "Noto Sans CJK SC", "WenQuanYi Zen Hei"],
  "\u65B0\u7D30\u660E\u9AD4": ["PMingLiU", "MingLiU", "Noto Serif CJK TC", "WenQuanYi Zen Hei"],
  "pmingliu": ["\u65B0\u7D30\u660E\u9AD4", "Noto Serif CJK TC", "WenQuanYi Zen Hei"],
  "\u6A19\u6977\u9AD4": ["DFKai-SB", "BiauKai", "Noto Serif CJK TC"],
  "\u5B8B\u4F53": ["SimSun", "Songti SC", "Noto Serif CJK SC"],
  "simsun": ["\u5B8B\u4F53", "Songti SC", "Noto Serif CJK SC"],
  "\u9ED1\u4F53": ["SimHei", "Heiti SC", "Noto Sans CJK SC"],
  "\uFF4D\uFF53 \u30B4\u30B7\u30C3\u30AF": ["MS Gothic", "IPAGothic", "Noto Sans CJK JP"],
  "ms gothic": ["\uFF2D\uFF33 \u30B4\u30B7\u30C3\u30AF", "IPAGothic", "Noto Sans CJK JP"],
  "\uFF4D\uFF53 \uFF50\u30B4\u30B7\u30C3\u30AF": ["MS PGothic", "IPAPGothic", "Noto Sans CJK JP"],
  "ms pgothic": ["\uFF2D\uFF33 \uFF30\u30B4\u30B7\u30C3\u30AF", "IPAPGothic", "Noto Sans CJK JP"],
  "\u30E1\u30A4\u30EA\u30AA": ["Meiryo", "Hiragino Sans", "Noto Sans CJK JP"],
  "meiryo": ["\u30E1\u30A4\u30EA\u30AA", "Hiragino Sans", "Noto Sans CJK JP"],
  "yu gothic": ["\u6E38\u30B4\u30B7\u30C3\u30AF", "YuGothic", "Noto Sans CJK JP"],
  "\u6E38\u30B4\u30B7\u30C3\u30AF": ["Yu Gothic", "YuGothic", "Noto Sans CJK JP"],
  "\uB9D1\uC740 \uACE0\uB515": ["Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans CJK KR"],
  "malgun gothic": ["\uB9D1\uC740 \uACE0\uB515", "Apple SD Gothic Neo", "Noto Sans CJK KR"]
};
var SERIF = /serif|times|roman|cambria|georgia|garamond|book|mincho|明朝|明體|宋|song|batang|caladea|palatino|bodoni|didot/i;
var MONO = /mono|courier|consolas|console|code/i;
var CJK_GENERIC = ["PingFang TC", "Noto Sans CJK TC", "Microsoft JhengHei", "WenQuanYi Zen Hei", "IPAPGothic"];
function quote(name) {
  return /^[a-zA-Z-]+$/.test(name) && !["serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui"].includes(name) ? name : "'" + name.replace(/[^\p{L}\p{M}\p{N} _.-]/gu, "") + "'";
}
var cache = /* @__PURE__ */ new Map();
function fontStack(latin, ea, cs, opts = {}) {
  const key = latin + "|" + ea + "|" + cs + "|" + (opts.symbol ? 1 : 0);
  if (cache.has(key)) return cache.get(key);
  const names = [];
  const add = (n) => {
    if (!n) return;
    const t = n.trim();
    if (!t || names.some((x) => x.toLowerCase() === t.toLowerCase())) return;
    names.push(t);
  };
  const withSubs = (n) => {
    if (!n) return;
    add(n);
    for (const s of SUBSTITUTES[n.trim().toLowerCase()] || []) add(s);
  };
  if (!opts.symbol) withSubs(latin);
  withSubs(ea);
  withSubs(cs);
  const generic = MONO.test(latin || "") ? "monospace" : SERIF.test(latin || "") ? "serif" : "sans-serif";
  if (generic === "sans-serif") {
    add("Carlito");
    add("Liberation Sans");
  }
  for (const n of CJK_GENERIC) add(n);
  const out = names.map(quote).join(",") + (names.length ? "," : "") + generic;
  cache.set(key, out);
  return out;
}

// src/render/text.js
var LINE = 1.2;
var UNDERLINE = {
  sng: ["solid", 1],
  dbl: ["double", 1],
  heavy: ["solid", 2],
  dotted: ["dotted", 1],
  dottedHeavy: ["dotted", 2],
  dash: ["dashed", 1],
  dashHeavy: ["dashed", 2],
  dashLong: ["dashed", 1],
  dashLongHeavy: ["dashed", 2],
  dotDash: ["dashed", 1],
  dotDashHeavy: ["dashed", 2],
  dotDotDash: ["dashed", 1],
  dotDotDashHeavy: ["dashed", 2],
  wavy: ["wavy", 1],
  wavyHeavy: ["wavy", 2],
  wavyDbl: ["wavy", 1],
  words: ["solid", 1]
};
function textShadowCss(fx) {
  if (!fx) return "";
  const parts = [];
  if (fx.outerShadow) {
    const s = fx.outerShadow;
    parts.push(`${r2(s.dx)}px ${r2(s.dy)}px ${r2(s.blur)}px ${css(s.color)}`);
  }
  if (fx.glow && fx.glow.rad > 0) {
    const g = fx.glow;
    parts.push(`0 0 ${r2(g.rad / 2)}px ${css(g.color)}`, `0 0 ${r2(g.rad)}px ${css(g.color)}`);
  }
  return parts.join(",");
}
function fontSize(px, o) {
  return o && o.fit ? `font-size:calc(${r2(px)}px * var(--pp-fs,1));` : `font-size:${r2(px)}px;`;
}
function runCss(st, rc, o = {}) {
  let s = "";
  let size = st.size * PX_PER_PT;
  if (st.baseline) size *= 2 / 3;
  s += fontSize(size, o);
  s += `font-family:${fontStack(st.latin, st.ea, st.cs, { symbol: st.symbolMapped })};`;
  if (st.bold) s += "font-weight:bold;";
  if (st.italic) s += "font-style:italic;";
  const f = st.fill;
  if (f && f.type === "solid") s += `color:${css(f.color)};`;
  else if (f && f.type === "none") s += "color:transparent;";
  else if (f && (f.type === "grad" && f.stops.length || f.type === "blip" || f.type === "patt")) {
    const bg = cssBackground(f, rc);
    const c = fillColor(f);
    s += `color:${c ? css(c) : "#000"};background:${bg};-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;`;
  }
  const deco = [];
  if (st.underline) deco.push("underline");
  if (st.strike) deco.push("line-through");
  if (deco.length) {
    s += `text-decoration-line:${deco.join(" ")};`;
    const u = UNDERLINE[st.underline] || ["solid", 1];
    if (st.strike === "dblStrike" && !st.underline) s += "text-decoration-style:double;";
    else if (st.underline && u[0] !== "solid") s += `text-decoration-style:${u[0]};`;
    if (st.underline && u[1] > 1) s += "text-decoration-thickness:0.12em;";
    if (st.underline === "words") s += "text-decoration-skip-ink:auto;";
    const uc = st.uFill ? fillColor(st.uFill) : st.uLine && st.uLine.fill ? fillColor(st.uLine.fill) : null;
    if (uc) s += `text-decoration-color:${css(uc)};`;
  }
  if (st.cap === "all") s += "text-transform:uppercase;";
  else if (st.cap === "small") s += "font-variant:small-caps;";
  if (st.spacing) s += `letter-spacing:${r2(st.spacing * PX_PER_PT)}px;`;
  if (st.baseline) s += `vertical-align:${r2(st.baseline * st.size * PX_PER_PT)}px;`;
  if (st.highlight) s += `background-color:${css(st.highlight)};`;
  if (st.outline) {
    const oc = fillColor(st.outline.fill);
    if (oc) s += `-webkit-text-stroke:${r2(Math.max(0.3, st.outline.w))}px ${css(oc)};paint-order:stroke fill;`;
  }
  const sh = textShadowCss(st.effects || o.shapeEffects);
  if (sh) s += `text-shadow:${sh};`;
  if (st.effects && st.effects.reflection) {
    const rf = st.effects.reflection;
    s += `display:inline-block;-webkit-box-reflect:below ${r2(rf.dist || 0)}px linear-gradient(transparent ${r2((1 - (rf.endPos || 0.5)) * 100)}%,rgba(255,255,255,${r4(rf.stA || 0.5)}));`;
  }
  if (st.rtlRun === "1") s += "unicode-bidi:embed;direction:rtl;";
  return s;
}
function linkAttrs(link) {
  if (!link) return null;
  if (link.url) {
    const hrefClean = String(link.url).replace(/[\u0000- \u007f-\u009f]/g, "");
    const safe = /^(https?:|mailto:)/i.test(hrefClean) ? hrefClean : "#";
    return `href="${escapeXml(safe)}" target="_blank" rel="noopener noreferrer"${link.tooltip ? ` title="${escapeXml(link.tooltip)}"` : ""}`;
  }
  if (link.slide !== void 0 && link.slide !== null) return `href="#slide-${link.slide + 1}" data-slide="${link.slide}"${link.tooltip ? ` title="${escapeXml(link.tooltip)}"` : ""}`;
  if (link.jump) return `href="#" data-jump="${escapeXml(link.jump)}"${link.customShow !== void 0 ? ` data-show="${link.customShow}"` : ""}`;
  return null;
}
function lineHeight(para) {
  if (!para.lnSpc) return { css: `line-height:${LINE};` };
  let px;
  if (para.lnSpc.pct !== void 0) {
    if (para.lnSpc.pct <= 1) return { css: `line-height:${r4(LINE * para.lnSpc.pct)};` };
    const sizes = para.runs.filter((r) => r.kind !== "br" && r.text).map((r) => r.style.size);
    const size = sizes.length ? Math.max(...sizes) : para.endStyle.size;
    px = LINE * para.lnSpc.pct * size * PX_PER_PT;
  } else px = para.lnSpc.pt * PX_PER_PT;
  return { css: `--pp-l:${r2(px)}px;`, cls: " pp-lsb" };
}
function spacingPx(sp, size) {
  if (!sp) return 0;
  if (sp.pt !== void 0) return sp.pt * PX_PER_PT;
  return sp.pct * size * PX_PER_PT;
}
function bulletHtml(para, rc, o) {
  const b = para.bullet;
  if (!b) return "";
  const base = b.baseSize || para.runs[0] && para.runs[0].style.size || 18;
  const sizePt = b.sizePt || base * (b.size || 1);
  const indent = para.indent;
  const minW = indent < 0 ? -indent : 0;
  let s = fontSize(sizePt * PX_PER_PT, o);
  if (b.kind !== "image") s += `font-family:${fontStack(b.font, null, null, { symbol: false })};`;
  if (b.color) s += `color:${css(b.color)};`;
  if (b.kind === "num" && b.bold) s += "font-weight:bold;";
  if (minW) s += `min-width:${r2(minW)}px;`;
  let content;
  if (b.kind === "image") {
    const u = rc.url(b.image);
    const sz = r2(sizePt * PX_PER_PT);
    content = `<img src="${u}" alt="" style="width:${sz}px;height:${sz}px;vertical-align:middle">`;
  } else content = escapeXml(b.char);
  return `<span class="pp-bu" style="${s}">${content}</span>${minW ? "" : '<span class="pp-bu-gap"> </span>'}`;
}
function paragraphsHtml(tb, rc, o = {}) {
  let html = "";
  const paras = tb.paragraphs;
  const n = paras.length;
  for (let i = 0; i < n; i++) {
    const p = paras[i];
    const firstRun = p.runs.find((r) => r.kind !== "br");
    const firstSize = firstRun ? firstRun.style.size : p.endStyle.size;
    const lh = lineHeight(p);
    let ps = `text-align:${p.align === "distribute" ? "justify" : p.align};`;
    if (p.align === "distribute") ps += "text-align-last:justify;";
    if (p.rtl) ps += "direction:rtl;";
    ps += lh.css;
    if (p.marL) ps += p.rtl ? `padding-right:${r2(p.marL)}px;` : `padding-left:${r2(p.marL)}px;`;
    if (p.marR) ps += p.rtl ? `padding-left:${r2(p.marR)}px;` : `padding-right:${r2(p.marR)}px;`;
    if (p.indent) ps += `text-indent:${r2(p.indent)}px;`;
    if (o.nowrap) ps += `align-self:${p.align === "center" ? "center" : p.align === "right" !== !!p.rtl ? "flex-end" : "flex-start"};`;
    const before = spacingPx(p.spcBef, firstSize);
    const after = spacingPx(p.spcAft, firstSize);
    if (before) ps += `margin-top:${r2(before)}px;`;
    if (after) ps += `margin-bottom:${r2(after)}px;`;
    ps += `tab-size:${r2(p.defTab)}px;`;
    const hasTab = !p.rtl && p.runs.some((r) => r.kind !== "br" && r.text && r.text.includes("	"));
    let tabAttrs = "";
    if (hasTab) {
      const stops = p.tabs.map((t) => ({ pos: t.pos, algn: t.algn === "dec" ? "r" : t.algn }));
      if (p.indent < 0 && p.marL > 0) stops.push({ pos: p.marL, algn: "l" });
      tabAttrs = ` data-tabs="${stops.map((t) => r2(t.pos) + ":" + t.algn).join(",")}" data-deftab="${r2(p.defTab)}"`;
    }
    let inner = "";
    const hasContent = p.runs.some((r) => r.kind !== "br" && r.text);
    let bullet = hasContent ? bulletHtml(p, rc, o) : "";
    let lineEmpty = true;
    for (const r of p.runs) {
      if (r.kind === "br") {
        if (lineEmpty) inner += `<span style="${fontSize(r.style.size * PX_PER_PT, o)}font-family:${fontStack(r.style.latin, r.style.ea, r.style.cs)};">&#8203;</span>`;
        inner += `<br>`;
        lineEmpty = true;
        continue;
      }
      if (!r.text) continue;
      lineEmpty = false;
      let st = runCss(r.style, rc, o);
      let txt = escapeXml(r.text).replace(/\v/g, "<br>");
      if (hasTab) txt = txt.replace(/\t/g, '<span class="pp-tab">	</span>');
      const glue = bullet && !o.nowrap && !/^[\t\v]/.test(r.text);
      if (glue) st += "white-space:pre-wrap;";
      let span = `<span style="${st}"${r.field ? ` data-field="${escapeXml(r.field)}"` : ""}>${txt}</span>`;
      const la = linkAttrs(r.link);
      if (la) span = `<a class="pp-a" ${la}>${span}</a>`;
      if (bullet) {
        span = glue ? `<span class="pp-bu-w">${bullet}${span}</span>` : bullet + span;
        bullet = "";
      }
      inner += span;
    }
    const endCss = `${fontSize(p.endStyle.size * PX_PER_PT, o)}font-family:${fontStack(p.endStyle.latin, p.endStyle.ea, p.endStyle.cs)};`;
    if (!hasContent || p.runs.length && p.runs[p.runs.length - 1].kind === "br") inner += `<span style="${endCss}">&#8203;</span>`;
    if (hasTab) inner += '<span class="pp-tab-end"></span>';
    html += `<div class="pp-p${lh.cls || ""}" data-para="${p.index}" style="${ps}"${tabAttrs}>${inner}</div>`;
  }
  return html;
}
function warpAttr(b, w, h) {
  if (!b.warp || b.warp === "textNoShape" || b.vert && b.vert !== "horz") return "";
  const iw = Math.max(1, w - b.lIns - b.rIns), ih = Math.max(1, h - b.tIns - b.bIns);
  const g = textWarpGeometry(b.warp, iw * 9525, ih * 9525, b.warpAdj || {}, 1 / 9525);
  if (!g || !g.paths.length) return "";
  const paths = g.paths.map((p) => segsToPolyline(p.segs).map((v, i) => Math.round((v + (i % 2 ? b.tIns : b.lIns)) * 10) / 10));
  return ` data-warp="${escapeXml(JSON.stringify({ k: b.warp, p: paths }))}"`;
}
var ANCHOR = { t: "flex-start", ctr: "center", b: "flex-end", just: "center", dist: "center" };
function textBodyHtml(tb, box, rc, o = {}) {
  if (!tb || !tb.paragraphs.length) return "";
  const b = tb.body;
  let x = box.x, y = box.y, w = box.w, h = box.h;
  const vertical = b.vert && b.vert !== "horz";
  let s = `left:${r2(x)}px;top:${r2(y)}px;width:${r2(Math.max(0, w))}px;height:${r2(Math.max(0, h))}px;`;
  s += `padding:${r2(b.tIns)}px ${r2(b.rIns)}px ${r2(b.bIns)}px ${r2(b.lIns)}px;`;
  s += `justify-content:${ANCHOR[b.anchor] || "flex-start"};`;
  const tr = [];
  if (!!o.flipH !== !!o.flipV) tr.push("scaleX(-1)");
  if (b.rot) tr.push(`rotate(${r2(b.rot)}deg)`);
  if (b.upright && o.rot) tr.push(`rotate(${r2(-o.rot)}deg)`);
  if (b.vert === "vert270") tr.push("rotate(180deg)");
  if (tr.length) s += `transform:${tr.join(" ")};`;
  let cls = "pp-tx";
  if (vertical) {
    if (b.vert === "eaVert" || b.vert === "mongolianVert") s += `writing-mode:${b.vert === "mongolianVert" ? "vertical-lr" : "vertical-rl"};text-orientation:mixed;`;
    else if (b.vert === "wordArtVert" || b.vert === "wordArtVertRtl") s += "writing-mode:vertical-rl;text-orientation:upright;";
    else s += "writing-mode:vertical-rl;text-orientation:sideways;";
  }
  if (b.wrap === "none") cls += " pp-nowrap";
  if (b.anchorCtr) cls += " pp-actr";
  const fit = !vertical && b.autofit && (b.autofit.type === "norm" || b.autofit.type === "shape");
  let inner = paragraphsHtml(tb, rc, { ...o, nowrap: b.wrap === "none" && !vertical, fit });
  if (b.numCol > 1) inner = `<div class="pp-cols" style="column-count:${b.numCol};column-gap:${r2(b.spcCol)}px;column-fill:auto;height:100%">${inner}</div>`;
  else if (b.anchorCtr) inner = `<div class="pp-actr-in">${inner}</div>`;
  const stored = fit && (b.autofit.type === "shape" || b.autofit.fontScale < 1 || b.autofit.lnSpcReduction > 0);
  const fitAttr = fit ? ` data-fit="${b.autofit.type}"${stored ? ' data-fit-min="0.8"' : ""}` : "";
  return `<div class="${cls}" style="${s}"${fitAttr}${warpAttr(b, w, h)}>${inner}</div>`;
}

// src/render/table.js
var DASH_CSS = { solid: "solid", dot: "dotted", sysDot: "dotted", dash: "dashed", sysDash: "dashed", lgDash: "dashed", dashDot: "dashed", lgDashDot: "dashed", lgDashDotDot: "dashed", sysDashDot: "dashed", sysDashDotDot: "dashed" };
function borderCss(line) {
  if (!line) return "none";
  const c = fillColor(line.fill);
  if (!c) return "none";
  const style = line.cmpd === "dbl" ? "double" : DASH_CSS[line.dash] || "solid";
  const w = line.cmpd === "dbl" ? Math.max(3, line.w) : line.w;
  return `${r2(w)}px ${style} ${css(c)}`;
}
var VALIGN = { t: "top", ctr: "middle", b: "bottom", just: "middle", dist: "middle" };
function tableHtml(el, rc) {
  const t = el.table;
  const total = t.cols.reduce((a, b) => a + b, 0);
  let html = `<table class="pp-table" style="width:${r2(total)}px${t.flags.rtl ? ";direction:rtl" : ""}"><colgroup>`;
  for (const w of t.cols) html += `<col style="width:${r2(w)}px">`;
  html += "</colgroup><tbody>";
  if (t.background) {
    const bg = cssBackground(t.background, rc);
    if (bg) html = html.replace('class="pp-table" style="', `class="pp-table" style="background:${bg};`);
  }
  for (const row of t.rows) {
    html += `<tr style="height:${r2(row.h)}px">`;
    for (const cell of row.cells) {
      if (cell.hMerge || cell.vMerge) continue;
      let s = "";
      const bg = cssBackground(cell.fill, rc);
      if (bg) s += `background:${bg};`;
      s += `border-left:${borderCss(cell.borders.l)};border-right:${borderCss(cell.borders.r)};border-top:${borderCss(cell.borders.t)};border-bottom:${borderCss(cell.borders.b)};`;
      s += `padding:${r2(cell.margins.t)}px ${r2(cell.margins.r)}px ${r2(cell.margins.b)}px ${r2(cell.margins.l)}px;`;
      s += `vertical-align:${VALIGN[cell.anchor] || "top"};`;
      if (cell.vert && cell.vert !== "horz") s += `writing-mode:vertical-rl;${cell.vert === "vert270" ? "transform:rotate(180deg);" : ""}`;
      const span = (cell.gridSpan > 1 ? ` colspan="${cell.gridSpan}"` : "") + (cell.rowSpan > 1 ? ` rowspan="${cell.rowSpan}"` : "");
      let inner = cell.text ? paragraphsHtml(cell.text, rc) : "";
      const diag = [];
      if (cell.borders.tl2br) diag.push(["0", "0", "100%", "100%", cell.borders.tl2br]);
      if (cell.borders.bl2tr) diag.push(["0", "100%", "100%", "0", cell.borders.bl2tr]);
      if (diag.length) {
        const lines = diag.map(([x1, y1, x2, y2, ln2]) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${css(fillColor(ln2.fill))}" stroke-width="${r2(ln2.w)}"/>`).join("");
        inner = `<svg class="pp-cell-diag" aria-hidden="true">${lines}</svg>` + inner;
        s += "position:relative;";
      }
      html += `<td${span} style="${s}">${inner}</td>`;
    }
    html += "</tr>";
  }
  html += "</tbody></table>";
  return html;
}

// src/chart/numfmt.js
var DATE_RE = /(^|[^"\\])(y{1,4}|m{1,5}|d{1,4}|h{1,2}|s{1,2}|AM\/PM|A\/P)/i;
function splitSections(code) {
  const out = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (c === '"') q = !q;
    if (c === "\\" && !q) {
      cur += c + (code[i + 1] || "");
      i++;
      continue;
    }
    if (c === ";" && !q) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += c;
  }
  out.push(cur);
  return out;
}
function serialToDate(v, date1904) {
  let days = Math.floor(v);
  const frac = v - days;
  if (date1904) days += 1462;
  if (days > 59) days -= 1;
  const ms = Date.UTC(1899, 11, 31) + days * 864e5 + Math.round(frac * 864e5);
  return new Date(ms);
}
var MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
var DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
function formatDate(v, code, date1904) {
  const d = serialToDate(v, date1904);
  const Y = d.getUTCFullYear(), M = d.getUTCMonth(), D = d.getUTCDate(), wd = d.getUTCDay();
  const h = d.getUTCHours(), mi = d.getUTCMinutes(), s = d.getUTCSeconds();
  const ampm = /AM\/PM|A\/P/i.test(code);
  let out = "";
  const tokens = code.match(/"[^"]*"|\\.|yyyy|yy|mmmmm|mmmm|mmm|mm|m|dddd|ddd|dd|d|hh|h|ss|s|AM\/PM|A\/P|\[[^\]]*\]|./gi) || [];
  let lastWasHour = false;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const tl = t.toLowerCase();
    if (t[0] === '"') {
      out += t.slice(1, -1);
      continue;
    }
    if (t[0] === "\\") {
      out += t[1];
      continue;
    }
    if (t[0] === "[") continue;
    switch (tl) {
      case "yyyy":
        out += Y;
        break;
      case "yy":
        out += String(Y).slice(2);
        break;
      case "mmmmm":
        out += MONTHS[M][0];
        break;
      case "mmmm":
        out += MONTHS[M];
        break;
      case "mmm":
        out += MONTHS[M].slice(0, 3);
        break;
      case "mm":
      case "m": {
        const next = (tokens.slice(i + 1).find((x) => /[a-z]/i.test(x)) || "").toLowerCase();
        const isMin = lastWasHour || next.startsWith("s");
        out += isMin ? String(mi).padStart(tl.length, "0") : String(M + 1).padStart(tl.length, "0");
        break;
      }
      case "dddd":
        out += DAYS[wd];
        break;
      case "ddd":
        out += DAYS[wd].slice(0, 3);
        break;
      case "dd":
        out += String(D).padStart(2, "0");
        break;
      case "d":
        out += D;
        break;
      case "hh":
      case "h": {
        const hv = ampm ? (h + 11) % 12 + 1 : h;
        out += String(hv).padStart(tl.length, "0");
        break;
      }
      case "ss":
      case "s":
        out += String(s).padStart(tl.length, "0");
        break;
      case "am/pm":
        out += h < 12 ? "AM" : "PM";
        break;
      case "a/p":
        out += h < 12 ? "A" : "P";
        break;
      default:
        out += t;
    }
    if (/^h/.test(tl)) lastWasHour = true;
    else if (/[a-z]/i.test(tl)) lastWasHour = false;
  }
  return out;
}
function groupThousands(s) {
  return s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}
function formatNumberSection(v, sec) {
  let code = sec.replace(/\[[^\]]*\]/g, "");
  let percent = 0;
  let prefix = "";
  let suffix = "";
  const firstPh = code.search(/[0#?]/);
  if (firstPh < 0) {
    return code.replace(/"([^"]*)"/g, "$1").replace(/\\(.)/g, "$1").replace(/_.|\*./g, "");
  }
  let lastPh = -1;
  for (let i = code.length - 1; i >= 0; i--) if (/[0#?]/.test(code[i])) {
    lastPh = i;
    break;
  }
  prefix = code.slice(0, firstPh);
  let body = code.slice(firstPh, lastPh + 1);
  suffix = code.slice(lastPh + 1);
  const lit = (s2) => s2.replace(/"([^"]*)"/g, "$1").replace(/\\(.)/g, "$1").replace(/_.|\*./g, "");
  percent = ((prefix + suffix).match(/%/g) || []).length;
  for (let i = 0; i < percent; i++) v *= 100;
  const sci = /E[+-]/i.exec(body);
  if (sci) {
    const mant = body.slice(0, sci.index);
    const expDigits = body.slice(sci.index + 2).replace(/[^0#]/g, "").length || 1;
    const dec = (mant.split(".")[1] || "").replace(/[^0#]/g, "").length;
    let exp = v === 0 ? 0 : Math.floor(Math.log10(Math.abs(v)));
    let m = v / Math.pow(10, exp);
    let ms = m.toFixed(dec);
    if (Math.abs(Number(ms)) >= 10) {
      exp++;
      m = v / Math.pow(10, exp);
      ms = m.toFixed(dec);
    }
    return lit(prefix) + ms + "E" + (exp < 0 ? "-" : "+") + String(Math.abs(exp)).padStart(expDigits, "0") + lit(suffix);
  }
  while (body.endsWith(",")) {
    v /= 1e3;
    body = body.slice(0, -1);
  }
  while (suffix.startsWith(",")) {
    v /= 1e3;
    suffix = suffix.slice(1);
  }
  const thousands = body.includes(",");
  const parts = body.replace(/,/g, "").split(".");
  const intPart = parts[0] || "";
  const decPart = parts[1] || "";
  const minDec = (decPart.match(/0/g) || []).length;
  const maxDec = (decPart.match(/[0#?]/g) || []).length;
  const minInt = (intPart.match(/0/g) || []).length;
  let s = Math.abs(v).toFixed(maxDec);
  if (maxDec > minDec) {
    let [i, f] = s.split(".");
    f = f || "";
    while (f.length > minDec && f.endsWith("0")) f = f.slice(0, -1);
    s = f.length ? i + "." + f : i;
  }
  let [ip, fp] = s.split(".");
  if (ip === "0" && minInt === 0) ip = "";
  ip = ip.padStart(minInt, "0");
  if (thousands) ip = groupThousands(ip);
  let res = ip + (fp !== void 0 ? "." + fp : decPart.length && minDec ? "." : "");
  if (!res) res = "0";
  return lit(prefix) + res + lit(suffix);
}
function formatGeneral(v) {
  if (typeof v !== "number" || !Number.isFinite(v)) return String(v);
  if (Number.isInteger(v) && Math.abs(v) < 1e11) return String(v);
  const a = Math.abs(v);
  if (a !== 0 && (a >= 1e11 || a < 1e-9)) return v.toExponential(5).replace(/\.?0+e/, "E").replace("e", "E");
  let s = v.toPrecision(10);
  if (s.includes("e")) return v.toExponential(5).replace(/\.?0+e/, "E").replace("e", "E");
  if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  return s;
}
function formatValue(v, code, date1904 = false) {
  if (v === null || v === void 0 || v === "") return "";
  if (typeof v !== "number") {
    const n = Number(v);
    if (Number.isNaN(n)) return String(v);
    v = n;
  }
  if (!code || /^general$/i.test(code.trim())) return formatGeneral(v);
  const sections = splitSections(code);
  let sec;
  let val3 = v;
  if (sections.length >= 2 && v < 0) {
    sec = sections[1];
    val3 = -v;
  } else if (sections.length >= 3 && v === 0) sec = sections[2];
  else sec = sections[0];
  if (/^@$/.test(sec.trim())) return formatGeneral(v);
  if (/general/i.test(sec)) return sec.replace(/general/i, formatGeneral(val3)).replace(/"([^"]*)"/g, "$1");
  if (DATE_RE.test(sec.replace(/"[^"]*"/g, "")) && !/[0#?]/.test(sec.replace(/"[^"]*"/g, ""))) return formatDate(v, sec, date1904);
  const out = formatNumberSection(val3, sec);
  return v < 0 && sections.length < 2 && val3 === v ? "-" + out : out;
}

// src/chart/render.js
var VARIATIONS = [null, [0.6, 0], [0.8, 0.2], [0.8, 0], [0.6, 0.4], [0.5, 0]];
function vary(c, k) {
  const v = VARIATIONS[k % VARIATIONS.length];
  if (!v) return c;
  const hsl = rgbToHsl(c.r, c.g, c.b);
  const l = Math.min(1, hsl.l * v[0] + v[1]);
  return { ...hslToRgb(hsl.h, hsl.s, l), a: c.a };
}
function textWidth(str, sizePx, bold) {
  let w = 0;
  for (const ch of String(str)) {
    const c = ch.codePointAt(0);
    if (c >= 11904) w += 1;
    else if (ch === " ") w += 0.28;
    else if (/[il.,:;'!|]/.test(ch)) w += 0.26;
    else if (/[mwMW]/.test(ch)) w += 0.82;
    else if (/[A-Z]/.test(ch)) w += 0.62;
    else if (/[0-9]/.test(ch)) w += 0.55;
    else w += 0.5;
  }
  return w * sizePx * (bold ? 1.06 : 1);
}
function niceNum(range, round) {
  if (range <= 0 || !Number.isFinite(range)) return 1;
  const exp = Math.floor(Math.log10(range));
  const f = range / Math.pow(10, exp);
  let nf;
  if (round) nf = f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10;
  else nf = f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10;
  return nf * Math.pow(10, exp);
}
function autoScale(dmin, dmax, opts = {}) {
  let min = dmin, max = dmax;
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    min = 0;
    max = 1;
  }
  if (min === max) {
    if (min === 0) max = 1;
    else if (min > 0) min = 0;
    else max = 0;
  }
  if (opts.min === void 0 && min > 0 && (max - min) / max > 1 / 6) min = 0;
  if (opts.max === void 0 && max < 0 && (max - min) / -min > 1 / 6) max = 0;
  if (opts.min !== void 0) min = opts.min;
  if (opts.max !== void 0) max = opts.max;
  const target = opts.ticks || 6;
  let unit = opts.majorUnit || niceNum((max - min) / target, true);
  if (!opts.majorUnit) {
    while ((max - min) / unit > 10) unit = niceNum(unit * 2, true);
  }
  let lo = opts.min !== void 0 ? min : Math.floor(min / unit + 1e-9) * unit;
  let hi = opts.max !== void 0 ? max : Math.ceil((max + (max - min) * 0.05 * (max > 0 ? 1 : 0)) / unit - 1e-9) * unit;
  if (opts.max === void 0 && hi < max) hi += unit;
  if (opts.min === void 0 && dmin < 0 && lo > dmin) lo -= unit;
  if (hi === lo) hi = lo + unit;
  return { min: lo, max: hi, unit };
}
function logScale(dmin, dmax, base, opts) {
  const lb = Math.log(base);
  const lo = opts.min !== void 0 ? opts.min : Math.pow(base, Math.floor(Math.log(Math.max(dmin, 1e-12)) / lb));
  const hi = opts.max !== void 0 ? opts.max : Math.pow(base, Math.ceil(Math.log(Math.max(dmax, lo * base)) / lb));
  return { min: lo, max: hi, unit: base, log: base };
}
var MARKERS = ["diamond", "square", "triangle", "x", "star", "circle", "plus", "dot", "dash"];
function markerPath(sym, x, y, s) {
  const h = s / 2;
  switch (sym) {
    case "circle":
      return `M${r2(x - h)} ${r2(y)}a${r2(h)} ${r2(h)} 0 1 0 ${r2(s)} 0a${r2(h)} ${r2(h)} 0 1 0 ${r2(-s)} 0Z`;
    case "square":
      return `M${r2(x - h)} ${r2(y - h)}h${r2(s)}v${r2(s)}h${r2(-s)}Z`;
    case "diamond":
      return `M${r2(x)} ${r2(y - h)}L${r2(x + h)} ${r2(y)}L${r2(x)} ${r2(y + h)}L${r2(x - h)} ${r2(y)}Z`;
    case "triangle":
      return `M${r2(x)} ${r2(y - h)}L${r2(x + h)} ${r2(y + h)}L${r2(x - h)} ${r2(y + h)}Z`;
    case "x":
      return `M${r2(x - h)} ${r2(y - h)}L${r2(x + h)} ${r2(y + h)}M${r2(x + h)} ${r2(y - h)}L${r2(x - h)} ${r2(y + h)}`;
    case "star":
      return `M${r2(x - h)} ${r2(y - h)}L${r2(x + h)} ${r2(y + h)}M${r2(x + h)} ${r2(y - h)}L${r2(x - h)} ${r2(y + h)}M${r2(x)} ${r2(y - h)}V${r2(y + h)}`;
    case "plus":
      return `M${r2(x - h)} ${r2(y)}H${r2(x + h)}M${r2(x)} ${r2(y - h)}V${r2(y + h)}`;
    case "dot":
      return `M${r2(x - h / 2)} ${r2(y - h / 2)}h${r2(h)}v${r2(h)}h${r2(-h)}Z`;
    case "dash":
      return `M${r2(x - h)} ${r2(y - s / 10)}h${r2(s)}v${r2(s / 5)}h${r2(-s)}Z`;
    default:
      return "";
  }
}
function smoothPath(pts) {
  if (pts.length < 3) return pts.map((p, i) => (i ? "L" : "M") + r2(p[0]) + " " + r2(p[1])).join("");
  let d = `M${r2(pts[0][0])} ${r2(pts[0][1])}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] || p2;
    const t = 1 / 6;
    d += `C${r2(p1[0] + (p2[0] - p0[0]) * t)} ${r2(p1[1] + (p2[1] - p0[1]) * t)} ${r2(p2[0] - (p3[0] - p1[0]) * t)} ${r2(p2[1] - (p3[1] - p1[1]) * t)} ${r2(p2[0])} ${r2(p2[1])}`;
  }
  return d;
}
var ChartRenderer = class {
  constructor(chart, w, h, rc) {
    this.chart = chart;
    this.w = w;
    this.h = h;
    this.rc = rc;
    this.defs = [];
    this.out = [];
    this.modern = !!(chart.text && chart.text.bag && Object.keys(chart.text.bag).length);
  }
  // ---- styles -------------------------------------------------------------
  font(t) {
    const base = this.chart.textResolved || {};
    const st = t || base;
    const size = (st.size || base.size || 10) * PX_PER_PT;
    const color = st.fill && st.fill.type === "solid" ? st.fill.color : base.fill && base.fill.type === "solid" ? base.fill.color : { r: 89, g: 89, b: 89, a: 1 };
    const family = fontStack(st.latin || base.latin || "Calibri", st.ea || base.ea, st.cs);
    return { size, color, family, bold: !!st.bold, italic: !!st.italic, rot: st.rot };
  }
  text(x, y, str, f, o = {}) {
    if (str === null || str === void 0 || str === "") return "";
    const anchor = o.anchor || "middle";
    const base = o.baseline || "central";
    const rot = o.rot ? ` transform="rotate(${r2(o.rot)} ${r2(x)} ${r2(y)})"` : "";
    const lines = String(str).split("\n");
    const lh = f.size * 1.2;
    let attrs = `font-size="${r2(f.size)}" font-family="${escapeXml(f.family)}" fill="${css(f.color)}" text-anchor="${anchor}"`;
    if (f.bold) attrs += ' font-weight="bold"';
    if (f.italic) attrs += ' font-style="italic"';
    if (lines.length === 1) return `<text x="${r2(x)}" y="${r2(y)}" dominant-baseline="${base}" ${attrs}${rot}>${escapeXml(str)}</text>`;
    const y0 = y - (lines.length - 1) * lh / 2;
    return `<text ${attrs} dominant-baseline="${base}"${rot}>${lines.map((l, i) => `<tspan x="${r2(x)}" y="${r2(y0 + i * lh)}">${escapeXml(l)}</tspan>`).join("")}</text>`;
  }
  seriesColor(ser, i) {
    const pal = this.chart.palette;
    const k = Math.floor(i / pal.length);
    return vary(pal[i % pal.length], k);
  }
  /** Fill for a series (or point) with fallbacks to automatic colours. */
  seriesFill(ser, si, pi) {
    const dp = pi !== void 0 && ser.dPts ? ser.dPts[pi] : null;
    if (dp && dp.fill !== void 0) return dp.fill;
    const plot = ser.plot || {};
    if (plot.varyColors && pi !== void 0 && this.isPieLike(plot)) {
      return { type: "solid", color: this.seriesColor(ser, pi) };
    }
    if (plot.varyColors && pi !== void 0 && this.chart.series.length === 1) {
      return { type: "solid", color: this.seriesColor(ser, pi) };
    }
    if (ser.fill !== void 0) return ser.fill;
    return { type: "solid", color: this.seriesColor(ser, si) };
  }
  seriesLine(ser, si, pi, isLineChart) {
    const dp = pi !== void 0 && ser.dPts ? ser.dPts[pi] : null;
    const raw = dp && dp.line || ser.line;
    if (raw) {
      const merged = { ...raw };
      if (!merged.fill && isLineChart) merged.fill = { type: "solid", color: this.seriesColor(ser, si) };
      if (merged.w === void 0 && isLineChart) merged.w = 3;
      return finalizeLine(merged);
    }
    if (isLineChart) return finalizeLine({ fill: { type: "solid", color: this.seriesColor(ser, si) }, w: 3, cap: "rnd", join: "round" });
    if (this.isPieLike(ser.plot || {}) && !this.modern) return null;
    if (this.isPieLike(ser.plot || {})) return finalizeLine({ fill: { type: "solid", color: this.chart.bg1 || { r: 255, g: 255, b: 255, a: 1 } }, w: 1 });
    return null;
  }
  isPieLike(plot) {
    return /^(pie|pie3D|doughnut|ofPie)Chart$/.test(plot.type);
  }
  paintAttr(fill, w, h, o = {}) {
    const p = svgPaint(fill, w, h, this.rc, this.defs, o);
    return `fill="${p.paint}"${p.opacity !== void 0 ? ` fill-opacity="${r4(p.opacity)}"` : ""}`;
  }
  strokeAttr(line) {
    if (!line) return 'stroke="none"';
    const p = svgPaint(line.fill, this.w, this.h, this.rc, this.defs, {});
    return strokeAttrs(line, p).trim();
  }
  rect(x, y, w, h, fill, line, extra = "") {
    if (w < 0) {
      x += w;
      w = -w;
    }
    if (h < 0) {
      y += h;
      h = -h;
    }
    const fa = fill ? this.paintAttr(fill, w, h) : 'fill="none"';
    return `<g transform="translate(${r2(x)} ${r2(y)})"><rect width="${r2(w)}" height="${r2(h)}" ${fa} ${this.strokeAttr(line)}${extra}/></g>`;
  }
  // ---- data helpers ------------------------------------------------------
  categories() {
    let best = null;
    for (const s of this.chart.series) {
      if (s.cat && s.cat.values && (!best || s.cat.values.length > best.values.length)) best = s.cat;
    }
    let n = 0;
    for (const s of this.chart.series) if (s.val) n = Math.max(n, s.val.values.length);
    if (!best) return { labels: Array.from({ length: n }, (_, i) => String(i + 1)), n };
    const labels = best.values.map((v) => {
      if (v === null || v === void 0) return "";
      if (best.numeric) return formatValue(v, best.formatCode || "General", this.chart.date1904);
      return String(v);
    });
    while (labels.length < n) labels.push(String(labels.length + 1));
    return { labels, n: Math.max(n, labels.length), levels: best.levels };
  }
  axisFormat(ax, series) {
    if (ax && ax.numFmt && !(ax.sourceLinked && series && series.val && series.val.formatCode)) return ax.numFmt;
    if (series && series.val && series.val.formatCode) return series.val.formatCode;
    return ax && ax.numFmt ? ax.numFmt : "General";
  }
  // ---- layout ------------------------------------------------------------
  titleText() {
    const c = this.chart;
    if (c.title) {
      if (c.title.rich) return c.title.rich.paras.map((p) => p.runs.map((r) => r.text).join("")).join("\n");
      if (c.title.text) return c.title.text;
      if (c.series.length === 1 && c.series[0].name) return c.series[0].name;
      return "Chart Title";
    }
    if (!c.autoTitleDeleted && c.series.length === 1 && c.series[0].name && c.plots.length === 1 && this.isPieLike(c.plots[0])) return c.series[0].name;
    return null;
  }
  render() {
    const c = this.chart;
    const W = this.w, H = this.h;
    const caFill = c.chartArea && c.chartArea.fill !== void 0 ? c.chartArea.fill : this.modern ? { type: "none" } : { type: "none" };
    const caLine = c.chartArea && c.chartArea.line ? finalizeLine(c.chartArea.line) : null;
    if (caFill && caFill.type !== "none" || caLine) this.out.push(this.rect(0, 0, W, H, caFill, caLine, c.roundedCorners ? ' rx="8"' : ""));
    if (c.kind === "chartex") return this.renderChartEx();
    const pad = Math.max(6, Math.min(W, H) * 0.03);
    let top = pad, bottom = H - pad, left = pad, right = W - pad;
    const title = this.titleText();
    if (title) {
      const tst = c.title && c.title.rich && c.title.rich.paras[0] && c.title.rich.paras[0].runs[0] ? c.title.rich.paras[0].runs[0].style : c.title ? c.title.resolved : null;
      const f = this.font(tst || { ...c.textResolved || {}, size: (c.textResolved && c.textResolved.size || 10) * 1.4 });
      const lines = title.split("\n").length;
      const th = lines * f.size * 1.2;
      let tx = W / 2, ty = top + th / 2;
      if (c.title && c.title.layout && c.title.layout.x !== void 0) {
        tx = c.title.layout.x * W + textWidth(title, f.size, f.bold) / 2;
        ty = c.title.layout.y * H + th / 2;
      }
      this.titleMarkup = this.text(tx, ty, title, f);
      if (!(c.title && c.title.overlay)) top += th + pad * 0.6;
    }
    let legendBox = null;
    if (c.legend) {
      legendBox = this.layoutLegend(left, top, right, bottom);
      if (legendBox && !c.legend.overlay && !c.legend.layout) {
        switch (legendBox.pos) {
          case "r":
            right = legendBox.x - pad;
            break;
          case "l":
            left = legendBox.x + legendBox.w + pad;
            break;
          case "t":
            top = legendBox.y + legendBox.h + pad * 0.5;
            break;
          case "b":
            bottom = legendBox.y - pad * 0.5;
            break;
          case "tr":
            right = legendBox.x - pad;
            break;
          default:
            break;
        }
      }
    }
    let plot = { x: left, y: top, w: Math.max(10, right - left), h: Math.max(10, bottom - top), inner: false };
    const pl = c.plotArea && c.plotArea.layout;
    if (pl && pl.x !== void 0 && pl.w !== void 0) {
      plot = { x: pl.x * W, y: pl.y * H, w: pl.w * W, h: pl.h * H, inner: pl.target === "inner" };
    }
    this.plotOuter = plot;
    const parts = [];
    const plots = c.plots;
    const pieLike = plots.length && plots.every((p) => this.isPieLike(p));
    if (pieLike) parts.push(this.renderPies(plot));
    else if (plots.some((p) => p.type === "radarChart")) parts.push(this.renderRadar(plot));
    else parts.push(this.renderCartesian(plot));
    this.out.push(...parts);
    if (this.titleMarkup) this.out.push(this.titleMarkup);
    if (legendBox) this.out.push(this.renderLegend(legendBox));
    return `<svg class="pp-chart-svg" width="${r2(W)}" height="${r2(H)}" viewBox="0 0 ${r2(W)} ${r2(H)}" overflow="visible">${this.defs.length ? "<defs>" + this.defs.join("") + "</defs>" : ""}${this.out.join("")}</svg>`;
  }
  legendEntries() {
    const c = this.chart;
    const entries = [];
    const del = c.legend ? c.legend.deleted : /* @__PURE__ */ new Set();
    const single = c.plots.length === 1 ? c.plots[0] : null;
    if (single && (this.isPieLike(single) || single.varyColors && c.series.length === 1)) {
      const ser = single.series[0];
      if (!ser) return entries;
      const cats = this.categories();
      cats.labels.forEach((l, i) => {
        if (!del.has(i)) entries.push({ label: l, fill: this.seriesFill(ser, 0, i), line: this.seriesLine(ser, 0, i, false), kind: "box" });
      });
      return entries;
    }
    c.series.forEach((s, i) => {
      if (del.has(s.idx)) return;
      const t = s.plot.type;
      const isLine = /line|scatter|radar|stock/i.test(t) && !(t === "radarChart" && s.plot.radarStyle === "filled");
      const marker = isLine ? this.markerFor(s, i) : null;
      entries.push({
        label: s.name || `Series${i + 1}`,
        fill: isLine ? null : this.seriesFill(s, i),
        line: isLine ? this.seriesLine(s, i, void 0, true) : this.seriesLine(s, i, void 0, false),
        marker,
        kind: isLine ? "line" : "box"
      });
    });
    const vertical = !c.legend || ["r", "l"].includes(c.legend.pos || "r");
    if (vertical && c.plots.some((p) => p.type === "barChart" && p.barDir === "bar")) entries.reverse();
    c.series.forEach((s, i) => {
      for (const t of s.trendlines || []) {
        const kind = { linear: "Linear", exp: "Expon.", log: "Log.", poly: "Poly.", power: "Power", movingAvg: "Mov. Avg." }[t.type] || t.type;
        entries.push({ label: `${kind} (${s.name || "Series" + (i + 1)})`, line: this.trendLine(s, i, t), kind: "line", marker: null });
      }
    });
    return entries;
  }
  layoutLegend(left, top, right, bottom) {
    const c = this.chart;
    const entries = this.legendEntries();
    if (!entries.length) return null;
    const f = this.font(c.legend.resolved);
    const key = f.size * 0.9;
    const gap = f.size * 0.5;
    const pos = c.legend.pos || "r";
    const W = this.w, H = this.h;
    const itemW = entries.map((e) => key * (e.kind === "line" ? 2.2 : 1) + gap * 0.6 + textWidth(e.label, f.size, f.bold));
    const lh = f.size * 1.35;
    let box;
    if (pos === "t" || pos === "b") {
      const total = itemW.reduce((a, b) => a + b + gap * 1.5, 0);
      const rowsNeeded = total > right - left ? Math.ceil(total / (right - left)) : 1;
      const wbox = Math.min(right - left, total);
      const hbox = rowsNeeded * lh + gap * 0.6;
      box = { pos, x: (W - wbox) / 2, y: pos === "t" ? top : bottom - hbox, w: wbox, h: hbox, horizontal: true };
    } else {
      const wbox = Math.min((right - left) * 0.5, Math.max(...itemW) + gap * 1.2);
      const hbox = entries.length * lh + gap * 0.6;
      const y = pos === "tr" ? top : top + (bottom - top - hbox) / 2;
      box = { pos, x: pos === "l" ? left : right - wbox, y: Math.max(top, y), w: wbox, h: hbox, horizontal: false };
    }
    const lay = c.legend.layout;
    if (lay && lay.x !== void 0) {
      box.x = lay.x * W;
      box.y = lay.y * H;
      if (lay.w !== void 0) box.w = lay.w * W;
      if (lay.h !== void 0) box.h = lay.h * H;
    }
    box.entries = entries;
    box.font = f;
    box.key = key;
    box.lh = lh;
    box.gap = gap;
    box.itemW = itemW;
    return box;
  }
  renderLegend(b) {
    let s = "";
    const c = this.chart;
    if (c.legend.fill || c.legend.line) s += this.rect(b.x, b.y, b.w, b.h, c.legend.fill || null, c.legend.line ? finalizeLine(c.legend.line) : null);
    const drawKey = (e, x, y) => {
      if (e.kind === "line") {
        let k = "";
        if (e.line) k += `<path d="M${r2(x)} ${r2(y)}h${r2(b.key * 2.2)}" ${this.strokeAttr({ ...e.line, w: Math.min(e.line.w, 3), head: null, tail: null })} fill="none"/>`;
        if (e.marker && e.marker.symbol !== "none") k += this.markerSvg(e.marker, x + b.key * 1.1, y, Math.min(e.marker.size, 7));
        return k;
      }
      return this.rect(x, y - b.key / 2, b.key, b.key, e.fill, e.line ? { ...e.line, w: Math.min(e.line.w, 1) } : null);
    };
    if (b.horizontal) {
      let x = b.x + b.gap * 0.5;
      let y = b.y + b.lh / 2 + b.gap * 0.3;
      b.entries.forEach((e, i) => {
        if (x + b.itemW[i] > b.x + b.w + 1 && x > b.x + b.gap) {
          x = b.x + b.gap * 0.5;
          y += b.lh;
        }
        s += drawKey(e, x, y);
        const kw = b.key * (e.kind === "line" ? 2.2 : 1) + b.gap * 0.6;
        s += this.text(x + kw, y, e.label, b.font, { anchor: "start" });
        x += b.itemW[i] + b.gap * 1.5;
      });
    } else {
      b.entries.forEach((e, i) => {
        const y = b.y + b.gap * 0.3 + b.lh * (i + 0.5);
        const x = b.x + b.gap * 0.6;
        s += drawKey(e, x, y);
        const kw = b.key * (e.kind === "line" ? 2.2 : 1) + b.gap * 0.6;
        s += this.text(x + kw, y, e.label, b.font, { anchor: "start" });
      });
    }
    return `<g class="pp-chart-legend">${s}</g>`;
  }
  markerFor(ser, si) {
    const plot = ser.plot;
    const m = ser.marker;
    let symbol = m ? m.symbol : "auto";
    if (plot.type === "lineChart" && plot.showMarker === false && (!m || symbol === "auto")) symbol = "none";
    if (plot.type === "scatterChart" && /^(line|smooth)$/.test(plot.scatterStyle) && (!m || symbol === "auto")) symbol = "none";
    if (plot.type === "radarChart" && plot.radarStyle !== "marker" && (!m || symbol === "auto")) symbol = "none";
    if (plot.type === "stockChart" && !m) symbol = "none";
    if (symbol === "auto") symbol = MARKERS[si % MARKERS.length];
    const color = this.seriesColor(ser, si);
    const fill = m && m.fill !== void 0 ? m.fill : { type: "solid", color };
    const line = m && m.line ? finalizeLine({ fill: { type: "solid", color }, w: 0.75, ...m.line }) : finalizeLine({ fill: { type: "solid", color }, w: 0.75 });
    return { symbol, size: m ? m.size : 5, fill, line };
  }
  markerSvg(m, x, y, sizePt) {
    if (!m || m.symbol === "none") return "";
    const s = (sizePt || m.size || 5) * PX_PER_PT;
    const d = markerPath(m.symbol, x, y, s);
    if (!d) return "";
    const open = m.symbol === "x" || m.symbol === "star" || m.symbol === "plus";
    const fill = open ? 'fill="none"' : this.paintAttr(m.fill, s, s);
    const line = open ? { ...m.line || {}, fill: m.line ? m.line.fill : m.fill } : m.line;
    return `<path d="${d}" ${fill} ${this.strokeAttr(line ? { ...line, dash: "solid", head: null, tail: null } : null)}/>`;
  }
  // ---- cartesian -----------------------------------------------------------
  renderCartesian(outer) {
    const c = this.chart;
    const cats = this.categories();
    const plots = c.plots.filter((p) => !this.isPieLike(p));
    if (!plots.length) return "";
    const axes = c.axes;
    const groups = /* @__PURE__ */ new Map();
    for (const p of plots) {
      const ids = p.axIds.filter((id) => axes[id]);
      const key = ids.join("|") || "default";
      if (!groups.has(key)) groups.set(key, { ids, plots: [] });
      groups.get(key).plots.push(p);
    }
    const groupList = [...groups.values()];
    const primary = groupList[0];
    const horizontalBars = plots.some((p) => p.type.startsWith("bar") && p.barDir === "bar");
    const info = groupList.map((g) => this.scaleForGroup(g, cats, horizontalBars));
    let { x, y, w, h } = outer;
    if (!outer.inner) {
      const margins = { l: 0, r: 0, t: 0, b: 0 };
      info.forEach((gi, gIdx) => {
        for (const ax of [gi.catAxis, gi.valAxis]) {
          if (!ax || ax.def.delete || ax.def.tickLblPos === "none") continue;
          const f = this.font(ax.def.textResolved);
          const side = ax.side;
          if (side === "l" || side === "r") {
            const labels = ax.labels.map((l) => l.text);
            const lw = Math.max(0, ...labels.map((t) => textWidth(t, f.size, f.bold))) + f.size * 0.6;
            margins[side] = Math.max(margins[side], Math.min(lw, outer.w * 0.4));
          } else {
            margins[side] = Math.max(margins[side], f.size * 1.5);
            if (ax.kind === "cat") {
              const slot = outer.w / Math.max(1, ax.labels.length);
              const maxw = Math.max(0, ...ax.labels.map((l) => textWidth(l.text, f.size, f.bold)));
              if (f.rot === void 0 && maxw > slot * 0.95 && ax.labels.length > 1) {
                ax.autoRot = maxw > slot * 1.9 ? -45 : 0;
                ax.wrap = maxw <= slot * 1.9;
                const extra = ax.autoRot ? Math.min(maxw * 0.72, outer.h * 0.35) : f.size * 1.25;
                margins[side] = Math.max(margins[side], f.size * 0.6 + extra);
              } else if (f.rot) {
                margins[side] = Math.max(margins[side], f.size * 0.6 + Math.min(maxw * Math.abs(Math.sin(f.rot * Math.PI / 180)) + f.size, outer.h * 0.4));
              }
            }
          }
          if (ax.def.title) {
            const tf = this.font(ax.def.title.resolved);
            margins[side] += tf.size * 1.6;
          }
        }
        void gIdx;
      });
      x += margins.l;
      w -= margins.l + margins.r;
      y += margins.t;
      h -= margins.t + margins.b;
    }
    const area = { x, y, w: Math.max(4, w), h: Math.max(4, h) };
    this.area = area;
    let s = "";
    const paFill = c.plotArea && c.plotArea.fill;
    const paLine = c.plotArea && c.plotArea.line ? finalizeLine(c.plotArea.line) : null;
    if (paFill && paFill.type !== "none" || paLine) s += this.rect(area.x, area.y, area.w, area.h, paFill || null, paLine);
    const gi0 = info[0];
    s += this.gridlines(gi0, area);
    info.forEach((gi) => {
      for (const p of gi.group.plots) s += this.renderPlot(p, gi, area, cats);
    });
    info.forEach((gi) => {
      s += this.axisSvg(gi.catAxis, gi, area, cats);
      s += this.axisSvg(gi.valAxis, gi, area, cats);
    });
    void primary;
    return s;
  }
  scaleForGroup(group, cats, horizontalBars) {
    const c = this.chart;
    const axes = c.axes;
    const [id0, id1] = group.ids;
    const a0 = axes[id0];
    const a1 = axes[id1];
    const isXY = group.plots.every((p) => p.type === "scatterChart" || p.type === "bubbleChart");
    let catDef = a0 && a0.kind !== "val" ? a0 : a1 && a1.kind !== "val" ? a1 : null;
    let valDef = a0 && a0.kind === "val" ? a0 : a1;
    if (isXY) {
      catDef = a0;
      valDef = a1;
    }
    if (!valDef) valDef = { kind: "val", pos: horizontalBars ? "b" : "l", orientation: "minMax", delete: false, tickLblPos: "nextTo", majorTickMark: "out", text: {}, textResolved: c.textResolved };
    if (!catDef) catDef = { kind: "cat", pos: horizontalBars ? "l" : "b", orientation: "minMax", delete: false, tickLblPos: "nextTo", majorTickMark: "out", text: {}, textResolved: c.textResolved };
    const series = group.plots.flatMap((p) => p.series);
    const anyBar = group.plots.some((p) => p.type.startsWith("bar"));
    const vertical = !(anyBar && group.plots.find((p) => p.type.startsWith("bar")).barDir === "bar");
    let vmin = Infinity, vmax = -Infinity;
    let percent = false;
    for (const p of group.plots) {
      if (/stacked/i.test(p.grouping)) {
        const n = cats.n;
        const pos = new Array(n).fill(0), neg = new Array(n).fill(0);
        for (const ser of p.series) {
          (ser.val ? ser.val.values : []).forEach((v, i) => {
            if (v === null || v === void 0) return;
            if (v >= 0) pos[i] += v;
            else neg[i] += v;
          });
        }
        if (p.grouping === "percentStacked") {
          percent = true;
          vmin = Math.min(vmin, neg.some((v) => v < 0) ? -1 : 0);
          vmax = Math.max(vmax, pos.some((v) => v > 0) ? 1 : 0);
        } else {
          vmin = Math.min(vmin, ...neg, ...pos);
          vmax = Math.max(vmax, ...pos, ...neg);
        }
      } else {
        for (const ser of p.series) {
          const vals = p.type === "scatterChart" || p.type === "bubbleChart" ? ser.y || ser.val : ser.val;
          for (const v of vals ? vals.values : []) if (v !== null && v !== void 0 && Number.isFinite(v)) {
            vmin = Math.min(vmin, v);
            vmax = Math.max(vmax, v);
          }
          if (p.type === "stockChart") {
          }
        }
      }
    }
    if (vmin === Infinity) {
      vmin = 0;
      vmax = 1;
    }
    const valScale = valDef.logBase ? logScale(vmin, vmax, valDef.logBase, valDef) : autoScale(vmin, vmax, { min: valDef.min, max: valDef.max, majorUnit: valDef.majorUnit });
    if (percent && valDef.max === void 0) {
      valScale.max = Math.min(valScale.max, 1);
    }
    let xScale = null;
    if (isXY) {
      let xmin = Infinity, xmax = -Infinity;
      for (const ser of series) {
        const xs = ser.x && ser.x.values.some((v) => v !== null) ? ser.x.values : (ser.val || ser.y || { values: [] }).values.map((_, i) => i + 1);
        for (const v of xs) if (v !== null && Number.isFinite(v)) {
          xmin = Math.min(xmin, v);
          xmax = Math.max(xmax, v);
        }
      }
      if (xmin === Infinity) {
        xmin = 0;
        xmax = 1;
      }
      xScale = catDef.logBase ? logScale(xmin, xmax, catDef.logBase, catDef) : autoScale(xmin, xmax, { min: catDef.min, max: catDef.max, majorUnit: catDef.majorUnit });
    }
    const firstSer = series[0];
    const valFmt = percent ? valDef.numFmt && !valDef.sourceLinked ? valDef.numFmt : "0%" : this.axisFormat(valDef, firstSer);
    const area = group.plots.some((p) => p.type.startsWith("area"));
    let between = valDef.crossBetween ? valDef.crossBetween === "between" : !area;
    if (group.plots.some((p) => p.type.startsWith("bar") || p.type === "stockChart")) between = true;
    const valAxis = {
      kind: "val",
      def: valDef,
      scale: valScale,
      fmt: valFmt,
      side: valDef.pos || (vertical ? "l" : "b"),
      labels: []
    };
    const ticks = [];
    if (valScale.log) {
      for (let v = valScale.min; v <= valScale.max * 1.0001; v *= valScale.log) ticks.push(v);
    } else {
      const n = Math.round((valScale.max - valScale.min) / valScale.unit);
      for (let i = 0; i <= n && i < 500; i++) ticks.push(valScale.min + i * valScale.unit);
    }
    valAxis.ticks = ticks.map((v) => Math.round(v * 1e10) / 1e10);
    valAxis.labels = valAxis.ticks.map((v) => ({ v, text: formatValue(v, valFmt, c.date1904) }));
    let catAxis;
    if (isXY) {
      const xt = [];
      const n = Math.round((xScale.max - xScale.min) / xScale.unit);
      for (let i = 0; i <= n && i < 500; i++) xt.push(Math.round((xScale.min + i * xScale.unit) * 1e10) / 1e10);
      const xfmt = this.axisFormat(catDef, firstSer && firstSer.x ? { val: firstSer.x } : null);
      catAxis = { kind: "xval", def: catDef, scale: xScale, ticks: xt, labels: xt.map((v) => ({ v, text: formatValue(v, xfmt, c.date1904) })), side: catDef.pos || "b" };
    } else {
      const skip = catDef.tickLblSkip || 1;
      catAxis = {
        kind: "cat",
        def: catDef,
        n: cats.n,
        between,
        labels: cats.labels.map((t, i) => ({ i, text: i % skip === 0 ? t : "" })),
        side: catDef.pos || (vertical ? "b" : "l")
      };
    }
    return { group, catAxis, valAxis, vertical, isXY, percent };
  }
  /** Map a value to a pixel coordinate along the value axis. */
  valPos(gi, v, area) {
    const sc = gi.valAxis.scale;
    let t;
    if (sc.log) t = (Math.log(Math.max(v, 1e-300)) - Math.log(sc.min)) / (Math.log(sc.max) - Math.log(sc.min));
    else t = (v - sc.min) / (sc.max - sc.min || 1);
    if (gi.valAxis.def.orientation === "maxMin") t = 1 - t;
    if (gi.vertical) return area.y + area.h - t * area.h;
    return area.x + t * area.w;
  }
  xPos(gi, v, area) {
    const sc = gi.catAxis.scale;
    let t;
    if (sc.log) t = (Math.log(Math.max(v, 1e-300)) - Math.log(sc.min)) / (Math.log(sc.max) - Math.log(sc.min));
    else t = (v - sc.min) / (sc.max - sc.min || 1);
    if (gi.catAxis.def.orientation === "maxMin") t = 1 - t;
    return area.x + t * area.w;
  }
  /** Category band: returns {start, size} along the category axis direction. */
  catBand(gi, i, area) {
    const ca = gi.catAxis;
    const n = Math.max(1, ca.n);
    const len = gi.vertical ? area.w : area.h;
    const origin = gi.vertical ? area.x : area.y;
    let idx = i;
    let reversed = ca.def.orientation === "maxMin";
    if (!gi.vertical) reversed = !reversed;
    if (reversed) idx = n - 1 - i;
    if (ca.between) {
      const size2 = len / n;
      return { start: origin + idx * size2, size: size2, center: origin + (idx + 0.5) * size2, reversed };
    }
    const size = n > 1 ? len / (n - 1) : len;
    const center = n > 1 ? origin + idx * size : origin + len / 2;
    return { start: center - size / 2, size, center, reversed };
  }
  crossValue(gi) {
    const vd = gi.valAxis.def;
    const sc = gi.valAxis.scale;
    const cd = gi.catAxis.def;
    if (cd.crossesAt !== void 0) return cd.crossesAt;
    if (cd.crosses === "max") return sc.max;
    if (cd.crosses === "min") return sc.min;
    void vd;
    if (sc.log) return sc.min;
    return Math.min(Math.max(0, sc.min), sc.max);
  }
  gridlines(gi, area) {
    let s = "";
    const defaultGrid = finalizeLine({ fill: { type: "solid", color: this.modern ? { r: 217, g: 217, b: 217, a: 1 } : { r: 134, g: 134, b: 134, a: 1 } }, w: 1 });
    const va = gi.valAxis;
    if (va.def.majorGridlines && !va.def.deleteGrid) {
      const line = va.def.majorGridlines.fill ? finalizeLine(va.def.majorGridlines) : defaultGrid;
      if (line) for (const v of va.ticks) {
        const p = this.valPos(gi, v, area);
        s += gi.vertical ? `<path d="M${r2(area.x)} ${r2(p)}H${r2(area.x + area.w)}" ${this.strokeAttr(line)}/>` : `<path d="M${r2(p)} ${r2(area.y)}V${r2(area.y + area.h)}" ${this.strokeAttr(line)}/>`;
      }
    }
    if (va.def.minorGridlines) {
      const line = va.def.minorGridlines.fill ? finalizeLine(va.def.minorGridlines) : defaultGrid;
      const sc = va.scale;
      const mu = va.def.minorUnit || sc.unit / 5;
      if (line && !sc.log) for (let v = sc.min; v <= sc.max + 1e-9; v += mu) {
        const p = this.valPos(gi, v, area);
        s += gi.vertical ? `<path d="M${r2(area.x)} ${r2(p)}H${r2(area.x + area.w)}" ${this.strokeAttr(line)}/>` : `<path d="M${r2(p)} ${r2(area.y)}V${r2(area.y + area.h)}" ${this.strokeAttr(line)}/>`;
      }
    }
    const ca = gi.catAxis;
    if (ca.def.majorGridlines) {
      const line = ca.def.majorGridlines.fill ? finalizeLine(ca.def.majorGridlines) : defaultGrid;
      if (line) {
        if (ca.kind === "xval") {
          for (const v of ca.ticks) {
            const p = this.xPos(gi, v, area);
            s += `<path d="M${r2(p)} ${r2(area.y)}V${r2(area.y + area.h)}" ${this.strokeAttr(line)}/>`;
          }
        } else {
          for (let i = 0; i <= ca.n; i++) {
            const b = this.catBand(gi, Math.min(i, ca.n - 1), area);
            const p = ca.between ? i === ca.n ? b.start + b.size : b.start : b.center;
            if (!ca.between && i === ca.n) break;
            s += gi.vertical ? `<path d="M${r2(p)} ${r2(area.y)}V${r2(area.y + area.h)}" ${this.strokeAttr(line)}/>` : `<path d="M${r2(area.x)} ${r2(p)}H${r2(area.x + area.w)}" ${this.strokeAttr(line)}/>`;
          }
        }
      }
    }
    return `<g class="pp-chart-grid">${s}</g>`;
  }
  axisSvg(ax, gi, area) {
    if (!ax || !ax.def || ax.def.delete) return "";
    const def = ax.def;
    const defaultAxisLine = finalizeLine({ fill: { type: "solid", color: this.modern ? { r: 217, g: 217, b: 217, a: 1 } : { r: 134, g: 134, b: 134, a: 1 } }, w: 1 });
    const line = def.line ? finalizeLine({ w: 0.75, ...def.line }) : defaultAxisLine;
    const f = this.font(def.textResolved);
    let s = "";
    const isValue = ax.kind === "val";
    const axisVertical = isValue ? gi.vertical : ax.kind === "xval" ? false : !gi.vertical;
    let pos;
    if (isValue) {
      if (gi.isXY) {
        const cv = def.crossesAt !== void 0 ? def.crossesAt : 0;
        const sc = gi.catAxis.scale;
        const xv = gi.catAxis.def.crosses === "max" || def.crosses === "max" ? sc.max : Math.min(Math.max(cv, sc.min), sc.max);
        pos = this.xPos(gi, xv, area);
      } else {
        const crossMax = gi.catAxis.def.crosses === "max" || def.crosses === "max";
        const rev = gi.catAxis.def.orientation === "maxMin";
        const atEnd = crossMax !== rev;
        if (gi.vertical) pos = atEnd ? area.x + area.w : area.x;
        else pos = atEnd ? area.y : area.y + area.h;
      }
    } else {
      const cv = this.crossValue(gi);
      pos = this.valPos(gi, cv, area);
    }
    const side = ax.side;
    if (line) {
      s += axisVertical ? `<path d="M${r2(pos)} ${r2(area.y)}V${r2(area.y + area.h)}" ${this.strokeAttr(line)}/>` : `<path d="M${r2(area.x)} ${r2(pos)}H${r2(area.x + area.w)}" ${this.strokeAttr(line)}/>`;
    }
    const tickLen = 4;
    const lblPos = def.tickLblPos || "nextTo";
    let lp = pos;
    if (lblPos === "low") lp = axisVertical ? area.x : area.y + area.h;
    if (lblPos === "high") lp = axisVertical ? area.x + area.w : area.y;
    const leftSide = axisVertical ? side === "r" ? false : true : side === "t";
    const off = f.size * 0.4 + (def.majorTickMark === "out" || def.majorTickMark === "cross" ? tickLen : 0);
    const tick = (p) => {
      if (!line || def.majorTickMark === "none") return "";
      const a = def.majorTickMark === "in" ? -tickLen : def.majorTickMark === "cross" ? tickLen : 0;
      const b = def.majorTickMark === "in" ? 0 : tickLen;
      const dir = leftSide ? -1 : 1;
      return axisVertical ? `<path d="M${r2(pos + dir * -a)} ${r2(p)}H${r2(pos + dir * b)}" ${this.strokeAttr(line)}/>` : `<path d="M${r2(p)} ${r2(pos - dir * a)}V${r2(pos + dir * b)}" ${this.strokeAttr(line)}/>`;
    };
    if (isValue || ax.kind === "xval") {
      for (const lbl of ax.labels) {
        const p = isValue ? this.valPos(gi, lbl.v, area) : this.xPos(gi, lbl.v, area);
        s += tick(p);
        if (lblPos === "none") continue;
        if (axisVertical) s += this.text(leftSide ? lp - off : lp + off, p, lbl.text, f, { anchor: leftSide ? "end" : "start" });
        else s += this.text(p, leftSide ? lp - off - f.size * 0.5 : lp + off + f.size * 0.5, lbl.text, f, f.rot ? { rot: f.rot, anchor: f.rot < 0 ? "end" : "start" } : {});
      }
    } else {
      for (let i = 0; i < ax.n; i++) {
        const b = this.catBand(gi, i, area);
        if (ax.between) s += tick(b.start) + (i === ax.n - 1 ? tick(b.start + b.size) : "");
        else s += tick(b.center);
        const lbl = ax.labels[i];
        if (!lbl || lblPos === "none" || !lbl.text) continue;
        if (axisVertical) {
          s += this.text(leftSide ? lp - off : lp + off, b.center, lbl.text, f, { anchor: leftSide ? "end" : "start" });
        } else {
          const rot = f.rot !== void 0 ? f.rot : ax.autoRot;
          let txt = lbl.text;
          if (ax.wrap && !rot) txt = wrapText(txt, b.size * 0.98, f.size, f.bold);
          const yy = leftSide ? lp - off - f.size * 0.5 : lp + off + (rot ? 0 : f.size * 0.5 * txt.split("\n").length);
          s += rot ? this.text(b.center, yy, txt, f, { rot, anchor: rot < 0 ? "end" : "start", baseline: "central" }) : this.text(b.center, yy, txt, f);
        }
      }
    }
    if (def.title) {
      const tf = this.font(def.title.resolved);
      const t = def.title.rich ? def.title.rich.paras.map((p) => p.runs.map((r) => r.text).join("")).join("\n") : def.title.text || "Axis Title";
      const o = this.plotOuter;
      if (axisVertical) {
        const xx = leftSide ? o.x + tf.size * 0.7 : o.x + o.w - tf.size * 0.7;
        const rot = def.title.rich && def.title.rich.rot !== void 0 ? def.title.rich.rot : -90;
        s += this.text(xx, area.y + area.h / 2, t, tf, { rot });
      } else {
        const yy = leftSide ? o.y + tf.size * 0.7 : o.y + o.h - tf.size * 0.7;
        s += this.text(area.x + area.w / 2, yy, t, tf);
      }
    }
    return `<g class="pp-chart-axis">${s}</g>`;
  }
  renderPlot(p, gi, area, cats) {
    switch (p.type) {
      case "barChart":
      case "bar3DChart":
        return this.renderBars(p, gi, area, cats);
      case "lineChart":
      case "line3DChart":
        return this.renderLines(p, gi, area, cats);
      case "areaChart":
      case "area3DChart":
        return this.renderAreas(p, gi, area, cats);
      case "scatterChart":
        return this.renderScatter(p, gi, area);
      case "bubbleChart":
        return this.renderBubbles(p, gi, area);
      case "stockChart":
        return this.renderStock(p, gi, area, cats);
      case "surfaceChart":
      case "surface3DChart":
        return this.renderLines({ ...p, type: "lineChart" }, gi, area, cats);
      default:
        return "";
    }
  }
  seriesIndex(ser) {
    return this.chart.series.indexOf(ser);
  }
  /** Stacked accumulation helper. */
  stackValues(p, n) {
    const pos = new Array(n).fill(0), neg = new Array(n).fill(0);
    const totals = new Array(n).fill(0);
    if (p.grouping === "percentStacked") {
      for (const s of p.series) (s.val ? s.val.values : []).forEach((v, i) => {
        if (v) totals[i] += Math.abs(v);
      });
    }
    return { pos, neg, totals };
  }
  renderBars(p, gi, area, cats) {
    const n = cats.n;
    const series = p.series;
    const stacked = /stacked/i.test(p.grouping);
    const k = stacked ? 1 : series.length;
    const gap = (p.gapWidth || 0) / 100;
    const ov = stacked ? 1 : Math.max(-1, Math.min(1, (p.overlap || 0) / 100));
    const acc = this.stackValues(p, n);
    let s = "";
    const labels = [];
    const ends = [];
    const v3 = p.type === "bar3DChart" ? this.chart.view3D || { rotX: 15, rotY: 20, depth: 100 } : null;
    const boxes = [];
    series.forEach((ser, sIdx) => {
      const si = this.seriesIndex(ser);
      const vals = ser.val ? ser.val.values : [];
      for (let i = 0; i < n; i++) {
        let v = vals[i];
        if (v === null || v === void 0 || !Number.isFinite(v)) continue;
        const band = this.catBand(gi, i, area);
        const bw = band.size / (k - (k - 1) * ov + gap);
        let startOff = band.start + gap * bw / 2 + (stacked ? 0 : sIdx * bw * (1 - ov));
        if (band.reversed) startOff = 2 * band.start + band.size - startOff - bw;
        let v0, v1;
        if (stacked) {
          if (p.grouping === "percentStacked") v = acc.totals[i] ? v / acc.totals[i] : 0;
          if (v >= 0) {
            v0 = acc.pos[i];
            acc.pos[i] += v;
            v1 = acc.pos[i];
          } else {
            v0 = acc.neg[i];
            acc.neg[i] += v;
            v1 = acc.neg[i];
          }
        } else {
          v0 = this.crossValue(gi);
          v1 = v;
        }
        const p0 = this.valPos(gi, v0, area);
        const p1 = this.valPos(gi, v1, area);
        let fill = this.seriesFill(ser, si, i);
        const dp = ser.dPts[i];
        const inv = dp && dp.invertIfNegative !== void 0 ? dp.invertIfNegative : ser.invertIfNegative;
        if (inv && v < 0 && fill.type === "solid" && !(dp && dp.fill)) fill = { type: "solid", color: { r: 255, g: 255, b: 255, a: 1 } };
        const line = this.seriesLine(ser, si, i, false);
        let rx, ry, rw, rh;
        if (gi.vertical) {
          rx = startOff;
          rw = bw;
          ry = Math.min(p0, p1);
          rh = Math.abs(p1 - p0);
        } else {
          ry = startOff;
          rh = bw;
          rx = Math.min(p0, p1);
          rw = Math.abs(p1 - p0);
        }
        if (v3) boxes.push({ rx, ry, rw, rh, fill, line, d: bw });
        else s += this.barShape(rx, ry, rw, rh, fill, line, ser, p);
        labels.push({ ser, si, i, v: vals[i], rect: { x: rx, y: ry, w: rw, h: rh }, neg: v < 0, plot: p });
        (ends[sIdx] = ends[sIdx] || []).push({ i, at: gi.vertical ? rx + rw / 2 : ry + rh / 2, v: v1 });
      }
    });
    if (v3) s += this.bars3D(boxes, v3, gi.vertical);
    series.forEach((ser, sIdx) => {
      s += this.errorBars(ser, gi, area, ends[sIdx] || [], "cat");
    });
    return `<g class="pp-chart-bars">${s}${this.barLabels(labels, gi, cats)}</g>`;
  }
  /** Boxes with shaded top and side faces, drawn back to front. */
  bars3D(boxes, v3, vertical) {
    const rad = Math.PI / 180;
    const k = Math.max(0.2, Math.min(2, (v3.depth || 100) / 100)) * 0.6;
    const sx = Math.sin((v3.rotY || 0) * rad), sy = Math.sin((v3.rotX || 0) * rad);
    const order = vertical ? (a, b) => (sx >= 0 ? a.rx - b.rx : b.rx - a.rx) || b.ry - a.ry : (a, b) => b.ry - a.ry || (sx >= 0 ? a.rx - b.rx : b.rx - a.rx);
    let s = "";
    for (const b of boxes.sort(order)) {
      const dx = b.d * k * sx, dy = b.d * k * sy;
      const { rw: w, rh: h } = b;
      const face = (pts, shade) => {
        const d = "M" + pts.map(([x, y]) => `${r2(x)} ${r2(y)}`).join("L") + "Z";
        return `<path d="${d}" ${this.paintAttr(b.fill, w, h)} ${this.strokeAttr(b.line)}/><path d="${d}" fill="${shade > 0 ? "#fff" : "#000"}" fill-opacity="${Math.abs(shade)}"/>`;
      };
      const side = sx >= 0 ? [[w, 0], [w + dx, -dy], [w + dx, h - dy], [w, h]] : [[0, 0], [dx, -dy], [dx, h - dy], [0, h]];
      s += `<g transform="translate(${r2(b.rx)} ${r2(b.ry)})">${dx ? face(side, -0.25) : ""}${dy ? face([[0, 0], [w, 0], [w + dx, -dy], [dx, -dy]], 0.2) : ""}</g>`;
      s += this.rect(b.rx, b.ry, w, h, b.fill, b.line);
    }
    return s;
  }
  barShape(x, y, w, h, fill, line, ser, p) {
    const shape = ser.shape || null;
    void p;
    if (shape === "cylinder" || shape === "cone" || shape === "pyramid") {
      if (shape !== "cylinder") {
        const d = `M${r2(x)} ${r2(y + h)}L${r2(x + w / 2)} ${r2(y)}L${r2(x + w)} ${r2(y + h)}Z`;
        return `<path d="${d}" ${this.paintAttr(fill, w, h)} ${this.strokeAttr(line)}/>`;
      }
    }
    return this.rect(x, y, w, h, fill, line);
  }
  labelText(dl, ser, i, v, cats, percent) {
    const pt = dl.points && dl.points[i];
    if (pt && pt.delete) return null;
    if (pt && pt.rich) return pt.rich.paras.map((pp) => pp.runs.map((r) => r.text).join("")).join("\n");
    const o = pt || dl;
    const parts = [];
    if (o.showSerName && ser.name) parts.push(ser.name);
    if (o.showCatName) parts.push(cats.labels[i] || "");
    if (o.showVal) {
      const fmt2 = dl.numFmt && !dl.sourceLinked ? dl.numFmt : ser.val && ser.val.formatCode || dl.numFmt || "General";
      parts.push(formatValue(v, fmt2, this.chart.date1904));
    }
    if (o.showPercent && percent !== void 0) parts.push(formatValue(percent, dl.numFmt && !dl.sourceLinked ? dl.numFmt : "0%"));
    if (!parts.length) return null;
    return parts.join(dl.separator !== null && dl.separator !== void 0 ? dl.separator.replace(/\n/g, "\n") : o.showPercent && o.showCatName && parts.length === 2 ? "\n" : ", ");
  }
  effectiveDLbls(ser) {
    const d = ser.dLbls || ser.plot.dLbls;
    if (!d || d.delete) return null;
    return d;
  }
  barLabels(items, gi, cats) {
    let s = "";
    for (const it of items) {
      const dl = this.effectiveDLbls(it.ser);
      if (!dl) continue;
      const t = this.labelText(dl, it.ser, it.i, it.v, cats);
      if (t === null) continue;
      const f = this.font(dl.resolved);
      const pt = dl.points && dl.points[it.i];
      const pos = pt && pt.pos || dl.pos || (/stacked/i.test(it.plot.grouping) ? "ctr" : "outEnd");
      const r = it.rect;
      let x = r.x + r.w / 2, y = r.y + r.h / 2;
      const pad = f.size * 0.6;
      if (gi.vertical) {
        const topEnd = it.neg ? r.y + r.h : r.y;
        const dir = it.neg ? 1 : -1;
        if (pos === "outEnd") y = topEnd + dir * pad;
        else if (pos === "inEnd") y = topEnd - dir * pad;
        else if (pos === "inBase") y = (it.neg ? r.y : r.y + r.h) + dir * pad;
      } else {
        const endX = it.neg ? r.x : r.x + r.w;
        const dir = it.neg ? -1 : 1;
        if (pos === "outEnd") {
          x = endX + dir * (pad + textWidth(t, f.size) / 2);
        } else if (pos === "inEnd") x = endX - dir * (pad + textWidth(t, f.size) / 2);
        else if (pos === "inBase") x = (it.neg ? r.x + r.w : r.x) + dir * (pad + textWidth(t, f.size) / 2);
      }
      s += this.text(x, y, t, f);
    }
    return s;
  }
  linePoints(ser, gi, area, cats, acc, p) {
    const vals = ser.val ? ser.val.values : [];
    const pts = [];
    for (let i = 0; i < cats.n; i++) {
      let v = vals[i];
      if (v === null || v === void 0 || !Number.isFinite(v)) {
        if (this.chart.dispBlanksAs === "zero") v = 0;
        else {
          pts.push(null);
          continue;
        }
      }
      let pv = v;
      if (acc) {
        if (p.grouping === "percentStacked") pv = acc.totals[i] ? v / acc.totals[i] : 0;
        acc.pos[i] += pv;
        pv = acc.pos[i];
      }
      const b = this.catBand(gi, i, area);
      const vp = this.valPos(gi, pv, area);
      pts.push(gi.vertical ? [b.center, vp, v, i] : [vp, b.center, v, i]);
    }
    return pts;
  }
  renderLines(p, gi, area, cats) {
    const stacked = /stacked/i.test(p.grouping);
    const acc = stacked ? this.stackValues(p, cats.n) : null;
    let s = "";
    let lbl = "";
    const all = [];
    for (const ser of p.series) {
      const si = this.seriesIndex(ser);
      const pts = this.linePoints(ser, gi, area, cats, acc, p);
      all.push(pts);
      const line = this.seriesLine(ser, si, void 0, true);
      const segments = [];
      let cur = [];
      for (const pt of pts) {
        if (!pt) {
          if (this.chart.dispBlanksAs !== "span" && cur.length) {
            segments.push(cur);
            cur = [];
          }
          continue;
        }
        cur.push(pt);
      }
      if (cur.length) segments.push(cur);
      if (line) for (const seg of segments) {
        const d = ser.smooth ? smoothPath(seg) : seg.map((q, i) => (i ? "L" : "M") + r2(q[0]) + " " + r2(q[1])).join("");
        s += `<path d="${d}" fill="none" ${this.strokeAttr(line)}/>`;
      }
      const m = this.markerFor(ser, si);
      for (const pt of pts) {
        if (!pt) continue;
        const dp = ser.dPts[pt[3]];
        const mm = dp && dp.marker ? { ...m, ...this.markerFor({ ...ser, marker: dp.marker }, si) } : m;
        s += this.markerSvg(mm, pt[0], pt[1]);
      }
      const dl = this.effectiveDLbls(ser);
      if (dl) {
        const f = this.font(dl.resolved);
        for (const pt of pts) {
          if (!pt) continue;
          const t = this.labelText(dl, ser, pt[3], pt[2], cats);
          if (t === null) continue;
          const pos = dl.pos || "r";
          let x = pt[0], y = pt[1];
          if (pos === "t") y -= f.size;
          else if (pos === "b") y += f.size;
          else if (pos === "l") x -= textWidth(t, f.size) / 2 + 6;
          else if (pos === "ctr") {
          } else x += textWidth(t, f.size) / 2 + 6;
          lbl += this.text(x, y, t, f);
        }
      }
      s += this.trendlines(ser, si, gi, area, pts);
      s += this.errorBars(ser, gi, area, pts.filter(Boolean).map((q) => ({ i: q[3], at: gi.vertical ? q[0] : q[1], v: acc ? this.valFromPos(gi, gi.vertical ? q[1] : q[0], area) : q[2] })), "cat");
    }
    if (p.hiLowLines) s += this.hiLow(all, p.hiLowLines, gi);
    if (p.upDownBars && all.length >= 2) s += this.upDown(all, p.upDownBars, gi, area, cats);
    if (p.dropLines) {
      const line = finalizeLine({ fill: { type: "solid", color: { r: 0, g: 0, b: 0, a: 1 } }, w: 0.75, ...p.dropLines });
      for (const pts of all) for (const pt of pts) if (pt) s += `<path d="M${r2(pt[0])} ${r2(pt[1])}V${r2(area.y + area.h)}" ${this.strokeAttr(line)}/>`;
    }
    return `<g class="pp-chart-lines">${s}${lbl}</g>`;
  }
  hiLow(all, lineDef, gi) {
    const line = finalizeLine({ fill: { type: "solid", color: { r: 0, g: 0, b: 0, a: 1 } }, w: 0.75, ...lineDef });
    let s = "";
    const n = Math.max(...all.map((a) => a.length));
    for (let i = 0; i < n; i++) {
      const pts = all.map((a) => a[i]).filter(Boolean);
      if (pts.length < 2) continue;
      if (gi.vertical) {
        const ys = pts.map((q) => q[1]);
        s += `<path d="M${r2(pts[0][0])} ${r2(Math.min(...ys))}V${r2(Math.max(...ys))}" ${this.strokeAttr(line)}/>`;
      } else {
        const xs = pts.map((q) => q[0]);
        s += `<path d="M${r2(Math.min(...xs))} ${r2(pts[0][1])}H${r2(Math.max(...xs))}" ${this.strokeAttr(line)}/>`;
      }
    }
    return s;
  }
  upDown(all, ud, gi, area, cats) {
    let s = "";
    const first = all[0], last = all[all.length - 1];
    for (let i = 0; i < cats.n; i++) {
      const a = first[i], b = last[i];
      if (!a || !b) continue;
      const band = this.catBand(gi, i, area);
      const bw = band.size / (1 + (ud.gapWidth || 150) / 100);
      const up = b[2] >= a[2];
      const sp = up ? ud.up : ud.down;
      const fill = sp && sp.fill !== void 0 ? sp.fill : { type: "solid", color: up ? { r: 255, g: 255, b: 255, a: 1 } : { r: 0, g: 0, b: 0, a: 1 } };
      const line = finalizeLine({ fill: { type: "solid", color: { r: 0, g: 0, b: 0, a: 1 } }, w: 0.75, ...sp && sp.line || {} });
      const y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
      s += this.rect(band.center - bw / 2, y0, bw, Math.max(1, y1 - y0), fill, line);
    }
    return s;
  }
  renderAreas(p, gi, area, cats) {
    const stacked = /stacked/i.test(p.grouping);
    const acc = stacked ? this.stackValues(p, cats.n) : null;
    let s = "";
    let prev = null;
    const base = this.valPos(gi, this.crossValue(gi), area);
    const items = [];
    for (const ser of p.series) {
      const si = this.seriesIndex(ser);
      const pts = this.linePoints(ser, gi, area, cats, acc, p).map((q, i) => q || (gi.vertical ? [this.catBand(gi, i, area).center, base, 0, i] : [base, this.catBand(gi, i, area).center, 0, i]));
      if (!pts.length) continue;
      let d = "M" + pts.map((q) => r2(q[0]) + " " + r2(q[1])).join("L");
      if (stacked && prev) d += "L" + prev.slice().reverse().map((q) => r2(q[0]) + " " + r2(q[1])).join("L");
      else if (gi.vertical) d += `L${r2(pts[pts.length - 1][0])} ${r2(base)}L${r2(pts[0][0])} ${r2(base)}`;
      else d += `L${r2(base)} ${r2(pts[pts.length - 1][1])}L${r2(base)} ${r2(pts[0][1])}`;
      d += "Z";
      items.push({ d, fill: this.seriesFill(ser, si), line: this.seriesLine(ser, si, void 0, false), ser, pts });
      prev = pts;
    }
    const order = stacked ? items : items.slice().reverse();
    for (const it of order) {
      s += `<g transform="translate(${r2(area.x)} ${r2(area.y)})"><path transform="translate(${r2(-area.x)} ${r2(-area.y)})" d="${it.d}" ${this.paintAttr(it.fill, area.w, area.h)} ${this.strokeAttr(it.line)}/></g>`;
    }
    for (const it of items) {
      const dl = this.effectiveDLbls(it.ser);
      if (!dl) continue;
      const f = this.font(dl.resolved);
      for (const q of it.pts) {
        const t = this.labelText(dl, it.ser, q[3], q[2], cats);
        if (t !== null) s += this.text(q[0], q[1] + f.size, t, f);
      }
    }
    return `<g class="pp-chart-areas">${s}</g>`;
  }
  xyPoints(ser, gi, area) {
    const ys = (ser.y || ser.val || { values: [] }).values;
    const xs = ser.x && ser.x.values.some((v) => v !== null) ? ser.x.values : ys.map((_, i) => i + 1);
    const pts = [];
    for (let i = 0; i < ys.length; i++) {
      const yv = ys[i], xv = xs[i];
      if (yv === null || yv === void 0 || xv === null || xv === void 0 || !Number.isFinite(yv) || !Number.isFinite(xv)) {
        pts.push(null);
        continue;
      }
      pts.push([this.xPos(gi, xv, area), this.valPos(gi, yv, area), yv, i, xv]);
    }
    return pts;
  }
  renderScatter(p, gi, area) {
    let s = "";
    const style = p.scatterStyle;
    for (const ser of p.series) {
      const si = this.seriesIndex(ser);
      const pts = this.xyPoints(ser, gi, area);
      const hasLine = ser.line ? ser.line.fill && ser.line.fill.type !== "none" : /line|smooth/i.test(style) && style !== "marker";
      const line = hasLine ? this.seriesLine(ser, si, void 0, true) : null;
      if (line && !(ser.line && ser.line.fill && ser.line.fill.type === "none")) {
        const seg = pts.filter(Boolean);
        const smooth = ser.smooth || /smooth/i.test(style);
        const d = smooth ? smoothPath(seg) : seg.map((q, i) => (i ? "L" : "M") + r2(q[0]) + " " + r2(q[1])).join("");
        if (seg.length) s += `<path d="${d}" fill="none" ${this.strokeAttr(line)}/>`;
      }
      const m = this.markerFor(ser, si);
      for (const pt of pts) if (pt) s += this.markerSvg(m, pt[0], pt[1]);
      const dl = this.effectiveDLbls(ser);
      if (dl) {
        const f = this.font(dl.resolved);
        for (const pt of pts) {
          if (!pt) continue;
          const t = this.labelText(dl, ser, pt[3], pt[2], { labels: [] });
          if (t !== null) s += this.text(pt[0] + textWidth(t, f.size) / 2 + 6, pt[1], t, f);
        }
      }
      s += this.trendlines(ser, si, gi, area, pts, true);
      s += this.errorBars(ser, gi, area, pts.filter(Boolean).map((q) => ({ i: q[3], x: q[0], y: q[1], v: q[2], xv: q[4] })), "xy");
    }
    return `<g class="pp-chart-scatter">${s}</g>`;
  }
  renderBubbles(p, gi, area) {
    let s = "";
    let maxSize = 0;
    for (const ser of p.series) for (const v of ser.size ? ser.size.values : []) if (v !== null && Math.abs(v) > maxSize) maxSize = Math.abs(v);
    const maxR = Math.min(area.w, area.h) / 2 * 0.25 * ((p.bubbleScale || 100) / 100);
    for (const ser of p.series) {
      const si = this.seriesIndex(ser);
      const pts = this.xyPoints(ser, gi, area);
      const sizes = ser.size ? ser.size.values : [];
      pts.forEach((pt, i) => {
        if (!pt) return;
        const sz = sizes[i];
        if (sz === null || sz === void 0 || sz < 0 && !p.showNegBubbles) return;
        const r = maxSize ? Math.sqrt(Math.abs(sz) / maxSize) * maxR : maxR / 2;
        const fill = this.seriesFill(ser, si, i);
        const line = this.seriesLine(ser, si, i, false);
        s += `<g transform="translate(${r2(pt[0] - r)} ${r2(pt[1] - r)})"><circle cx="${r2(r)}" cy="${r2(r)}" r="${r2(r)}" ${this.paintAttr(fill, 2 * r, 2 * r)} ${this.strokeAttr(line)}/></g>`;
      });
    }
    return `<g class="pp-chart-bubbles">${s}</g>`;
  }
  renderStock(p, gi, area, cats) {
    const all = p.series.map((ser) => this.linePoints(ser, gi, area, cats, null, p));
    let s = "";
    s += this.hiLow(all, p.hiLowLines || {}, gi);
    if (p.upDownBars && all.length >= 2) s += this.upDown(all, p.upDownBars, gi, area, cats);
    p.series.forEach((ser, k) => {
      const si = this.seriesIndex(ser);
      const m = this.markerFor(ser, si);
      const line = ser.line && ser.line.fill && ser.line.fill.type !== "none" ? this.seriesLine(ser, si, void 0, true) : null;
      if (line) {
        const seg = all[k].filter(Boolean);
        s += `<path d="${seg.map((q, i) => (i ? "L" : "M") + r2(q[0]) + " " + r2(q[1])).join("")}" fill="none" ${this.strokeAttr(line)}/>`;
      }
      if (ser.marker) {
        for (const pt of all[k]) if (pt) s += this.markerSvg(m, pt[0], pt[1]);
      }
    });
    return `<g class="pp-chart-stock">${s}</g>`;
  }
  /** Value at a pixel position on the value axis (inverse of valPos). */
  valFromPos(gi, px, area) {
    const a = this.valPos(gi, 0, area), b = this.valPos(gi, 1, area);
    return b === a ? 0 : (px - a) / (b - a);
  }
  /**
   * Error bars of a series. pts: [{i, at, v}] for category charts (at = the
   * category position in px) or [{i, x, y, v, xv}] for scatter charts.
   */
  errorBars(ser, gi, area, pts, kind) {
    if (!ser.errBars || !ser.errBars.length || !pts.length) return "";
    let s = "";
    for (const eb of ser.errBars) {
      const xDir = kind === "xy" && eb.dir === "x";
      const values = pts.map((q) => xDir ? q.xv : q.v);
      const n = values.length;
      const mean = values.reduce((a, b) => a + b, 0) / (n || 1);
      const sd = n > 1 ? Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : 0;
      const line = finalizeLine({ fill: { type: "solid", color: { r: 0, g: 0, b: 0, a: 1 } }, w: 0.75, ...eb.line || {} });
      const attr = this.strokeAttr(line);
      const cap = 4;
      pts.forEach((q, k) => {
        let base = values[k], plus = 0, minus = 0;
        switch (eb.valType) {
          case "percentage":
            plus = minus = Math.abs(base) * eb.val / 100;
            break;
          case "stdDev":
            base = mean;
            plus = minus = eb.val * sd;
            break;
          case "stdErr":
            plus = minus = n ? sd / Math.sqrt(n) : 0;
            break;
          case "cust": {
            const pv = eb.plus && eb.plus.values[q.i], mv = eb.minus && eb.minus.values[q.i];
            plus = Number.isFinite(pv) ? pv : 0;
            minus = Number.isFinite(mv) ? mv : 0;
            break;
          }
          default:
            plus = minus = eb.val;
        }
        const hi = eb.type === "minus" ? base : base + plus;
        const lo = eb.type === "plus" ? base : base - minus;
        let p0, p1, across, vertical;
        if (kind === "xy") {
          vertical = !xDir;
          across = vertical ? q.x : q.y;
          p0 = vertical ? this.valPos(gi, lo, area) : this.xPos(gi, lo, area);
          p1 = vertical ? this.valPos(gi, hi, area) : this.xPos(gi, hi, area);
        } else {
          vertical = gi.vertical;
          across = q.at;
          p0 = this.valPos(gi, lo, area);
          p1 = this.valPos(gi, hi, area);
        }
        if (![p0, p1, across].every(Number.isFinite)) return;
        const seg = (a, b, c, d2) => `M${r2(a)} ${r2(b)}L${r2(c)} ${r2(d2)}`;
        let d = vertical ? seg(across, p0, across, p1) : seg(p0, across, p1, across);
        if (!eb.noEndCap) {
          for (const [pp, show] of [[p0, eb.type !== "plus"], [p1, eb.type !== "minus"]]) {
            if (show) d += vertical ? seg(across - cap, pp, across + cap, pp) : seg(pp, across - cap, pp, across + cap);
          }
        }
        s += `<path d="${d}" fill="none" ${attr}/>`;
      });
    }
    return `<g class="pp-chart-err">${s}</g>`;
  }
  trendlines(ser, si, gi, area, pts, xy) {
    if (!ser.trendlines || !ser.trendlines.length) return "";
    let s = "";
    const data = pts.filter(Boolean).map((q) => [xy ? q[4] : q[3] + 1, q[2]]);
    if (data.length < 2) return "";
    for (const t of ser.trendlines) {
      const line = this.trendLine(ser, si, t);
      const fn = fitTrend(t, data);
      if (!fn) continue;
      const x0 = Math.min(...data.map((d) => d[0])) - (t.backward || 0);
      const x1 = Math.max(...data.map((d) => d[0])) + (t.forward || 0);
      const path = [];
      const steps = 40;
      for (let k = 0; k <= steps; k++) {
        const xv = x0 + (x1 - x0) * k / steps;
        const yv = fn(xv);
        if (!Number.isFinite(yv)) continue;
        const px = xy ? this.xPos(gi, xv, area) : this.catBand(gi, 0, area).center + (xv - 1) * (this.catBand(gi, 1, area).center - this.catBand(gi, 0, area).center || 0);
        const py = this.valPos(gi, yv, area);
        path.push((path.length ? "L" : "M") + r2(gi.vertical ? px : py) + " " + r2(gi.vertical ? py : px));
      }
      if (path.length > 1) s += `<path d="${path.join("")}" fill="none" ${this.strokeAttr(line)}/>`;
    }
    return s;
  }
  trendLine(ser, si, t) {
    return finalizeLine({ fill: { type: "solid", color: this.seriesColor(ser, si) }, w: 2.25 * PX_PER_PT, dash: "sysDot", cap: "rnd", ...t.line || {} });
  }
  // ---- pie ---------------------------------------------------------------
  renderPies(outer) {
    const c = this.chart;
    const p = c.plots[0];
    const doughnut = p.type === "doughnutChart";
    const series = doughnut ? p.series : p.series.slice(0, 1);
    if (!series.length) return "";
    const cats = this.categories();
    const dl0 = this.effectiveDLbls(series[0]);
    const outside = dl0 && (dl0.pos === "outEnd" || dl0.pos === "bestFit");
    const maxExpl = Math.max(0, ...series.flatMap((s2) => [s2.explosion || 0, ...Object.values(s2.dPts).map((d) => d.explosion || 0)])) / 100;
    let R = Math.min(outer.w, outer.h) / 2 * (outside ? 0.78 : 0.92) / (1 + maxExpl);
    const pl = c.plotArea && c.plotArea.layout;
    if (pl && pl.target === "inner" && pl.w !== void 0) R = Math.min(outer.w, outer.h) / 2 / (1 + maxExpl);
    const cx = outer.x + outer.w / 2;
    let cy = outer.y + outer.h / 2;
    let s = "";
    let labels = "";
    const hole = doughnut ? Math.max(0.1, Math.min(0.9, (p.holeSize || 50) / 100)) : 0;
    const is3D = p.type === "pie3DChart";
    const tilt = is3D ? Math.max(10, Math.min(90, c.view3D && c.view3D.rotX || 30)) : 90;
    const sy = Math.sin(tilt * Math.PI / 180);
    let depth = 0;
    if (is3D) {
      R = Math.min(outer.w / 2, outer.h / (2 * sy + 0.3)) * (outside ? 0.8 : 0.92) / (1 + maxExpl);
      depth = R * 0.22 * (c.view3D && c.view3D.depth || 100) / 100 * Math.cos(tilt * Math.PI / 180) + R * 0.05;
      cy -= depth / 2;
      s += this.pie3DSides(series[0], R, cx, cy, sy, depth, p);
    }
    const ringW = R * (1 - hole) / series.length;
    series.forEach((ser, k) => {
      const si = this.seriesIndex(ser);
      const vals = (ser.val ? ser.val.values : []).map((v) => v && v > 0 ? v : 0);
      const total = vals.reduce((a, b) => a + b, 0) || 1;
      let ang = ((p.firstSliceAng || 0) - 90) * (Math.PI / 180);
      const r1 = doughnut ? R - k * ringW : R;
      const r0 = doughnut ? r1 - ringW : 0;
      vals.forEach((v, i) => {
        const sweep = v / total * Math.PI * 2;
        const a0 = ang, a1 = ang + sweep;
        ang = a1;
        if (v <= 0) return;
        const dp = ser.dPts[i];
        const ex = ((dp && dp.explosion !== void 0 ? dp.explosion : ser.explosion) || 0) / 100;
        const mid = (a0 + a1) / 2;
        const ox = Math.cos(mid) * ex * R, oy = Math.sin(mid) * ex * R * sy;
        const fill = this.seriesFill(ser, si, i);
        const line = this.seriesLine(ser, si, i, false);
        let d;
        const large = sweep > Math.PI ? 1 : 0;
        const P = (r, a) => [cx + ox + Math.cos(a) * r, cy + oy + Math.sin(a) * r * sy];
        if (is3D) {
          const [x0, y0] = P(r1, a0), [x1, y1] = P(r1, a1);
          d = sweep >= Math.PI * 2 - 1e-6 ? `M${r2(cx + ox + r1)} ${r2(cy + oy)}A${r2(r1)} ${r2(r1 * sy)} 0 1 1 ${r2(cx + ox - r1)} ${r2(cy + oy)}A${r2(r1)} ${r2(r1 * sy)} 0 1 1 ${r2(cx + ox + r1)} ${r2(cy + oy)}Z` : `M${r2(cx + ox)} ${r2(cy + oy)}L${r2(x0)} ${r2(y0)}A${r2(r1)} ${r2(r1 * sy)} 0 ${large} 1 ${r2(x1)} ${r2(y1)}Z`;
        } else if (sweep >= Math.PI * 2 - 1e-6) {
          d = `M${r2(cx + ox + r1)} ${r2(cy + oy)}A${r2(r1)} ${r2(r1)} 0 1 1 ${r2(cx + ox - r1)} ${r2(cy + oy)}A${r2(r1)} ${r2(r1)} 0 1 1 ${r2(cx + ox + r1)} ${r2(cy + oy)}Z`;
          if (r0 > 0) d += `M${r2(cx + ox + r0)} ${r2(cy + oy)}A${r2(r0)} ${r2(r0)} 0 1 0 ${r2(cx + ox - r0)} ${r2(cy + oy)}A${r2(r0)} ${r2(r0)} 0 1 0 ${r2(cx + ox + r0)} ${r2(cy + oy)}Z`;
        } else {
          const [x0, y0] = P(r1, a0), [x1, y1] = P(r1, a1);
          if (r0 > 0) {
            const [x2, y2] = P(r0, a1), [x3, y3] = P(r0, a0);
            d = `M${r2(x0)} ${r2(y0)}A${r2(r1)} ${r2(r1)} 0 ${large} 1 ${r2(x1)} ${r2(y1)}L${r2(x2)} ${r2(y2)}A${r2(r0)} ${r2(r0)} 0 ${large} 0 ${r2(x3)} ${r2(y3)}Z`;
          } else {
            d = `M${r2(cx + ox)} ${r2(cy + oy)}L${r2(x0)} ${r2(y0)}A${r2(r1)} ${r2(r1)} 0 ${large} 1 ${r2(x1)} ${r2(y1)}Z`;
          }
        }
        s += `<g transform="translate(${r2(cx - R)} ${r2(cy - R)})"><path transform="translate(${r2(R - cx)} ${r2(R - cy)})" d="${d}" ${this.paintAttr(fill, 2 * R, 2 * R)} ${this.strokeAttr(line)} fill-rule="evenodd"/></g>`;
        const dl = this.effectiveDLbls(ser);
        if (dl) {
          const t = this.labelText(dl, ser, i, ser.val.values[i], cats, v / total);
          if (t !== null) {
            const f = this.font(dl.resolved);
            const pt = dl.points && dl.points[i];
            const pos = pt && pt.pos || dl.pos || (doughnut ? "ctr" : "bestFit");
            let lr;
            if (doughnut) lr = (r0 + r1) / 2;
            else if (pos === "outEnd") lr = r1 + f.size * 1.2 + textWidth(t.split("\n")[0], f.size) * 0.35;
            else if (pos === "inEnd") lr = r1 * 0.78;
            else if (pos === "ctr") lr = r1 * 0.55;
            else lr = r1 * 0.68;
            const [lx, ly] = P(lr, mid);
            labels += this.text(lx, ly, t, f);
          }
        }
      });
    });
    return `<g class="pp-chart-pie">${s}${labels}</g>`;
  }
  pie3DSides(ser, R, cx, cy, sy, depth, p) {
    const si = this.seriesIndex(ser);
    const vals = (ser.val ? ser.val.values : []).map((v) => v && v > 0 ? v : 0);
    const total = vals.reduce((a, b) => a + b, 0) || 1;
    let ang = ((p.firstSliceAng || 0) - 90) * (Math.PI / 180);
    const parts = [];
    vals.forEach((v, i) => {
      const sweep = v / total * Math.PI * 2;
      const a0 = ang, a1 = ang + sweep;
      ang = a1;
      if (v <= 0) return;
      const dp = ser.dPts[i];
      const ex = ((dp && dp.explosion !== void 0 ? dp.explosion : ser.explosion) || 0) / 100;
      const mid = (a0 + a1) / 2;
      const ox = Math.cos(mid) * ex * R, oy = Math.sin(mid) * ex * R * sy;
      const fill = this.seriesFill(ser, si, i);
      const base = fill && fill.type === "solid" ? fill.color : this.seriesColor(ser, i);
      const dark = { type: "solid", color: { ...applyTransforms(base, [{ local: "shade", num: () => 7e4 }]) } };
      for (let k = -1; k <= 1; k++) {
        const lo = Math.max(a0, k * 2 * Math.PI), hi = Math.min(a1, k * 2 * Math.PI + Math.PI);
        if (hi <= lo) continue;
        const P = (a, dy) => [cx + ox + Math.cos(a) * R, cy + oy + Math.sin(a) * R * sy + dy];
        const [x0, y0] = P(lo, 0), [x1, y1] = P(hi, 0), [x2, y2] = P(hi, depth), [x3, y3] = P(lo, depth);
        const large = hi - lo > Math.PI ? 1 : 0;
        const d = `M${r2(x0)} ${r2(y0)}A${r2(R)} ${r2(R * sy)} 0 ${large} 1 ${r2(x1)} ${r2(y1)}L${r2(x2)} ${r2(y2)}A${r2(R)} ${r2(R * sy)} 0 ${large} 0 ${r2(x3)} ${r2(y3)}Z`;
        parts.push({ z: Math.sin((lo + hi) / 2), d: `<path d="${d}" ${this.paintAttr(dark, 2 * R, 2 * R)} stroke="none"/>` });
      }
    });
    parts.sort((a, b) => a.z - b.z);
    return parts.map((q) => q.d).join("");
  }
  // ---- radar -------------------------------------------------------------
  renderRadar(outer) {
    const c = this.chart;
    const p = c.plots.find((x) => x.type === "radarChart");
    const cats = this.categories();
    const n = Math.max(1, cats.n);
    const ax = Object.values(c.axes).find((a) => a.kind === "val") || { orientation: "minMax", textResolved: c.textResolved };
    const catAx = Object.values(c.axes).find((a) => a.kind === "cat") || { textResolved: c.textResolved };
    let vmin = Infinity, vmax = -Infinity;
    for (const ser of p.series) for (const v of ser.val ? ser.val.values : []) if (v !== null && Number.isFinite(v)) {
      vmin = Math.min(vmin, v);
      vmax = Math.max(vmax, v);
    }
    const sc = autoScale(vmin === Infinity ? 0 : vmin, vmax === -Infinity ? 1 : vmax, { min: ax.min, max: ax.max, majorUnit: ax.majorUnit });
    const f = this.font(catAx.textResolved);
    const R = Math.min(outer.w, outer.h) / 2 - f.size * 2;
    const cx = outer.x + outer.w / 2, cy = outer.y + outer.h / 2;
    const angle = (i) => -Math.PI / 2 + i / n * Math.PI * 2;
    const rad = (v) => (v - sc.min) / (sc.max - sc.min || 1) * R;
    let s = "";
    const grid = finalizeLine({ fill: { type: "solid", color: { r: 217, g: 217, b: 217, a: 1 } }, w: 1, ...ax.majorGridlines || {} });
    for (let v = sc.min; v <= sc.max + 1e-9; v += sc.unit) {
      const r = rad(v);
      const d = Array.from({ length: n }, (_, i) => (i ? "L" : "M") + r2(cx + Math.cos(angle(i)) * r) + " " + r2(cy + Math.sin(angle(i)) * r)).join("") + "Z";
      s += `<path d="${d}" fill="none" ${this.strokeAttr(grid)}/>`;
      if (!ax.delete && ax.tickLblPos !== "none") s += this.text(cx - 4, cy - r, formatValue(v, ax.numFmt || "General"), this.font(ax.textResolved), { anchor: "end" });
    }
    for (let i = 0; i < n; i++) {
      s += `<path d="M${r2(cx)} ${r2(cy)}L${r2(cx + Math.cos(angle(i)) * R)} ${r2(cy + Math.sin(angle(i)) * R)}" ${this.strokeAttr(grid)}/>`;
      const lx = cx + Math.cos(angle(i)) * (R + f.size), ly = cy + Math.sin(angle(i)) * (R + f.size);
      s += this.text(lx, ly, cats.labels[i], f, { anchor: Math.abs(Math.cos(angle(i))) < 0.2 ? "middle" : Math.cos(angle(i)) > 0 ? "start" : "end" });
    }
    for (const ser of p.series) {
      const si = this.seriesIndex(ser);
      const vals = ser.val ? ser.val.values : [];
      const pts = vals.map((v, i) => [cx + Math.cos(angle(i)) * rad(v || 0), cy + Math.sin(angle(i)) * rad(v || 0)]);
      const d = pts.map((q, i) => (i ? "L" : "M") + r2(q[0]) + " " + r2(q[1])).join("") + "Z";
      if (p.radarStyle === "filled") s += `<path d="${d}" ${this.paintAttr(this.seriesFill(ser, si), this.w, this.h)} ${this.strokeAttr(this.seriesLine(ser, si, void 0, false))}/>`;
      else {
        s += `<path d="${d}" fill="none" ${this.strokeAttr(this.seriesLine(ser, si, void 0, true))}/>`;
        const m = this.markerFor(ser, si);
        for (const q of pts) s += this.markerSvg(m, q[0], q[1]);
      }
    }
    return `<g class="pp-chart-radar">${s}</g>`;
  }
  // ---- chart extensions (waterfall, funnel, treemap, ...) --------------------------
  renderChartEx() {
    const c = this.chart;
    const W = this.w, H = this.h;
    const pad = 8;
    let top = pad;
    if (c.title && c.title.text) {
      const f3 = this.font({ ...c.textResolved || {}, size: (c.textResolved && c.textResolved.size || 10) * 1.4 });
      this.out.push(this.text(W / 2, top + f3.size * 0.7, c.title.text, f3));
      top += f3.size * 1.6;
    }
    const ser = c.series.find((s2) => !s2.hidden) || c.series[0];
    if (!ser || !ser.val) return this.finishEx();
    const f = this.font(c.textResolved);
    if (c.legend && ser.layoutId === "waterfall" && (c.legend.pos === "t" || c.legend.pos === "b")) {
      const items = ["Increase", "Decrease", "Total"];
      const widths = items.map((t) => f.size * 1.2 + textWidth(t, f.size) + f.size);
      let x = (W - widths.reduce((a, b) => a + b, 0)) / 2;
      const y = c.legend.pos === "t" ? top + f.size * 0.6 : H - pad - f.size * 0.6;
      let leg = "";
      items.forEach((t, i) => {
        leg += this.rect(x, y - f.size * 0.4, f.size * 0.8, f.size * 0.8, { type: "solid", color: this.seriesColor(ser, i) }, null);
        leg += this.text(x + f.size * 1.1, y, t, f, { anchor: "start" });
        x += widths[i];
      });
      this.out.push(leg);
      if (c.legend.pos === "t") top += f.size * 1.6;
    }
    const vals = ser.val.values.map((v) => Number.isFinite(v) ? v : 0);
    const labels = ser.cat ? ser.cat.values : vals.map((_, i) => String(i + 1));
    const legendBottom = c.legend && ser.layoutId === "waterfall" && c.legend.pos === "b" ? f.size * 1.6 : 0;
    const area = { x: pad + f.size * 3, y: top + f.size * 0.5, w: W - pad * 2 - f.size * 3, h: H - top - f.size * 0.5 - pad - f.size * 2 - legendBottom };
    const layout2 = ser.layoutId;
    const colorAt = (i) => ser.dPts[i] && ser.dPts[i].fill || ser.fill || { type: "solid", color: this.seriesColor(ser, layout2 === "waterfall" ? vals[i] >= 0 ? 0 : 1 : i) };
    let s = "";
    if (layout2 === "funnel") {
      const n = vals.length;
      const max = Math.max(...vals.map(Math.abs), 1);
      const bh = area.h / n;
      vals.forEach((v, i) => {
        const w = Math.abs(v) / max * area.w;
        s += this.rect(area.x + (area.w - w) / 2, area.y + i * bh + bh * 0.1, w, bh * 0.8, ser.fill || { type: "solid", color: this.seriesColor(ser, 0) }, null);
        s += this.text(area.x + area.w / 2, area.y + i * bh + bh / 2, formatGeneral(v), { ...f, color: { r: 255, g: 255, b: 255, a: 1 } });
        s += this.text(area.x - 4, area.y + i * bh + bh / 2, labels[i], f, { anchor: "end" });
      });
    } else if (layout2 === "treemap" || layout2 === "sunburst") {
      const total = vals.reduce((a, b) => a + Math.abs(b), 0) || 1;
      let x = area.x, y = area.y, w = area.w + f.size * 3, h = area.h + f.size * 2;
      x -= f.size * 3;
      vals.forEach((v, i) => {
        const frac = Math.abs(v) / total;
        const rest = vals.slice(i).reduce((a, b) => a + Math.abs(b), 0) / total || 1;
        const part = frac / rest;
        let rx, ry, rw, rh;
        if (w >= h) {
          rw = w * part;
          rh = h;
          rx = x;
          ry = y;
          x += rw;
          w -= rw;
        } else {
          rh = h * part;
          rw = w;
          rx = x;
          ry = y;
          y += rh;
          h -= rh;
        }
        s += this.rect(rx, ry, rw, rh, colorAt(i), finalizeLine({ fill: { type: "solid", color: { r: 255, g: 255, b: 255, a: 1 } }, w: 1 }));
        s += this.text(rx + 4, ry + f.size, labels[i], { ...f, color: { r: 255, g: 255, b: 255, a: 1 } }, { anchor: "start" });
      });
    } else {
      let data = vals;
      let labs = labels;
      if (layout2 === "clusteredColumn" && ser.binning) {
        const bins = histogram(vals, ser.binning);
        data = bins.counts;
        labs = bins.labels;
      }
      let run = 0;
      const tops = [];
      data.forEach((v, i) => {
        if (layout2 === "waterfall") {
          if (ser.subtotals && ser.subtotals.includes(i)) {
            tops.push([0, v]);
            run = v;
          } else {
            tops.push([run, run + v]);
            run += v;
          }
        } else tops.push([0, v]);
      });
      const lo = Math.min(0, ...tops.flat()), hi = Math.max(0, ...tops.flat());
      const sc = autoScale(lo, hi, {});
      const gi = { valAxis: { scale: sc, def: { orientation: "minMax" } }, vertical: true };
      const n = data.length;
      const bw = area.w / n;
      for (let v = sc.min; v <= sc.max + 1e-9; v += sc.unit) {
        const py = this.valPos(gi, v, area);
        s += `<path d="M${r2(area.x)} ${r2(py)}H${r2(area.x + area.w)}" stroke="#d9d9d9" stroke-width="1"/>`;
        s += this.text(area.x - 4, py, formatGeneral(Math.round(v * 1e9) / 1e9), f, { anchor: "end" });
      }
      tops.forEach(([a, b], i) => {
        const y0 = this.valPos(gi, a, area), y1 = this.valPos(gi, b, area);
        const fill = layout2 === "waterfall" && !(ser.dPts[i] && ser.dPts[i].fill) ? { type: "solid", color: this.seriesColor(ser, ser.subtotals && ser.subtotals.includes(i) ? 2 : b >= a ? 0 : 1) } : colorAt(i);
        s += this.rect(area.x + i * bw + bw * 0.15, Math.min(y0, y1), bw * 0.7, Math.abs(y1 - y0), fill, null);
        s += this.text(area.x + i * bw + bw / 2, area.y + area.h + f.size, labs[i], f);
        if (ser.dLbls && ser.dLbls.showVal) {
          const v = layout2 === "waterfall" ? b - a : b;
          const up = v >= 0;
          s += this.text(area.x + i * bw + bw / 2, (up ? Math.min(y0, y1) : Math.max(y0, y1)) + (up ? -f.size * 0.7 : f.size * 0.7), formatGeneral(Math.round(v * 1e9) / 1e9), f);
        }
      });
    }
    this.out.push(s);
    return this.finishEx();
  }
  finishEx() {
    return `<svg class="pp-chart-svg" width="${r2(this.w)}" height="${r2(this.h)}" viewBox="0 0 ${r2(this.w)} ${r2(this.h)}" overflow="visible">${this.defs.length ? "<defs>" + this.defs.join("") + "</defs>" : ""}${this.out.join("")}</svg>`;
  }
};
function histogram(vals, binning) {
  const min = Math.min(...vals), max = Math.max(...vals);
  let count = binning.count || 0;
  let size = binning.size || 0;
  if (!count && !size) count = Math.max(1, Math.round(Math.sqrt(vals.length)));
  if (!size) size = (max - min) / count || 1;
  if (!count) count = Math.max(1, Math.ceil((max - min) / size));
  const counts = new Array(count).fill(0);
  for (const v of vals) counts[Math.min(count - 1, Math.floor((v - min) / size))]++;
  const labels = counts.map((_, i) => `[${formatGeneral(+(min + i * size).toFixed(2))}, ${formatGeneral(+(min + (i + 1) * size).toFixed(2))}${i === count - 1 ? "]" : ")"}`);
  return { counts, labels };
}
function wrapText(t, width, size, bold) {
  const words = String(t).split(/(\s+)/);
  const lines = [];
  let cur = "";
  for (const w of words) {
    if (textWidth(cur + w, size, bold) > width && cur.trim()) {
      lines.push(cur.trim());
      cur = w.trimStart();
    } else cur += w;
  }
  if (cur.trim()) lines.push(cur.trim());
  return lines.slice(0, 3).join("\n");
}
function fitTrend(t, data) {
  const n = data.length;
  if (n < 2) return null;
  const lin = (pts) => {
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const [x, y] of pts) {
      sx += x;
      sy += y;
      sxx += x * x;
      sxy += x * y;
    }
    const den = n * sxx - sx * sx;
    if (!den) return null;
    const b = (n * sxy - sx * sy) / den;
    return { a: (sy - b * sx) / n, b };
  };
  switch (t.type) {
    case "linear": {
      const r = lin(data);
      return r ? (x) => r.a + r.b * x : null;
    }
    case "exp": {
      const pts = data.filter(([, y]) => y > 0).map(([x, y]) => [x, Math.log(y)]);
      const r = pts.length >= 2 ? lin(pts) : null;
      return r ? (x) => Math.exp(r.a + r.b * x) : null;
    }
    case "log": {
      const pts = data.filter(([x]) => x > 0).map(([x, y]) => [Math.log(x), y]);
      const r = pts.length >= 2 ? lin(pts) : null;
      return r ? (x) => r.a + r.b * Math.log(x) : null;
    }
    case "power": {
      const pts = data.filter(([x, y]) => x > 0 && y > 0).map(([x, y]) => [Math.log(x), Math.log(y)]);
      const r = pts.length >= 2 ? lin(pts) : null;
      return r ? (x) => Math.exp(r.a) * Math.pow(x, r.b) : null;
    }
    case "poly": {
      const k = Math.max(2, Math.min(6, t.order || 2));
      const coef = polyFit(data, k);
      return coef ? (x) => coef.reduce((acc, c, i) => acc + c * Math.pow(x, i), 0) : null;
    }
    case "movingAvg": {
      const per = Math.max(2, t.period || 2);
      const sorted = data.slice().sort((a, b) => a[0] - b[0]);
      return (x) => {
        const idx = sorted.findIndex((d) => d[0] >= x);
        if (idx < per - 1) return NaN;
        let s = 0;
        for (let i = idx - per + 1; i <= idx; i++) s += sorted[i][1];
        return s / per;
      };
    }
    default:
      return null;
  }
}
function polyFit(data, k) {
  const m = k + 1;
  const A = Array.from({ length: m }, () => new Array(m + 1).fill(0));
  for (const [x, y] of data) {
    for (let i = 0; i < m; i++) {
      for (let j = 0; j < m; j++) A[i][j] += Math.pow(x, i + j);
      A[i][m] += y * Math.pow(x, i);
    }
  }
  for (let i = 0; i < m; i++) {
    let p = i;
    for (let r = i + 1; r < m; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
    [A[i], A[p]] = [A[p], A[i]];
    if (Math.abs(A[i][i]) < 1e-12) return null;
    for (let r = 0; r < m; r++) {
      if (r === i) continue;
      const f = A[r][i] / A[i][i];
      for (let c2 = i; c2 <= m; c2++) A[r][c2] -= f * A[i][c2];
    }
  }
  return A.map((row, i) => row[m] / A[i][i]);
}
function chartHtml(el, rc) {
  const chart = el.chart;
  if (!chart || chart.kind === "empty" || chart.kind === "unsupported") return "";
  try {
    return new ChartRenderer(chart, el.w, el.h, rc).render();
  } catch (e) {
    rc.pres.diagnostics.add("error", "chart render: " + e.message);
    if (rc.opts.strict) throw e;
    return "";
  }
}

// src/render/slide.js
function transformCss(el) {
  const t = [];
  if (el.rot) t.push(`rotate(${r2(el.rot)}deg)`);
  if (el.flipH || el.flipV) t.push(`scale(${el.flipH ? -1 : 1},${el.flipV ? -1 : 1})`);
  return t.length ? `transform:${t.join(" ")};` : "";
}
function boxCss(el) {
  return `left:${r2(el.x)}px;top:${r2(el.y)}px;width:${r2(Math.max(0, el.w))}px;height:${r2(Math.max(0, el.h))}px;` + transformCss(el);
}
function dataAttrs(el) {
  let a = ` id="${el.domId}" data-spid="${escapeXml(el.id)}" data-layer="${el.layer}"`;
  if (el.name) a += ` data-name="${escapeXml(el.name)}"`;
  const l = el.link;
  if (l) {
    if (l.url) a += ` data-href="${escapeXml(l.url)}"`;
    if (l.slide !== void 0 && l.slide !== null) a += ` data-slide="${l.slide}"`;
    if (l.jump) a += ` data-jump="${escapeXml(l.jump)}"`;
    if (l.customShow !== void 0) a += ` data-show="${l.customShow}"`;
  }
  if (el.ph) a += ` data-ph="${escapeXml(el.ph.type)}"`;
  if (el.rot) a += ` data-rot="${r2(el.rot)}"`;
  if (el.flipH) a += ' data-fh="1"';
  if (el.flipV) a += ' data-fv="1"';
  return a;
}
function linkOverlay(el) {
  const l = el.link;
  if (!l) return "";
  if (l.url) {
    const hrefClean = String(l.url).replace(/[\u0000- \u007f-\u009f]/g, "");
    const safe = /^(https?:|mailto:)/i.test(hrefClean) ? hrefClean : "#";
    return `<a class="pp-hit" href="${escapeXml(safe)}" target="_blank" rel="noopener noreferrer"${l.tooltip ? ` title="${escapeXml(l.tooltip)}"` : ""}></a>`;
  }
  if (l.slide !== void 0 && l.slide !== null) return `<a class="pp-hit" href="#slide-${l.slide + 1}" data-slide="${l.slide}"></a>`;
  if (l.jump) return `<a class="pp-hit" href="#" data-jump="${escapeXml(l.jump)}"></a>`;
  return "";
}
function textBox(el) {
  if (el.textBox) return el.textBox;
  const tr = el.geom ? el.geom.textRect : null;
  if (!tr) return { x: 0, y: 0, w: el.w, h: el.h };
  return { x: tr.l, y: tr.t, w: tr.r - tr.l, h: tr.b - tr.t };
}
function shapeHtml(el, rc) {
  const geo = geometrySvg(el, rc);
  let text = "";
  if (el.text) {
    const noVisual = (!el.fill || el.fill.type === "none") && !el.line;
    const box = textBox(el);
    let tb = textBodyHtml(el.text, box, rc, {
      flipH: el.flipH,
      flipV: el.flipV,
      rot: el.rot,
      shapeEffects: noVisual ? el.effects : null
    });
    if (el.textBox && el.textBox.rot) tb = `<div class="pp-txrot" style="position:absolute;left:0;top:0;width:100%;height:100%;transform-origin:${r2(box.x + box.w / 2)}px ${r2(box.y + box.h / 2)}px;transform:rotate(${r2(el.textBox.rot)}deg)">${tb}</div>`;
    text = tb;
  }
  if (!geo && !text) return "";
  const cls = el.connector ? "pp-el pp-sp pp-cxn" : "pp-el pp-sp";
  return `<div class="${cls}"${dataAttrs(el)} style="${boxCss(el)}">${geo}${text}${linkOverlay(el)}</div>`;
}
function mediaHtml(el, rc) {
  const m = el.media;
  const src = m.src ? rc.url(m.src) : "";
  const poster = el.blip && el.blip.image ? rc.url(el.blip.image) : "";
  const trim = m.trim ? ` data-trim-start="${m.trim.st}" data-trim-end="${m.trim.end}"` : "";
  let inner;
  if (m.kind === "video") {
    inner = `<video class="pp-video" preload="metadata" playsinline${poster ? ` poster="${poster}"` : ""}${trim} src="${src}"></video>`;
  } else {
    inner = `${poster ? `<img class="pp-media-icon" alt="" src="${poster}">` : ""}<audio class="pp-audio" preload="metadata"${trim} src="${src}"></audio>`;
  }
  const geo = el.line || el.effects ? geometrySvg({ ...el, fill: { type: "none" } }, rc) : "";
  return `<div class="pp-el pp-media pp-${m.kind}"${dataAttrs(el)} data-media="${m.kind}" style="${boxCss(el)}">${inner}${geo}<button class="pp-media-btn" type="button" aria-label="Play">&#9654;</button></div>`;
}
function picHtml(el, rc) {
  if (el.media) return mediaHtml(el, rc);
  const blip = el.blip;
  const geo = geometrySvg(el, rc, { blip: blip && blip.image ? blip : { type: "none" } });
  if (!geo) return "";
  const alt = el.descr ? ` role="img" aria-label="${escapeXml(el.descr)}"` : "";
  return `<div class="pp-el pp-pic"${dataAttrs(el)}${alt} style="${boxCss(el)}">${geo}${linkOverlay(el)}</div>`;
}
function groupHtml(el, rc) {
  const origin = rc.origin || { x: 0, y: 0 };
  rc.origin = { x: origin.x + el.x, y: origin.y + el.y };
  let kids;
  try {
    kids = (el.children || []).map((c) => elementHtml(c, rc)).join("");
  } finally {
    rc.origin = origin;
  }
  if (!kids) return "";
  let st = boxCss(el);
  const fx = el.effects;
  if (fx && fx.outerShadow) {
    const s = fx.outerShadow;
    st += `filter:drop-shadow(${r2(s.dx)}px ${r2(s.dy)}px ${r2(s.blur / 2)}px ${css(s.color)});`;
  }
  return `<div class="pp-el pp-grp${el.smartArt ? " pp-smartart" : ""}"${dataAttrs(el)} style="${st}">${kids}${linkOverlay(el)}</div>`;
}
function elementHtml(el, rc) {
  try {
    switch (el.kind) {
      case "shape":
        return shapeHtml(el, rc);
      case "pic":
        return picHtml(el, rc);
      case "group":
        return groupHtml(el, rc);
      case "table":
        return `<div class="pp-el pp-tbl"${dataAttrs(el)} style="${boxCss(el)}">${tableHtml(el, rc)}</div>`;
      case "chart":
        return `<div class="pp-el pp-chart"${dataAttrs(el)} style="${boxCss(el)}">${chartHtml(el, rc)}</div>`;
      default:
        return "";
    }
  } catch (e) {
    if (rc.opts.strict) throw e;
    rc.pres.diagnostics.add("error", "render " + el.kind + ": " + e.message);
    return "";
  }
}
function backgroundHtml(slide, rc, width, height) {
  const bg = slide.background;
  if (!bg || !bg.fill || bg.fill.type === "none") return '<div class="pp-bg" style="background:#fff"></div>';
  const f = bg.fill;
  if (f.type === "solid") return `<div class="pp-bg" style="background:${css(f.color)}"></div>`;
  const defs = [];
  const p = svgPaint(f, width, height, rc, defs, {});
  if (p.paint === "none") {
    const cb = cssBackground(f, rc, width, height);
    return `<div class="pp-bg" style="background:${cb || "#fff"}"></div>`;
  }
  return `<div class="pp-bg"><svg width="${r2(width)}" height="${r2(height)}" viewBox="0 0 ${r2(width)} ${r2(height)}" aria-hidden="true"><defs>${defs.join("")}</defs><rect width="${r2(width)}" height="${r2(height)}" fill="${p.paint}"${p.opacity !== void 0 ? ` fill-opacity="${p.opacity}"` : ""}/></svg></div>`;
}
function slideHtml(slide, rc) {
  const { width, height } = rc.pres;
  rc.slide = slide;
  rc.origin = { x: 0, y: 0 };
  let html = backgroundHtml(slide, rc, width, height);
  for (const el of slide.elements) html += elementHtml(el, rc);
  const attrs = [
    `class="pp-slide"`,
    `id="slide-${slide.index + 1}"`,
    `data-index="${slide.index}"`,
    `data-number="${slide.number}"`,
    slide.hidden ? 'data-hidden="1"' : "",
    `style="width:${r2(width)}px;height:${r2(height)}px"`
  ].filter(Boolean).join(" ");
  return `<section ${attrs}>${html}</section>`;
}

// src/render/styles.js
var BASE_CSS = `
.pp-deck{position:relative}
.pp-slide{position:relative;overflow:hidden;background:#fff;color:#000;text-align:left;line-height:normal;font-size:16px;contain:layout paint;-webkit-text-size-adjust:none;text-size-adjust:none}
.pp-slide *{box-sizing:border-box}
.pp-bg{position:absolute;left:0;top:0;right:0;bottom:0}
.pp-bg svg{display:block}
.pp-el{position:absolute;transform-origin:50% 50%;margin:0;padding:0}
.pp-geom{position:absolute;left:0;top:0;overflow:visible;pointer-events:none;display:block}
.pp-tx{position:absolute;display:flex;flex-direction:column;overflow:visible;word-wrap:break-word;overflow-wrap:break-word;transform-origin:50% 50%}
.pp-p{margin:0;padding:0;font-size:0;white-space:pre-wrap;flex:none;text-indent:0}
.pp-p span{white-space:inherit}
.pp-lsb{line-height:calc(var(--pp-l) * var(--pp-fs,1))}
.pp-lsb span,.pp-lsb .pp-bu{vertical-align:bottom;line-height:min(1.2em,calc(var(--pp-l) * var(--pp-fs,1)))}
.pp-nowrap .pp-p{white-space:pre;width:max-content;min-width:100%}
.pp-actr{align-items:center}
.pp-actr-in{max-width:100%}
.pp-bu{display:inline-block;text-indent:0;white-space:pre;font-style:normal;font-weight:normal;text-decoration:none}
.pp-bu-gap{font-size:0.25em;white-space:pre}
.pp-p .pp-bu-w{white-space:nowrap}
.pp-a{color:inherit;text-decoration:none}
.pp-hit{position:absolute;left:0;top:0;width:100%;height:100%;z-index:1;display:block;background:transparent}
.pp-table{border-collapse:collapse;table-layout:fixed;border-spacing:0}
.pp-table td{overflow:visible;word-wrap:break-word;overflow-wrap:break-word}
.pp-cell-diag{position:absolute;left:0;top:0;width:100%;height:100%;overflow:visible;pointer-events:none}
.pp-media video{position:absolute;left:0;top:0;width:100%;height:100%;object-fit:fill;display:block;background:#000}
.pp-media .pp-media-icon{position:absolute;left:0;top:0;width:100%;height:100%}
.pp-media-btn{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:44px;height:44px;border-radius:22px;border:0;background:rgba(0,0,0,.55);color:#fff;font-size:18px;cursor:pointer;opacity:0;transition:opacity .2s}
.pp-media:hover .pp-media-btn,.pp-media.pp-paused .pp-media-btn{opacity:1}
.pp-media.pp-playing .pp-media-btn{opacity:0}
.pp-chart svg{display:block;overflow:visible}
.pp-slide [data-slide],.pp-slide [data-jump],.pp-slide [data-href]{cursor:pointer}
`;

// src/util/mtx.js
var BitReader = class {
  constructor(bytes) {
    this.b = bytes;
    this.p = 0;
    this.buf = 0;
    this.n = 0;
  }
  bit() {
    if (this.n === 0) {
      if (this.p >= this.b.length) throw new Error("MTX: unexpected end of data");
      this.buf = this.b[this.p++];
      this.n = 8;
    }
    this.n--;
    return this.buf >> this.n & 1;
  }
  read(bits) {
    let v = 0;
    for (let i = 0; i < bits; i++) v = v * 2 + this.bit();
    return v;
  }
};
var AHuff = class {
  constructor(bits, range) {
    const n = 2 * range;
    this.bits = bits;
    this.up = new Int32Array(n);
    this.left = new Int32Array(n);
    this.right = new Int32Array(n);
    this.code = new Int32Array(n);
    this.weight = new Int32Array(n);
    this.index = new Int32Array(range);
    for (let i = 2; i < n; i++) {
      this.up[i] = i >> 1;
      this.weight[i] = 1;
    }
    for (let i = 1; i < range; i++) {
      this.left[i] = 2 * i;
      this.right[i] = 2 * i + 1;
    }
    for (let i = 0; i < range; i++) {
      this.code[i] = -1;
      this.code[range + i] = i;
      this.left[range + i] = this.right[range + i] = -1;
      this.index[i] = range + i;
    }
    for (let i = range - 1; i >= 1; i--) this.weight[i] = this.weight[2 * i] + this.weight[2 * i + 1];
    if (range > 256 && range < 512) {
      this.update(this.index[256]);
      this.update(this.index[257]);
      for (let i = 0; i < 12; i++) this.update(this.index[range - 3]);
      for (let i = 0; i < 6; i++) this.update(this.index[range - 2]);
    } else {
      for (let j = 0; j < 2; j++) for (let i = 0; i < range; i++) this.update(this.index[i]);
    }
  }
  swap(a, b) {
    const { left, right, code, weight } = this;
    let t = left[a];
    left[a] = left[b];
    left[b] = t;
    t = right[a];
    right[a] = right[b];
    right[b] = t;
    t = code[a];
    code[a] = code[b];
    code[b] = t;
    t = weight[a];
    weight[a] = weight[b];
    weight[b] = t;
    for (const x of [a, b]) {
      if (code[x] < 0) this.up[left[x]] = this.up[right[x]] = x;
      else this.index[code[x]] = x;
    }
  }
  update(a) {
    const { up, weight } = this;
    for (; a !== 1; a = up[a]) {
      const w = weight[a];
      let b = a - 1;
      if (weight[b] === w) {
        do
          b--;
        while (weight[b] === w);
        b++;
        if (b > 1) {
          this.swap(a, b);
          a = b;
        }
      }
      weight[a] = w + 1;
    }
    weight[1]++;
  }
  read() {
    let a = 1;
    do
      a = this.bits.bit() ? this.right[a] : this.left[a];
    while (this.code[a] < 0);
    const sym = this.code[a];
    this.update(a);
    return sym;
  }
};
var PRELOAD = 2 * 32 * 96 + 4 * 256;
function lzcompDecode(bytes, version2 = 3) {
  if (!bytes.length) return new Uint8Array(0);
  const bits = new BitReader(bytes);
  const runLength = version2 !== 1 && bits.bit() === 1;
  const dist = new AHuff(bits, 8);
  const len = new AHuff(bits, 8);
  const outLen = bits.read(24);
  let ranges = 1;
  while (2 ** (3 * ranges) < outLen) ranges++;
  const DUP2 = 256 + 8 * ranges;
  const sym = new AHuff(bits, DUP2 + 3);
  const buf = new Uint8Array(PRELOAD + outLen);
  let pos = 0;
  for (let k = 0; k < 32; k++) for (let j = 0; j < 96; j++) {
    buf[pos++] = k;
    buf[pos++] = j;
  }
  for (let j = 0; j < 256; j++) for (let r = 0; r < 4; r++) buf[pos++] = j;
  const end = buf.length;
  while (pos < end) {
    const s = sym.read();
    if (s < 256) buf[pos++] = s;
    else if (s >= DUP2) {
      buf[pos] = buf[pos - 2 * (s - DUP2 + 1)];
      pos++;
    } else {
      let b = s - 256;
      const nDist = (b >> 3) + 1;
      b &= 7;
      let length = 0;
      for (; ; ) {
        length = length * 4 + (b & 3);
        if (!(b & 4)) break;
        b = len.read();
      }
      length += 2;
      let d = 0;
      for (let i = 0; i < nDist; i++) d = d * 8 + dist.read();
      d += 1;
      if (d >= 512) length++;
      const start = pos - d - length + 1;
      if (start < 0 || pos + length > end) throw new Error("MTX: copy out of range");
      for (let j = 0; j < length; j++) buf[pos++] = buf[start + j];
    }
  }
  const out = buf.subarray(PRELOAD);
  return runLength ? unRunLength(out) : out;
}
function unRunLength(data) {
  if (!data.length) return data;
  const esc2 = data[0];
  const out = [];
  for (let i = 1; i < data.length; i++) {
    const v = data[i];
    if (v !== esc2) {
      out.push(v);
      continue;
    }
    const count = data[++i];
    if (count === 0) out.push(esc2);
    else {
      const byte = data[++i];
      for (let k = 0; k < count; k++) out.push(byte);
    }
  }
  return Uint8Array.from(out);
}
var Reader = class {
  constructor(bytes, pos = 0) {
    this.b = bytes;
    this.p = pos;
  }
  u8() {
    if (this.p >= this.b.length) throw new Error("MTX: truncated font data");
    return this.b[this.p++];
  }
  u16() {
    return this.u8() << 8 | this.u8();
  }
  i16() {
    const v = this.u16();
    return v & 32768 ? v - 65536 : v;
  }
  bytes(n) {
    if (this.p + n > this.b.length) throw new Error("MTX: truncated font data");
    const out = this.b.subarray(this.p, this.p + n);
    this.p += n;
    return out;
  }
  u255() {
    const c = this.u8();
    if (c === 253) return this.u16();
    if (c === 255) return 253 + this.u8();
    if (c === 254) return 506 + this.u8();
    return c;
  }
  s255() {
    let c = this.u8();
    if (c === 253) return this.i16();
    let sign2 = 1;
    if (c === 250) {
      sign2 = -1;
      c = this.u8();
    }
    const v = c === 255 ? 250 + this.u8() : c === 254 ? 500 + this.u8() : c;
    return v * sign2;
  }
};
var Writer = class {
  constructor() {
    this.a = [];
  }
  u8(v) {
    this.a.push(v & 255);
  }
  u16(v) {
    this.a.push(v >> 8 & 255, v & 255);
  }
  u32(v) {
    this.a.push(v >>> 24 & 255, v >>> 16 & 255, v >>> 8 & 255, v & 255);
  }
  bytes(b) {
    for (const v of b) this.a.push(v);
  }
  pad(n) {
    while (this.a.length % n) this.a.push(0);
  }
  get length() {
    return this.a.length;
  }
};
function decodeCvt(r) {
  const n = r.u16();
  const w = new Writer();
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const c = r.u8();
    let v;
    if (c < 238) v = c;
    else if (c >= 248) v = r.u8() + (c - 247) * 238;
    else if (c >= 239) v = -(r.u8() + (c - 239) * 238);
    else v = r.i16();
    prev = prev + v & 65535;
    w.u16(prev);
  }
  return w.a;
}
var sign = (flag, v) => flag & 1 ? v : -v;
function triplet(f, r) {
  if (f < 10) return [0, sign(f, ((f & 14) << 7) + r.u8())];
  if (f < 20) return [sign(f, ((f - 10 & 14) << 7) + r.u8()), 0];
  if (f < 84) {
    const b = f - 20, c = r.u8();
    return [sign(f, 1 + (b & 48) + (c >> 4)), sign(f >> 1, 1 + ((b & 12) << 2) + (c & 15))];
  }
  if (f < 120) {
    const b = f - 84;
    const x2 = r.u8(), y2 = r.u8();
    return [sign(f, 1 + (Math.floor(b / 12) << 8) + x2), sign(f >> 1, 1 + (b % 12 >> 2 << 8) + y2)];
  }
  if (f < 124) {
    const b0 = r.u8(), b1 = r.u8(), b2 = r.u8();
    return [sign(f, (b0 << 4) + (b1 >> 4)), sign(f >> 1, ((b1 & 15) << 8) + b2)];
  }
  const x = r.u16(), y = r.u16();
  return [sign(f, x), sign(f >> 1, y)];
}
function pushValues(r, count) {
  const out = [];
  while (out.length < count) {
    const c = r.b[r.p];
    if (c === 251 || c === 252) {
      r.p++;
      const a = out[out.length - 2] || 0;
      out.push(a, r.s255(), a);
      if (c === 252) out.push(r.s255(), a);
    } else out.push(r.s255());
  }
  return out;
}
function pushInstructions(values) {
  const n = values.length;
  const cost = new Float64Array(n + 1).fill(Infinity);
  const from = new Int32Array(n + 1), words = new Uint8Array(n + 1);
  cost[0] = 0;
  for (let i = 1; i <= n; i++) {
    let bytes = true;
    for (let j = i - 1; j >= 0 && i - j <= 255; j--) {
      bytes = bytes && values[j] >= 0 && values[j] <= 255;
      const k = i - j, head = k <= 8 ? 1 : 2;
      const c = cost[j] + head + (bytes ? k : 2 * k);
      if (c < cost[i]) {
        cost[i] = c;
        from[i] = j;
        words[i] = bytes ? 0 : 1;
      }
    }
  }
  const runs = [];
  for (let i = n; i > 0; i = from[i]) runs.push([from[i], i, words[i]]);
  const out = [];
  for (const [j, i, w] of runs.reverse()) {
    const k = i - j;
    if (k <= 8) out.push((w ? 184 : 176) + k - 1);
    else out.push(w ? 65 : 64, k);
    for (let m = j; m < i; m++) {
      if (w) out.push(values[m] >> 8 & 255, values[m] & 255);
      else out.push(values[m]);
    }
  }
  return out;
}
function instructions(g, push, code) {
  const pushCount = g.u255();
  const codeSize = g.u255();
  return pushInstructions(pushValues(push, pushCount)).concat(Array.from(code.bytes(codeSize)));
}
function simpleGlyph(nc, g, push, code, w) {
  let box = null;
  if (nc === 32767) {
    nc = g.i16();
    box = [g.i16(), g.i16(), g.i16(), g.i16()];
  }
  const ends = [];
  for (let i = 0; i < nc; i++) ends.push(i ? ends[i - 1] + g.u255() : g.u255());
  const n = nc ? ends[nc - 1] + 1 : 0;
  const flags = g.bytes(n);
  const dx = new Int32Array(n), dy = new Int32Array(n);
  let x = 0, y = 0, xMin = Infinity, yMin = Infinity, xMax = -Infinity, yMax = -Infinity;
  for (let i = 0; i < n; i++) {
    [dx[i], dy[i]] = triplet(flags[i] & 127, g);
    x += dx[i];
    y += dy[i];
    xMin = Math.min(xMin, x);
    xMax = Math.max(xMax, x);
    yMin = Math.min(yMin, y);
    yMax = Math.max(yMax, y);
  }
  const prog = instructions(g, push, code);
  if (!box) box = n ? [xMin, yMin, xMax, yMax] : [0, 0, 0, 0];
  w.u16(nc);
  for (const v of box) w.u16(v);
  for (const e of ends) w.u16(e);
  w.u16(prog.length);
  w.bytes(prog);
  const tf = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    let f = flags[i] & 128 ? 0 : 1;
    if (dx[i] === 0) f |= 16;
    else if (Math.abs(dx[i]) < 256) f |= 2 | (dx[i] > 0 ? 16 : 0);
    if (dy[i] === 0) f |= 32;
    else if (Math.abs(dy[i]) < 256) f |= 4 | (dy[i] > 0 ? 32 : 0);
    tf[i] = f;
  }
  for (let i = 0; i < n; ) {
    let run = 0;
    while (i + run + 1 < n && tf[i + run + 1] === tf[i] && run < 255) run++;
    if (run) {
      w.u8(tf[i] | 8);
      w.u8(run);
    } else w.u8(tf[i]);
    i += run + 1;
  }
  for (const [d, short] of [[dx, 2], [dy, 4]]) {
    for (let i = 0; i < n; i++) {
      if (tf[i] & short) w.u8(Math.abs(d[i]));
      else if (d[i] !== 0) w.u16(d[i]);
    }
  }
  return prog.length;
}
function compositeGlyph(g, push, code, w) {
  w.u16(65535);
  for (let i = 0; i < 4; i++) w.u16(g.i16());
  let flags;
  do {
    flags = g.u16();
    w.u16(flags);
    w.u16(g.u16());
    let n = flags & 1 ? 4 : 2;
    if (flags & 8) n += 2;
    else if (flags & 64) n += 4;
    else if (flags & 128) n += 8;
    w.bytes(g.bytes(n));
  } while (flags & 32);
  if (!(flags & 256)) return 0;
  const prog = instructions(g, push, code);
  w.u16(prog.length);
  w.bytes(prog);
  return prog.length;
}
function decodeGlyf(r, end, numGlyphs, push, code) {
  const w = new Writer();
  const loca = [0];
  let maxInstr = 0;
  for (let gid = 0; gid < numGlyphs && r.p < end; gid++) {
    const nc = r.i16();
    if (nc < 0) maxInstr = Math.max(maxInstr, compositeGlyph(r, push, code, w));
    else if (nc > 0) maxInstr = Math.max(maxInstr, simpleGlyph(nc, r, push, code, w));
    w.pad(4);
    loca.push(w.length);
  }
  while (loca.length <= numGlyphs) loca.push(w.length);
  return { glyf: w.a, loca, maxInstr };
}
function checksum(bytes) {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 4) {
    sum = sum + ((bytes[i] << 24 | (bytes[i + 1] || 0) << 16 | (bytes[i + 2] || 0) << 8 | (bytes[i + 3] || 0)) >>> 0) >>> 0;
  }
  return sum;
}
function ctfToTtf(font, pushData, codeData) {
  const r = new Reader(font);
  const sfntVersion = r.u16() << 16 | r.u16();
  const numTables = r.u16();
  r.p += 6;
  const dir = /* @__PURE__ */ new Map();
  for (let i = 0; i < numTables; i++) {
    const tag = String.fromCharCode(...r.bytes(4));
    r.p += 4;
    const offset = r.u16() << 16 | r.u16();
    const length = r.u16() << 16 | r.u16();
    dir.set(tag, { offset: offset >>> 0, length: length >>> 0 });
  }
  const raw = (tag) => {
    const e = dir.get(tag);
    return e ? font.subarray(e.offset, e.offset + e.length) : null;
  };
  const tables = /* @__PURE__ */ new Map();
  for (const [tag] of dir) {
    if (["loca", "glyf", "cvt ", "hdmx", "VDMX", "DSIG"].includes(tag)) continue;
    tables.set(tag, Array.from(raw(tag)));
  }
  if (dir.has("cvt ")) tables.set("cvt ", decodeCvt(new Reader(font, dir.get("cvt ").offset)));
  const maxp = tables.get("maxp");
  const head = tables.get("head");
  if (dir.has("glyf") && maxp && head) {
    const e = dir.get("glyf");
    const numGlyphs = maxp[4] << 8 | maxp[5];
    const { glyf, loca, maxInstr } = decodeGlyf(new Reader(font, e.offset), e.offset + e.length, numGlyphs, new Reader(pushData), new Reader(codeData));
    tables.set("glyf", glyf);
    const lw = new Writer();
    for (const o of loca) lw.u32(o);
    tables.set("loca", lw.a);
    head[50] = 0;
    head[51] = 1;
    if (maxp.length >= 28 && maxInstr > (maxp[26] << 8 | maxp[27])) {
      maxp[26] = maxInstr >> 8;
      maxp[27] = maxInstr & 255;
    }
  }
  if (tables.has("cmap")) fixCmap(tables.get("cmap"));
  return writeSfnt(sfntVersion >>> 0, tables);
}
function fixCmap(cmap) {
  const u16 = (p) => cmap[p] << 8 | cmap[p + 1];
  const n = u16(2);
  for (let i = 0; i < n && 4 + i * 8 + 8 <= cmap.length; i++) {
    const rec = 4 + i * 8;
    const off = (cmap[rec + 4] << 24 | cmap[rec + 5] << 16 | cmap[rec + 6] << 8 | cmap[rec + 7]) >>> 0;
    if (u16(rec) === 1 || off + 12 > cmap.length) continue;
    const format = u16(off);
    if (format === 12 || format === 13) cmap.fill(0, off + 8, off + 12);
  }
}
function writeSfnt(version2, tables) {
  const tags = [...tables.keys()].sort();
  const n = tags.length;
  let pow = 1, log = 0;
  while (pow * 2 <= n) {
    pow *= 2;
    log++;
  }
  const w = new Writer();
  w.u32(version2);
  w.u16(n);
  w.u16(pow * 16);
  w.u16(log);
  w.u16(n * 16 - pow * 16);
  let offset = 12 + 16 * n;
  const head = tables.get("head");
  if (head) head.fill(0, 8, 12);
  for (const tag of tags) {
    const data = tables.get(tag);
    for (let i = 0; i < 4; i++) w.u8(tag.charCodeAt(i));
    w.u32(checksum(data));
    w.u32(offset);
    w.u32(data.length);
    offset += data.length + 3 & ~3;
  }
  for (const tag of tags) {
    w.bytes(tables.get(tag));
    w.pad(4);
  }
  const out = Uint8Array.from(w.a);
  if (head) {
    const at = 12 + 16 * n + tags.slice(0, tags.indexOf("head")).reduce((s, t) => s + (tables.get(t).length + 3 & ~3), 0);
    const adj = 2981146554 - checksum(out) >>> 0;
    new DataView(out.buffer).setUint32(at + 8, adj);
  }
  return out;
}
function decodeMtx(bytes) {
  if (bytes.length < 10) throw new Error("MTX: data too short");
  const u24 = (p) => bytes[p] << 16 | bytes[p + 1] << 8 | bytes[p + 2];
  const version2 = bytes[0];
  const off2 = u24(4), off3 = u24(7);
  if (off2 < 10 || off3 < off2 || off3 > bytes.length) throw new Error("MTX: bad block offsets");
  const font = lzcompDecode(bytes.subarray(10, off2), version2);
  const push = lzcompDecode(bytes.subarray(off2, off3), version2);
  const code = lzcompDecode(bytes.subarray(off3), version2);
  return ctfToTtf(font, push, code);
}

// src/render/embedded-fonts.js
function readEot(bytes) {
  if (bytes.length < 82) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eotSize = v.getUint32(0, true);
  const fontDataSize = v.getUint32(4, true);
  const version2 = v.getUint32(8, true);
  const flags = v.getUint32(12, true);
  const magic = v.getUint16(34, true);
  if (magic !== 20556 || eotSize > bytes.length + 16) return null;
  if (version2 !== 65536 && version2 !== 131073 && version2 !== 131074) return null;
  const data = bytes.subarray(eotSize - fontDataSize, eotSize);
  let out = data;
  if (flags & 268435456) {
    out = new Uint8Array(data);
    for (let i = 0; i < out.length; i++) out[i] ^= 80;
  }
  if (flags & 4) {
    try {
      out = decodeMtx(out);
    } catch (e) {
      return { error: e.message };
    }
  }
  return { font: out };
}
function sniffFont(bytes) {
  if (bytes.length < 4) return null;
  const tag = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (tag === "OTTO") return "font/otf";
  if (tag === "wOFF") return "font/woff";
  if (tag === "wOF2") return "font/woff2";
  if (bytes[0] === 0 && bytes[1] === 1 && bytes[2] === 0 && bytes[3] === 0 || tag === "true") return "font/ttf";
  return null;
}
function fontFaceCss(pres, rc) {
  if (!pres.fonts || !pres.fonts.length || rc.opts.embedFonts === false) return "";
  let out = "";
  const pkg = pres.media.pkg;
  for (const f of pres.fonts) {
    for (const [variant, part] of Object.entries(f.variants)) {
      const bytes = pkg.bytes(part);
      if (!bytes) continue;
      let font = null;
      let mime = sniffFont(bytes);
      if (mime) font = bytes;
      else {
        const eot = readEot(bytes);
        if (eot && eot.font) {
          font = eot.font;
          mime = sniffFont(font) || "font/ttf";
        } else {
          pres.diagnostics.add("approx", "embedded font " + f.typeface + " could not be read" + (eot && eot.error ? ": " + eot.error : ""));
        }
      }
      if (!font) continue;
      const weight = variant === "bold" || variant === "boldItalic" ? "bold" : "normal";
      const style = variant === "italic" || variant === "boldItalic" ? "italic" : "normal";
      out += `@font-face{font-family:"${f.typeface.replace(/[^\p{L}\p{M}\p{N} _.-]/gu, "")}";src:url(data:${mime};base64,${toBase64(font)});font-weight:${weight};font-style:${style};}`;
    }
  }
  return out;
}

// src/render/document.js
function mediaRefs(value, rc) {
  if (Array.isArray(value)) return value.map((v) => mediaRefs(v, rc));
  if (value && typeof value === "object") {
    if (value.partName !== void 0 || value.external) return rc ? { url: rc.url(value).replace(/&amp;/g, "&"), mime: value.mime || null } : null;
    if (value instanceof Set) return [...value];
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = mediaRefs(v, rc);
    return out;
  }
  return value;
}
function playerData(pres, rc) {
  return mediaRefs({
    width: pres.width,
    height: pres.height,
    show: pres.show,
    customShows: pres.customShows,
    slides: pres.slides.map((s) => ({
      index: s.index,
      number: s.number,
      hidden: !!s.hidden,
      name: s.name || "",
      transition: s.transition || null,
      timing: s.timing || null,
      notes: s.notes || null
    }))
  }, rc);
}
function jsonScript(obj) {
  return JSON.stringify(obj).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}
function renderSlides(pres, opts = {}) {
  const rc = new RenderContext(pres, opts);
  const slides = pres.slides.map((s) => slideHtml(s, rc));
  const css2 = BASE_CSS + fontFaceCss(pres, rc);
  return { slides, css: css2, data: playerData(pres, rc), rc };
}
function renderDocument(pres, opts = {}) {
  const r = renderSlides(pres, opts);
  const title = opts.title || pres.props.title || "Presentation";
  const mode = opts.mode || (opts.player ? "deck" : "list");
  const listCss = `
body.pp-body{margin:0;background:#3a3a3a;font-family:system-ui,sans-serif}
.pp-list .pp-slide{margin:24px auto;box-shadow:0 2px 12px rgba(0,0,0,.4)}
`;
  const deck = `<div class="pp-deck pp-${mode}" data-width="${pres.width}" data-height="${pres.height}">${r.slides.join("\n")}</div>`;
  const data = `<script type="application/json" id="pp-data">${jsonScript(r.data)}<\/script>`;
  const player = opts.player ? `<script>${opts.player}
<\/script>` : "";
  return `<!DOCTYPE html>
<html lang="${escapeXml(opts.lang || "en")}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="PPTX2HTML">
<title>${escapeXml(title)}</title>
<style>${r.css}${listCss}${opts.extraCss || ""}</style>
</head>
<body class="pp-body">
${deck}
${data}
${player}
</body>
</html>
`;
}

// src/generated/player-source.js
var PLAYER_SOURCE = "";

// src/index.js
function convert(data, options = {}) {
  const pres = loadPresentation(data, options);
  const withPlayer = options.player !== false;
  const html = renderDocument(pres, {
    ...options,
    player: withPlayer ? PLAYER_SOURCE : null,
    mode: options.mode || (withPlayer ? "deck" : "list")
  });
  return { html, presentation: pres, diagnostics: pres.diagnostics.list() };
}
var version = "1.0.0";
export {
  BASE_CSS,
  convert,
  loadPresentation,
  playerData,
  renderDocument,
  renderSlides,
  version
};
