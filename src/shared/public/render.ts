// The visitor's page and item as HTML, one drawing for two readers: the public Worker and an admin's first look. It takes
// only manifests and a copy's `slideText`, so neither can show what the public bucket does not hold. What it draws reads
// whole without a script: the card, plain links, the pictures of a file's pages and their words. The visitors' script
// (public/js/visit.js) lays the Library's own list and large view over it, from the data it carries.
// Every text and address in one is a member's: it reaches the markup through `html`, which escapes whatever it is given,
// and the data through `data`, which no text can end.
import { KIND_WORDS } from "../../../public/js/shared/formats.js";
import { sizeLabel } from "../../../public/js/shared/units.js";
import { GLYPHS, type Glyph, SIGN_GLYPHS } from "./glyphs.ts";
import {
  type FileManifest,
  type ItemManifest,
  type PageFolder,
  type PageItem,
  type PageManifest,
  signOf,
  type slideText,
} from "./manifest.ts";

/** Where the HTML will stand, which the readers differ in. */
export interface Place {
  /** The public address, no slash at the end: links, and what a preview card names. */
  origin: string;
  /** Where Report goes: the app's own form. */
  report: string;
  /** The address of a picture of an item's copy; `file` is the last part of a visitor address (contract/public.ts). */
  picture: (slug: string, copy: string, file: string) => string;
  /** Style and script addresses. An empty one leaves the page as it is without it: whole, and readable. */
  style: string;
  script: string;
}

export type RenderPage = (page: PageManifest, place: Place) => string;
export type SlideText = ReturnType<typeof slideText.parse>;
/** `words`: null when the copy has none or they can't be read; the item is then drawn without them. */
export type RenderItem = (item: ItemManifest, place: Place, words: SlideText | null) => string;

