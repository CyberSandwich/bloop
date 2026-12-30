// The checks of public links as the app runs them: after a save and from the cron, with Google's list (seam: public pages).
import type { Config } from "../config.ts";
import type { Env } from "../env.ts";
import { sha256Hex } from "../ids.ts";
import { type LinkRisk, webRisk } from "../seams/link-risk/index.ts";
import { spendWithSettings } from "../spend/guard.ts";
import { checkLinks, FRESH_MS, type Thrift } from "./link-checks.ts";
import { tellOf } from "./notices.ts";
import type { PublicSetup } from "./project.ts";

/** Without a key nobody answers, so a first link waits for a person and what is shown stays. */
const NOBODY: LinkRisk = async () => "unknown";

/** The answers are kept at the edge, by a hash of the address; one that is not there is asked for again. */
export function thriftOf(env: Env): Thrift {
  const key = async (url: string) => `https://link-check.invalid/${await sha256Hex(url)}`;
  return {
    async may(userId) {
      const taken = await (await spendWithSettings(env)).take("link_check_user", 1, userId);
      return taken.ok || taken.reason !== "cap_hit";
    },
    isClear: async (url) => (await caches.default.match(await key(url))) !== undefined,
    async said(url, answer) {
      if (answer === "listed") await caches.default.delete(await key(url));
      else {
        const headers = { "Cache-Control": `max-age=${FRESH_MS / 1000}` };
        await caches.default.put(await key(url), new Response("clear", { headers }));
      }
    },
  };
}

/** The accounts whose page changed. */
export async function checkPublicLinks(env: Env, config: Config, kinds: PublicSetup["kinds"]): Promise<string[]> {
  const key = config.publicPages.webRiskKey;
  const { changed } = await checkLinks(
    env,
    {
      kinds,
      risk: key ? webRisk(key) : NOBODY,
      tell: (notice) => tellOf(env, config, notice),
      ...(key && { thrift: thriftOf(env) }),
    },
    Date.now(),
  );
  return changed;
}
