// The owner's routes of a public page (contract/public.ts `ownerEntries`). Each write changes the rows, projects before it
// answers, and leaves copying to after the answer; what it says is read back from the rows, never from what was asked.
import type { z } from "zod";
import {
  itemBody,
  nameBody,
  nameQuery,
  orderBody,
  pageBody,
  pictureBody,
  sectionBody,
  showBody,
  textBody,
} from "../../shared/contract/public.ts";
import { copyKey, slideText } from "../../shared/public/manifest.ts";
import { renderPage } from "../../shared/public/render.ts";
import type { Env } from "../env.ts";
import { withPolicy } from "../headers.ts";
import { fail, json, readJson } from "../http.ts";
import { bucketOf } from "../library/bucket.ts";
import { PREVIEW_SHEET } from "../page-registry.ts";
import { checkPublicLinks } from "../public/check-links.ts";
import { asApproved, type PublicSetup, project, settle, textOf } from "../public/project.ts";
import {
  addSection,
  agreeText,
  answerName,
  changeItem,
  changePage,
  changeSection,
  claimName,
  currentName,
  type ItemRow,
  itemIn,
  newAddress,
  opensOf,
  type Rows,
  readRows,
  removeItem,
  setOrder,
  setPicture,
  showItems,
  textStateOf,
  viewOf,
  type Written,
} from "../public/store.ts";
import { type Route, route } from "../router.ts";
import { spendWithSettings } from "../spend/guard.ts";
import { type Ctx, defaultDeps, empty, type LibraryDeps, memberFront } from "./library-front.ts";

/** A page as visitors will see it, for a frame of the app's own. */
export const framed = (html: string): Response =>
  withPolicy(new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } }), "page-view");

/** The page is written once for a drag of several steps: R2 takes one write a second for a key. */
const ORDER_WAIT_MS = 1_000;

interface Call extends Ctx {
  setup: PublicSetup;
  userId: string;
  id: string;
}

/** What showing one thing writes at most, about: its manifest twice, and the pictures, words and PDF of its copy. */
const PER_SHOWN = 8;

/**
 * About how many writes of the bucket a change leads to, for the account's day; 0 for one that takes something off and
 * puts nothing on, which is never refused. It cannot be made twice without the other way between, which is counted.
 * An item names its page and says whether search engines may have it, so turning either writes them all.
 */
function pageWrites({ page, names, items }: Rows, to: z.infer<typeof pageBody>): number {
  const closes = (to.on === false && page.on_at !== null) || (to.searchable === false && page.searchable === 1);
  if (closes && to.on !== true && to.searchable !== true) return 0;
  const all = to.on !== undefined || to.searchable !== undefined;
  return names.length + (all ? items.length : 0);
}
function itemWrites({ names }: Rows, item: ItemRow, to: z.infer<typeof itemBody>): number {
  const seen = ["me", "link", "page"];
  const wider = seen.indexOf(to.visibility ?? item.visibility) - seen.indexOf(item.visibility);
  const closes = wider < 0 || (to.pdf === false && item.pdf === 1) || (to.text === false && item.text === 1);
  if (closes && wider <= 0 && to.pdf !== true && to.text !== true) return 0;
  return names.length + (wider > 0 || to.pdf || to.text ? PER_SHOWN : 1);
}

/**
 * `setupOf` gives what public pages run on, or null while they are off (the switch, or no bucket): then every route here
 * is not found.
 */
