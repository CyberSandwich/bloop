// `bloop.here/<username>`: the address people type and print. It sends a visitor on to the public pages' own address.
import { nameOf, nameRefusal } from "../../shared/public/names.ts";
import { withHeaders } from "../headers.ts";
import { redirect } from "../http.ts";

/** The public pages' address with no slash at the end, or null while they are off. */
export type PublicSite = () => Promise<string | null>;

/**
 * The way on for a path that is one name somebody could have, or null. Whether anybody has it is not looked up: the
 * public address says so, and this one costs no query. Asked only for a path nothing else answers (pages.ts), and never
 * stored, so it ends with the switch.
 */
export async function forward(path: string, site: PublicSite): Promise<Response | null> {
  const name = nameOf(path.slice(1));
  if (nameRefusal(name) !== null) return null;
  const origin = await site();
  if (!origin) return null;
  return withHeaders(redirect(`${origin}/${name}`, 302, { "Cache-Control": "no-store" }), "landing");
}
