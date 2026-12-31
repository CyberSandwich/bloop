// Confirm: the draft takes the place of what visitors have, in one batch that holds only for the draft the owner saw
// (seam: public pages). An item that stays keeps its id, address, copy and look; a new one waits for its check and a look.
import type { PublicKind } from "../../shared/public/manifest.ts";
import type { BatchDb, Statement } from "../auth/db.ts";
import { newRef } from "../ids.ts";
import { spaceHere } from "../library/place.ts";
import { compareDraft, type Difference, overDraft, readDraft, tooMany, trashPicture } from "./draft.ts";
import { changeSource, dropItems, setVisibility } from "./items.ts";
import { pictureIn, type Rows } from "./rows.ts";

/** What showing one thing writes to the bucket at most, about: its manifest twice, and the pictures, words and PDF of its copy. */
export const PER_SHOWN = 8;

/** About how many writes a Confirm leads to; 0 for one that only takes away, which is never refused. */
function writesOf(rows: Rows, d: Difference): number {
  const shown = d.items.filter((i) => i.how === "new" || i.how === "other" || i.how === "again").length;
  const changed = d.items.filter((i) => i.how === "changed").length;
  const adds =
    shown + changed > 0 ||
    d.folders.some((f) => f.how !== "same") ||
    !!d.title ||
    !!d.about ||
    typeof d.picture === "string";
  return adds ? rows.names.length + (shown + Number(typeof d.picture === "string")) * PER_SHOWN + changed : 0;
}

interface Ask<R> {
  userId: string;
  /** The draft the owner saw (`PageView.seen`). */
  seen: number;
  /** They said that what is new shows no serious violence. */
  calm: boolean;
  /** Whether a new file needs that answer from this owner. */
  asks: boolean;
  kinds: readonly PublicKind[];
  now: number;
  /** When what goes to the trash is due. */
  due: number;
  /** The refusal past the account's writes of the day, or null. */
  over: (writes: number) => Promise<R | null>;
}
type Confirmed<R> =
  | { ok: true }
  | { ok: false; error: "wrong_state" | "page_full" | "violence_unanswered" }
  /** Over the day's writes: only what the draft takes away has happened. */
  | { ok: false; error: null; refusal: R };