export function publicRoutes(
  setupOf: (env: Env) => Promise<PublicSetup | null>,
  deps: LibraryDeps = defaultDeps,
): readonly Route[] {
  const front = memberFront(deps);
  const on = (method: string, path: string, handler: (call: Call) => Promise<Response>): Route =>
    route(
      [method],
      path,
      "api",
      front(
        async (ctx, match) => {
          const setup = await setupOf(ctx.env);
          if (!setup) return fail("not_found");
          return handler({ ...ctx, setup, userId: ctx.member.userId, id: match.pathname.groups.id ?? "" });
        },
        method === "GET" ? "read" : "write",
      ),
    );

  const rowsOf = ({ setup, userId }: Call) => readRows(setup.db, userId, setup.kinds);
  const seen = (failed: boolean) => ({ now: Date.now(), failed });
  const page = (c: Call, rows: Rows | null, failed: boolean) => viewOf(rows, c.setup, seen(failed));
  /** The items of `ids` as they now are, in that order. */
  const items = (c: Call, rows: Rows | null, failed: boolean, ids: readonly string[]) => {
    const all = page(c, rows, failed).sections.flatMap((s) => s.items);
    return ids.flatMap((id) => all.filter((i) => i.id === id));
  };

  /** The end of every write but an order: true when the bucket did not take it. */
  const projected = async (c: Call): Promise<{ failed: boolean; rows: Rows | null }> => {
    const done = await project(c.setup, c.userId);
    const rows = await rowsOf(c);
    const unasked = rows?.items.some((i) => i.link_id !== null && i.check_state === "waiting");
    c.execution.waitUntil(
      (async () => {
        try {
          if (unasked) await checkPublicLinks(c.env, c.config, c.setup.kinds);
        } finally {
          await settle(c.setup, c.userId);
        }
      })(),
    );
    return { failed: !done, rows };
  };
  const pageAfter = async (c: Call, status = 200) => {
    const { failed, rows } = await projected(c);
    return json(page(c, rows, failed), status);
  };

  /** The refusal past the account's writes of the day. */
  const over = async (c: Call, writes: number): Promise<Response | null> => {
    if (writes === 0) return null;
    const taken = await (await spendWithSettings(c.env)).take("page_write_user", writes, c.userId);
    return !taken.ok && taken.reason === "cap_hit" ? fail("rate_limited", undefined, taken.retryAfterSeconds) : null;
  };
  const change = (rows: Rows) => rows.names.length;

  /** A write on a page that has a name, with its body and about how much it writes. */
  const named =
    <T>(
      schema: z.ZodType<T>,
      work: (c: Call, rows: Rows, body: T) => Promise<Response>,
      writes: (rows: Rows, body: T) => number = change,
    ) =>
    async (c: Call): Promise<Response> => {
      const body = await readJson(c.request, schema);
      if (!body.ok) return body.response;
      const rows = await rowsOf(c);
      if (!rows || !currentName(rows)) return fail("wrong_state");
      return (await over(c, writes(rows, body.value))) ?? work(c, rows, body.value);
    };
  /** A write on one item of the member's page. */
  const onItem =
    <T>(
      schema: z.ZodType<T>,
      work: (c: Call, item: ItemRow, body: T) => Promise<Written>,
      writes: (rows: Rows, item: ItemRow, body: T) => number = (rows) => rows.names.length + PER_SHOWN,
    ) =>
    async (c: Call): Promise<Response> => {
      const body = await readJson(c.request, schema);
      if (!body.ok) return body.response;
      const before = await rowsOf(c);
      const item = itemIn(before, c.id);
      if (!before || !item) return fail("not_found");
      const refused = await over(c, writes(before, item, body.value));
      if (refused) return refused;
      const done = await work(c, item, body.value);
      if (!done.ok) return fail(done.error);
      const { failed, rows } = await projected(c);
      const [view] = items(c, rows, failed, done.ids);
      return view ? json(view) : fail("not_found");
    };
  const pageOr = (c: Call, done: Written, status = 200) => (done.ok ? pageAfter(c, status) : fail(done.error));

  return [
    on("GET", "/api/page", async (c) => json(page(c, await rowsOf(c), false))),
    on("GET", "/api/page/view", async (c) => {
      const drawn = await asApproved(c.setup, c.userId, c.now);
      if (!drawn) return fail("wrong_state");
      const ids = new Map((await rowsOf(c))?.items.map((i) => [i.slug, i.id]));
      const { origin } = c.setup;
      return framed(
        renderPage(drawn.page, {
          ...{ origin, report: `${c.config.origin}/report`, style: PREVIEW_SHEET, script: "" },
          picture: (slug) => `/api/page/items/${ids.get(slug)}/picture`,
        }),
      );
    }),
    on("GET", "/api/page/items/:id/picture", async (c) => {
      // The page's own picture has one too, so not `itemIn`.
      const item = (await rowsOf(c))?.items.find((i) => i.id === c.id);
      if (!item?.copy_key) return fail("not_found");
      const object = await bucketOf(c.setup.pages).get(copyKey(item.slug, item.copy_key, "t.webp"));
      return object ? new Response(object.body, { headers: { "Content-Type": "image/webp" } }) : fail("not_found");
    }),
    on("GET", "/api/page/opens", async (c) => json(await opensOf(c.setup.db, c.userId, c.now))),
    on("GET", "/api/page/name", async (c) => {
      const query = nameQuery.safeParse(Object.fromEntries(new URL(c.request.url).searchParams));
      if (!query.success) return fail("bad_request");
      return json({
        answer: await answerName(c.setup.db, c.userId, query.data.try, c.now, c.config.secrets.codePepper),
      });
    }),
    on("PUT", "/api/page/name", async (c) => {
      const body = await readJson(c.request, nameBody);
      if (!body.ok) return body.response;
      const before = await rowsOf(c);
      const refused = await over(c, 1 + (before ? change(before) : 0));
      if (refused) return refused;
      const answer = await claimName(c.setup.db, c.userId, body.value.name, c.now, c.config.secrets.codePepper);
      const changed = answer === "yours" || answer === "looking";
      const { failed, rows } = changed ? await projected(c) : { failed: false, rows: await rowsOf(c) };
      return json({ answer, page: page(c, rows, failed) });
    }),
    on(
      "PATCH",
      "/api/page",
      named(
        pageBody,
        async (c, _rows, body) => {
          await changePage(c.setup.db, c.userId, body, c.now);
          return pageAfter(c);
        },
        pageWrites,
      ),
    ),
    on(
      "POST",
      "/api/page/items",
      named(
        showBody,
        async (c, before, body) => {
          const done = await showItems(c.setup.db, c.userId, before, body, c.setup.kinds, c.now);
          if (!done.ok) return fail(done.error);
          const { failed, rows } = await projected(c);
          return json({ items: items(c, rows, failed, done.ids) });
        },
        (rows, { files = [], links = [] }) => change(rows) + (files.length + links.length) * PER_SHOWN,
      ),
    ),
    on(
      "PATCH",
      "/api/page/items/:id",
      onItem(itemBody, (c, item, body) => changeItem(c.setup.db, c.userId, item, body, c.now), itemWrites),
    ),
    on("GET", "/api/page/items/:id/text", async (c) => {
      const item = itemIn(await rowsOf(c), c.id);
      if (!item) return fail("not_found");
      const state = textStateOf(item);
      const readable = state === "read" || state === "waiting" || state === "on";
      const text = readable ? await textOf(c.setup, item) : null;
      if (text === null) return fail("wrong_state");
      return json({ hash: item.text_hash, pages: slideText.parse(JSON.parse(text)).pages });
    }),
    on(
      "PUT",
      "/api/page/items/:id/text",
      onItem(textBody, (c, item, { hash }) => agreeText(c.setup.db, c.userId, item, hash, c.now)),
    ),
    on(
      "POST",
      "/api/page/items/:id/link",
      onItem(empty, (c, item) => newAddress(c.setup.db, c.userId, item, c.now)),
    ),
    on("DELETE", "/api/page/items/:id", async (c) => {
      if (!itemIn(await rowsOf(c), c.id)) return fail("not_found");
      await removeItem(c.setup.db, c.userId, c.id, c.now);
      return pageAfter(c);
    }),
    on(
      "POST",
      "/api/page/sections",
      named(sectionBody, async (c, rows, { title }) =>
        pageOr(c, await addSection(c.setup.db, c.userId, rows, title, c.now), 201),
      ),
    ),
    on("PATCH", "/api/page/sections/:id", async (c) => {
      const body = await readJson(c.request, sectionBody);
      if (!body.ok) return body.response;
      const before = await rowsOf(c);
      const refused = before && (await over(c, change(before)));
      if (refused) return refused;
      return pageOr(c, await changeSection(c.setup.db, c.userId, c.id, body.value.title, c.now));
    }),
    on("DELETE", "/api/page/sections/:id", async (c) =>
      pageOr(c, await changeSection(c.setup.db, c.userId, c.id, null, c.now)),
    ),
    on(
      "PUT",
      "/api/page/order",
      named(orderBody, async (c, _rows, { sections }) => {
        await setOrder(c.setup.db, c.userId, sections, c.now);
        const rows = await rowsOf(c);
        c.execution.waitUntil(
          (async () => {
            await new Promise((resolve) => setTimeout(resolve, ORDER_WAIT_MS));
            // A change since then projects this order with its own.
            if ((await rowsOf(c))?.page.rev === rows?.page.rev) await project(c.setup, c.userId);
          })(),
        );
        return json(page(c, rows, false));
      }),
    ),
    on(
      "PUT",
      "/api/page/picture",
      named(
        pictureBody,
        async (c, rows, { file }) =>
          pageOr(c, await setPicture(c.setup.db, c.userId, rows, file, c.setup.kinds, c.now)),
        (rows, { file }) => {
          if (file !== null) return change(rows) + PER_SHOWN;
          return rows.items.some((i) => i.role === "picture") ? 0 : change(rows);
        },
      ),
    ),
  ];
}
