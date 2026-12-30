// Public pages as the app runs them: switched on for files too, and a member's page with one item open.
import { env } from "cloudflare:workers";
import { PUBLIC_KINDS } from "../src/shared/public/manifest.ts";
import { configFor } from "../src/worker/config.ts";
import { missingFor } from "../src/worker/public/gate.ts";
import { type PublicSetup, settle, setupOf } from "../src/worker/public/project.ts";
import { KEY } from "../src/worker/public/rule.ts";
import { changePage, claimName, readRows, showItems } from "../src/worker/public/store.ts";
import { readSettings } from "../src/worker/settings.ts";
import { d1 } from "./harness.ts";
import { converted } from "./library-live.ts";

/** PUBLIC_PAGES_ORIGIN of the vitest configs. */
export const PAGES = "https://pages.test";
export const setup = setupOf(env, { kinds: PUBLIC_KINDS, origin: PAGES }) as PublicSetup;

export async function setSetting(key: string, value: string | null): Promise<void> {
  if (value === null) await d1("DELETE FROM setting WHERE key = ?", key);
  else await d1("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES (?, ?, 0)", key, value);
  // The isolate trusts its last read for a while.
  await readSettings(env, { fresh: true });
}

export async function openFiles(): Promise<void> {
  for (const key of missingFor("files", {}, 0)) await setSetting(key, "2020-01-01");
  await setSetting("public_files", "on");
}
export async function openPublic(): Promise<void> {
  await openFiles();
  await setSetting("public", "on");
}

/** For an UPDATE of public_item: the answer of a check about what the item has now. */
export const CLEAR = `check_state = 'clear', check_key = ${KEY.replace(/\bi\./g, "public_item.")}`;

let seq = 0;
/** No two alike, for the skeletons of names too. */
export const newName = (): string => {
  const letters = "abcdefghjkmnpqrstuwxyz";
  const n = seq++;
  return `writer-${letters[n % 21]}${letters[Math.floor(n / 21) % 21]}`;
};

/** `source`, a file or link of the member, on a page of theirs that is on and looked at, open to visitors. */
export async function putOnPage(userId: string, kind: "file" | "link", source: string) {
  const name = newName();
  if (kind === "file") {
    const key = `u/${userId}/${source}/v1`;
    await converted(userId, { id: source, ref: `${source}:1`, key: `${key}/orig`, name: "" });
  }
  const config = configFor(env);
  // The suites of the app set no pepper of their own (route-access.test.ts gives one per call).
  const pepper = (config.ok && config.config.secrets.codePepper) || "p".repeat(40);
  const claimed = await claimName(setup.db, userId, name, Date.now(), pepper);
  if (claimed !== "yours") throw new Error(`${name}: ${claimed}`);
  await changePage(setup.db, userId, { on: true }, Date.now());
  await d1("UPDATE public_page SET reviewed_at = 1 WHERE user_id = ?1", userId);
  const rows = await readRows(setup.db, userId, PUBLIC_KINDS);
  if (!rows) throw new Error("no page");
  const ask = { visibility: "page" as const, section: null, pdf: false, [`${kind}s`]: [source] };
  if (!(await showItems(setup.db, userId, rows, ask, PUBLIC_KINDS, Date.now())).ok) throw new Error("not shown");
  await d1(`UPDATE public_item SET ${CLEAR}, passed_id = ?2 WHERE user_id = ?1`, userId, source);
  await d1("UPDATE public_page SET rev = rev + 1 WHERE user_id = ?1", userId);
  if (!(await settle(setup, userId))) throw new Error("not projected");
  const [item] = await d1("SELECT id, slug FROM public_item WHERE user_id = ?1", userId);
  const [page] = await d1("SELECT id FROM public_page WHERE user_id = ?1", userId);
  return { name, id: item?.id as string, slug: item?.slug as string, page: page?.id as string };
}
