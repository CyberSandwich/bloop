// Speaker notes for the phone: `GET /api/notes?item=<id>`, Bearer pid only (ADR 0015, NOTES-01). The item id is looked up
// in the Screen object's own session list and the source is asked for that file's notes; the answer is JSON under the
// `api` policy (`no-store`). Never a link, never in a view or a frame.

import { z } from "zod";
import { notesQuery, slideQuery } from "../../shared/contract/requests.ts";
import { fail, json } from "../http.ts";
import { sha256Hex } from "../ids.ts";
import { assetOf, guestBundle, keptCopy, storedBundle } from "../library/bundle.ts";
import { THUMB } from "../library/preview.ts";
import { type Route, route } from "../router.ts";
import type { Asset } from "../seams/open-path/bundle.ts";
import { accessForUser } from "../source-access.ts";
import { shared } from "../spend/client.ts";
import { spendFor } from "../spend/guard.ts";
import { limited, netHash, screenFor, withConfig } from "./common.ts";

/** The rendition the phone's preview reads: the small one every profile stores. */
const PREVIEW_WIDTH = "480";
const slidesJson = z.object({
  offsets: z.record(z.string(), z.array(z.tuple([z.number().int().min(0), z.number().int().min(1)]))),
});

/** A stored picture's bytes as the answer. */
const webp = (read: Awaited<ReturnType<Asset["body"]>>, size: number): Response =>
  read.ok
    ? new Response(read.stream, { headers: { "Content-Type": "image/webp", "Content-Length": String(size) } })
    : fail("file_not_found");

/**
 * The page image of a converted item for the phone's live preview: `GET /api/notes/slide?item=&page=` (Bearer pid). Only a
 * library file of the pinned member's approved set, or a file that this phone sent itself as a guest or to a demo, presented or
 * not, read through the one bundle read (`library/bundle.ts`); every miss is one 404. Page n is the n-th slice of the 480
 * pack, cut by `slides.json`'s offsets. Counted per address with the previews: a look through a deck must not stop the
 * remotes of everybody behind the same address. With `small` it is the file's small picture instead, which a photo and a
 * film have too; of a photo the owner's phone added, once its copy in their library has one.
 */
const slideRoute = route(
  ["GET"],
  "/api/notes/slide",
  "api",
  withConfig(async (request, env, config) => {
    const tooMany = await limited(env, "RL_PREVIEW", request, config);
    if (tooMany) return tooMany;
    const screen = screenFor(request, env);
    if (!screen) return fail("unauthorized");
    const query = slideQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!query.success) return fail("bad_request");
    if (await limited(env, "RL_CONTROL", request, config, await sha256Hex(screen.credential))) {
      return fail("rate_limited");
    }
    const found = await screen.stub.noteItem(screen.credential, query.data.item, true);
    if (!found.ok) return fail(found.error === "wrong_state" ? "file_not_found" : found.error);
    const { file, sent, userId, phoneSession } = found.value;
    const { page: n, small } = query.data;
    const ofLibrary = async () => {
      if (!file || !userId || !phoneSession) return null;
      // A photo its owner's phone added is not converted itself: its copy in their library is.
      const kept = file.source === "guest" && small ? await keptCopy(env, file.ref) : null;
      const [fileId = "", version = ""] = kept ? [kept, "1"] : file.source === "library" ? file.ref.split(":") : [];
      if (!fileId) return null;
      return storedBundle(env, userId, fileId, Number(version), { publicId: phoneSession, now: Date.now() });
    };
    const stored = file && sent ? await guestBundle(env, file.ref) : await ofLibrary();
    const slides = stored && assetOf(env, stored, "slides.json");
    const pack = stored && assetOf(env, stored, `s/${PREVIEW_WIDTH}.pack`);
    const picture = stored && small ? assetOf(env, stored, THUMB) : null;
    if (!picture && !(slides && pack)) return fail("file_not_found");
    if (sent) {
      // The reads below, on the guests' share, as a big screen's reads of the same file are: refused at the cap alone.
      const reads = await shared(
        spendFor(env, () => ({})),
        null,
        await netHash(request, config),
      ).charge("B", picture ? 1 : 2);
      if (!reads.ok && reads.reason === "cap_hit") return fail("rate_limited");
    }
    if (picture) return webp(await picture.body(), picture.size);
    if (!slides || !pack) return fail("file_not_found");
    const opened = await slides.body();
    if (!opened.ok) return fail("file_not_found");
    const parsed = slidesJson.safeParse(await new Response(opened.stream).json().catch(() => null));
    const [start, length] = (parsed.success && parsed.data.offsets[PREVIEW_WIDTH]?.[n - 1]) || [];
    if (start === undefined || length === undefined || start + length > pack.size) return fail("file_not_found");
    return webp(await pack.body({ offset: start, length }), length);
  }),
);

export const noteRoutes: readonly Route[] = [
  slideRoute,
  route(
    ["GET"],
    "/api/notes",
    "api",
    withConfig(async (request, env, config) => {
      const tooMany = await limited(env, "RL_CONTROL_IP", request, config);
      if (tooMany) return tooMany;
      const screen = screenFor(request, env);
      if (!screen) return fail("unauthorized");
      const id = notesQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
      if (!id.success) return fail("bad_request");
      if (await limited(env, "RL_CONTROL", request, config, await sha256Hex(screen.credential))) {
        return fail("rate_limited");
      }
      const found = await screen.stub.noteItem(screen.credential, id.data.item);
      if (!found.ok) return fail(found.error);
      const { file, mode, userId, phoneSession } = found.value;
      // Only the demo source and the library have notes; a link, a guest file or a Graph file has none.
      if (file?.source !== "mock" && file?.source !== "library") return json({ notes: [] });
      const access = await accessForUser(env, config, mode, userId ? { userId, sessionPublicId: phoneSession } : null);
      if (!access.ok) return access.response;
      const read = await access.source.notes?.(access.ctx, file.ref);
      if (!read) return json({ notes: [] });
      return read.ok ? json({ notes: read.notes, ...(read.rich && { rich: read.rich }) }) : fail(read.error);
    }),
  ),
];
