// What one answer adds to the count of opens: a random id of what was opened, and nothing about who opened it. Never a
// page's name, which can be a person's own: Cloudflare keeps the point for months, whatever happens to the page. It adds
// the time, from which src/worker/public/opens.ts takes the day.
import { RANDOM_ID } from "../shared/public/manifest.ts";

/** Search engines, link previews and scripts that say what they are. CUBOT makes phones. */
const ROBOT = /(?<!cu)bot|crawl|spider|slurp|preview|whatsapp|headless|curl|wget|python|https?:\/\//i;

/**
 * The data point of an answer with `status`, or null when nobody opened a page or an item: `i/<slug>`, or `pageId`, the
 * `id` of the page's manifest, null when the answer is no page. 304 counts, since a browser asks again at every visit.
 * The id is the index, so each is sampled by itself.
 */
export function opened(request: Request, status: number, pageId: string | null): { indexes: [string] } | null {
  const agent = request.headers.get("User-Agent") ?? "";
  if (request.method !== "GET" || (status !== 200 && status !== 304) || agent === "" || ROBOT.test(agent)) return null;
  if (pageId !== null) return { indexes: [pageId] };
  const [, first, slug = "", ...more] = new URL(request.url).pathname.replace(/\/$/, "").split("/");
  return first === "i" && RANDOM_ID.test(slug) && more.length === 0 ? { indexes: [`i/${slug}`] } : null;
}
