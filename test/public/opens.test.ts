// Opens a day: what is counted, and what the nightly sum keeps. Run by vitest.public.config.ts.
import { env } from "cloudflare:workers";
import { beforeEach, expect, it } from "vitest";
import { DAY_MS } from "../../public/js/shared/units.js";
import { opened } from "../../src/public-worker/count.ts";
import { dbOf } from "../../src/worker/auth/db.ts";
import { COUNTED, sumOpens } from "../../src/worker/public/opens.ts";
import { d1, member } from "../harness.ts";

const id = () => crypto.randomUUID().replaceAll("-", "").slice(0, 22);
const SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
const visit = (path: string, agent = SAFARI, method = "GET") =>
  new Request(`https://pages.example${path}`, {
    method,
    headers: {
      "User-Agent": agent,
      "CF-Connecting-IP": "203.0.113.7",
      "CF-IPCountry": "GB",
      Referer: "https://from.example/",
      Cookie: "a=b",
    },
  });

it("a data point holds a random id of what was opened, never a name and nothing of the visitor", () => {
  const [slug, page] = [id(), id()];
  // Anything added here is kept about a visit. The day is Cloudflare's own time of the row.
  expect(opened(visit(`/i/${slug}?from=mail`), 200, null)).toEqual({ indexes: [`i/${slug}`] });
  for (const name of ["/ada-l", "/ada-l-new"]) expect(opened(visit(name), 304, page)).toEqual({ indexes: [page] });
  expect(opened(visit("/ada-l"), 200, null)).toBeNull();
});

it("only a page or an item that was shown counts", () => {
  const slug = id();
  for (const status of [302, 404, 429, 503]) expect(opened(visit(`/i/${slug}`), status, null), `${status}`).toBeNull();
  for (const path of ["/robots.txt", "/", `/i/${slug}/${id()}/thumb.webp`, `/i/${slug}/${id()}/file.pdf`])
    expect(opened(visit(path), 200, null), path).toBeNull();
  expect(opened(visit(`/i/${slug}`, SAFARI, "HEAD"), 200, null)).toBeNull();
});

it.each([
  ["Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", false],
  ["facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)", false],
  ["Slackbot-LinkExpanding 1.0", false],
  ["WhatsApp/2.23.20.0", false],
  ["", false],
  ["Mozilla/5.0 (Linux; Android 13; CUBOT P80) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36", true],
])("the visitor '%s' counts: %s", (agent, counts) => {
  expect(opened(visit("/ada", agent), 200, id()) !== null).toBe(counts);
});

const NOW = Date.parse("2026-12-22T03:30:00Z");
/** Analytics Engine with these opens by day and what was opened; a day it does not list fails. */
const engine = (opens: Record<string, [string, unknown][]>, now = NOW, tables = ["other", "public_opens"]) => ({
  token: "t",
  accountId: "a",
  now,
  fetch: (async (_url: unknown, init?: RequestInit) => {
    if (String(init?.body).startsWith("SHOW TABLES"))
      return Response.json({ data: tables.map((dataset) => ({ dataset })) });
    const day = /timestamp >= toDateTime\('(\S+) 00:00:00'\)/.exec(String(init?.body))?.[1] ?? "";
    const rows = opens[day];
    return rows
      ? Response.json({ data: rows.map(([what, n]) => ({ what, opens: n })) })
      : new Response("no", { status: 500 });
  }) as typeof fetch,
});
const kept = () => d1("SELECT of_id, day, opens FROM public_open ORDER BY day, opens");
const sum = (deps: ReturnType<typeof engine>) => sumOpens(dbOf(env.DB), deps);

beforeEach(() => d1("DELETE FROM public_open"));

/** A page and a link on it. */
async function page() {
  const { id: user } = await member();
  const [of, item, link, slug] = [id(), id(), id(), id()];
  await d1("INSERT INTO public_page (user_id, id, created_at) VALUES (?, ?, 1)", user, of);
  await d1(
    "INSERT INTO library_link (id, user_id, url, name, created_at, updated_at) VALUES (?, ?, 'https://a.example/', 'L', 1, 1)",
    link,
    user,
  );
  await d1(
    "INSERT INTO public_item (id, user_id, slug, link_id, title, created_at) VALUES (?, ?, ?, ?, 'T', 1)",
    item,
    user,
    slug,
    link,
  );
  return { of, item, slug };
}

it("a day is summed for what was opened, and a night without opens writes one row", async () => {
  const { of, item, slug } = await page();
  const day = "2026-12-21";
  const opens: [string, unknown][] = [
    [of, "7"],
    [id(), 5],
    [`i/${slug}`, "2"],
    [`i/${id()}`, 9],
  ];
  expect(await sum(engine({ [day]: opens }))).toEqual({ days: 1 });
  const first = [
    { of_id: COUNTED, day, opens: 0 },
    { of_id: item, day, opens: 2 },
    { of_id: of, day, opens: 7 },
  ];
  expect(await kept()).toEqual(first);
  // Again on the same day: nothing is read or added twice.
  expect(await sum(engine({}))).toEqual({ days: 0 });
  await sum(engine({ "2026-12-22": [] }, NOW + DAY_MS));
  expect(await kept()).toEqual([...first, { of_id: COUNTED, day: "2026-12-22", opens: 0 }]);
});

it("a missing night leaves a gap, never a zero, until a later night reads it", async () => {
  const days = async () => (await kept()).map((row) => row.day);
  await sum(engine({ "2026-12-21": [] }));
  await expect(sum(engine({}, NOW + DAY_MS))).rejects.toThrow("http 500");
  const odd = { ...engine({}, NOW + DAY_MS), fetch: (async () => Response.json({ errors: [] })) as typeof fetch };
  await expect(sum(odd)).rejects.toThrow();
  expect(await days()).toEqual(["2026-12-21"]);
  await sum(engine({ "2026-12-22": [], "2026-12-23": [] }, NOW + 2 * DAY_MS));
  expect(await days()).toEqual(["2026-12-21", "2026-12-22", "2026-12-23"]);
});

it("before the first open there is nothing to count, and that is no fault; a refusal is one", async () => {
  expect(await sum(engine({}, NOW, ["other"]))).toEqual({ days: 0 });
  expect(await kept()).toEqual([]);
  const refused = { ...engine({}), fetch: (async () => new Response("no", { status: 403 })) as typeof fetch };
  await expect(sum(refused)).rejects.toThrow("http 403");
});

it("opens are deleted after 90 days, also on a night that cannot be read", async () => {
  for (const day of ["2026-09-22", "2026-09-23"]) await d1("INSERT INTO public_open VALUES ('x', ?, 1)", day);
  await expect(sum(engine({}))).rejects.toThrow("http 500");
  expect((await kept()).map((row) => row.day)).toEqual(["2026-09-23"]);
});
