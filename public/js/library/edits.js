// The file manager's writes as edits of the whole-library answer (GET /api/library/tree): what a write leaves, painted
// before the server answers, and what a move must ask first. Pure: no DOM, no clock but the `now` the caller passes. The
// server stays the authority: its answer and the read after it replace whatever is drawn here.
/** @import {WireRow} from "../../../src/worker/library/response.ts" */
import { copyName, freeName, nameRefusal } from "../shared/file-name.js";
import { DAY_MS } from "../shared/units.js";
import { dropsOn } from "./gesture.js";

/**
 * @typedef {{id: string, parentId: string | null, name: string, createdAt: number, updatedAt: number}} WireFolder
 * @typedef {{id: string, name: string, items: number, purgeAfter?: number}} TrashFolder
 * @typedef {{folders: WireFolder[], files: WireRow[], trash: {count: number, bytes: number, files: WireRow[],
 *   folders: TrashFolder[]}} & Record<string, unknown>} Wire
 * @typedef {"keep_both" | "replace" | "merge"} Clash
 * @typedef {{id: string, to: string | null, name: string}} Move one item's new folder and name
 */

/** Names compare as the server's do (worker/library/names.ts): case ignored. @param {Iterable<string>} names */
const takenBy = (names) => {
  const taken = new Set([...names].map((n) => n.toLowerCase()));
  return (/** @type {string} */ name) => taken.has(name.toLowerCase());
};

/** @param {Wire} w @param {string} id */
const folderOf = (w, id) => w.folders.find((f) => f.id === id);

/** The folder `id` sits in, null for the top or for an id the library does not hold. @param {Wire} w @param {string} id */
const parentOf = (w, id) => folderOf(w, id)?.parentId ?? w.files.find((f) => f.id === id)?.folderId ?? null;

/** The library's folders as gesture.js reads them: each with the folder it sits in. @param {Wire} w */
const parents = (w) => new Map(w.folders.map((f) => [f.id, { parent: f.parentId }]));

/** The name of an item the answer holds, live or in the trash. @param {Wire} w @param {string} id */
export const nameIn = (w, id) =>
  [...w.folders, ...w.files, ...w.trash.folders, ...w.trash.files].find((r) => r.id === id)?.name ?? "";

/** The ids `ids` hold, themselves included: every folder and file below each. @param {Wire} w @param {readonly string[]} ids */
function subtree(w, ids) {
  const folders = new Set(ids.filter((id) => folderOf(w, id)));
  for (let grew = true; grew; ) {
    grew = false;
    for (const f of w.folders) {
      if (f.parentId === null || !folders.has(f.parentId) || folders.has(f.id)) continue;
      folders.add(f.id);
      grew = true;
    }
  }
  const files = new Set(w.files.filter((f) => ids.includes(f.id) || folders.has(f.folderId ?? "")).map((f) => f.id));
  return { folders, files };
}

/**
 * The names `to` holds, less `except`; `kind` limits them to folders or to files (a move's clash is of a kind with its own).
 * @param {Wire} w @param {string | null} to @param {ReadonlySet<string>} [except] @param {"folder" | "file"} [kind]
 */
const namesIn = (w, to, except = new Set(), kind) => [
  ...(kind === "file" ? [] : w.folders.filter((f) => f.parentId === to && !except.has(f.id)).map((f) => f.name)),
  ...(kind === "folder"
    ? []
    : w.files.filter((f) => (f.folderId ?? null) === to && !except.has(f.id)).map((f) => f.name)),
];

/** What a batch route takes: the ids split into files and folders, unknown ids left out. @param {Wire} w @param {readonly string[]} ids */
export function itemsOf(w, ids) {
  const [live, gone] = [new Set(w.files.map((f) => f.id)), new Set(w.trash.files.map((f) => f.id))];
  const folders = new Set([...w.folders, ...w.trash.folders].map((f) => f.id));
  return {
    files: ids.filter((id) => live.has(id) || gone.has(id)),
    folders: ids.filter((id) => folders.has(id)),
  };
}

/** The trash's count after an edit: what it lists. @param {Wire["trash"]} t @returns {Wire["trash"]} */
const counted = (t) => ({
  ...t,
  count: t.files.length + t.folders.length,
  bytes: t.files.reduce((n, f) => n + f.bytes, 0),
});

