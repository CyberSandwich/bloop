// Where a file, link or folder lies (seam: library): in a folder, or at the top of one of the owner's two spaces, the
// library (NULL) and their public page ('page'). Both tops have no parent, so whatever asks who is at a top asks the space
// too. A row has its folder's space, and every write that places one, moves its folder or gives it back sets it in the same
// batch, by what the folder says then and never by what was read before: any order of two requests ends alike.
//
// It imports only types: store.ts, link-store.ts and folders.ts all build on it.
import type { Db, Statement } from "../auth/db.ts";

/** The space an item can be put in. The two others ('picture', 'replaced') are the page's own, and in no list. */
export type Space = "page" | null;

/** A row a list may hold; `of` is the table's alias, with its dot. */
export const listed = (of = ""): string => `(${of}space IS NULL OR ${of}space = 'page')`;

/** The rows directly at a place: the folder of one bound parameter, or the top of the space of another. */
export const atPlace = (col: "folder_id" | "parent_id", folder: number, space: number): string =>
  `(${col} IS ?${folder} AND ${listed()} AND (?${folder} IS NOT NULL OR space IS ?${space}))`;

/** The space a row has once it is put there. */
export const spaceAt = (folder: number, space: number): string =>
  `(CASE WHEN ?${folder} IS NULL THEN ?${space} ELSE (SELECT o.space FROM library_folder o WHERE o.id = ?${folder}) END)`;

/** The space of a row of `table` where it lies: its folder's, or `top` in SQL at a top. */
export const spaceHere = (table: Table, top: string): string =>
  `(CASE WHEN ${table}.folder_id IS NULL THEN ${top} ELSE (SELECT o.space FROM library_folder o WHERE o.id = ${table}.folder_id) END)`;

/** For the SET of a row back from the trash: into its folder, or to the top of its space while that is in the trash or gone. */
export const backInPlace = (table: Table): string => {
  const live = `EXISTS (SELECT 1 FROM library_folder g WHERE g.id = ${table}.folder_id AND g.trashed_at IS NULL)`;
  return `space = CASE WHEN ${live} THEN ${spaceHere(table, "space")} ELSE space END, folder_id = CASE WHEN ${live} THEN folder_id END`;
};

/** `seed` rows and every folder below them, with their depth; ?1 is the owner. */
export const subtreeOf = (seed: string): string =>
  `WITH RECURSIVE sub(id, d) AS (${seed} UNION ALL SELECT c.id, sub.d + 1 FROM library_folder c JOIN sub ON c.parent_id = sub.id WHERE c.user_id = ?1)`;
export const BELOW_2 = `${subtreeOf("SELECT ?2, 1")} SELECT id FROM sub`;

/** Behind every move of `folder`, within a space too: all that lies below it, the trash's rows too, has its space. */
export const spaceBelow = (db: Db, userId: string, folder: string): Statement[] =>
  (
    [
      ["library_file", "folder_id"],
      ["library_link", "folder_id"],
      ["library_folder", "parent_id"],
    ] as const
  ).map(([table, col]) =>
    db
      .prepare(
        `UPDATE ${table} SET space = (SELECT o.space FROM library_folder o WHERE o.id = ?2)
         WHERE user_id = ?1 AND ${listed()} AND ${col} IN (${BELOW_2})
           AND space IS NOT (SELECT o.space FROM library_folder o WHERE o.id = ?2)`,
      )
      .bind(userId, folder),
  );

type Table = "library_file" | "library_link";
export interface Replacement {
  id: string;
  by: string;
  folder: string | null;
  now: number;
  due: number;
}

/**
 * `by` takes the place of `id`, only if it landed beside it. In the library `id` goes to the trash. On the page one that
 * visitors have stays open to them, out of the draft ('replaced'), until Confirm gives its address to `by`; what `id` was
 * itself put in place of then waits for `by` too. Whether it is done is in the last two answers.
 */
export function replaceIn(
  table: Table,
  db: Db,
  userId: string,
  { id, by, folder, now, due }: Replacement,
): [Statement, Statement, Statement] {
  const col = table === "library_file" ? "file_id" : "link_id";
  const beside = `EXISTS (SELECT 1 FROM ${table} m JOIN ${table} h ON h.id = ?2 AND h.user_id = ?1
    WHERE m.user_id = ?1 AND m.id = ?3 AND m.trashed_at IS NULL AND h.trashed_at IS NULL
      AND m.folder_id IS ?4 AND h.folder_id IS ?4 AND m.space IS h.space)`;
  const on = (sql: string, ...more: unknown[]) => db.prepare(sql).bind(userId, id, by, folder, ...more);
  return [
    on(
      `UPDATE ${table} SET replaced_by = ?3 WHERE user_id = ?1 AND space = 'replaced' AND replaced_by = ?2 AND ${beside}`,
    ),
    on(
      `UPDATE ${table} SET space = 'replaced', replaced_by = ?3 WHERE user_id = ?1 AND id = ?2 AND space = 'page' AND ${beside}
         AND EXISTS (SELECT 1 FROM public_item i WHERE i.${col} = ?2 AND i.role = 'item' AND i.visibility != 'me')`,
    ),
    on(`UPDATE ${table} SET trashed_at = ?5, purge_after = ?6 WHERE user_id = ?1 AND id = ?2 AND ${beside}`, now, due),
  ];
}

const backIn = (table: Table): string =>
  `UPDATE ${table} SET space = ${spaceHere(table, "'page'")}, replaced_by = NULL
   WHERE user_id = ?1 AND space = 'replaced' AND trashed_at IS NULL`;
/** A replaced file or link back where it lies, on the page unless its folder has left: the Undo of a Replace. */
export const unreplace = (db: Db, userId: string, table: Table, id: string): Statement =>
  db.prepare(`${backIn(table)} AND id = ?2`).bind(userId, id);
/** The same for what the refused upload `by` took the place of, behind the statement that refuses it. */
export const unreplaceRefused = (db: Db, userId: string, by: string): Statement =>
  db
    .prepare(
      `${backIn("library_file")} AND replaced_by = ?2
         AND EXISTS (SELECT 1 FROM library_file r WHERE r.id = ?2 AND r.status = 'refused')`,
    )
    .bind(userId, by);
