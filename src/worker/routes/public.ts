// The owner's routes of a public page (contract/page.ts `ownerEntries`). Each write changes the rows, projects before it
// answers, and leaves copying to after the answer; what it says is read back from the rows, never from what was asked.
import type { z } from "zod";
import { DAY_MS } from "../../../public/js/shared/units.js";
import {
  confirmBody,
  nameBody,
  nameQuery,
  pageBody,
  pictureBody,
  undoBody,
} from "../../shared/contract/requests-public.ts";
import type { Env } from "../env.ts";
import { withPolicy } from "../headers.ts";
import { fail, json, readJson } from "../http.ts";
import { checkPublicLinks } from "../public/check-links.ts";
import { answerName, claimName } from "../public/claim.ts";
import { confirmDraft, PER_SHOWN } from "../public/confirm.ts";
import { toldNow } from "../public/control.ts";
import { changePage, draftPicture, readDraft } from "../public/draft.ts";
import { type PublicSetup, project, settle } from "../public/project.ts";
import { currentName, type Rows, readRows } from "../public/rows.ts";
import { shownAgain, undoDraft } from "../public/undo.ts";
import { draftPictureOf, opensOf, viewOf } from "../public/view.ts";
import { type Route, route } from "../router.ts";
import { spendWithSettings } from "../spend/guard.ts";
import { rowsWait } from "../spend/rows.ts";
import { type Ctx, defaultDeps, type LibraryDeps, memberFront } from "./library-front.ts";
import { thumbAt } from "./library-wire.ts";

/** A page as visitors will see it, for a frame of the app's own. */
export const framed = (html: string): Response =>
  withPolicy(new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } }), "page-view");

interface Call extends Ctx {
  setup: PublicSetup;
  userId: string;
}

/**
 * About how many writes of the bucket a change leads to, for the account's day; 0 for one that takes something off and
 * puts nothing on, which is never refused, and for words, which wait for Confirm. It cannot be made twice without the
 * other way between, which is counted; asked for again it takes nothing off, and still writes the page. An item names its
 * page and says whether search engines may have it, so turning either on writes them all.
 */
function pageWrites({ page, names, items }: Rows, to: z.infer<typeof pageBody>): number {
  if (to.on || to.searchable || to.downloads) return names.length + items.length * (to.downloads ? PER_SHOWN : 1);
  const switches = [to.on, to.searchable, to.downloads].some((x) => x !== undefined);
  const closes =
    (to.on === false && page.on_at !== null) ||
    (to.searchable === false && page.searchable === 1) ||
    (to.downloads === false && page.downloads === 1);
  return switches && !closes ? names.length : 0;
}

/** Which draft the page saw; null for what no page view ever said. */
const revOf = (seen: string): number | null => (/^\d{1,15}$/.test(seen) ? Number(seen) : null);

/**
 * `setupOf` gives what the member's page runs on, or null while they have none (the switch, or no bucket): then every route
 * here is not found.
 */
