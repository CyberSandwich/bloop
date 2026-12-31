// A page's name: whether a member can have it, and claiming it, once and for good. An admin alone changes it (decide.ts).
import type { NAME_ANSWERS } from "../../shared/contract/page.ts";
import { nameOf, newNameRefusal, skeleton } from "../../shared/public/names.ts";
import type { BatchDb, Db } from "../auth/db.ts";
import { hmacHex, newRef } from "../ids.ts";
import { bump } from "./items.ts";

type NameAnswer = (typeof NAME_ANSWERS)[number];

/**
 * What stays of a name once its account is erased: the key under which nobody gets it again, and no name. It is made
 * with CODE_PEPPER, as a blocked address is (moderation/blocks.ts).
 */
export const erasedName = async (pepper: string, key: string): Promise<string> =>
  `v1:${await hmacHex(pepper, `name:${key}`)}`;

/**
 * Whether the member can have what they typed. Without the pepper no erased name can be told, so none is free. The table
 * keeps one row for all look-alikes, so another spelling of the member's own name is `taken` too.
 */
export async function answerName(db: Db, userId: string, typed: string, pepper: string | null): Promise<NameAnswer> {
  const name = nameOf(typed);
  const mine = await db
    .prepare("SELECT name FROM public_name WHERE user_id = ?1 AND current = 1")
    .bind(userId)
    .first<{ name: string }>();
  // Before any rule for new names: what a member holds stays theirs.
  if (mine?.name === name) return "yours";
  const refused = newNameRefusal(name);
  if (refused) return refused;
  if (mine) return "taken";
  if (!pepper) return "taken";
  const holder = await db
    .prepare("SELECT 1 FROM public_name WHERE skeleton IN (?1, ?2) AND (user_id IS NOT ?3 OR name IS NOT ?4)")
    .bind(skeleton(name), await erasedName(pepper, skeleton(name)), userId, name)
    .first();
  return holder ? "taken" : "free";
}

/** Claims the name; the answer is what it now is to the member. */
export async function claimName(
  db: BatchDb,
  userId: string,
  typed: string,
  now: number,
  pepper: string | null,
): Promise<NameAnswer> {
  const answer = await answerName(db, userId, typed, pepper);
  if (answer !== "free" || !pepper) return answer;
  const name = nameOf(typed);
  const key = skeleton(name);
  // Two at once: the batches run one after the other, and the second finds the row there.
  await db.batch([
    db
      .prepare("INSERT OR IGNORE INTO public_page (user_id, id, created_at, draft_rev) VALUES (?1, ?2, ?3, ?3)")
      .bind(userId, newRef(), now),
    db
      .prepare(
        `INSERT INTO public_name (skeleton, name, user_id, current, created_at)
         SELECT ?2, ?4, ?1, 1, ?5
         WHERE NOT EXISTS (SELECT 1 FROM public_name o WHERE o.skeleton IN (?2, ?3) AND o.user_id IS NOT ?1)
           AND NOT EXISTS (SELECT 1 FROM public_name o WHERE o.user_id = ?1 AND o.current = 1)
         ON CONFLICT (skeleton) DO UPDATE SET current = 1, created_at = excluded.created_at, until = NULL`,
      )
      .bind(userId, key, await erasedName(pepper, key), name, now),
    bump(db, userId, now),
  ]);
  return answerName(db, userId, name, pepper);
}