export async function confirmDraft<R>(db: BatchDb, rows: Rows, ask: Ask<R>): Promise<Confirmed<R>> {
  const { userId, now, due } = ask;
  const draft = await readDraft(db, userId);
  if (draft.rev !== ask.seen || rows.page.draft_rev !== ask.seen) return { ok: false, error: "wrong_state" };
  const d = compareDraft(rows, draft, ask.kinds);
  if (tooMany(d)) return { ok: false, error: "page_full" };
  const unsaid = d.items.some((i) => !i.link && (i.item === null || i.how === "other" || i.item.calm_at === null));
  if (ask.asks && !ask.calm && (unsaid || typeof d.picture === "string"))
    return { ok: false, error: "violence_unanswered" };

  const on = (sql: string, ...more: unknown[]) => db.prepare(sql).bind(userId, ...more);
  const picture = pictureIn(rows);
  /** The picture that was confirmed goes, and its file with it. */
  const noPicture = picture
    ? [...dropItems(db, userId, [picture.id], now), trashPicture(db, userId, now, due, "id = ?4", picture.file_id)]
    : [];

  const refusal = await ask.over(writesOf(rows, d));
  if (refusal !== null) {
    // An item that waits to go over to a file that took its place stays as it is.
    const waiting = new Set(d.items.flatMap((i) => (i.how === "other" && i.item ? [i.item.id] : [])));
    const cleared = (["title", "about"] as const).filter((word) => d[word] === "");
    const batch = [
      ...dropItems(
        db,
        userId,
        d.goneItems.filter((id) => !waiting.has(id)),
        now,
      ),
      ...(d.picture === null
        ? [...noPicture, on("UPDATE public_page SET draft_picture = NULL WHERE user_id = ?1")]
        : []),
      ...cleared.map((word) => on(`UPDATE public_page SET ${word} = '', draft_${word} = NULL WHERE user_id = ?1`)),
    ];
    if (batch.length > 0 && !(await overDraft(db, userId, ask.seen, now, batch)))
      return { ok: false, error: "wrong_state" };
    return { ok: false, error: null, refusal };
  }

  const calm = ask.calm ? now : null;
  const kept = d.items.flatMap((i) => (i.item ? [{ id: i.item.id, title: i.title, folder: i.folder }] : []));
  const added = d.items.filter((i) => i.item === null);
  const insert = (table: "file" | "link", items: typeof added): Statement[] =>
    items.length === 0
      ? []
      : [
          on(
            `INSERT INTO public_item (id, user_id, slug, ${table}_id, section_id, visibility, title, calm_at, created_at)
             SELECT x.value ->> 'id', ?1, x.value ->> 'slug', s.id, x.value ->> 'folder', 'page', x.value ->> 'title', ?3, ?4
             FROM json_each(?2) x JOIN library_${table} s ON s.id = x.value ->> 'source' AND s.user_id = ?1 AND s.space = 'page' AND s.trashed_at IS NULL`,
            JSON.stringify(
              items.map((i) => ({
                ...{ id: newRef(), slug: newRef(), source: i.source, title: i.title, folder: i.folder },
              })),
            ),
            table === "link" ? null : calm,
            now,
          ),
        ];
  const replaced = (table: "library_file" | "library_link") =>
    on(
      `UPDATE ${table} SET trashed_at = ?2, purge_after = ?3, replaced_by = NULL, space = ${spaceHere(table, "'page'")}
       WHERE user_id = ?1 AND space = 'replaced' AND trashed_at IS NULL`,
      now,
      due,
    );
  const done = await overDraft(db, userId, ask.seen, now, [
    on(
      `UPDATE public_page SET title = COALESCE(draft_title, title), about = COALESCE(draft_about, about),
         draft_title = NULL, draft_about = NULL, draft_picture = NULL WHERE user_id = ?1`,
    ),
    on(
      `INSERT INTO public_section (id, user_id, title, position, parent_id, folder_id)
       SELECT x.value ->> 'id', ?1, x.value ->> 'title', 0, x.value ->> 'parent', x.value ->> 'folder' FROM json_each(?2) x`,
      JSON.stringify(d.folders.filter((f) => f.how === "new")),
    ),
    on(
      `UPDATE public_section SET title = x.value ->> 'title', parent_id = x.value ->> 'parent' FROM json_each(?2) x
       WHERE public_section.user_id = ?1 AND public_section.id = x.value ->> 'id'`,
      JSON.stringify(d.folders.filter((f) => f.how === "changed")),
    ),
    ...dropItems(db, userId, d.goneItems, now),
    ...d.items.flatMap((i) => {
      if (i.how !== "other" || !i.item) return [];
      return [changeSource(db, userId, (i.item.file_id ?? i.item.link_id) as string, i.source, now)];
    }),
    ...setVisibility(
      db,
      userId,
      // Also one that goes over to another file after its own had been off the page.
      d.items.flatMap((i) => (i.item && i.item.visibility !== "page" ? [i.item.id] : [])),
      "page",
      now,
    ),
    on(
      `UPDATE public_item SET title = x.value ->> 'title', section_id = x.value ->> 'folder',
         calm_at = CASE WHEN file_id IS NOT NULL THEN COALESCE(calm_at, ?3) END FROM json_each(?2) x
       WHERE public_item.user_id = ?1 AND public_item.id = x.value ->> 'id'`,
      JSON.stringify(kept),
      calm,
    ),
    ...insert(
      "file",
      added.filter((i) => !i.link),
    ),
    ...insert(
      "link",
      added.filter((i) => i.link),
    ),
    on(
      "DELETE FROM public_section WHERE user_id = ?1 AND id IN (SELECT value FROM json_each(?2))",
      JSON.stringify(d.goneFolders),
    ),
    replaced("library_file"),
    replaced("library_link"),
    ...(d.picture === undefined ? [] : noPicture),
    ...(typeof d.picture === "string"
      ? [
          // No title: the file's name is not for visitors, and nobody was asked for one.
          on(
            `INSERT INTO public_item (id, user_id, slug, role, file_id, visibility, title, calm_at, created_at)
             SELECT ?2, ?1, ?3, 'picture', id, 'page', '', ?5, ?6 FROM library_file
             WHERE id = ?4 AND user_id = ?1 AND space = 'picture' AND trashed_at IS NULL`,
            newRef(),
            newRef(),
            d.picture,
            calm,
            now,
          ),
        ]
      : []),
  ]);
  return done ? { ok: true } : { ok: false, error: "wrong_state" };
}
