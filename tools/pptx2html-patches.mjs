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
];
