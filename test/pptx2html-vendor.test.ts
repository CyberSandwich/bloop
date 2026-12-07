// The patches in tools/pptx2html-patches.mjs, proved on the vendored converter's output with a hand-built deck. The
// payloads are the ones the two source reviews found. XML text in the options is written as is, so entities decode.
import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildZip } from "./zip-builder";

const folder = readdirSync("public/js/vendor").find((name) => name.startsWith("pptx2html-"));
const { convert } = (await import(/* @vite-ignore */ `../public/js/vendor/${folder}/pptx2html.js`)) as {
  convert: (data: Uint8Array, options: { player: boolean; mediaUrl?: (() => string) | undefined }) => { html: string };
};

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
  const pic = pictureType ? picture("rId3") : pictureLink ? picture("rId4") : "";
  return buildZip([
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
        `<Relationship Id="rId2" Type="${REL}/hyperlink" Target="${url}" TargetMode="External"/><Relationship Id="rId3" Type="${REL}/image" Target="../media/i.bin"/><Relationship Id="rId5" Type="${REL}/vmlDrawing" Target="../drawings/vmlDrawing1.vml"/>${pictureLink ? `<Relationship Id="rId4" Type="${REL}/image" Target="${pictureLink}" TargetMode="External"/>` : ""}`,
      ),
    },
  ]);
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
    ["a leading space", " javascript:alert(1)"],
    ["a tab inside the scheme", "java&#9;script:alert(1)"],
    ["a newline inside the scheme", "jav&#10;ascript:alert(1)"],
    ["mixed case", "JaVaScRiPt:alert(1)"],
    ["a data url", "data:text/html,x"],
    ["a file url", "file:///etc/passwd"],
    ["a relative path", "../x"],
  ])("links with %s become #", (_name, url) => {
    expect(hrefs(html({ url }))).toEqual(["#", "#"]);
  });

  it.each([
    ["https://example.com/a?b=1&amp;c=2", "https://example.com/a?b=1&amp;c=2"],
    ["mailto:a@example.com", "mailto:a@example.com"],
  ])("a %s link stays", (url, shown) => {
    expect(hrefs(html({ url }))).toEqual([shown, shown]);
  });

  it("a font name cannot end the style element or the rule", () => {
    const typeface =
      "x&lt;/style&gt;&lt;meta http-equiv=refresh content=&quot;0;url=//evil.example&quot;&gt;{};\\&#10;y";
    const page = html({ typeface });
    expect(page).not.toContain("<meta http-equiv");
    expect(page.split("</style>").length).toBe(html().split("</style>").length);
    expect(page).toContain('font-family:"xstylemeta http-equivrefresh content0urlevil.exampley"');
  });

  it("a font name keeps its letters in any script", () => {
    expect(html({ typeface: "微軟正黑體 Light_2" })).toContain('font-family:"微軟正黑體 Light_2"');
  });

  it("a font name keeps combining marks", () => {
    expect(html({ typeface: "मंगल" })).toContain('font-family:"मंगल"');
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

  it("a media type with parameters keeps its type and drops the parameters", () => {
    const page = html({ pictureType: "image/foo;charset=utf-8" });
    expect(page).toContain("data:image/foo;base64,");
    expect(page).not.toContain("image/foo;charset");
  });

  it.each([
    ["a quote that ends url()", "x');background:url(https://evil.example/y"],
    ["a remote url", "https://evil.example/y.png"],
    ["a data url of a bad type", "data:image/x'y;base64,AAAA"],
  ])("a mediaUrl result with %s is dropped", (_name, bad) => {
    expect(html({ pictureType: "image/png" }, () => bad)).not.toContain("evil.example");
    expect(html({ pictureType: "image/png" }, () => bad)).not.toMatch(/x(&#39;|')y/);
  });

  it.each(["blob:https://app.example/1234-abcd", "data:image/png;base64,AAAA"])(
    "a mediaUrl result %s stays",
    (good) => {
      expect(html({ pictureType: "image/png" }, () => good)).toContain(good);
    },
  );

  it.each(["https://evil.example/x.png", "//evil.example/x.png", "file:///etc/passwd"])(
    "a picture linked from %s is dropped",
    (pictureLink) => {
      expect(html({ pictureLink })).not.toMatch(/evil\.example|etc\/passwd/);
    },
  );
});
