// The patches in tools/pptx2html-patches.mjs, proved on the vendored converter's output with a hand-built deck. The
// payloads are the ones the two source reviews found. XML text in the options is written as is, so entities decode.
import { readdirSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { type BuiltEntry, buildZip } from "./zip-builder";

const folder = readdirSync("public/js/vendor").find((name) => name.startsWith("pptx2html-"));
const { convert } = (await import(/* @vite-ignore */ `../public/js/vendor/${folder}/pptx2html.js`)) as {
  convert: (data: Uint8Array, options: { player: boolean; mediaUrl?: (() => string) | undefined }) => { html: string };
};

const { check } = await import(/* @vite-ignore */ `${import.meta.dirname}/../public/js/core/steps.js`);
const { pictures } = await import(/* @vite-ignore */ `${import.meta.dirname}/../public/js/player/frame.js`);

const NS =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const rels = (items: string) =>
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items}</Relationships>`;
const xfrm = '<a:xfrm><a:off x="0" y="0"/><a:ext cx="3000000" cy="1000000"/></a:xfrm>';

interface Options {
  /** hyperlink target, on a text run and on a shape */
  url?: string;
  /** embedded font name */
  typeface?: string;
  /** cNvPr id of the first shape */
  id?: string;
  /** a picture whose bytes are unknown, with this content type */
  pictureType?: string;
  /** a picture linked from this URL */
  pictureLink?: string;
  /** font name on the text run of the second shape (plain text) */
  runFont?: string;
  /** spid of an ActiveX control with a preview picture (plain text) */
  controlId?: string;
  /** a second picture, from ppt/media/j.bin */
  secondPicture?: boolean;
  /** changes the zip's entries before it is built */
  zip?: (entries: BuiltEntry[]) => BuiltEntry[];
}

const attr = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function deck({
  url = "https://example.com/",
  typeface = "Calibri",
  id = "2",
  pictureType,
  pictureLink,
  runFont,
  controlId,
  secondPicture,
  zip = (entries) => entries,
}: Options = {}) {
  const link = '<a:hlinkClick r:id="rId2"/>';
  const font = runFont === undefined ? "" : `<a:latin typeface="${attr(runFont)}"/>`;
  const controls =
    controlId === undefined
      ? ""
      : `<p:controls><p:control spid="${attr(controlId)}" name="c" imgW="95250" imgH="95250"/></p:controls>`;
  const shape = (n: string, host: string, run: string) =>
    `<p:sp><p:nvSpPr><p:cNvPr id="${n}" name="s">${host}</p:cNvPr><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr>${run}</a:rPr><a:t>x</a:t></a:r></a:p></p:txBody></p:sp>`;
  const picture = (embed: string) =>
    `<p:pic><p:nvPicPr><p:cNvPr id="9" name="p"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${embed}"/></p:blipFill><p:spPr>${xfrm}</p:spPr></p:pic>`;
  const pic =
    (pictureType ? picture("rId3") : pictureLink ? picture("rId4") : "") + (secondPicture ? picture("rId6") : "");
  const entries: BuiltEntry[] = [
    {
      name: "[Content_Types].xml",
      data: `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${pictureType ? `<Override PartName="/ppt/media/i.bin" ContentType="${pictureType}"/>` : ""}</Types>`,
    },
    {
      name: "_rels/.rels",
      data: rels(`<Relationship Id="rId1" Type="${REL}/officeDocument" Target="ppt/presentation.xml"/>`),
    },
    {
      name: "ppt/presentation.xml",
      data: `<p:presentation ${NS}><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/><p:embeddedFontLst><p:embeddedFont><p:font typeface="${typeface}"/><p:regular r:id="rId2"/></p:embeddedFont></p:embeddedFontLst></p:presentation>`,
    },
    {
      name: "ppt/_rels/presentation.xml.rels",
      data: rels(
        `<Relationship Id="rId1" Type="${REL}/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="${REL}/font" Target="fonts/font1.fntdata"/>`,
      ),
    },
    { name: "ppt/fonts/font1.fntdata", data: new Uint8Array([0, 1, 0, 0, 0, 0, 0, 0]) },
    { name: "ppt/media/i.bin", data: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]) },
    { name: "ppt/media/j.bin", data: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]) },
    {
      name: "ppt/slides/slide1.xml",
      data: `<p:sld ${NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shape(id, link, "")}${shape("3", "", link + font)}${pic}</p:spTree>${controls}</p:cSld></p:sld>`,
    },
    {
      name: "ppt/drawings/vmlDrawing1.vml",
      data: `<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"><v:shape id="${controlId ?? ""}" style="left:0px;top:0px;width:50px;height:50px"><v:imagedata o:relid="rId1"/></v:shape></xml>`,
    },
    {
      name: "ppt/drawings/_rels/vmlDrawing1.vml.rels",
      data: rels(`<Relationship Id="rId1" Type="${REL}/image" Target="../media/i.bin"/>`),
    },
    {
      name: "ppt/slides/_rels/slide1.xml.rels",
      data: rels(
        `<Relationship Id="rId2" Type="${REL}/hyperlink" Target="${url}" TargetMode="External"/><Relationship Id="rId3" Type="${REL}/image" Target="../media/i.bin"/><Relationship Id="rId6" Type="${REL}/image" Target="../media/j.bin"/><Relationship Id="rId5" Type="${REL}/vmlDrawing" Target="../drawings/vmlDrawing1.vml"/>${pictureLink ? `<Relationship Id="rId4" Type="${REL}/image" Target="${pictureLink}" TargetMode="External"/>` : ""}`,
      ),
    },
  ];
  return buildZip(zip(entries));
}

