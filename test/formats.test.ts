// The one format table (public/js/shared/formats.js) read through every consumer: the converter's kind, the viewer,
// the preview tier and the tick rule, and through the live routes, each present route end to end.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { EXTS, FORMATS, presentable, previewTier } from "../public/js/shared/formats.js";
import { typeOfName } from "../public/js/shared/names.js";
import { KIND_BY_EXT } from "../src/worker/convert/contract.ts";
import { kindOf } from "../src/worker/items.ts";
import { api, call, cookie, d1, type Links, member, screenSocket, type View } from "./harness.ts";
import {
  approveAs,
  fetchOnLibrary,
  type LibraryFile,
  libraryFile,
  linkUrl,
  listed,
  pairedMember,
} from "./library-live.ts";

type Tier = "inline" | "pages" | "thumb-only";
type TableRow = [
  ext: string,
  convert: string | null,
  show: string,
  glyph: string,
  mime: string,
  before: [tier: Tier, tick: boolean],
  after: [tier: Tier, tick: boolean],
];
const OOXML = "application/vnd.openxmlformats-officedocument";
const ODF = "application/vnd.oasis.opendocument";
// biome-ignore format: one format per line
const TABLE: TableRow[] = [
  ["pptx", "deck", "deck", "deck", `${OOXML}.presentationml.presentation`, ["thumb-only", true], ["pages", true]],
  ["ppsx", "deck", "deck", "deck", `${OOXML}.presentationml.slideshow`, ["thumb-only", false], ["pages", true]],
  ["ppt", "deck", "deck", "deck", "application/vnd.ms-powerpoint", ["thumb-only", false], ["pages", true]],
  ["pps", "deck", "deck", "deck", "application/vnd.ms-powerpoint", ["thumb-only", false], ["pages", true]],
  ["odp", "deck", "deck", "deck", `${ODF}.presentation`, ["thumb-only", false], ["pages", true]],
  ["pdf", "pdf", "pdf", "document", "application/pdf", ["thumb-only", true], ["pages", true]],
  ["docx", "doc", "deck", "document", `${OOXML}.wordprocessingml.document`, ["thumb-only", false], ["pages", true]],
  ["doc", "doc", "deck", "document", "application/msword", ["thumb-only", false], ["pages", true]],
  ["odt", "doc", "deck", "document", `${ODF}.text`, ["thumb-only", false], ["pages", true]],
  ["rtf", "doc", "deck", "document", "application/rtf", ["thumb-only", false], ["pages", true]],
  ["txt", "text", "deck", "document", "text/plain; charset=utf-8", ["inline", false], ["inline", true]],
  ["md", "text", "deck", "document", "text/markdown; charset=utf-8", ["inline", false], ["inline", true]],
  ["xlsx", "sheet", "deck", "sheet", `${OOXML}.spreadsheetml.sheet`, ["thumb-only", false], ["pages", true]],
  ["xls", "sheet", "deck", "sheet", "application/vnd.ms-excel", ["thumb-only", false], ["pages", true]],
  ["ods", "sheet", "deck", "sheet", `${ODF}.spreadsheet`, ["thumb-only", false], ["pages", true]],
  ["csv", "text", "deck", "sheet", "text/csv; charset=utf-8", ["inline", false], ["inline", true]],
  ["jpg", "image", "image", "image", "image/jpeg", ["inline", true], ["inline", true]],
  ["jpeg", "image", "image", "image", "image/jpeg", ["inline", true], ["inline", true]],
  ["png", "image", "image", "image", "image/png", ["inline", true], ["inline", true]],
  ["gif", "image", "image", "image", "image/gif", ["thumb-only", false], ["inline", true]],
  ["webp", "image", "image", "image", "image/webp", ["thumb-only", false], ["inline", true]],
  ["heic", "image", "image", "image", "image/heic", ["thumb-only", false], ["inline", true]],
  ["heif", "image", "image", "image", "image/heif", ["thumb-only", false], ["inline", true]],
  ["mp4", "video", "video", "video", "video/mp4", ["inline", true], ["inline", true]],
  ["mov", "video", "video", "video", "video/mp4", ["inline", true], ["inline", true]],
  ["m4v", "video", "video", "video", "video/mp4", ["thumb-only", false], ["inline", true]],
  ["webm", "video", "video", "video", "video/webm", ["thumb-only", false], ["inline", true]],
];

describe("the format table", () => {
  it("DROP-14 names exactly the accepted types: no pptm, no Keynote, Pages or Numbers", () => {
    expect([...EXTS].sort()).toEqual(TABLE.map(([ext]) => ext).sort());
  });

  it.each(TABLE)(
    "LIB-14 .%s converts as %s, shows as %s, draws %s, is served as %s",
    (ext, convert, show, glyph, mime, before, after) => {
      if (!(ext in FORMATS)) throw new Error(`not in the table: ${ext}`);
      const e = ext as keyof typeof FORMATS;
      expect(KIND_BY_EXT[e as keyof typeof KIND_BY_EXT] ?? null).toBe(convert);
      expect(kindOf(ext)).toBe(show);
      expect([FORMATS[e].glyph, FORMATS[e].mime]).toEqual([glyph, mime]);
      expect([previewTier(e, false), presentable(e, false)]).toEqual(before);
      expect([previewTier(e, true), presentable(e, true)]).toEqual(after);
    },
  );
});

