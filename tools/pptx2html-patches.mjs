// The patches tools/vendor-pptx2html.mjs applies to the upstream source after its hash check and before bundling. A
// patch is one exact string, found exactly once; a source that no longer has it fails the vendoring, so a new commit
// is reviewed hunk by hunk instead of silently losing a fix. Each entry names the review finding it closes.

/** Characters a browser drops or ignores inside a URL scheme, and every other control character. */
const URL_NOISE = String.raw`/[\u0000- \u007f-\u009f]/g`;

/** A font name keeps letters, combining marks, digits, space, dot, underscore and hyphen: nothing that ends a CSS string or an element. */
const FONT_NOISE = String.raw`/[^\p{L}\p{M}\p{N} _.-]/gu`;

/** @type {{ finding: string, file: string, find: string, replace: string }[]} */
export const PATCHES = [
  {
    // A typeface name carrying `</style>` ends the document's <style> element and injects markup; `{`, `}`, `;` and a
    // newline also break out of the @font-face rule. Both font sites use one whitelist, so a run still finds its font.
    finding: "embedded font name breaks out of <style> (review #1, #5)",
    file: "src/render/embedded-fonts.js",
    find: String.raw`f.typeface.replace(/"/g, '')`,
    replace: `f.typeface.replace(${FONT_NOISE}, '')`,
  },
  {
    finding: "run font name breaks out of the style attribute (review #5)",
    file: "src/render/fonts.js",
    find: String.raw`name.replace(/['"\\<>&]/g, '')`,
    replace: `name.replace(${FONT_NOISE}, '')`,
  },
  {
    // The shape id comes from the deck and was written raw into `id="..."`: `1"><iframe src=...>` injected markup.
    finding: "shape id breaks out of the id attribute (second review A)",
    file: "src/pptx/slide.js",
    find: String.raw`(cNvPr.attrs.id || 'x')`,
    replace: String.raw`String(cNvPr.attrs.id || 'x').replace(/[^A-Za-z0-9_-]/g, '')`,
  },
  {
    finding: "picture spid breaks out of the id attribute (second review A)",
    file: "src/pptx/slide.js",
    find: String.raw`'-s-' + c.attrs.spid + '-'`,
    replace: String.raw`'-s-' + String(c.attrs.spid).replace(/[^A-Za-z0-9_-]/g, '') + '-'`,
  },
  {
    // For bytes of an unknown format the type comes from the deck's [Content_Types].xml and went unescaped into
    // `data:<type>;base64,...`. Only a plain type/subtype is kept; anything else drops the media.
    finding: "media type breaks out of src and url() (second review B)",
    file: "src/render/context.js",
    find: String.raw`url = bytes ? 'data:' + mime + ';base64,'`,
    replace: String.raw`const type = String(mime).split(';')[0].trim();
      url = bytes && /^[a-z]+\/[a-z0-9.+-]+$/i.test(type) ? 'data:' + type + ';base64,'`,
  },
  {
    // A caller's mediaUrl result was only XML-escaped, and &#39; decodes back to a quote inside the style attribute that
    // holds url('...'). It must be a data: URL of a plain type or a blob: URL, or the media is dropped.
    finding: "mediaUrl result breaks out of url('...') (patch review)",
    file: "src/render/context.js",
    find: String.raw`else url = escapeXml(url);`,
    replace: String.raw`else url = /^(data:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+\/=]*|blob:[^\s'"<>()\\]*)$/i.test(url) ? escapeXml(url) : '';`,
  },
  {
    // A deck's linked (external) media would load from the network. The frame has no network and no use for it, and
    // `file:`, `//host` and a quote in a data: URL reached markup and CSS url(). Linked media is dropped whole.
    finding: "external media URLs reach markup (review #2, second review C)",
    file: "src/render/context.js",
    find: String.raw`if (media.external) return escapeXml(safeUrl(media.url));`,
    replace: String.raw`if (media.external) return '';`,
  },
  {
    // The old filter let `java&#9;script:` and a leading space through, because the scheme test ran on the raw text
    // and a browser strips tabs and newlines. Whitespace and controls go first; only http(s) and mailto remain.
    finding: "hyperlink filter bypass in text runs (review #3)",
    file: "src/render/text.js",
    find: String.raw`const safe = /^(https?:|mailto:|ftp:|tel:|#|file:)/i.test(link.url) ? link.url : (/^[a-z][a-z0-9+.-]*:/i.test(link.url) ? '#' : link.url);`,
    replace: `const hrefClean = String(link.url).replace(${URL_NOISE}, ''); const safe = /^(https?:|mailto:)/i.test(hrefClean) ? hrefClean : '#';`,
  },
  {
    finding: "hyperlink filter bypass in shape links (review #3)",
    file: "src/render/slide.js",
    find: String.raw`const safe = /^(https?:|mailto:|ftp:|tel:|file:)/i.test(l.url) ? l.url : '#';`,
    replace: `const hrefClean = String(l.url).replace(${URL_NOISE}, ''); const safe = /^(https?:|mailto:)/i.test(hrefClean) ? hrefClean : '#';`,
  },
  {
    // The output buffer started at the entry's declared size and then doubled without limit, so an entry whose
    // directory lies about its size inflated until memory ran out. Output past `cap` now throws, and the buffer never
    // grows past it. Without a cap argument it is the declared size, or 512 MiB with none (the host's unpacked limit,
    // MAX_UNPACKED in core/animated.js).
    finding: "inflate output has no cap (patch review, zip bomb)",
    file: "src/util/inflate.js",
    find: String.raw`export function inflateRaw(input, sizeHint = 0) {`,
    replace: String.raw`export function inflateRaw(input, sizeHint = 0, cap = sizeHint > 0 ? sizeHint : 536870912) {`,
  },
  {
    finding: "inflate buffer growth past the cap (patch review)",
    file: "src/util/inflate.js",
    find: `if (op + extra <= out.length) return;
    let ns = out.length * 2;
    while (ns < op + extra) ns *= 2;`,
    replace: `if (op + extra <= out.length) return;
    if (op + extra > cap) throw new Error('inflate: output is larger than its declared size');
    const ns = Math.min(Math.max(out.length * 2, op + extra), cap);`,
  },
  {
    // The entry's declared size bounds its output, and the entries read from one archive share 512 MiB (summed only
    // once an entry inflated, so a corrupt entry read again does not drain the budget). A recovered streamed entry
    // (flag 8) has no size in its local header: the remaining budget bounds it, and its real output is what is summed.
    finding: "unpacked total has no cap (patch review, zip bomb)",
    file: "src/util/zip.js",
    find: String.raw`else if (e.method === 8) out = inflateRaw(raw, e.usize);`,
    replace: String.raw`else if (e.method === 8) {
      const left = 536870912 - (this.inflated || 0);
      const declared = e.flags & 8 ? 0 : Math.max(e.usize, 1);
      if (declared > left) throw new Error('ZIP: unpacked size is over the limit');
      out = inflateRaw(raw, declared, declared > 0 ? declared : left);
      this.inflated = (this.inflated || 0) + (declared || out.length);
    }`,
  },
  {
    // Each strip or tile was inflated with no size, up to 512 MiB apiece and with no limit on how many strips the
    // header lists. A strip now holds at most its own size, and more strips than the image needs, or an image of more
    // than 32M pixels, is refused.
    finding: "tiff strips inflate without a cap (patch review)",
    file: "src/util/tiff.js",
    find: String.raw`data = inflateRaw(raw.subarray(2));`,
    replace: String.raw`data = inflateRaw(raw.subarray(2), Math.max(chunkBytes, 1));`,
  },
  {
    finding: "tiff size and strip count are unbounded (patch review)",
    file: "src/util/tiff.js",
    find: String.raw`const across = tiled ? Math.ceil(W / tw) : 1;`,
    replace: String.raw`const across = tiled ? Math.ceil(W / tw) : 1;
  if (W * H > 33554432 || offsets.length > (tiled ? across * Math.ceil(H / th) : Math.ceil(H / th))) return null;`,
  },
  {
    // An effect's colour, weight, slant and underline go on top of a run's own, which are read once and come back
    // wherever the effect sets none.
    finding: "animated text keeps its own look",
    file: "src/runtime/player.js",
    find: `        sp.style.color = st.color ? css(st.color) : '';
        sp.style.webkitTextFillColor = st.color ? css(st.color) : '';
        sp.style.fontWeight = st.bold === undefined ? '' : (st.bold ? 'bold' : 'normal');
        sp.style.fontStyle = st.italic === undefined ? '' : (st.italic ? 'italic' : 'normal');
        sp.style.textDecorationLine = st.underline ? 'underline' : '';`,
    replace: `        const { color, webkitTextFillColor, fontWeight, fontStyle, textDecorationLine } = sp.style;
        const own = (sp.ppOwn ??= { color, webkitTextFillColor, fontWeight, fontStyle, textDecorationLine });
        sp.style.color = st.color ? css(st.color) : own.color;
        sp.style.webkitTextFillColor = st.color ? css(st.color) : own.webkitTextFillColor;
        sp.style.fontWeight = st.bold === undefined ? own.fontWeight : (st.bold ? 'bold' : 'normal');
        sp.style.fontStyle = st.italic === undefined ? own.fontStyle : (st.italic ? 'italic' : 'normal');
        sp.style.textDecorationLine = st.underline ? 'underline' : own.textDecorationLine;`,
  },
  {
    finding: "text out of its effects has its own look again",
    file: "src/runtime/player.js",
    find: `        if (sp.style.color || sp.style.fontWeight || sp.style.fontStyle || sp.style.textDecorationLine) {
          sp.style.color = ''; sp.style.webkitTextFillColor = ''; sp.style.fontWeight = ''; sp.style.fontStyle = ''; sp.style.textDecorationLine = '';
        }`,
    replace: `        if (sp.ppOwn) Object.assign(sp.style, sp.ppOwn);`,
  },
  {
    // A letter or word animated by itself is a box of its own, and a box inherits its line's indent.
    finding: "letters and words animated apart keep their places",
    file: "src/runtime/player.js",
    find: ".pp-it{display:inline-block;white-space:pre}",
    replace: ".pp-it{display:inline-block;text-indent:0;white-space:pre}",
  },
  {
    // PowerPoint writes a newer effect's animation twice; the form the slide's shapes would take is the one that plays.
    finding: "an animation written in two forms plays",
    file: "src/pptx/timing.js",
    find: `  const timing = sld.child('p:timing');
  if (!timing) {
    const ac = sld.child('mc:AlternateContent');
    if (!ac) return null;
  }
  const t = timing || null;`,
    replace: `  const t = sld.child('p:timing') ||
    sld.all('mc:AlternateContent').flatMap((ac) => chooseAlternate(ac)).find((n) => n.name === 'p:timing');`,
  },
  {
    finding: "an animation written in two forms plays (import)",
    file: "src/pptx/timing.js",
    find: `import { resolveColorNode, COLOR_NODES } from './color.js';`,
    replace: `import { resolveColorNode, COLOR_NODES } from './color.js';
import { chooseAlternate } from './slide.js';`,
  },
  {
    // One parser reads one slide. Each read of a time node is charged for what it goes through: the node's own XML,
    // the repeats around it, its target keys and the items an iteration spreads over. Past the budget it throws, the
    // converter notes a diagnostic, and the deck stays on images, as for any animation it cannot read.
    finding: "a slide's animation is read within a bound",
    file: "src/pptx/timing.js",
    find: `    this.effectSeq = 0;\n  }`,
    replace: `    this.effectSeq = 0;
    this.spent = 0;
    this.sizes = new Map();
  }

  spend(units) {
    this.spent += units;
    if (this.spent > 4000000) throw new Error('time nodes are over the reading budget');
  }

  // The characters of a node and all under it, but for the child list given: its nodes are read one by one.
  size(node, list) {
    let n = this.sizes.get(node);
    if (n === undefined) {
      n = node.name.length + node.text.length;
      for (const key in node.attrs) n += key.length + node.attrs[key].length;
      for (const child of node.children) if (child !== list) n += this.size(child, list);
      this.sizes.set(node, n);
    }
    return n;
  }`,
  },
  {
    finding: "a slide's animation is read within a bound (each node)",
    file: "src/pptx/timing.js",
    find: `  walk(node, t0, wrappers, effect, out) {
    const local = node.local;`,
    replace: `  walk(node, t0, wrappers, effect, out) {
    const local = node.local;
    const group = local === 'par' || local === 'seq' || local === 'excl';
    this.spend(40 + this.size(node, group ? node.child('p:cTn')?.child('p:childTnLst') : null) + 100 * wrappers.length);`,
  },
  {
    finding: "a slide's animation is read within a bound (target keys)",
    file: "src/pptx/timing.js",
    find: `    b.begin = t0 + this.delayOf(info);`,
    replace: `    this.spend(10 * b.keys.length);
    b.begin = t0 + this.delayOf(info);`,
  },
  {
    finding: "a slide's animation is read within a bound (iteration)",
    file: "src/pptx/timing.js",
    find: `  applyIterate(it, items, eff) {`,
    replace: `  applyIterate(it, items, eff) {
    this.spend(items.length);`,
  },
  {
    // No text box has this many paragraphs: a longer range names its first thousand.
    finding: "a paragraph range is read within a bound",
    file: "src/pptx/timing.js",
    find: `const st = pRg.int('st', 0), end = pRg.int('end', st);`,
    replace: `const st = Math.min(Math.max(pRg.int('st', 0), 0), 100000), end = Math.min(pRg.int('end', st), st + 999);`,
  },
];
