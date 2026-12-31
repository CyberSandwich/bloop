// The way from the app's address to the public pages' own Worker, which has no database, secret or session of the app: a
// visitor's `bloop.here/<name>`, `/i/...` and `/assets/...` are answered there. While the pages have an address of their
// own, a name is sent on to it instead.
import { nameOf, nameRefusal } from "../../shared/public/names.ts";
import { readCookie, SESSION_COOKIE } from "../auth/cookies.ts";
import { withHeaders } from "../headers.ts";
import { redirect } from "../http.ts";
import { SECRET_SHAPE } from "../ids.ts";

/**
 * The public pages' address with no slash at the end, or null while they are off. With a member's id: null as well where
 * that member has no page to fill.
 */
export type PublicSite = (userId?: string) => Promise<string | null>;

/** The binding to the public Worker (wrangler.jsonc `services`). */
export interface ForwardEnv {
  PUBLIC_SITE?: { fetch(request: Request): Promise<Response> };
}

/** The trees of the public host that no page of the app has. */
export const isPublicTree = (path: string): boolean => /^\/(?:assets|i)\//.test(path);

/** All that is passed on of a visitor's request: whose limit it counts for, whether it is a robot, and which bytes. */
const PASSED = ["CF-Connecting-IP", "User-Agent", "Range", "If-Range", "If-None-Match"];

/** A well-formed session cookie, which is not looked up: it only decides whether the page offers Save to Library. */
const hasSession = (request: Request): boolean => SECRET_SHAPE.test(readCookie(request, SESSION_COOKIE) ?? "");

/** The visitor's request as the public Worker gets it, built from nothing: no cookie, no query and no other header. */
function visitorRequest(original: Request, to: URL): Request {
  const headers = new Headers();
  for (const name of PASSED) {
    const value = original.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  if (hasSession(original)) headers.set("X-Bloop-Member", "1");
  // Manual: the new address of a name that moved is the browser's to follow, not this call's.
  return new Request(to, { method: original.method, headers, redirect: "manual" });
}

/**
 * The public Worker's answer for a path of its trees or one name somebody could have, or null. Whether anybody has the
 * name is not looked up, and nothing of the answer is kept, so it ends with the switch. A name is asked for only where no
 * page or file of the app answers (pages.ts).
 * @param original the request as it came
 * @param path its path as pages.ts reads it (`normalizePath`)
 */
export async function forward(
  original: Request,
  path: string,
  env: ForwardEnv,
  site: PublicSite,
): Promise<Response | null> {
  if (original.method !== "GET" && original.method !== "HEAD") return null;
  const tree = isPublicTree(path);
  const name = nameOf(path.slice(1));
  if (!tree && nameRefusal(name) !== null) return null;
  const origin = await site();
  if (!origin) return null;
  const from = new URL(original.url);
  if (origin !== from.origin) {
    return tree ? null : withHeaders(redirect(`${origin}/${name}`, 302, { "Cache-Control": "no-store" }), "landing");
  }
  // Only as it is written: an address that works must hold no words of a stranger beside it.
  if (!env.PUBLIC_SITE || from.pathname.replace(/\/$/, "") !== path) return null;
  const found = await env.PUBLIC_SITE.fetch(visitorRequest(original, new URL(tree ? path : `/${name}`, origin)));
  const answer = new Response(found.body, found);
  answer.headers.delete("Set-Cookie");
  return answer;
}