/** What a finished conversion stored for `file`: the named objects under `d/` and a done `derived` row listing them. */
async function convertedTo(userId: string, file: LibraryFile, bodies: Record<string, string>): Promise<void> {
  const prefix = `u/${userId}/${file.id}/v1`;
  await Promise.all(Object.entries(bodies).map(([rel, body]) => env.LIBRARY.put(`${prefix}/d/${rel}`, body)));
  const outputs = JSON.stringify({
    v: 1,
    groups: { slides: false, pdf: "doc.pdf" in bodies, notes: false, media: false, image: false },
    total: 1,
    rendered: 1,
    files: Object.entries(bodies).map(([path, body]) => ({ path, size: body.length, sha256: "a".repeat(64) })),
    packs: {},
  });
  await d1(
    `INSERT INTO derived (file_id, version, owner_kind, status, pages, has_notes, has_motion, fonts_missing, outputs, bytes, attempts, run_id, created_at, updated_at)
     VALUES (?1, 1, 'library', 'done', 1, 0, 0, '[]', ?2, 1, 0, 'seeded', 1, 1)`,
    file.id,
    outputs,
  );
}

const ORIGINAL = "the original";
/** A served body as text, whatever type it is served as. */
const textOf = async (res: Response) => new TextDecoder().decode(await res.arrayBuffer());
/** What each present route's conversion stores, and what the screen's first link serves from it. */
const RENDITIONS: Record<string, Record<string, string>> = {
  native: { "t.webp": "thumb" },
  pages: { "doc.pdf": "the pages", "t.webp": "thumb" },
  image: { "i/1920.jpg": "the jpeg", "t.webp": "thumb" },
  video: { "m/0.mp4": "the encode", "t.webp": "thumb" },
};

type RouteRow = [ext: string, link: keyof Links, type: string, body: string];
// biome-ignore format: one format per line
const ROUTES: RouteRow[] = [
  ["pptx", "protocol", `${OOXML}.presentationml.presentation`, ORIGINAL],
  ["pdf", "pdf", "application/pdf", ORIGINAL],
  ["jpg", "view", "image/jpeg", ORIGINAL],
  ["mov", "view", "video/mp4", ORIGINAL],
  ["docx", "pdf", "application/pdf", "the pages"],
  ["txt", "pdf", "application/pdf", "the pages"],
  ["heic", "view", "image/jpeg", "the jpeg"],
  ["webm", "view", "video/mp4", "the encode"],
];