/**
 * Into the trash, each with everything inside it: a folder is its row alone, with how many items it held.
 * @param {Wire} w @param {readonly string[]} ids @param {number} now @param {number} days how long the trash keeps them
 * @returns {Wire}
 */
export function trashed(w, ids, now, days) {
  const { folders, files } = subtree(w, ids);
  const purgeAfter = now + days * DAY_MS;
  const tops = w.folders.filter((f) => ids.includes(f.id));
  const items = (/** @type {string} */ id) => subtree(w, [id]);
  return {
    ...w,
    folders: w.folders.filter((f) => !folders.has(f.id)),
    files: w.files.filter((f) => !files.has(f.id)),
    trash: counted({
      ...w.trash,
      files: [
        ...w.files.filter((f) => ids.includes(f.id)).map((f) => ({ ...f, trashedAt: now, purgeAfter })),
        ...w.trash.files,
      ],
      folders: [
        ...tops.map((f) => {
          const held = items(f.id);
          return { id: f.id, name: f.name, items: held.folders.size - 1 + held.files.size, purgeAfter };
        }),
        ...w.trash.folders,
      ],
    }),
  };
}

/**
 * Out of the trash as `before` held them: each id, and what was inside it, back in its folder under its name (Undo of a
 * trash or a Replace). An id `before` did not hold live is left as it is.
 * @param {Wire} w @param {Wire} before @param {readonly string[]} ids @returns {Wire}
 */
export function putBack(w, before, ids) {
  const { folders, files } = subtree(before, ids);
  const [back, liveF, liveD] = [
    new Set([...folders, ...files]),
    new Set(w.files.map((f) => f.id)),
    new Set(w.folders.map((f) => f.id)),
  ];
  return {
    ...w,
    folders: [...w.folders, ...before.folders.filter((f) => folders.has(f.id) && !liveD.has(f.id))],
    files: [...w.files, ...before.files.filter((f) => files.has(f.id) && !liveF.has(f.id))],
    trash: counted({
      ...w.trash,
      files: w.trash.files.filter((f) => !back.has(f.id)),
      folders: w.trash.folders.filter((f) => !back.has(f.id)),
    }),
  };
}

/**
 * Trash's Restore: a file goes back to its folder when that is still in the library, else to the top, under a name free
 * there; a folder's row leaves the trash (where it lands and what it holds come with the next read).
 * @param {Wire} w @param {readonly string[]} ids @returns {Wire}
 */
export function restored(w, ids) {
  const files = [...w.files];
  for (const f of w.trash.files.filter((t) => ids.includes(t.id))) {
    const to = f.folderId && folderOf(w, f.folderId) ? f.folderId : null;
    const { trashedAt: _t, purgeAfter: _p, ...row } = f;
    const name = freeName(
      f.name,
      takenBy([...namesIn(w, to), ...files.filter((x) => (x.folderId ?? null) === to).map((x) => x.name)]),
    );
    files.push({ ...row, name, ...(to ? { folderId: to } : { folderId: undefined }) });
  }
  return {
    ...w,
    files,
    trash: counted({
      ...w.trash,
      files: w.trash.files.filter((f) => !ids.includes(f.id)),
      folders: w.trash.folders.filter((f) => !ids.includes(f.id)),
    }),
  };
}

/** Delete Now and Empty Trash: the trash rows gone for good (`all`: every one). @param {Wire} w @param {readonly string[] | "all"} ids @returns {Wire} */
export function purged(w, ids) {
  const keep = (/** @type {{id: string}} */ r) => ids !== "all" && !ids.includes(r.id);
  return {
    ...w,
    trash: counted({ ...w.trash, files: w.trash.files.filter(keep), folders: w.trash.folders.filter(keep) }),
  };
}

/** Each item into its folder under its name. @param {Wire} w @param {readonly Move[]} moves @returns {Wire} */
export function moved(w, moves) {
  const by = new Map(moves.map((m) => [m.id, m]));
  return {
    ...w,
    folders: w.folders.map((f) => {
      const m = by.get(f.id);
      return m ? { ...f, parentId: m.to, name: m.name } : f;
    }),
    files: w.files.map((f) => {
      const m = by.get(f.id);
      return m ? { ...f, folderId: m.to ?? undefined, name: m.name } : f;
    }),
  };
}

