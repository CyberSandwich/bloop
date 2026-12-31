// Opens a day: what is counted, and what the nightly sum keeps. Run by vitest.public.config.ts.
import { env } from "cloudflare:workers";
import { beforeEach, expect, it } from "vitest";
import { opened } from "../../src/public-worker/count.ts";
import { dbOf } from "../../src/worker/auth/db.ts";
import { sumOpens } from "../../src/worker/public/opens.ts";
import { d1 } from "../harness.ts";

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

it("opens are deleted after 90 days, also on a night that cannot be read", async () => {
  for (const day of ["2026-09-22", "2026-09-23"]) await d1("INSERT INTO public_open VALUES ('x', ?, 1)", day);
  await expect(sum(engine({}))).rejects.toThrow("http 500");
  expect((await kept()).map((row) => row.day)).toEqual(["2026-09-23"]);
});