describe("each present route on a live screen", () => {
  it.each(ROUTES)(
    "LIB-14 a ticked .%s is listed only once presentable, and its first link (%s) serves %s from the right object",
    async (ext, link, type, body) => {
      const { m, scr, pid } = await pairedMember();
      const file = await libraryFile(m.id, { ext, name: `Talk.${ext}`, selected_at: 1 }, ORIGINAL);
      const ids = async () => ((await listed(pid, m.sid)).body.items ?? []).map((i) => i.id);
      const route = FORMATS[ext as keyof typeof FORMATS].present;
      expect(await ids()).toEqual(route === "native" ? [file.ref] : []);
      await convertedTo(m.id, file, RENDITIONS[route] ?? {});
      expect(await ids()).toEqual([file.ref]);
      expect((await approveAs(pid, m.sid, [file.ref])).status).toBe(200);
      const minted = await api<{ links: Links }>("/api/screen/link", {
        body: { purpose: "protocol", item: 0 },
        auth: scr.sid,
      });
      const url = (minted.body.links[link] ?? "").replace("ms-powerpoint:ofv|u|", "");
      const res = await fetchOnLibrary(url);
      expect([res.status, res.headers.get("Content-Type"), await textOf(res)]).toEqual([200, type, body]);
    },
  );

  /** A ticked heic, converted and approved on a live screen, its view link, and how a link answers. */
  async function approvedHeic(ext = "heic") {
    const { m, scr, pid } = await pairedMember();
    const file = await libraryFile(m.id, { ext, name: `Photo.${ext}` }, ORIGINAL);
    await convertedTo(m.id, file, RENDITIONS.image ?? {});
    await listed(pid, m.sid);
    expect((await approveAs(pid, m.sid, [file.ref])).status).toBe(200);
    const minted = await api<{ links: Links }>("/api/screen/link", {
      body: { purpose: "protocol", item: 0 },
      auth: scr.sid,
    });
    const served = async (url: string) => {
      const res = await fetchOnLibrary(url);
      return [res.status, res.headers.get("Content-Type"), await textOf(res)];
    };
    return { scr, file, view: minted.body.links.view ?? "", served };
  }

  it("LIB-14 a photo's open frame follows the approved view, the one the screen shows it from", async () => {
    const { m, scr, pid } = await pairedMember();
    const file = await libraryFile(m.id, { ext: "heic", name: "Photo.heic" }, ORIGINAL);
    await convertedTo(m.id, file, RENDITIONS.image ?? {});
    await listed(pid, m.sid);
    const sock = await screenSocket(scr.sid);
    expect((await approveAs(pid, m.sid, [file.ref])).status).toBe(200);
    await sock.waitFor((f) => f.t === "open");
    await sock.stateWhere((v) => v.state === "approved");
    const approved = sock.frames.findIndex((f) => f.t === "state" && (f.view as View).state === "approved");
    expect(approved).toBeGreaterThanOrEqual(0);
    expect(approved).toBeLessThan(sock.frames.findIndex((f) => f.t === "open"));
  });

  it("LIB-14 a heic's view is its jpeg and its download is the original", async () => {
    const { scr, view, served } = await approvedHeic();
    expect(await served(view)).toEqual([200, "image/jpeg", "the jpeg"]);
    expect(await served(await linkUrl(scr.sid, 0, "download"))).toEqual([200, "image/heic", ORIGINAL]);
  });

  it("LIB-14 a gif's view is the original while its conversion is pending, and its download is always the original", async () => {
    const { scr, file, view, served } = await approvedHeic("gif");
    await d1("DELETE FROM derived WHERE file_id = ?", file.id);
    expect(await served(view)).toEqual([200, "image/gif", ORIGINAL]);
    expect(await served(await linkUrl(scr.sid, 0, "download"))).toEqual([200, "image/gif", ORIGINAL]);
  });

  it.each([
    ["gif", "refused by the converter", "failed"],
    ["heic", "still converting", "running"],
  ])("LIB-14 a %s %s: its view is never the original", async (ext, _why, status) => {
    const { file, view, served } = await approvedHeic(ext);
    await d1("DELETE FROM derived WHERE file_id = ?", file.id);
    await d1(
      "INSERT INTO derived (file_id, version, owner_kind, status, attempts, run_id, created_at, updated_at, error) VALUES (?1, 1, 'library', ?2, 1, 'r', 1, 1, ?3)",
      file.id,
      status,
      status === "failed" ? "output_invalid" : null,
    );
    expect((await served(view))[0]).toBe(404);
  });

  it.each([
    ["owned by another member", "UPDATE library_file SET user_id = ?2 WHERE id = ?1"],
    ["at a newer version", "UPDATE library_file SET version = 2 WHERE id = ?1 AND ?2 IS NOT NULL"],
    ["in the trash", "UPDATE library_file SET trashed_at = 1, purge_after = 9e15 WHERE id = ?1 AND ?2 IS NOT NULL"],
  ])("LIB-14 a view link serves no rendition of a file %s", async (_label, sql) => {
    const { file, view, served } = await approvedHeic();
    await d1(sql, file.id, (await member()).id);
    expect((await served(view))[0]).toBe(404);
  });
});

describe("a preview's original on the file origin", () => {
  const HOST = "https://files.example.test";
  const vars = { FILE_ORIGIN: HOST };

  it.each([
    ["heic", "image/heic"],
    ["docx", `${OOXML}.wordprocessingml.document`],
  ])("LIB-05 a .%s original is its own bytes as %s, an attachment under its own name", async (ext, type) => {
    const { m } = await pairedMember();
    const file = await libraryFile(m.id, { ext, name: `Plan "Q3" été.${ext}` }, ORIGINAL);
    const minted = await api<{ base: string }>(`/api/library/${file.id}/preview`, {
      ...cookie(m.sid),
      body: { asset: "original" },
      vars,
    });
    expect(minted.status, JSON.stringify(minted.body)).toBe(200);
    const res = await call(new Request(minted.body.base), vars);
    const headers = ["Content-Type", "Content-Disposition", "Content-Security-Policy", "X-Content-Type-Options"];
    expect([res.status, ...headers.map((h) => res.headers.get(h))]).toEqual([
      200,
      type,
      `attachment; filename="Plan _Q3_ _t_.${ext}"; filename*=UTF-8''Plan%20%22Q3%22%20%C3%A9t%C3%A9.${ext}`,
      "default-src 'none'; sandbox; frame-ancestors 'none'",
      "nosniff",
    ]);
    expect(await textOf(res)).toBe(ORIGINAL);
  });
});

describe("a library name declares the type its own extension names", () => {
  it.each([
    ["a.jpeg", "jpeg"],
    ["a.JPG", "jpg"],
    ["memo.docx", "docx"],
    ["a.exe", null],
    ["Talk.pptm", null],
  ])("%s is %s", (name, type) => {
    expect(typeOfName(name)).toBe(type);
  });
});
