// The file manager's writes as edits of the whole-library answer (GET /api/library/tree): what a write leaves, painted
// before the server answers, and what a move must ask first. Pure: no DOM, no clock but the `now` the caller passes. The
// server stays the authority: its answer and the read after it replace whatever is drawn here.
/** @import {WireRow} from "../../../src/worker/library/response.ts" */
/** @import {WireLink} from "../shared/links.js" */
import { PAGE, placed } from "../core/place.js";
import { copyName, freeName, nameRefusal } from "../shared/file-name.js";
import { DAY_MS } from "../shared/units.js";
import { dropsOn } from "./gesture.js";

/**
 * @typedef {{id: string, parentId: string | null, name: string, createdAt: number, updatedAt: number, space?: "page" | null}} WireFolder
 * @typedef {{id: string, name: string, items: number, purgeAfter?: number}} TrashFolder
 * @typedef {{folders: WireFolder[], files: WireRow[], links?: WireLink[], trash: {count: number, bytes: number,
 *   files: WireRow[], links?: WireLink[], folders: TrashFolder[]}} & Record<string, unknown>} Wire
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

/** The live links and the trashed ones of an answer. @param {Wire} w */
const linksOf = (w) => w.links ?? [];
/** @param {Wire} w */
const trashLinksOf = (w) => w.trash.links ?? [];

/** What an id is in the answer: a folder, a link, or else a file. @param {Wire} w @param {string} id @returns {"folder" | "link" | "file"} */
const entryKind = (w, id) => (folderOf(w, id) ? "folder" : linksOf(w).some((l) => l.id === id) ? "link" : "file");

/** Where a row sits, as a place (core/place.js): its folder, else the top of its space. @param {string | null | undefined} folder @param {object} row */
const sitsIn = (folder, row) => folder ?? ("space" in row && row.space === PAGE ? PAGE : null);

/** A row's own words for a place: its folder under `key`, and its space. @template {"parentId" | "folderId"} K @param {string | null} place @param {K} key */
export function rowPlace(place, key) {
  const { folder, space = null } = placed(place);
  return /** @type {Record<K, K extends "parentId" ? string | null : string | undefined> & {space: "page" | null}} */ ({
    [key]: key === "parentId" ? folder : (folder ?? undefined),
    space,
  });
}

/** Where `id` sits, null for the top or for an id the library does not hold. @param {Wire} w @param {string} id */
const parentOf = (w, id) => {
  const folder = folderOf(w, id);
  if (folder) return sitsIn(folder.parentId, folder);
  const row = [...w.files, ...linksOf(w)].find((f) => f.id === id);
  return row ? sitsIn(row.folderId, row) : null;
};

/** The library's folders as gesture.js reads them: each with the folder it sits in. @param {Wire} w */
const parents = (w) => new Map(w.folders.map((f) => [f.id, { parent: f.parentId }]));

/** The name of an item the answer holds, live or in the trash. @param {Wire} w @param {string} id */
export const nameIn = (w, id) =>
  [...w.folders, ...w.files, ...linksOf(w), ...w.trash.folders, ...w.trash.files, ...trashLinksOf(w)].find(
    (r) => r.id === id,
  )?.name ?? "";

/** The ids `ids` hold, themselves included: every folder, file and link below each. @param {Wire} w @param {readonly string[]} ids */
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
  const links = new Set(
    linksOf(w)
      .filter((l) => ids.includes(l.id) || folders.has(l.folderId ?? ""))
      .map((l) => l.id),
  );
  return { folders, files, links };
}

/** A refused upload holds no name, as on the server: the list never shows it. @param {object} row */
const holdsName = (row) => !("status" in row && row.status === "refused");

/**
 * The names `to` holds, less `except`; `kind` limits them to one kind (a move's clash is of a kind with its own: a link
 * meets links, a file files, a folder folders); without one, the folders' and the files' (a link's name is its own).
 * @param {Wire} w @param {string | null} to @param {ReadonlySet<string>} [except] @param {"folder" | "file" | "link"} [kind]
 */
