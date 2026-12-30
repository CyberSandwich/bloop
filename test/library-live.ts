// A live screen under FILE_SOURCE=library, for the tests that present from the library. The suite's Worker is
// FILE_SOURCE=mock (BASE in vitest.config.ts), so every call here pins the source through a per-call var; a Durable
// Object does not read it.
import { env } from "cloudflare:workers";
import { expect } from "vitest";
import {
  type ApiOptions,
  api,
  call,
  claim,
  cookie,
  d1,
  links,
  member,
  pick,
  type Reply,
  screen,
  urlOf,
} from "./harness.ts";

export const LIBRARY = { FILE_SOURCE: "library" };

const id22 = (): string =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

export interface LibraryFile {
  id: string;
  /** What the phone lists and approves, and what a link serves: `<id>:<version>`. */
  ref: string;
  key: string;
  name: string;
}

/** A ready library file with `content` in the bucket; `over` replaces row columns. */
export async function libraryFile(
  userId: string,
  over: Record<string, string | number | null> = {},
  content = "hello",
): Promise<LibraryFile> {
  const id = id22();
  const row: Record<string, string | number | null> = {
    id,
    user_id: userId,
    name: `${id}.pptx`,
    ext: "pptx",
    bytes: content.length,
    version: 1,
    r2_key: `u/${userId}/${id}/v1/orig`,
    status: "ready",
    created_at: 1,
    updated_at: 1,
    ...over,
  };
  await env.LIBRARY.put(row.r2_key as string, content);
  await d1(
    `INSERT INTO library_file (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row)
      .map(() => "?")
      .join(", ")})`,
    ...Object.values(row),
  );
  return { id, ref: `${id}:${row.version}`, key: row.r2_key as string, name: row.name as string };
}

export type Who = Awaited<ReturnType<typeof member>>;

/** A call as the member's browser: a body makes it a POST unless `method` says otherwise; `key` is an Idempotency-Key. */
// biome-ignore lint/suspicious/noExplicitAny: library answers are read by field
export const asMember = <T = Record<string, any>>(
  m: Who,
  path: string,
  body?: unknown,
  o: { method?: string; key?: string | undefined; vars?: Record<string, string> | undefined } = {},
) =>
  api<T>(path, {
    ...cookie(m.sid),
    headers: { ...cookie(m.sid).headers, ...(o.key ? { "Idempotency-Key": o.key } : {}) },
    ...(body === undefined ? {} : { body, method: o.method ?? "POST" }),
    ...(o.vars ? { vars: o.vars } : {}),
  });

/** A folder made through the route; its id. */
export async function folder(m: Who, name: string, parentId: string | null = null): Promise<string> {
  const made = await asMember<{ id: string }>(m, "/api/library/folders", { name, parentId });
  expect(made.status).toBe(201);
  return made.body.id;
}

/** A ready file with the digests a copy needs. */
export const ready = (m: Who, over: Record<string, string | number | null> = {}, content = "hello") =>
  libraryFile(m.id, { sha256: "a".repeat(64), crc32: 1, ...over }, content);

/** The options that make a call the signed-in phone's, on the library source. */
export const as = (sid: string, o: ApiOptions = {}): ApiOptions => ({
  ...o,
  headers: { ...cookie(sid).headers, ...o.headers },
  vars: LIBRARY,
});

/** A member, a live screen and the phone paired as that member (claim with the cookie, then the right pick). */
export async function pairedMember(who?: { id: string; sid: string }) {
  const m = who ?? (await member());
  const scr = await screen("live");
  const claimed = await claim(scr.code, "owner", as(m.sid));
  expect(claimed.status, JSON.stringify(claimed.body)).toBe(200);
  expect((await pick(claimed.body.pid)).status).toBe(200);
  return { m, scr, pid: claimed.body.pid };
}

export const listed = (pid: string, sid: string) =>
  api<{ items: { id: string; kind: string; name: string }[] }>("/api/files", as(sid, { auth: pid }));

export const approveAs = (pid: string, sid: string, ids: string[]): Promise<Reply> =>
  api("/api/approve", as(sid, { body: { ids }, auth: pid }));