/** A new folder (New Folder, or one made for the selection). @param {Wire} w @param {WireFolder} folder @returns {Wire} */
export const withFolder = (w, folder) => ({ ...w, folders: [...w.folders, folder] });

/** An item named anew; a folder's name, and the id the server gave a folder made a moment ago. @param {Wire} w @param {string} id @param {{name?: string, id?: string}} to @returns {Wire} */
export function renamed(w, id, to) {
  const swap = (/** @type {string | null | undefined} */ at) => (at === id && to.id ? to.id : at);
  return {
    ...w,
    folders: w.folders.map((f) => ({
      ...f,
      ...(f.id === id ? { id: to.id ?? f.id, name: to.name ?? f.name } : {}),
      parentId: swap(f.parentId) ?? null,
    })),
    files: w.files.map((f) => (f.id === id ? { ...f, name: to.name ?? f.name } : f)),
  };
}

/** The name New Folder takes in `to`: `base`, else "base 2" and on. @param {Wire} w @param {string | null} to @param {string} base */
export const newName = (w, to, base) => freeName(base, takenBy(namesIn(w, to)), { folder: true });

/**
 * What a move or copy of `ids` into `to` (null: the top) acts on: never a folder into itself or one inside it; a move
 * leaves out what is already there, a copy keeps it (its copy is named "copy").
 * @param {Wire} w @param {readonly string[]} ids @param {string | null} to @param {boolean} copy
 */
export const movable = (w, ids, to, copy) =>
  ids.filter(
    (id) =>
      dropsOn(parents(w), [id], to ?? "") &&
      (copy || parentOf(w, id) !== to) &&
      (folderOf(w, id) !== undefined || w.files.some((f) => f.id === id)),
  );

/**
 * Why `typed` cannot name `id` (shared/file-name.js nameRefusal, or a name its folder already holds, case ignored), as
 * a code copy words; null when it can. A file's name is checked with its extension, which a rename keeps.
 * @param {Wire} w @param {string} id @param {string} typed
 * @returns {{code: "chars" | "control" | "period" | "end" | "reserved" | "long" | "taken", name: string} | null}
 */
export function nameProblem(w, id, typed) {
  const name = fullName(w, id, typed);
  const code = nameRefusal(name);
  if (code) return { code, name };
  const to = parentOf(w, id);
  return takenBy(namesIn(w, to, new Set([id])))(name) ? { code: "taken", name } : null;
}

/** The whole name a rename to `typed` gives: a file keeps its extension, added when not typed. @param {Wire} w @param {string} id @param {string} typed */
export function fullName(w, id, typed) {
  const ext = w.files.find((f) => f.id === id)?.ext;
  return ext && !typed.toLowerCase().endsWith(`.${ext.toLowerCase()}`) ? `${typed}.${ext}` : typed;
}

/**
 * The items whose name `to` already holds, as the clash dialog asks them (dialogs.js resolveClashes): `folder`, it meets a
 * folder; `merge`, both are folders and the incoming one holds a name the other lacks.
 * @param {Wire} w @param {readonly string[]} ids movable ones @param {string | null} to
 */
export function clashes(w, ids, to) {
  return ids.flatMap((id) => {
    const folder = !!folderOf(w, id);
    const name = folderOf(w, id)?.name ?? w.files.find((f) => f.id === id)?.name ?? "";
    const meets = holderOf(w, to, name, id, folder);
    if (!meets) return [];
    const lacks = folder && namesIn(w, id).some((n) => !takenBy(namesIn(w, meets))(n));
    return [{ key: id, name, folder, merge: lacks }];
  });
}

/** The item of the same kind in `to` named `name` (case ignored), other than `self`: a file never clashes with a folder. @param {Wire} w @param {string | null} to @param {string} name @param {string} self @param {boolean} folder */
function holderOf(w, to, name, self, folder) {
  const same = (/** @type {{id: string, name: string}} */ r) =>
    r.id !== self && r.name.toLowerCase() === name.toLowerCase();
  return folder
    ? w.folders.find((f) => f.parentId === to && same(f))?.id
    : w.files.find((f) => (f.folderId ?? null) === to && same(f))?.id;
}

