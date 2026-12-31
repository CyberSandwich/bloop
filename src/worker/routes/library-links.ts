// Library link routes (seam: library): Add Link and Rename. Move, Trash, Restore and Delete Now take link ids in the
// same batch bodies as files and folders (routes/library-write.ts, folders.ts). Every query names the owner (LIB-01), and the
// add runs once per Idempotency-Key. The fetch of the address's title, icon and picture is library/links.ts; its
// assets are stored under the link's own prefix and reach the page only as tokened FILE_ORIGIN urls (LINK-04).

import { hostName, ownHostsOf } from "../../../public/js/shared/link-guard.js";
import { cleanLink } from "../../../public/js/shared/links.js";
import { LINK_URL_MAX } from "../../shared/contract/requests.ts";
import { libraryLinkBody, libraryNameBody } from "../../shared/contract/requests-library.ts";
import { fail, json, readJson } from "../http.ts";
import { newRef } from "../ids.ts";
import { bucketOf } from "../library/bucket.ts";
import { insertLink } from "../library/link-add.ts";
import { describedLink, type LinkRow, linkPrefix, linkRow, renameLink } from "../library/link-store.ts";
import { describeLink, type Image } from "../library/links.ts";
import { folderName } from "../library/names.ts";
import type { Space } from "../library/place.ts";
import { mintPreview } from "../library/preview.ts";
import { libDbOf } from "../library/store.ts";
import { type Route, route } from "../router.ts";
import { shared } from "../spend/client.ts";
import { spendWithSettings } from "../spend/guard.ts";
import { limited } from "./common.ts";
import {
  type Ctx,
  defaultDeps,
  fileBase,
  type Handler,
  type LibraryDeps,
  memberFront,
  once,
  placeFor,
  TOKEN_STEP_MS,
  tellRename,
} from "./library-front.ts";

export interface LinkWire {
  id: string;
  name: string;
  url: string;
  title?: string;
  site?: string;
  folderId?: string;
  space: Space;
  /** Tokened FILE_ORIGIN urls of the stored icon and picture, when there are any and previews are on. */
  icon?: string;
  pic?: string;
  createdAt: number;
  updatedAt: number;
  trashedAt?: number;
  purgeAfter?: number;
}

