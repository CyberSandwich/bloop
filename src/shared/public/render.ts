// The visitor's page and item as HTML, one drawing for three readers: the public Worker, the owner's preview and an
// admin's first look. It takes only manifests and a copy's `slideText`, so none of the three can show what the public
// bucket does not hold.
// Every text and address in one is a member's: it reaches the markup through `html`, which escapes whatever it is given.
import { KIND_WORDS } from "../../../public/js/shared/formats.js";
import { sizeLabel } from "../../../public/js/shared/units.js";
import { GLYPHS, type Glyph, SIGN_GLYPHS } from "./glyphs.ts";
import {
  type FileManifest,
  type ItemManifest,
  type PageLine,
  type PageManifest,
  signOf,
  type slideText,
} from "./manifest.ts";

/** Where the HTML will stand, which the three readers differ in. */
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
  constructor(readonly text: string) {}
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
  /** Whether the page has something for the script to do. */
  script: boolean;
}

/** An address of the app, beside its report form. */
const app = (place: Place, path: string): string => new URL(path, place.report).href;

function shell(head: Head, place: Place): string {
  const report = new URL(place.report);
  for (const [name, value] of Object.entries(head.report ?? {})) report.searchParams.set(name, value);
  const footer = html`<footer class="visit-foot small">
<a href="${app(place, "/")}">Made with Bloop</a>
<a href="${report.href}">Report</a>
<a href="${app(place, "/articles/reporting")}">Help</a>
<a href="${app(place, "/terms")}">Terms</a>
<a href="${app(place, "/privacy")}">Privacy</a>
</footer>`;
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
  const optional = [
    ...(head.search ? [] : [html`<meta name="robots" content="noindex">`]),
    ...(head.about ? [html`<meta name="description" content="${head.about}">`] : []),
    ...card,
    ...(head.image === null ? [] : [html`<meta property="og:image" content="${head.image}">`]),
    ...(place.style ? [html`<link rel="icon" href="/favicon.svg" type="image/svg+xml">`] : []),
    ...(place.style ? [html`<link rel="stylesheet" href="${place.style}">`] : []),
    ...(place.script && head.script ? [html`<script type="module" src="${place.script}"></script>`] : []),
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

function row(to: Markup, picture: Markup, name: string, small: string): Markup {
  return html`<li><a class="row fm-row" ${to}><span class="fm-pic">${picture}</span><span class="row-text"><span class="row-name" dir="auto">${name}</span><span class="small">${small}</span></span></a></li>`;
}
const tile = (palette: string, glyph: Glyph): Markup =>
  html`<span class="thumb fm-k fm-k-${palette}">${icon(glyph)}</span>`;

function line(one: PageLine, place: Place): Markup {
  if (one.kind === "link")
    return row(html`href="${one.url}" rel="${OUT}"`, tile("link", linkGlyph(one.url)), one.title, siteOf(one.url));
  const to = html`href="${place.origin}/i/${one.slug}"`;
  if (one.kind === "updating") return row(to, tile("any", GLYPHS.clock), one.title, "Being Updated");
  const picture = html`<img class="thumb" src="${place.picture(one.slug, one.copy, "thumb.webp")}" alt="" width="40" height="40" loading="lazy">`;
  return row(to, picture, one.title, KIND_WORDS[one.kind]);
}

/**
 * Whether the name and the text fit beside a list in a window 760 high: only then do they stand still (visit.css), else
 * they scroll with the page. An estimate, 47 and 28 px a line of at most 420; a wide letter counts twice.
 */
function fits(title: string, about: string): boolean {
  const width = (text: string) => [...text].reduce((sum, one) => sum + ((one.codePointAt(0) ?? 0) > 0x2e7f ? 2 : 1), 0);
  return Math.ceil(width(title) / 12) * 47 + Math.ceil(width(about) / 34) * 28 <= 420;
}

export const renderPage: RenderPage = (page, place) => {
  const title = page.title || page.name;
  const { picture } = page;
  const mark = picture
    ? html`<img class="mark" src="${place.picture(picture.slug, picture.copy, "thumb.webp")}" alt="" width="76" height="76">`
    : html`<span class="mark fm-k fm-k-${MARKS[page.color] ?? "any"}" aria-hidden="true">${page.initials}</span>`;
  const sections = page.sections
    .filter((section) => section.lines.length > 0)
    .map((section, i) => {
      const lines = html`<ul class="list">
${section.lines.map((one) => line(one, place))}
</ul>`;
      if (section.title === null) return html`<section aria-label="Links">${lines}</section>`;
      return html`<section aria-labelledby="h-${i}"><h2 id="h-${i}" dir="auto">${section.title}</h2>
${lines}</section>`;
    });
  const body = (footer: Markup) => html`${SKIP}
<div class="visit">
<header class="visit-who${fits(title, page.about) ? " is-still" : ""}">${mark}
<h1 class="title" dir="auto">${title}</h1>
${page.about ? html`<p class="body" dir="auto">${page.about}</p>` : null}</header>
<main class="visit-main" id="main" tabindex="-1">
${sections.length > 0 ? sections : html`<p class="body">Nothing here yet</p>`}
</main>
${footer}
</div>`;
  return shell(
    {
      title,
      about: page.about,
      path: `/${page.name}`,
      image: picture && cardPicture(place, picture.slug, picture.copy),
      search: page.search,
      report: { page: page.id, from: page.name },
      body,
      script: false,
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
<main class="column msg" id="main" data-tone="${tone}"><div class="msg-face"><span class="msg-tile" aria-hidden="true">${icon(glyph)}</span>
<h1 dir="auto">${title}</h1>
<p class="body">${text}</p>
${address === undefined ? null : html`<p class="small visit-url">${address}</p>`}</div>
<div class="actions"><a class="btn primary" href="${go.href}"${go.out ? html` rel="${OUT}"` : null}>${go.label}</a></div></main>
${footer}
</div>`;

// ---- One item -------------------------------------------------------------------------------------------------------
/** The width a browser without `srcset` gets: enough to read, not the largest. */
const READABLE = 1000;
/** A page's picture in the rail is 168 px wide or less. */
const RAIL_WIDTH = 480;
/** How wide a page is drawn, by its shape (visit.css, `.wide` and `.tall`), so the browser takes no larger picture. */
const SIZES = { wide: "(min-width: 1000px) calc(100vw - 240px), 100vw", tall: "min(100vw, 860px)" };
const shapeOf = ({ w, h }: { w: number; h: number }): keyof typeof SIZES => (w >= h ? "wide" : "tall");
/** Widest first. A slide fits the window by its height, which takes its shape before it has loaded: the nearest one here
 * that is not wider (visit.css, `--ratio`). */
const RATIOS = { "is-16x9": 16 / 9, "is-16x10": 16 / 10, "is-3x2": 3 / 2, "is-a4": 1.41, "is-4x3": 4 / 3 };
function classOf(size: { w: number; h: number }): string {
  if (shapeOf(size) === "tall") return "tall";
  const near = Object.entries(RATIOS).find(([, ratio]) => size.w / size.h >= ratio - 0.01);
  return near ? `wide ${near[0]}` : "wide";
}

/** A page's words for a screen reader (`.sr`), each line a paragraph. An address in them never becomes a link. */
function wordsOn(page: SlideText["pages"][number] | undefined, unit: string): Markup {
  const lines = (page?.text ?? "").split(/\r\n?|\n/).filter((one) => one.trim());
  return html`<div class="sr">
${lines.length > 0 ? lines.map((one) => html`<p dir="auto">${one}</p>`) : html`<p>No text on this ${unit}</p>`}
${page?.cut ? html`<p>The text goes on, it is cut here</p>` : null}
</div>`;
}

/** The pages, or the one image, and the rail of small ones beside them. */
function pages(item: FileManifest, place: Place, words: SlideText | null): { list: Markup; rail: Markup | null } {
  if (item.image.length > 0) {
    const widths = [...item.image].sort((a, b) => a - b);
    const address = (w: number) => place.picture(item.slug, item.copy, `image-${w}.jpg`);
    const all = widths.map((w) => `${address(w)} ${w}w`).join(", ");
    const only = html`<li><img class="photo" src="${address(widths[0] as number)}" srcset="${all}" sizes="100vw" alt="${item.title}"></li>`;
    return { list: only, rail: null };
  }
  const widths = Object.keys(item.packs)
    .map(Number)
    .sort((a, b) => a - b);
  const unit = unitOf(item);
  const byPage = new Map(words?.pages.map((page) => [page.n, page]));
  const address = (i: number, w: number) => place.picture(item.slug, item.copy, `p/${i + 1}-${w}.webp`);
  const drawn = item.pages.map((size, i) => {
    const there = widths.filter((w) => item.packs[w]?.[i]);
    const small = there.find((w) => w >= RAIL_WIDTH) ?? there.at(-1);
    const thumb =
      small === undefined
        ? null
        : html`<img class="thumb" src="${address(i, small)}" alt="" width="${size.w}" height="${size.h}" loading="lazy">`;
    const inRail = html`<li><a class="row" href="#p-${i + 1}">${thumb}<span class="small"><span class="sr">${unit} </span>${i + 1}</span></a></li>`;

    const text = words && wordsOn(byPage.get(i + 1), unit.toLowerCase());
    const plain = there.find((w) => w >= READABLE) ?? there.at(-1);
    if (plain === undefined)
      return { inRail, inList: html`<li id="p-${i + 1}"><p>${unit} ${i + 1} can't be shown.</p>${text}</li>` };
    const all = there.map((w) => `${address(i, w)} ${w}w`).join(", ");
    const kind = shapeOf(size);
    const picture = html`<img class="${classOf(size)}" src="${address(i, plain)}" srcset="${all}" sizes="${SIZES[kind]}" width="${size.w}" height="${size.h}" alt="${unit} ${i + 1} of ${item.pages.length}" loading="${i === 0 ? "eager" : "lazy"}">`;
    return { inRail, inList: html`<li id="p-${i + 1}">${picture}${text}</li>` };
  });
  const rail = html`<nav class="show-rail" aria-label="${unit}s"><ol class="list">
${drawn.map((one) => one.inRail)}
</ol></nav>`;
  return { list: html`${drawn.map((one) => one.inList)}`, rail: drawn.length > 1 ? rail : null };
}

const unitOf = (item: FileManifest): "Slide" | "Page" => (item.kind === "deck" ? "Slide" : "Page");

/** The bar under the pages. What only the script can do is hidden, so nobody without it meets a dead button. */
function controls(item: FileManifest, place: Place): Markup {
  const [count, unit] = [item.pages.length, unitOf(item)];
  const step = (by: -1 | 1, word: string, glyph: Glyph) =>
    html`<button class="framed square" type="button" hidden data-script data-step="${by}" aria-label="${word} ${unit}">${icon(glyph, true)}</button>`;
  const paging = html`<span class="dots" role="status" hidden data-script data-unit="${unit}"><span aria-hidden="true">1 / ${count}</span><span class="sr">${unit} 1 of ${count}</span></span>
${step(-1, "Previous", GLYPHS.previous)}
${step(1, "Next", GLYPHS.next)}`;
  const size = item.pdfBytes === null ? null : html` <span class="small">${sizeLabel(item.pdfBytes)}</span>`;
  const pdf = html`<a class="framed" href="${place.picture(item.slug, item.copy, "file.pdf")}" type="application/pdf">Open PDF${size}</a>`;
  return html`<div class="fm-controls glass"${item.pdf ? null : html` hidden data-script`}>
${count > 1 ? paging : null}
<button class="framed" type="button" hidden data-script data-full>Full Screen</button>
${item.pdf ? pdf : null}
</div>`;
}

function file(item: FileManifest, place: Place, given: SlideText | null): (footer: Markup) => Markup {
  const words = item.text ? given : null;
  const { list, rail } = pages(item, place, words);
  const [count, unit] = [item.pages.length, unitOf(item)];
  const isImage = item.image.length > 0;
  const what = isImage ? KIND_WORDS[item.kind] : `${count} ${unit}${count === 1 ? "" : "s"}`;
  const back = html`<a class="framed" href="${place.origin}/${item.page}">${icon(GLYPHS.back, true)}${item.page}</a>`;
  const unread = html`<p class="sr">The ${unit.toLowerCase()}s are pictures, so a screen reader can't read the words on them.</p>`;
  return (footer) => html`${SKIP}
<div class="show${rail ? " has-rail" : ""}">
<header class="show-top">${item.page === null ? null : back}
<h1 dir="auto">${item.title}</h1>
<p class="small">${what}</p></header>
${rail}
<main class="show-main" id="main" tabindex="-1">
${isImage || item.pdf || words ? null : unread}
${item.about ? html`<p class="body show-about" dir="auto">${item.about}</p>` : null}
<ol class="show-pages" tabindex="0" aria-label="${isImage ? KIND_WORDS.image : `${unit}s`}">
${list}
</ol>
${controls(item, place)}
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
      script: item.is === "file",
    },
    place,
  );

// ---- Nothing to show -----------------------------------------------------------------------------------------------
const NOTICES = {
  /** Never there, hidden or taken down: one answer, so nobody learns which. */
  missing: {
    glyph: GLYPHS.gone,
    tone: "",
    title: "This Page Isn't Here",
    text: "Check the address, or ask the person who gave it to you",
  },
  busy: {
    glyph: GLYPHS.clock,
    tone: "warning",
    title: "Back Soon",
    text: "Public pages are paused for now, try again later",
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
    notice === "missing" ? { href: app(place, "/"), label: "Go to the Home Page" } : { href: "", label: "Try Again" };
  return shell(
    {
      ...{ title: words.title, about: "", path: null, image: null, search: false, report: null },
      body: message({ ...words, go }),
      script: false,
    },
    place,
  );
}