const namesIn = (w, to, except = new Set(), kind) => {
  const at = (/** @type {{id: string, folderId?: string | undefined}} */ f) =>
    sitsIn(f.folderId, f) === to && !except.has(f.id);
  return [
    ...(!kind || kind === "folder" ? w.folders.filter((f) => sitsIn(f.parentId, f) === to && !except.has(f.id)) : []),
    ...(!kind || kind === "file" ? w.files.filter((f) => at(f) && holdsName(f)) : []),
    ...(kind === "link" ? linksOf(w).filter(at) : []),
  ].map((r) => r.name);
};

/** What a batch route takes: the ids split into files, folders and links, unknown ids left out. @param {Wire} w @param {readonly string[]} ids */
export function itemsOf(w, ids) {
  const [live, gone] = [new Set(w.files.map((f) => f.id)), new Set(w.trash.files.map((f) => f.id))];
  const folders = new Set([...w.folders, ...w.trash.folders].map((f) => f.id));
  const links = new Set([...linksOf(w), ...trashLinksOf(w)].map((l) => l.id));
  return {
    files: ids.filter((id) => live.has(id) || gone.has(id)),
    folders: ids.filter((id) => folders.has(id)),
    links: ids.filter((id) => links.has(id)),
  };
}

/** The trash's count after an edit: what it lists. @param {Wire["trash"]} t @returns {Wire["trash"]} */
const counted = (t) => ({
  ...t,
  count: t.files.length + t.folders.length + (t.links ?? []).length,
  bytes: t.files.reduce((n, f) => n + f.bytes, 0),
});

/**
 * Into the trash, each with everything inside it: a folder is its row alone, with how many items it held.
 * @param {Wire} w @param {readonly string[]} ids @param {number} now @param {number} days how long the trash keeps them
 * @returns {Wire}
 */
