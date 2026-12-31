// The checks of public files as the app runs them, from the cron: their hashes from the converter, the two providers, and
// the admins' mail (seam: public pages).
import { templateConfig } from "../auth/email.ts";
import type { Config } from "../config.ts";
import { hashJobsFor } from "../convert/deps.ts";
import type { Env } from "../env.ts";
import { sendNow } from "../library/wiring.ts";
import { arachnidShield, type ImageProvider } from "../seams/image-match/index.ts";
import { imageStandIns } from "../seams/image-match/stand-in.ts";
import { BATCH, checkFiles, PUT_BACK } from "./checks.ts";
import { pagePublished } from "./mails.ts";
import { tellOf } from "./notices.ts";
import type { PublicSetup } from "./project.ts";
import { CHILD } from "./review.ts";
import { ITEM_FROM, isPublic, kindsIn, type Open } from "./rule.ts";

/** Stands in for a provider that is not connected: it counts as missing, so no file is public without it. */
const missing = (name: string, need: ImageProvider["need"]): ImageProvider => ({
  ...{ name, need },
  ask: async () => "unknown",
  prove: async () => false,
});

/** Both needs are always named: one that is not set up is told to the admins, never left out. */
function providersOf({ shield, standIns }: Config["publicPages"]): ImageProvider[] {
  if (standIns) return imageStandIns();
  const { user, pass, testHash } = shield;
  return [
    user && pass
      ? arachnidShield({ username: user, password: pass, testHash: testHash ?? undefined })
      : missing("Arachnid Shield", "abuse"),
    // Its place: `hashList`, once it is known how the list arrives. Until then no file is public.
    missing("StopNCII", "intimate"),
  ];
}

/**
 * Mails the owner of a file an admin put back once visitors have it: the checks open it, so no request is there to say so.
 * The mail goes before the mark, so a run cut off between the two mails again and is never silent.
 */
export async function tellOpened(setup: PublicSetup, env: Env, config: Config): Promise<void> {
  const { results } = await setup.db
    .prepare(
      `SELECT s.key, i.slug, u.email FROM ${ITEM_FROM} JOIN setting s ON i.id = substr(s.key, ${PUT_BACK.length + 1})
         JOIN app_user u ON u.id = i.user_id
       WHERE s.key > '${PUT_BACK}' AND s.key < '${PUT_BACK.replace(":", ";")}' AND s.value = i.file_id AND u.email IS NOT NULL
         AND i.live_at IS NOT NULL AND p.projected_rev >= p.rev AND ${isPublic(setup)} AND NOT ${CHILD} LIMIT ${BATCH}`,
    )
    .all<{ key: string; slug: string; email: string }>();
  for (const { key, slug, email } of results) {
    const mail = pagePublished({ address: `${setup.origin}/i/${slug}` }, templateConfig(config));
    if (await sendNow(env, config, { to: email, ...mail }))
      await setup.db.prepare("DELETE FROM setting WHERE key = ?1").bind(key).run();
    else console.error(JSON.stringify({ evt: "public_opened_tell_failed" }));
  }
}

/** The accounts whose page changed. While no kind of file is open nothing is asked, and no provider is missed. */
export async function checkPublicFiles(env: Env, config: Config, kinds: Open): Promise<string[]> {
  if (!kindsIn(kinds).some((kind) => kind !== "link")) return [];
  const { hashes, askForHashes, askForWords } = hashJobsFor(env, kinds);
  await askForWords().catch(() => console.error(JSON.stringify({ evt: "public_words_ask_failed" })));
  const tell = (notice: Parameters<typeof tellOf>[2]) => tellOf(env, config, notice);
  const checks = { kinds, providers: providersOf(config.publicPages), hashes, askForHashes, tell };
  return (await checkFiles(env, checks, Date.now())).changed;
}