/**
 * A move as the clash answers make it: one request per answer (the route takes one `onClash`), the names each item lands
 * under, and the items a Replace sends to the trash. "cancel" leaves an item where it is; a file under Merge keeps both.
 * @param {Wire} w @param {readonly string[]} ids movable ones @param {string | null} to
 * @param {ReadonlyMap<string, string>} answers each clashing id's answer: "keep", "replace", "merge" or "cancel"
 * @returns {{groups: [Clash, string[]][], moves: Move[], replaced: string[], merged: string[]}}
 */
export function plan(w, ids, to, answers) {
  /** @type {Map<Clash, string[]>} */
  const groups = new Map();
  /** @type {Move[]} */
  const moves = [];
  const [replaced, merged] = [/** @type {string[]} */ ([]), /** @type {string[]} */ ([])];
  const leaving = new Set(ids);
  const held = { folder: namesIn(w, to, leaving, "folder"), file: namesIn(w, to, leaving, "file") };
  for (const id of ids) {
    const answer = answers.get(id) ?? "keep";
    if (answer === "cancel") continue;
    const folder = !!folderOf(w, id);
    const taken = held[folder ? "folder" : "file"];
    const name = folderOf(w, id)?.name ?? w.files.find((f) => f.id === id)?.name ?? "";
    const holder = holderOf(w, to, name, id, folder);
    const clash = /** @type {Clash} */ (
      answer === "replace" ? "replace" : answer === "merge" && folder ? "merge" : "keep_both"
    );
    groups.set(clash, [...(groups.get(clash) ?? []), id]);
    if (clash === "merge" && holder) {
      merged.push(id);
      continue;
    }
    if (clash === "replace" && holder) replaced.push(holder);
    const free = clash === "replace" ? name : freeName(name, takenBy(taken), { folder });
    taken.push(free);
    moves.push({ id, to, name: free });
  }
  return { groups: [...groups], moves, replaced, merged };
}

/**
 * A merge as it will show: what the incoming folder holds joins the folder of its name (a name both hold keeps both), and
 * the incoming folder is gone.
 * @param {Wire} w @param {readonly string[]} ids @param {string | null} to @returns {Wire}
 */
export function merged(w, ids, to) {
  let next = w;
  for (const id of ids) {
    const name = folderOf(next, id)?.name ?? "";
    const into = holderOf(next, to, name, id, true);
    if (!into) continue;
    const taken = namesIn(next, into);
    const kids = [...next.folders.filter((f) => f.parentId === id), ...next.files.filter((f) => f.folderId === id)];
    next = moved(
      next,
      kids.map((k) => {
        const free = freeName(k.name, takenBy(taken), { folder: "parentId" in k });
        taken.push(free);
        return { id: k.id, to: into, name: free };
      }),
    );
    next = { ...next, folders: next.folders.filter((f) => f.id !== id) };
  }
  return next;
}

/**
 * Copies into `to`, as they will show until the server names their ids: each is the original's row under a stand-in id,
 * named as the server names a copy (its own name when `to` lacks it, else "stem copy.ext").
 * @param {Wire} w @param {readonly string[]} ids @param {string | null} to @param {(id: string) => string} idOf the stand-in id
 * @returns {Wire}
 */
export function copied(w, ids, to, idOf) {
  const taken = namesIn(w, to);
  /** @param {string} name @param {boolean} folder */
  const nameOf = (name, folder) => {
    const free = takenBy(taken)(name) ? copyName(name, takenBy(taken), { folder }) : name;
    taken.push(free);
    return free;
  };
  const folders = w.folders
    .filter((f) => ids.includes(f.id))
    .map((f) => ({ ...f, id: idOf(f.id), parentId: to, name: nameOf(f.name, true) }));
  const files = w.files
    .filter((f) => ids.includes(f.id))
    .map((f) => ({ ...f, id: idOf(f.id), folderId: to ?? undefined, name: nameOf(f.name, false) }));
  return { ...w, folders: [...w.folders, ...folders], files: [...w.files, ...files] };
}

/** Where `before` held each id and under what name: the moves that put them back (Undo of a move). @param {Wire} before @param {readonly string[]} ids @returns {Move[]} */
export const movesBack = (before, ids) =>
  ids.flatMap((id) => {
    const f = folderOf(before, id);
    const file = before.files.find((x) => x.id === id);
    if (f) return [{ id, to: f.parentId, name: f.name }];
    return file ? [{ id, to: file.folderId ?? null, name: file.name }] : [];
  });