export function trashed(w, ids, now, days) {
  const { folders, files, links } = subtree(w, ids);
  const purgeAfter = now + days * DAY_MS;
  const tops = w.folders.filter((f) => ids.includes(f.id));
  const items = (/** @type {string} */ id) => subtree(w, [id]);
  return {
    ...w,
    folders: w.folders.filter((f) => !folders.has(f.id)),
    files: w.files.filter((f) => !files.has(f.id)),
    links: linksOf(w).filter((l) => !links.has(l.id)),
    trash: counted({
      ...w.trash,
      files: [
        ...w.files.filter((f) => ids.includes(f.id)).map((f) => ({ ...f, trashedAt: now, purgeAfter })),
        ...w.trash.files,
      ],
      links: [
        ...linksOf(w)
          .filter((l) => ids.includes(l.id))
          .map((l) => ({ ...l, trashedAt: now, purgeAfter })),
        ...trashLinksOf(w),
      ],
      folders: [
        ...tops.map((f) => {
          const held = items(f.id);
          return {
            id: f.id,
            name: f.name,
            items: held.folders.size - 1 + held.files.size + held.links.size,
            purgeAfter,
          };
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
  const { folders, files, links } = subtree(before, ids);
  const [back, liveF, liveD, liveL] = [
    new Set([...folders, ...files, ...links]),
    new Set(w.files.map((f) => f.id)),
    new Set(w.folders.map((f) => f.id)),
    new Set(linksOf(w).map((l) => l.id)),
  ];
  return {
    ...w,
    folders: [...w.folders, ...before.folders.filter((f) => folders.has(f.id) && !liveD.has(f.id))],
    files: [...w.files, ...before.files.filter((f) => files.has(f.id) && !liveF.has(f.id))],
    links: [...linksOf(w), ...linksOf(before).filter((l) => links.has(l.id) && !liveL.has(l.id))],
    trash: counted({
      ...w.trash,
      links: trashLinksOf(w).filter((l) => !back.has(l.id)),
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
    // Back into its own folder, else to the top of its own space.
    const folderId = f.folderId && folderOf(w, f.folderId) ? f.folderId : undefined;
    const { trashedAt: _t, purgeAfter: _p, ...row } = f;
    const to = sitsIn(folderId, row);
    const taken = files.filter((x) => sitsIn(x.folderId, x) === to).map((x) => x.name);
    const name = freeName(f.name, takenBy([...namesIn(w, to), ...taken]));
    files.push({ ...row, name, folderId });
  }
  const links = [...linksOf(w)];
  for (const l of trashLinksOf(w).filter((t) => ids.includes(t.id))) {
    const folderId = l.folderId && folderOf(w, l.folderId) ? l.folderId : undefined;
    const { trashedAt: _t, purgeAfter: _p, ...row } = l;
    const to = sitsIn(folderId, row);
    const name = freeName(l.name, takenBy(links.filter((x) => sitsIn(x.folderId, x) === to).map((x) => x.name)));
    links.push({ ...row, name, folderId });
  }
  return {
    ...w,
    files,
    links,
    trash: counted({
      ...w.trash,
      links: trashLinksOf(w).filter((l) => !ids.includes(l.id)),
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
    trash: counted({
      ...w.trash,
      files: w.trash.files.filter(keep),
      links: trashLinksOf(w).filter(keep),
      folders: w.trash.folders.filter(keep),
    }),
  };
}

/** Each item into its folder under its name. @param {Wire} w @param {readonly Move[]} moves @returns {Wire} */
export function moved(w, moves) {
  const by = new Map(moves.map((m) => [m.id, m]));
  return {
    ...w,
    folders: w.folders.map((f) => {
      const m = by.get(f.id);
      return m ? { ...f, ...rowPlace(m.to, "parentId"), name: m.name } : f;
    }),
    files: w.files.map((f) => {
      const m = by.get(f.id);
      return m ? { ...f, ...rowPlace(m.to, "folderId"), name: m.name } : f;
    }),
    links: linksOf(w).map((l) => {
      const m = by.get(l.id);
      return m ? { ...l, ...rowPlace(m.to, "folderId"), name: m.name } : l;
    }),
  };
}

/** A new folder (New Folder, or one made for the selection). @param {Wire} w @param {WireFolder} folder @returns {Wire} */
export const withFolder = (w, folder) => ({ ...w, folders: [...w.folders, folder] });

/** An item named anew. @param {Wire} w @param {string} id @param {{name: string}} to @returns {Wire} */
export function renamed(w, id, { name }) {
  /** @template {{id: string, name: string}} R @param {R} row */
  const named = (row) => (row.id === id ? { ...row, name } : row);
  return { ...w, folders: w.folders.map(named), files: w.files.map(named), links: linksOf(w).map(named) };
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
      [w.folders, w.files, linksOf(w)].some((list) => list.some((it) => it.id === id)),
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
  // The server numbers a link's name among its links itself.
  if (entryKind(w, id) === "link") return null;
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
 * folder; `merge`, both are folders and the incoming one holds a name the other lacks; `shown`, what it meets where visitors
 * have that, or anything in it.
 * @param {Wire} w @param {readonly string[]} ids movable ones @param {string | null} to
 */
export function clashes(w, ids, to) {
  return ids.flatMap((id) => {
    const kind = entryKind(w, id);
    const folder = kind === "folder";
    const name = nameIn(w, id);
    const meets = holderOf(w, to, name, id, kind);
    if (!meets) return [];
    const lacks = folder && namesIn(w, id).some((n) => !takenBy(namesIn(w, meets))(n));
    return [{ key: id, name, folder, merge: lacks, shown: hasPublic(w, meets) ? kind : "" }];
  });
}

/** Whether visitors have the item, or anything in it. @param {Wire} w @param {string} id */
export function hasPublic(w, id) {
  const { files, links } = subtree(w, [id]);
  return [...w.files, ...linksOf(w)].some((f) => f.public && (files.has(f.id) || links.has(f.id)));
}

/** The item of the same kind in `to` named `name` (case ignored), other than `self`: a file never clashes with a folder or a link. @param {Wire} w @param {string | null} to @param {string} name @param {string} self @param {"folder" | "link" | "file"} kind */
function holderOf(w, to, name, self, kind) {
  const same = (/** @type {{id: string, name: string}} */ r) =>
    r.id !== self && r.name.toLowerCase() === name.toLowerCase();
  return kind === "folder"
    ? w.folders.find((f) => sitsIn(f.parentId, f) === to && same(f))?.id
    : (kind === "link" ? linksOf(w) : w.files).find((f) => sitsIn(f.folderId, f) === to && holdsName(f) && same(f))?.id;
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
  const held = {
    folder: namesIn(w, to, leaving, "folder"),
    file: namesIn(w, to, leaving, "file"),
    link: namesIn(w, to, leaving, "link"),
  };
  for (const id of ids) {
    const answer = answers.get(id) ?? "keep";
    if (answer === "cancel") continue;
    const kind = entryKind(w, id);
    const folder = kind === "folder";
    const taken = held[kind];
    const name = nameIn(w, id);
    const holder = holderOf(w, to, name, id, kind);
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
    const into = holderOf(next, to, name, id, "folder");
    if (!into) continue;
    const taken = namesIn(next, into);
    const kids = [
      ...next.folders.filter((f) => f.parentId === id),
      ...next.files.filter((f) => f.folderId === id),
      ...linksOf(next).filter((l) => l.folderId === id),
    ];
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
    .map((f) => ({ ...f, id: idOf(f.id), ...rowPlace(to, "parentId"), name: nameOf(f.name, true) }));
  const files = w.files
    .filter((f) => ids.includes(f.id))
    .map((f) => ({ ...f, id: idOf(f.id), ...rowPlace(to, "folderId"), name: nameOf(f.name, false) }));
  // A link's second name is a number, as the server gives it.
  const linkNames = namesIn(w, to, new Set(), "link");
  const links = linksOf(w)
    .filter((l) => ids.includes(l.id))
    .map((l) => {
      const name = freeName(l.name, takenBy(linkNames), { folder: true });
      linkNames.push(name);
      return { ...l, id: idOf(l.id), ...rowPlace(to, "folderId"), name };
    });
  return {
    ...w,
    folders: [...w.folders, ...folders],
    files: [...w.files, ...files],
    ...(links.length ? { links: [...linksOf(w), ...links] } : {}),
  };
}

/** A new link (Add Link). @param {Wire} w @param {WireLink} link @returns {Wire} */
export const withLink = (w, link) => ({ ...w, links: [...linksOf(w), link] });

/**
 * A batch body as the requests a route takes: each route holds at most `max` links, so more go in requests of their own.
 * `links` is sent only when there are some.
 * @param {ReturnType<typeof itemsOf>} items @param {number} max
 * @returns {{files: string[], folders: string[], links?: string[]}[]}
 */
export function batches({ files, folders, links }, max) {
  const some = (/** @type {string[]} */ ids) => (ids.length ? { links: ids } : {});
  const out = [{ files, folders, ...some(links.slice(0, max)) }];
  for (let i = max; i < links.length; i += max) out.push({ files: [], folders: [], ...some(links.slice(i, i + max)) });
  return out;
}

/**
 * The same for a copy: one call copies 50 items at most, a folder's own counted, so each folder has a call of its own.
 * @param {ReturnType<typeof itemsOf>} items
 */
export function copyParts({ files, folders, links }) {
  /** @type {{files?: string[], folders?: string[], links?: string[]}[]} */
  const out = folders.map((id) => ({ folders: [id] }));
  for (let i = 0; i < files.length; i += 50) out.push({ files: files.slice(i, i + 50) });
  for (let i = 0; i < links.length; i += 50) out.push({ links: links.slice(i, i + 50) });
  return out;
}

/** Where `before` held each id and under what name: the moves that put them back (Undo of a move). @param {Wire} before @param {readonly string[]} ids @returns {Move[]} */
export const movesBack = (before, ids) =>
  ids.flatMap((id) => {
    const f = folderOf(before, id);
    const file = [...before.files, ...linksOf(before)].find((x) => x.id === id);
    if (f) return [{ id, to: sitsIn(f.parentId, f), name: f.name }];
    return file ? [{ id, to: sitsIn(file.folderId, file), name: file.name }] : [];
  });