// ---- Markup ---------------------------------------------------------------------------------------------------------
class Markup {
  readonly text: string;
  // Spelled out: node reads this file as it is (tools/visit-states.mjs) and takes no parameter property.
  constructor(text: string) {
    this.text = text;
  }
}
type Part = string | number | Markup | readonly Markup[] | null;

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
function draw(part: Part): string {
  if (part === null) return "";
  if (part instanceof Markup) return part.text;
  if (typeof part === "object") return part.map((one) => one.text).join("\n");
  return String(part).replace(/[&<>"']/g, (char) => ESCAPES[char] as string);
}
/** The only way to markup. Put a part in a text or between double quotes, never bare in a tag. */
const html = (strings: TemplateStringsArray, ...parts: Part[]): Markup =>
  new Markup(strings.reduce((out, text, i) => out + draw(parts[i - 1] ?? null) + text));

/** What the script reads, as data a browser never runs. With no `<` in it, no title ends the tag or opens a comment. */
const data = (value: unknown): Markup =>
  new Markup(`<script type="application/json" id="page">${JSON.stringify(value).replaceAll("<", "\\u003c")}</script>`);

const shape = (tag: string, attributes: Readonly<Record<string, string>>): Markup =>
  new Markup(
    `<${tag}${Object.entries(attributes)
      .map(([name, value]) => ` ${name}="${draw(value)}"`)
      .join("")}/>`,
  );
/** A glyph as public/js/core/svg.js draws it. `dir`: an arrow or chevron, a step larger. */
const icon = (glyph: Glyph, dir = false): Markup =>
  html`<svg class="${dir ? "icon dir" : "icon"}" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${glyph.map((part) => (typeof part === "string" ? shape("path", { d: part }) : shape(...part)))}</svg>`;

// ---- What every page has --------------------------------------------------------------------------------------------
interface Head {
  title: string;
  about: string;
  /** The path on the public address; null for a page that is about nothing, such as "not found". */
  path: string | null;
  /** The full address of the preview card's picture. */
  image: string | null;
  /** Search engines may list it. */
  search: boolean;
  /** What Report names. `from` is the page's name, for the form's way back; an item's slug is its own. */
  report: { item: string } | { page: string; from: string } | null;
  /** The body, a `main` with the id "main" in it; the footer goes where it is asked for. */
  body: (footer: Markup) => Markup;
  /** What the script works on; null where it has nothing to do. */
  data: unknown;
}

/** An address of the app, beside its report form. */
const app = (place: Place, path: string): string => new URL(path, place.report).href;

function shell(head: Head, place: Place): string {
  const report = new URL(place.report);
  for (const [name, value] of Object.entries(head.report ?? {})) report.searchParams.set(name, value);
  const foot: [href: string, words: string][] = [
    [app(place, "/about"), "Made with Bloop"],
    [report.href, "Report"],
    ...(["Terms", "Privacy"] as const).map((of): [string, string] => [app(place, `/${of.toLowerCase()}`), of]),
  ];
  const footer = html`<footer class="visit-foot small">
${foot.map(([href, words]) => html`<a href="${href}">${words}</a>\n`)}</footer>`;
  const address = head.path === null ? null : place.origin + head.path;
  const card =
    address === null
      ? []
      : [
          html`<link rel="canonical" href="${address}">`,
          html`<meta property="og:type" content="website">`,
          html`<meta property="og:site_name" content="Bloop">`,
          html`<meta property="og:title" content="${head.title}">`,
          html`<meta property="og:description" content="${head.about}">`,
          html`<meta property="og:url" content="${address}">`,
        ];
  // The public Worker's files all lie under /assets/; an admin's look takes the app's own.
  const iconAt = place.style.startsWith("/assets/") ? "/assets/favicon.svg" : "/favicon.svg";
  const script = place.script && head.data !== null;
  const optional = [
    ...(head.search ? [] : [html`<meta name="robots" content="noindex">`]),
    ...(head.about ? [html`<meta name="description" content="${head.about}">`] : []),
    ...card,
    ...(head.image === null ? [] : [html`<meta property="og:image" content="${head.image}">`]),
    ...(place.style ? [html`<link rel="icon" href="${iconAt}" type="image/svg+xml">`] : []),
    ...(place.style ? [html`<link rel="stylesheet" href="${place.style}">`] : []),
    ...(script ? [html`<script type="module" src="${place.script}"></script>`] : []),
  ];
  return html`<!DOCTYPE html>
<html lang="en-US">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light">
<title>${head.title}</title>
${optional}
</head>
<body>
${head.body(footer)}
${script ? data(head.data) : null}
</body>
</html>
`.text;
}
const SKIP = html`<a class="skip" href="#main">Skip to Content</a>`;

/** The host a link leads to, in the form that shows a look-alike letter as what it is (`xn--`). Whole, "www." too:
 * www.github.io and github.io can be two people's. */
const siteOf = (url: string): string => new URL(url).hostname;
/** A visitor's address of a copy's small picture, for a preview card: `place.picture` may be an admin's own. */
const cardPicture = (place: Place, slug: string, copy: string): string =>
  `${place.origin}/i/${slug}/${copy}/thumb.webp`;

// ---- The page -------------------------------------------------------------------------------------------------------
/** The palettes of `COLORS` (manifest.ts), six of the file tiles' (files.css). */
const MARKS = ["docx", "pptx", "xlsx", "image", "video", "link"];

const linkGlyph = (url: string): Glyph => {
  const sign = signOf(url);
  return sign ? SIGN_GLYPHS[sign] : GLYPHS.link;
};
/** A member's link, in the same tab. The page sends no referrer, so a link-only address does not leak through it. */
const OUT = "nofollow ugc";

/** A file's name as its owner's Library has it: the title, and the ending where there is one. */
const nameOfItem = (item: PageItem): string =>
  item.kind !== "link" && item.kind !== "updating" && item.ext ? `${item.title}.${item.ext}` : item.title;

function row(to: Markup, picture: Markup, name: string, small: string): Markup {
  return html`<li><a class="row fm-row" ${to}><span class="fm-pic">${picture}</span><span class="row-text"><span class="row-name" dir="auto">${name}</span><span class="small">${small}</span></span></a></li>`;
}
const tile = (palette: string, glyph: Glyph): Markup =>
  html`<span class="thumb fm-k fm-k-${palette}">${icon(glyph)}</span>`;

function itemRow(one: PageItem, place: Place): Markup {
  if (one.kind === "link")
    return row(html`href="${one.url}" rel="${OUT}"`, tile("link", linkGlyph(one.url)), one.title, siteOf(one.url));
  const to = html`href="${place.origin}/i/${one.slug}"`;
  if (one.kind === "updating") return row(to, tile("any", GLYPHS.clock), one.title, "Being Updated");
  const picture = html`<img class="thumb" src="${place.picture(one.slug, one.copy, "thumb.webp")}" alt="" width="40" height="40" loading="lazy">`;
  return row(to, picture, nameOfItem(one), KIND_WORDS[one.kind]);
}

/** What a folder holds, its own folders first, each under its name; "" at the top. */
function listOf(page: PageManifest, place: Place, parent: string | null): Markup | null {
  const folders = page.folders.filter((folder: PageFolder) => folder.parent === parent);
  const items = page.items.filter((item) => item.folder === parent);
  if (folders.length === 0 && items.length === 0) return null;
  return html`<ul class="list">
${folders.map((folder) => html`<li><h2 dir="auto">${folder.title}</h2>${listOf(page, place, folder.id)}</li>`)}
${items.map((item) => itemRow(item, place))}
</ul>`;
}

/** Only what its owner filled in: the picture, else the name's initials; the name; the text. With none, no card. */
function who(page: PageManifest, place: Place): Markup | null {
  const { picture, title, about } = page;
  const tint = MARKS[page.color] ?? "docx";
  const mark = picture
    ? html`<span class="mark fm-k fm-k-${tint}" aria-hidden="true"><img src="${place.picture(picture.slug, picture.copy, "thumb.webp")}" alt=""></span>`
    : title
      ? html`<span class="mark fm-k fm-k-${tint}" aria-hidden="true">${page.initials}</span>`
      : null;
  if (!mark && !title && !about) return null;
  const words =
    title || about
      ? html`<div>${title ? html`<h1 class="fm-page-title" dir="auto">${title}</h1>` : null}${about ? html`<p class="fm-page-about" dir="auto">${about}</p>` : null}</div>`
      : null;
  return html`<header class="fm-page">${mark}${words}</header>`;
}

export const renderPage: RenderPage = (page, place) => {
  const called = page.title || `bloop.here/${page.name}`;
  const card = who(page, place);
  const body = (footer: Markup) => html`${SKIP}
<div class="visit">
${card}
<main class="visit-main" id="main" tabindex="-1">
${page.title ? null : html`<h1 class="sr">${called}</h1>`}
${listOf(page, place, null) ?? html`<p class="body">Nothing here yet</p>`}
</main>
${footer}
</div>`;
  // The manifest's own fields alone: what the script draws is what this HTML says.
  const { name, title, about, initials, color, picture, folders, items } = page;
  return shell(
    {
      title: called,
      about,
      path: `/${name}`,
      image: picture && cardPicture(place, picture.slug, picture.copy),
      search: page.search,
      report: { page: page.id, from: name },
      body,
      data: { name, title, about, initials, color, picture, folders, items },
    },
    place,
  );
};

// ---- A dead end, and a link by itself: the message part (public/js/core/message.js) as HTML --------------------------
interface Message {
  glyph: Glyph;
  /** The tile's color: public/css/components.css `data-tone`. */
  tone: "" | "warning";
  title: string;
  text: string;
  /** The whole address of a link, before it is opened. */
  address?: string;
  /** The one way on. An empty `href` is this page again. */
  go: { href: string; label: string; out?: boolean };
}
const message =
  ({ glyph, tone, title, text, address, go }: Message) =>
  (footer: Markup): Markup =>
    html`<div class="visit-dead">
<main class="column msg" id="main" data-tone="${tone}"><div class="head msg-face"><span class="thumb" aria-hidden="true">${icon(glyph)}</span>
<h1 dir="auto">${title}</h1>
<p class="body">${text}</p>
${address === undefined ? null : html`<p class="small visit-url">${address}</p>`}</div>
<div class="actions"><a class="btn primary" href="${go.href}"${go.out ? html` rel="${OUT}"` : null}>${go.label}</a></div></main>
${footer}
</div>`;

// ---- One item -------------------------------------------------------------------------------------------------------
/** The width a browser without `srcset` gets: enough to read, not the largest. */
const READABLE = 1000;

/** A page's words for a screen reader (`.sr`), each line a paragraph. An address in them never becomes a link. */
function wordsOn(page: SlideText["pages"][number] | undefined, unit: string): Markup {
  const lines = (page?.text ?? "").split(/\r\n?|\n/).filter((one) => one.trim());
  return html`<div class="sr">
${lines.length > 0 ? lines.map((one) => html`<p dir="auto">${one}</p>`) : html`<p>No text on this ${unit}</p>`}
${page?.cut ? html`<p>The text goes on, it is cut here</p>` : null}
</div>`;
}

const unitOf = (item: FileManifest): "Slide" | "Page" => (item.kind === "deck" ? "Slide" : "Page");

/** The pages, or the one picture. */
function pages(item: FileManifest, place: Place, words: SlideText | null): Markup | readonly Markup[] {
  if (item.image.length > 0) {
    const widths = [...item.image].sort((a, b) => a - b);
    const address = (w: number) => place.picture(item.slug, item.copy, `image-${w}.jpg`);
    const all = widths.map((w) => `${address(w)} ${w}w`).join(", ");
    return html`<li><img src="${address(widths[0] as number)}" srcset="${all}" sizes="100vw" alt="${item.title}"></li>`;
  }
  const widths = Object.keys(item.packs)
    .map(Number)
    .sort((a, b) => a - b);
  const unit = unitOf(item);
  const byPage = new Map(words?.pages.map((page) => [page.n, page]));
  const address = (i: number, w: number) => place.picture(item.slug, item.copy, `p/${i + 1}-${w}.webp`);
  return item.pages.map((size, i) => {
    const there = widths.filter((w) => item.packs[w]?.[i]);
    const text = words && wordsOn(byPage.get(i + 1), unit.toLowerCase());
    const plain = there.find((w) => w >= READABLE) ?? there.at(-1);
    if (plain === undefined) return html`<li><p>${unit} ${i + 1} can't be shown.</p>${text}</li>`;
    const all = there.map((w) => `${address(i, w)} ${w}w`).join(", ");
    return html`<li><img src="${address(i, plain)}" srcset="${all}" sizes="(min-width: 900px) 860px, 100vw" width="${size.w}" height="${size.h}" alt="${unit} ${i + 1} of ${item.pages.length}" loading="${i === 0 ? "eager" : "lazy"}">${text}</li>`;
  });
}

function file(item: FileManifest, place: Place, given: SlideText | null): (footer: Markup) => Markup {
  const words = item.text ? given : null;
  const [count, unit] = [item.pages.length, unitOf(item)];
  const isImage = item.image.length > 0;
  const what = isImage ? KIND_WORDS[item.kind] : `${count} ${unit}${count === 1 ? "" : "s"}`;
  const back =
    item.page === null
      ? null
      : html`<a class="framed" href="${place.origin}/${item.page}">${icon(GLYPHS.back, true)}${item.page}</a>`;
  const size = item.pdfBytes === null ? "" : sizeLabel(item.pdfBytes);
  const pdf = item.pdf
    ? html`<p><a class="framed" href="${place.picture(item.slug, item.copy, "file.pdf")}" type="application/pdf">Download PDF <span class="small">${size}</span></a></p>`
    : null;
  const unread = html`<p class="sr">The ${unit.toLowerCase()}s are pictures, so a screen reader can't read the words on them.</p>`;
  return (footer) => html`${SKIP}
<div class="visit show">
<header class="show-top">${back}
<h1 dir="auto">${item.title}</h1>
<p class="small">${what}</p></header>
<main class="visit-main" id="main" tabindex="-1">
${isImage || item.pdf || words ? null : unread}
${item.about ? html`<p class="body" dir="auto">${item.about}</p>` : null}
${pdf}
<ol class="show-pages" aria-label="${isImage ? KIND_WORDS.image : `${unit}s`}">
${pages(item, place, words)}
</ol>
</main>
${footer}
</div>`;
}

function linkOrUpdate(item: Exclude<ItemManifest, FileManifest>, place: Place): Message {
  if (item.is === "link")
    return {
      glyph: linkGlyph(item.url),
      tone: "",
      title: item.title,
      text: `This link leads to ${siteOf(item.url)}`,
      address: item.url,
      go: { href: item.url, label: "Open Link", out: true },
    };
  return {
    glyph: GLYPHS.hourglass,
    tone: "warning",
    title: "Being Updated",
    text: `“${item.title}” shows here again once the new version is ready`,
    go:
      item.page === null
        ? { href: "", label: "Try Again" }
        : { href: `${place.origin}/${item.page}`, label: "Back to the Page" },
  };
}

export const renderItem: RenderItem = (item, place, words) =>
  shell(
    {
      title: item.title,
      about: item.is === "link" ? siteOf(item.url) : "",
      path: `/i/${item.slug}`,
      image: item.is === "file" ? cardPicture(place, item.slug, item.copy) : null,
      // An item shared by its link alone is never listed, whatever `search` says.
      search: item.search && item.page !== null,
      report: { item: item.slug },
      body: item.is === "file" ? file(item, place, words) : message(linkOrUpdate(item, place)),
      // The script reads the file's manifest from data.json, as it does for one opened from the list.
      data: item.is === "file" ? { item: item.slug } : null,
    },
    place,
  );

// ---- Nothing to show -----------------------------------------------------------------------------------------------
const NOTICES = {
  /** Never there, private, unclaimed, hidden or taken down: one answer, so nobody learns which. */
  missing: {
    glyph: GLYPHS.gone,
    tone: "",
    title: "This Page Isn't Here",
    text: "Check the address",
  },
  busy: {
    glyph: GLYPHS.clock,
    tone: "warning",
    title: "Back Soon",
    text: "Public pages are paused for now",
  },
  limit: {
    glyph: GLYPHS.hourglass,
    tone: "warning",
    title: "Too Many Tries",
    text: "Wait a minute, then try again",
  },
} as const;
export type Notice = keyof typeof NOTICES;

export function renderNotice(notice: Notice, place: Place): string {
  const words = NOTICES[notice];
  const go =
    notice === "missing"
      ? { href: app(place, "/about"), label: "Go to the Home Page" }
      : { href: "", label: "Try Again" };
  return shell(
    {
      ...{ title: words.title, about: "", path: null, image: null, search: false, report: null },
      body: message({ ...words, go }),
      data: null,
    },
    place,
  );
}