const html = (options?: Options, mediaUrl?: () => string) => convert(deck(options), { player: false, mediaUrl }).html;

const hrefs = (page: string) => [...page.matchAll(/ href="([^"]*)"/g)].map((m) => m[1]);

describe("vendored pptx2html patches", () => {
  it("builds the hand-made deck", () => {
    const page = html();
    expect(hrefs(page)).toEqual(["https://example.com/", "https://example.com/"]);
    expect(page).toContain('font-family:"Calibri"');
    expect(page).toContain('id="s0-s-2-');
  });

  it.each([
    ["a tab inside the scheme", "java&#9;script:alert(1)"],
    ["a data url", "data:text/html,x"],
  ])("links with %s become #", (_name, url) => {
    expect(hrefs(html({ url }))).toEqual(["#", "#"]);
  });

  it("a font name cannot end the style element or the rule", () => {
    const typeface =
      "x&lt;/style&gt;&lt;meta http-equiv=refresh content=&quot;0;url=//evil.example&quot;&gt;{};\\&#10;y";
    const page = html({ typeface });
    expect(page).not.toContain("<meta http-equiv");
    expect(page.split("</style>").length).toBe(html().split("</style>").length);
    expect(page).toContain('font-family:"xstylemeta http-equivrefresh content0urlevil.exampley"');
  });

  it("a run font name cannot end the CSS string in the style attribute", () => {
    const page = html({ runFont: "a\nb'c<d" });
    expect(page).not.toMatch(/font-family:[^;"}]*\n/);
    expect(page).toContain("font-family:'abcd'");
  });

  it("an ActiveX control id cannot break out of the id attribute", () => {
    const page = html({ controlId: "1'><iframe src=x>" });
    expect(page).not.toContain("<iframe");
    expect(page).toContain('id="s0-s-1iframesrcx-');
  });

  it("a shape id cannot break out of the id attribute", () => {
    const page = html({ id: "1&quot;&gt;&lt;iframe src=https://evil.example&gt;" });
    expect(page).not.toContain("<iframe");
    expect(page).toContain('id="s0-s-1iframesrchttpsevilexample-');
  });

  it("a media type cannot break out of the data url", () => {
    const page = html({ pictureType: "x&quot;&gt;&lt;iframe src=//evil.example&gt;" });
    expect(page).not.toContain("<iframe");
    expect(page).not.toContain("evil.example");
  });

  it.each([
    ["a quote that ends url()", "x');background:url(https://evil.example/y"],
    ["a data url of a bad type", "data:image/x'y;base64,AAAA"],
  ])("a mediaUrl result with %s is dropped", (_name, bad) => {
    expect(html({ pictureType: "image/png" }, () => bad)).not.toContain("evil.example");
    expect(html({ pictureType: "image/png" }, () => bad)).not.toMatch(/x(&#39;|')y/);
  });

  const deflated =
    (declare: Record<string, number> = {}) =>
    (entries: BuiltEntry[]) =>
      entries.map((e) => ({
        ...e,
        method: 8 as const,
        ...(e.name in declare ? { declaredUncompressed: declare[e.name] } : {}),
      }));
  const MIB = 1024 * 1024;

  it("an entry that inflates past its declared size throws", () => {
    expect(() => html({ zip: deflated({ "ppt/presentation.xml": 10 }) })).toThrow(/larger than its declared size/);
  });

  it("entries whose declared sizes total over 512 MiB throw", () => {
    // One entry declaring more than that throws before it allocates.
    expect(() => html({ zip: deflated({ "ppt/presentation.xml": 600 * MIB }) })).toThrow(/over the limit/);
    const zip = deflated({ "ppt/presentation.xml": 260 * MIB, "ppt/_rels/presentation.xml.rels": 260 * MIB });
    expect(() => html({ zip })).toThrow(/over the limit/);
  });

  describe("a deflate TIFF picture", () => {
    const base = { 256: [2], 257: [2], 258: [8], 259: [32946], 262: [1], 277: [1], 278: [2] } as Record<
      number,
      number[]
    >;
    const strip = (bytes: Uint8Array) => new Uint8Array(deflateSync(bytes));

    /** Little-endian TIFF; `listed` offsets all point at the given strips in turn. */
    function tiff(fields: Record<number, number[]>, strips: Uint8Array[], listed = strips.length): Uint8Array {
      const tags = Object.keys({ ...fields, 273: 0, 279: 0 })
        .map(Number)
        .sort((a, b) => a - b);
      const ifdEnd = 8 + 2 + tags.length * 12 + 4;
      const arrays = listed > 1 ? 2 * listed * 4 : 0;
      const starts: number[] = [];
      let at = ifdEnd + arrays;
      for (const s of strips) {
        starts.push(at);
        at += s.length;
      }
      const out = new Uint8Array(at);
      const v = new DataView(out.buffer);
      v.setUint16(0, 0x4949, true);
      v.setUint16(2, 42, true);
      v.setUint32(4, 8, true);
      v.setUint16(8, tags.length, true);
      const offsets = Array.from({ length: listed }, (_, k) => starts[k % strips.length] as number);
      const counts = Array.from({ length: listed }, (_, k) => (strips[k % strips.length] as Uint8Array).length);
      const all: Record<number, number[]> = { ...fields, 273: offsets, 279: counts };
      let array = ifdEnd;
      tags.forEach((tag, i) => {
        const values = all[tag] as number[];
        const e = 10 + i * 12;
        v.setUint16(e, tag, true);
        v.setUint16(e + 2, 4, true);
        v.setUint32(e + 4, values.length, true);
        if (values.length === 1) v.setUint32(e + 8, values[0] as number, true);
        else {
          v.setUint32(e + 8, array, true);
          for (const x of values) {
            v.setUint32(array, x, true);
            array += 4;
          }
        }
      });
      for (const [i, s] of strips.entries()) out.set(s, starts[i] as number);
      return out;
    }

    const withTiff = (bytes: Uint8Array) =>
      html({
        pictureType: "image/tiff",
        zip: (entries) => entries.map((e) => (e.name === "ppt/media/i.bin" ? { ...e, data: bytes } : e)),
      });

    it("refuses a strip that inflates past its own size", () => {
      // The control: a sound one decodes.
      expect(withTiff(tiff(base, [strip(new Uint8Array([1, 2, 3, 4]))]))).toContain("data:image/png;base64,");
      expect(withTiff(tiff(base, [strip(new Uint8Array(1 << 20))]))).not.toContain("data:image/png;base64,");
      // More strips than the image needs.
      const many = tiff(base, [strip(new Uint8Array([1, 2, 3, 4]))], 1000);
      expect(withTiff(many)).not.toContain("data:image/png;base64,");
      // An image of more than 32M pixels.
      const huge = { ...base, 256: [6000], 257: [6000], 278: [6000] };
      expect(withTiff(tiff(huge, [strip(new Uint8Array(1024))]))).not.toContain("data:image/png;base64,");
    });
  });

  it.each([
    [16, 2],
    [15, 1],
  ])(
    "ANIM-06 the frame's picture addresses reach the markup, and a deck's pictures share one size limit: %i bytes",
    (max, shown) => {
      let made = 0;
      const win = { Blob, URL: { createObjectURL: () => `blob:null/${++made}` }, addEventListener() {} };
      // An 8-byte picture in two places, each with an address of its own.
      const bytes = deck({
        pictureType: "image/png",
        secondPicture: true,
        zip: (entries) =>
          entries.map((e) =>
            e.name.endsWith("slide1.xml.rels") ? { ...e, data: String(e.data).replace("j.bin", "I.bin") } : e,
          ),
      });
      const out = convert(bytes, { player: false, mediaUrl: pictures(win, max) }) as unknown as {
        html: string;
        diagnostics: unknown[];
      };
      expect(new Set(out.html.match(/blob:null\/\d/g)).size).toBe(shown);
      expect(JSON.stringify(out.diagnostics).includes("pictures")).toBe(shown < 2);
    },
  );

  it.each(["https://evil.example/x.png", "//evil.example/x.png", "file:///etc/passwd"])(
    "a picture linked from %s is dropped",
    (pictureLink) => {
      expect(html({ pictureLink })).not.toMatch(/evil\.example|etc\/passwd/);
    },
  );

  const tgt = (inner = "") => `<p:tgtEl><p:spTgt spid="2">${inner}</p:spTgt></p:tgtEl>`;
  const set = (inner?: string) => `<p:set><p:cBhvr><p:cTn dur="1"/>${tgt(inner)}</p:cBhvr></p:set>`;
  const path = `<p:animMotion path="M 0 0${" L 0.1 0.1".repeat(1000)}"><p:cBhvr><p:cTn dur="1"/>${tgt()}</p:cBhvr></p:animMotion>`;

  /** The deck with one click whose group holds `tree`, converted: its main sequence and the converter's diagnostics. */
  function animated(tree: string) {
    const timing = `<p:timing><p:tnLst><p:par><p:cTn><p:childTnLst><p:seq><p:cTn nodeType="mainSeq"><p:childTnLst><p:par><p:cTn><p:childTnLst>${tree}</p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:seq></p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>`;
    const bytes = deck({
      zip: (entries) =>
        entries.map((e) =>
          e.name === "ppt/slides/slide1.xml"
            ? { ...e, data: String(e.data).replace("</p:sld>", `${timing}</p:sld>`) }
            : e,
        ),
    });
    const out = convert(bytes, { player: false }) as unknown as { html: string; diagnostics: unknown[] };
    const data = JSON.parse(/id="pp-data">(.*?)<\/script>/s.exec(out.html)?.[1] ?? "{}");
    return { main: data.slides[0].timing?.main ?? [], diagnostics: out.diagnostics };
  }

  it.each([
    ["10 nested repeats", 10, set(), { ok: true }],
    ["30 nested repeats", 30, set(), { ok: false, reason: "diagnostics" }],
    ["10 nested repeats around a long motion path", 10, path, { ok: false, reason: "diagnostics" }],
  ])("a slide's animation is read within a bound: %s", (_name, levels, leaf, verdict) => {
    let tree = leaf;
    for (let i = 0; i < levels; i++)
      tree = `<p:par><p:cTn repeatCount="2000"><p:childTnLst>${tree}</p:childTnLst></p:cTn></p:par>`;
    const { main, diagnostics } = animated(tree);
    const player = { slides: 1, steps: [main.length], diagnostics: diagnostics.length };
    expect(check([{ clicks: 1 }], player)).toMatchObject(verdict);
  });

  it("a paragraph range is read within a bound", () => {
    const { main } = animated(set('<p:txEl><p:pRg st="0" end="4999"/></p:txEl>'));
    expect(main[0].behaviours[0].keys).toHaveLength(1000);
  });
});