/** Link rows as the page reads them; one token per link covers its icon and its picture. */
export async function linkWires(ctx: Ctx, rows: readonly LinkRow[], previewsOn: boolean): Promise<LinkWire[]> {
  const key = ctx.config.secrets.fileTokenKey;
  const base = fileBase(ctx.config);
  const exp = (Math.floor(ctx.now / TOKEN_STEP_MS) + 2) * TOKEN_STEP_MS;
  return Promise.all(
    rows.map(async (row) => {
      const out: LinkWire = {
        id: row.id,
        name: row.name,
        url: row.url,
        space: row.space,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
      if (row.title !== null) out.title = row.title;
      if (row.site !== null) out.site = row.site;
      if (row.folderId !== null) out.folderId = row.folderId;
      if (row.trashedAt !== null) out.trashedAt = row.trashedAt;
      if (row.purgeAfter !== null) out.purgeAfter = row.purgeAfter;
      if (previewsOn && key && base && row.trashedAt === null && (row.iconKey !== null || row.picKey !== null)) {
        const claims = { f: row.id, v: 0, a: "link", s: ctx.member.sessionPublicId } as const;
        const { token } = await mintPreview(key, claims, ctx.now, exp - ctx.now);
        if (row.iconKey !== null) out.icon = `${base}/p/${token}/icon`;
        if (row.picKey !== null) out.pic = `${base}/p/${token}/pic`;
      }
      return out;
    }),
  );
}

/** Writes what the fetch found into the bucket and the row. An asset the spend guard refuses is left out. */
async function keepAssets(ctx: Ctx, row: LinkRow, found: Awaited<ReturnType<typeof describeLink>>): Promise<void> {
  const meter = shared(await spendWithSettings(ctx.env), ctx.member.userId);
  const bucket = bucketOf(ctx.env.LIBRARY);
  const keep = async (image: Image | null, rel: "icon" | "pic"): Promise<string | null> => {
    if (!image || !(await meter.charge("A", 1)).ok) return null;
    const key = `${linkPrefix(ctx.member.userId, row.id)}${rel}.${image.ext}`;
    await bucket.put(key, image.bytes);
    return key;
  };
  const [iconKey, picKey] = [await keep(found.icon, "icon"), await keep(found.pic, "pic")];
  // A purge that ran while the fetch was out has already deleted the row and emptied the prefix: what landed after it goes too.
  if (!(await linkRow(libDbOf(ctx.env.DB), ctx.member.userId, row.id))) {
    await bucket.delete([iconKey, picKey].filter((k): k is string => k !== null));
    return;
  }
  await describedLink(
    libDbOf(ctx.env.DB),
    ctx.member.userId,
    row.id,
    row.name,
    { name: found.name, title: found.title, site: found.site, iconKey, picKey },
    ctx.now,
  );
}

function makeLinkRoutes(deps: LibraryDeps): readonly Route[] {
  const member = memberFront(deps);

  /** Add Link: the cleaned address is stored at once, then what its site says is fetched and kept; a failed fetch leaves the host as the name. A name the person gave stays. */
  const add: Handler = async (ctx) => {
    const parsed = await readJson(ctx.request, libraryLinkBody);
    if (!parsed.ok) return parsed.response;
    const url = cleanLink(parsed.value.url);
    const given = parsed.value.name === undefined ? undefined : folderName(parsed.value.name);
    if (url === null || url.length > LINK_URL_MAX || given === null) return fail("bad_request");
    if ((await deps.switches(ctx.env)).uploads !== "on") return fail("service_busy");
    const { userId } = ctx.member;
    const db = libDbOf(ctx.env.DB);
    const { folderId } = parsed.value;
    const place = await placeFor(ctx, folderId, parsed.value.space);
    if (!place) return fail("not_found");
    return once(ctx, "link", parsed.text, async () => {
      // Each add makes the Worker fetch a stranger's address, so it has a meter of its own, spent once per key.
      const tooMany = await limited(ctx.env, "RL_LINK", ctx.request, ctx.config, userId);
      if (tooMany) return tooMany;
      const id = newRef();
      const refused = await insertLink(
        db,
        userId,
        { id, url, name: given ?? hostName(url), folderId, space: place.space },
        ctx.now,
        ctx.config.library.maxFiles,
      );
      if (refused) return fail(refused);
      const own = ownHostsOf([ctx.config.origin, ctx.config.library.fileOrigin]);
      const found = await describeLink({ fetch: (u, init) => fetch(u, init), own }, url);
      const stored = await linkRow(db, userId, id);
      if (!stored) return fail("internal");
      await keepAssets(ctx, stored, given === undefined ? found : { ...found, name: null });
      const row = await linkRow(db, userId, id);
      if (!row) return fail("internal");
      const previewsOn = (await deps.switches(ctx.env)).previews === "on";
      return json((await linkWires(ctx, [row], previewsOn))[0], 201);
    });
  };

  const rename: Handler = async (ctx, match) => {
    const parsed = await readJson(ctx.request, libraryNameBody);
    if (!parsed.ok) return parsed.response;
    const { userId } = ctx.member;
    const db = libDbOf(ctx.env.DB);
    const id = match.pathname.groups.id ?? "";
    const changed = await renameLink(db, userId, id, parsed.value.name, ctx.now);
    if (changed !== "ok") return fail(changed);
    tellRename(ctx, id);
    const row = await linkRow(db, userId, id);
    if (!row) return fail("not_found");
    const previewsOn = (await deps.switches(ctx.env)).previews === "on";
    return json((await linkWires(ctx, [row], previewsOn))[0]);
  };

  return [
    route(["POST"], "/api/library/links", "api", member(add, "write")),
    route(["PATCH"], "/api/library/links/:id", "api", member(rename, "write")),
  ];
}

export const linkRoutes: readonly Route[] = makeLinkRoutes(defaultDeps);