/** A link's fetch as the open path serves it: no cookie, the library source. */
export const fetchOnLibrary = (url: string): Promise<Response> =>
  call(new Request(url, { redirect: "manual" }), LIBRARY);

/** The https URL of the link the screen mints for approved item `index`; `download` needs the session opened first. */
export async function linkUrl(sid: string, index: number, purpose: "protocol" | "download" = "protocol") {
  const minted = await links(sid, purpose, index);
  expect(minted.status, JSON.stringify(minted.body)).toBe(200);
  return purpose === "download" ? (minted.body.links.download ?? "") : urlOf(minted.body.links);
}

/** The names a conversion stores for a deck's bundle, plus its notes: each object below holds the same bytes. */
const BUNDLE_FILES = ["t.webp", "slides.json", "doc.pdf", "s/1/480.webp", "s/480.pack"];
/** Bytes a browser would run as a page if it trusted them: a served type must come from the name alone. */
export const HOSTILE = "<html><script>alert(document.cookie)</script></html>";

/** Each page of the 480 pack is a slice of `HOSTILE`: the first pages are `PAGE_BYTES` long, the last takes the rest. */
export const PAGE_BYTES = 10;
/** The stored bodies that are not `HOSTILE`: `slides.json` cuts the pack by its offsets. */
export const bundleBodies = (pages: number): Record<string, string> => ({
  "slides.json": JSON.stringify({
    v: 2,
    pages: Array.from({ length: pages }, () => ({ w: 16, h: 9 })),
    offsets: {
      "480": Array.from({ length: pages }, (_, i): [number, number] =>
        i < pages - 1 ? [i * PAGE_BYTES, PAGE_BYTES] : [i * PAGE_BYTES, HOSTILE.length - i * PAGE_BYTES],
      ),
    },
  }),
});

/**
 * What a finished conversion of `file` leaves: its `derived` row (done, `pages` pages) and the objects under `d/`
 * and `n/` (the notes, one per page given). Every bundle object is `HOSTILE` but `slides.json`, so a test reads ranges by offset.
 */
export async function converted(userId: string, file: LibraryFile, pages = 2, notes: string[] = []): Promise<void> {
  const prefix = `u/${userId}/${file.id}/v1`;
  const bodies = bundleBodies(pages);
  await Promise.all(BUNDLE_FILES.map((name) => env.LIBRARY.put(`${prefix}/d/${name}`, bodies[name] ?? HOSTILE)));
  const body = JSON.stringify({ v: 1, notes: notes.map((text, i) => ({ n: i + 1, text })).filter((n) => n.text) });
  await env.LIBRARY.put(`${prefix}/n/notes.json`, body);
  const outputs = JSON.stringify({
    v: 1,
    groups: { slides: true, pdf: true, notes: true, media: false, image: false },
    total: pages,
    rendered: pages,
    files: BUNDLE_FILES.map((path) => ({ path, size: (bodies[path] ?? HOSTILE).length, sha256: "a".repeat(64) })),
    packs: { "480": { size: HOSTILE.length } },
  });
  await d1(
    `INSERT INTO derived (file_id, version, owner_kind, status, pages, has_notes, has_motion, fonts_missing, outputs, bytes, attempts, run_id, created_at, updated_at)
     VALUES (?1, 1, 'library', 'done', ?2, ?3, 0, '[]', ?4, 1, 0, 'seeded', 1, 1)
     ON CONFLICT (file_id, version) DO UPDATE SET status = 'done', pages = ?2, has_notes = ?3, has_motion = 0, fonts_missing = '[]', outputs = ?4`,
    file.id,
    pages,
    notes.length > 0 ? 1 : 0,
    outputs,
  );
}

/** A live screen and its member's phone, the converted deck approved, and the item's bundle link. */
export async function presentedDeck(notes: string[] = []) {
  const { m, scr, pid } = await pairedMember();
  const file = await libraryFile(m.id);
  await converted(m.id, file, 2, notes);
  await listed(pid, m.sid);
  expect((await approveAs(pid, m.sid, [file.ref])).status).toBe(200);
  const minted = await links(scr.sid, "bundle", 0);
  expect(minted.status, JSON.stringify(minted.body)).toBe(200);
  return { m, scr, pid, file, bundle: minted.body.links.bundle ?? "" };
}
