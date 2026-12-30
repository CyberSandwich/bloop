// What the report form says it is about, when it was opened from a public page: only what any visitor can read there
// (seam: moderation).
import { reportedQuery } from "../../shared/contract/requests-other.ts";
import { fail, json } from "../http.ts";
import type { PublicSetup } from "../public/project.ts";
import { NAME } from "../public/review.ts";
import { ITEM_FROM, isPublic } from "../public/rule.ts";
import { openSetup } from "../public/site.ts";
import { PAGE_OPEN } from "../public/store.ts";
import { type Route, route } from "../router.ts";
import { limited, withConfig } from "./common.ts";

interface Told {
  title: string | null;
  /** The page's name; null for an item that stands on none. */
  page: string | null;
}
const NOTHING: Told = { title: null, page: null };

const itemTold = (s: PublicSetup, slug: string): Promise<Told | null> =>
  s.db
    .prepare(
      `SELECT i.title, CASE WHEN i.visibility = 'page' THEN ${NAME} END AS page FROM ${ITEM_FROM}
       WHERE i.slug = ?1 AND ${isPublic(s.kinds)}`,
    )
    .bind(slug)
    .first<Told>();

const pageTold = (s: PublicSetup, id: string): Promise<Told | null> =>
  s.db
    .prepare(`SELECT p.title, ${NAME} AS page FROM public_page p WHERE p.id = ?1 AND ${PAGE_OPEN}`)
    .bind(id)
    .first<Told>();

export const publicReportRoutes: readonly Route[] = [
  route(
    ["GET"],
    "/api/reports/named",
    "api",
    withConfig(async (request, env, config) => {
      const tooMany = await limited(env, "RL_NAMED", request, config);
      if (tooMany) return tooMany;
      const asked = reportedQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
      if (!asked.success || !asked.data.item === !asked.data.page) return fail("bad_request");
      const setup = await openSetup(env);
      if (!setup) return fail("not_found");
      const { item, page } = asked.data;
      return json((item ? await itemTold(setup, item) : page ? await pageTold(setup, page) : null) ?? NOTHING);
    }),
  ),
];
