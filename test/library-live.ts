// A live screen under FILE_SOURCE=library, for the tests that present from the library. The suite's Worker is
// FILE_SOURCE=mock (wrangler.jsonc), so every call here pins the source through a per-call var; a Durable Object does
// not read it.
import { env } from "cloudflare:workers";
import { expect } from "vitest";
import {
  type ApiOptions,
  api,
  call,
  claim,
  cookie,
  d1,
  type Links,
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
  const minted = await api<{ links: Links }>("/api/screen/link", { body: { purpose, item: index }, auth: sid });
  expect(minted.status, JSON.stringify(minted.body)).toBe(200);
  return purpose === "download" ? (minted.body.links.download ?? "") : urlOf(minted.body.links);
}