export function publicRoutes(
  setupOf: (env: Env, userId: string) => Promise<PublicSetup | null>,
  deps: LibraryDeps = defaultDeps,
): readonly Route[] {
  const front = memberFront(deps);
  const on = (method: string, path: string, handler: (call: Call) => Promise<Response>): Route =>
    route(
      [method],
      path,
      "api",
      front(
        async (ctx) => {
          const setup = await setupOf(ctx.env, ctx.member.userId);
          return setup ? handler({ ...ctx, setup, userId: ctx.member.userId }) : fail("not_found");
        },
        // `over` asks for the day's rows, so that taking something off is never held back.
        method === "GET" ? "read" : "act",
      ),
    );

  const rowsOf = ({ setup, userId }: Call) => readRows(setup.db, userId, setup);
  /** The page as it now is; `failed`: the bucket did not take the write before it. */
  const view = async (c: Call, failed = false) => {
    const [rows, draft, told] = await Promise.all([rowsOf(c), readDraft(c.setup.db, c.userId), toldNow(c.setup.pages)]);
    const picture = rows && draftPictureOf(rows);
    const thumb = picture ? await thumbAt(c, picture, (await deps.switches(c.env)).previews === "on") : null;
    return viewOf(rows, draft, c.setup, { now: Date.now(), failed }, told, thumb);
  };
  /** The end of a write that visitors may see: the page, once the bucket has it. */
  const projected = async (c: Call) => {
    const done = await project(c.setup, c.userId);
    const unasked = (await rowsOf(c))?.items.some((i) => i.link_id !== null && i.check_state === "waiting");
    c.execution.waitUntil(
      (async () => {
        try {
          if (unasked) await checkPublicLinks(c.env, c.config, c.setup);
        } finally {
          await settle(c.setup, c.userId);
        }
      })(),
    );
    return view(c, !done);
  };

  /** The refusal past the account's writes of the day. */
  const over = async (c: Call, writes: number): Promise<Response | null> => {
    if (writes === 0) return null;
    const spend = await spendWithSettings(c.env);
    const wait = await rowsWait(spend, c.userId);
    if (wait !== null) return fail("rate_limited", undefined, wait);
    const taken = await spend.take("page_write_user", writes, c.userId);
    return !taken.ok && taken.reason === "cap_hit" ? fail("rate_limited", undefined, taken.retryAfterSeconds) : null;
  };

  /** A write on a page that has a name, with its body. */
  const named =
    <T>(schema: z.ZodType<T>, work: (c: Call, rows: Rows, body: T) => Promise<Response>) =>
    async (c: Call): Promise<Response> => {
      const body = await readJson(c.request, schema);
      if (!body.ok) return body.response;
      const rows = await rowsOf(c);
      return rows && currentName(rows) ? work(c, rows, body.value) : fail("wrong_state");
    };
  const dueAt = (c: Call) => c.now + c.config.library.trashDays * DAY_MS;

  return [
    on("GET", "/api/page", async (c) => json(await view(c))),
    on("GET", "/api/page/opens", async (c) => json(await opensOf(c.setup.db, c.userId, c.now))),
    on("GET", "/api/page/name", async (c) => {
      const query = nameQuery.safeParse(Object.fromEntries(new URL(c.request.url).searchParams));
      if (!query.success) return fail("bad_request");
      return json({ answer: await answerName(c.setup.db, c.userId, query.data.try, c.config.secrets.codePepper) });
    }),
    on("PUT", "/api/page/name", async (c) => {
      const body = await readJson(c.request, nameBody);
      if (!body.ok) return body.response;
      const refused = await over(c, 1);
      if (refused) return refused;
      const answer = await claimName(c.setup.db, c.userId, body.value.name, c.now, c.config.secrets.codePepper);
      return json({ answer, page: answer === "yours" ? await projected(c) : await view(c) });
    }),
    on(
      "PATCH",
      "/api/page",
      named(pageBody, async (c, rows, body) => {
        const refused = await over(c, pageWrites(rows, body));
        if (refused) return refused;
        await changePage(c.setup.db, c.userId, body, c.now);
        const words = body.on === undefined && body.searchable === undefined && body.downloads === undefined;
        return json(await (words ? view(c) : projected(c)));
      }),
    ),
    on(
      "PUT",
      "/api/page/picture",
      named(pictureBody, async (c, rows, { file }) => {
        const refused = await draftPicture(c.setup.db, c.userId, rows, file, c.setup.kinds, c.now, dueAt(c));
        return refused ? fail(refused) : json(await view(c));
      }),
    ),
    on(
      "POST",
      "/api/page/confirm",
      named(confirmBody, async (c, rows, { seen, violence }) => {
        const rev = revOf(seen);
        if (rev === null) return fail("wrong_state");
        const done = await confirmDraft(c.setup.db, rows, {
          ...{ userId: c.userId, seen: rev, calm: violence === false, asks: c.setup.only === null },
          ...{ kinds: c.setup.kinds, now: c.now, due: dueAt(c), over: (writes) => over(c, writes) },
        });
        if (done.ok) return json(await projected(c));
        if (done.error !== null) return fail(done.error);
        await projected(c);
        return done.refusal;
      }),
    ),
    on(
      "POST",
      "/api/page/undo",
      named(undoBody, async (c, rows, { seen }) => {
        const rev = revOf(seen);
        if (rev === null) return fail("wrong_state");
        const again = shownAgain(rows, c.now);
        const refused = await over(c, again && rows.names.length + again * PER_SHOWN);
        if (refused) return refused;
        const asked = { userId: c.userId, seen: rev, kinds: c.setup.kinds, now: c.now, due: dueAt(c) };
        const done = await undoDraft(c.setup.db, rows, asked);
        return done ? json(await projected(c)) : fail("wrong_state");
      }),
    ),
  ];
}
