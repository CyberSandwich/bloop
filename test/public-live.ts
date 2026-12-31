// Public pages as the app runs them: switched on for files too, and a member's page with one item open.
import { env } from "cloudflare:workers";
import { DAY_MS } from "../public/js/shared/units.js";
import { PUBLIC_KINDS, type PublicKind } from "../src/shared/public/manifest.ts";
import type { Statement } from "../src/worker/auth/db.ts";
import { configFor } from "../src/worker/config.ts";
import { claimName } from "../src/worker/public/claim.ts";
import { confirmDraft } from "../src/worker/public/confirm.ts";
import { missingFor } from "../src/worker/public/gate.ts";
import { bump, setVisibility } from "../src/worker/public/items.ts";
import { type PublicSetup, settle, setupOf } from "../src/worker/public/project.ts";
import { readRows, type Visibility } from "../src/worker/public/rows.ts";
import { KEY } from "../src/worker/public/rule.ts";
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

/** Confirm of the draft as it is now, by an owner who has answered for it. */
export async function confirmAll(userId: string, kinds: readonly PublicKind[] = PUBLIC_KINDS): Promise<void> {
  const rows = await readRows(setup.db, userId, kinds);
  if (!rows) throw new Error("no page");
  const now = Date.now();
  const done = await confirmDraft(setup.db, rows, {
    ...{ userId, seen: rows.page.draft_rev, calm: true, asks: true, kinds, now },
    ...{ due: now + 30 * DAY_MS, over: async () => null },
  });
  if (!done.ok) throw new Error(`not confirmed: ${done.error}`);
}

/** A change of what was confirmed, made by hand: the statements, and the page's number raised so the bucket follows. */
export async function byHand(userId: string, ...writes: Statement[]): Promise<void> {
  await setup.db.batch([...writes, bump(setup.db, userId, Date.now())]);
}
/** An item shown, unlisted or taken off, as the app's own writers leave it: taken off, its address ends. */
export const showAs = (userId: string, id: string, to: Visibility): Promise<void> =>
  byHand(userId, ...setVisibility(setup.db, userId, [id], to, Date.now()));

/**
 * A ready file or a link of the member as a confirmed item of their page, in the rows alone: the page is named if it was
 * not, nothing is checked or looked at, and nothing goes to the bucket. What a case needs beyond that it writes itself.
 */
export async function confirmed(userId: string, kind: "file" | "link", source: string) {
  const [had] = await d1("SELECT name FROM public_name WHERE user_id = ?1 AND current = 1", userId);
  const name = (had?.name as string | undefined) ?? newName();
  if (!had) {
    const config = configFor(env);
    // The suites of the app set no pepper of their own (route-access.test.ts gives one per call).
    const pepper = (config.ok && config.config.secrets.codePepper) || "p".repeat(40);
    const claimed = await claimName(setup.db, userId, name, Date.now(), pepper);
    if (claimed !== "yours") throw new Error(`${name}: ${claimed}`);
  }
  await d1(`UPDATE library_${kind} SET space = 'page' WHERE id = ?1`, source);
  await confirmAll(userId);
  const [item] = await d1(`SELECT id, slug FROM public_item WHERE ${kind}_id = ?1`, source);
  const [page] = await d1("SELECT id FROM public_page WHERE user_id = ?1", userId);
  return { name, id: item?.id as string, slug: item?.slug as string, page: page?.id as string };
}

/** `source`, a file or link of the member, on a page of theirs that is on and looked at, open to visitors. */
export async function putOnPage(userId: string, kind: "file" | "link", source: string) {
  if (kind === "file") {
    const key = `u/${userId}/${source}/v1`;
    await converted(userId, { id: source, ref: `${source}:1`, key: `${key}/orig`, name: "" });
  }
  const made = await confirmed(userId, kind, source);
  await d1("UPDATE public_page SET reviewed_at = 1, on_at = 1 WHERE user_id = ?1", userId);
  await d1(`UPDATE public_item SET ${CLEAR}, passed_id = ?2 WHERE user_id = ?1`, userId, source);
  await d1("UPDATE public_page SET rev = rev + 1 WHERE user_id = ?1", userId);
  if (!(await settle(setup, userId))) throw new Error("not projected");
  return made;
}
