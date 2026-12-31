// The library of a phone that has none on the server, a guest's or a demo's: the files its pairing holds (`staged`), and
// folders and links of its own. It answers the library's calls on this device (core/api.js `here`) as the server answers a
// member's (src/shared/contract/library.ts), so the Library's own page code runs on it unchanged.
// Traps: only what is typed here is stored, by the pairing, so a lost or full storage loses folders and links, never a
// file. A member's page must never be answered here, whichever code was scanned first: every ask looks at whose page it
// is now. Pure of the page and the DOM: a node test runs it.
/** @import {Wire} from "../library/edits.js" */
/** @import {WireLink} from "../shared/links.js" */
/** @import {WireRow} from "../../../src/worker/library/response.ts" */
/** @import {DerivedFlags} from "../../../src/shared/protocol.ts" */
import { sentBytes } from "../core/add-rows.js";
import { here } from "../core/api.js";
import { PAGE } from "../core/place.js";
import { LIBRARY_KEY as KEY } from "../core/store.js";
import * as E from "../library/edits.js";
import { freeName, nameRefusal } from "../shared/file-name.js";
import { FORMATS, isFormat, isNative, presentable } from "../shared/formats.js";
import { toHex } from "../shared/hex.js";
import { hostName, refused as hostRefused, ownHostsOf } from "../shared/link-guard.js";
import { cleanLink } from "../shared/links.js";
import { IN_SESSION, LIVE_CLAIM, MAX_ITEMS } from "../shared/session.js";

/**
 * @typedef {{id: string, name: string, type: string, size: number, ready: boolean, derived?: DerivedFlags | undefined,
 *   held?: string | undefined, extra?: {fontsMissing: string[]} | undefined}} Staged a file of the pairing, as its view has it
 * @typedef {{kind: string, mode: string}} Whose
 * @typedef {{pid: string | null, info: Whose | null,
 *   view: (Whose & {state: string, staged: readonly Staged[], items?: readonly object[], dropMaxBytes: number,
 *     sessionMaxBytes: number}) | null,
 *   adds: {fileId: string | null, thumb: string | null, folderId?: string | null}[]}} Page what this module reads of the phone page's state
 * @typedef {{get(key: string): string | null, set(key: string, value: string): void, remove(key: string): void}} Store
 * @typedef {{call(method: "DELETE", path: string, options: {auth: string}): Promise<{ok: boolean, error?: string}>}} Api
 * @typedef {{folders: Wire["folders"], files: WireRow[], links: WireLink[]}} Under a trashed folder and all it held
 * @typedef {{id: string, code: string}} Refused
 */

const DEPTH = 8;
const FOLDERS = 100;
const TRASH_DAYS = 1;
/** An address and a typed name are at most this long (contract/requests-library.ts). */
const URL_MAX = 2048;

/** @type {Readonly<Record<string, number>>} The codes answered here, with the statuses the server gives them. */
export const STATUS = {
  bad_request: 400,
  pairing_invalid: 401,
  not_found: 404,
  folder_changed: 409,
  library_full: 409,
  internal: 500,
  convert_unavailable: 503,
  join_paused: 503,
  service_busy: 503,
};
/** What needs the server's own copy of a file; none of it is offered to a phone with no library. */
const NEVER = new Map([
  ["save", "service_busy"],
  ["preview", "service_busy"],
  ["play", "join_paused"],
  ["retry", "convert_unavailable"],
]);

/** @param {object} body @param {number} [status] */
const answer = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "X-Bloop": "1" } });

/** Thrown inside an ask, and answered as the server's refusal of the whole of it. @param {string} code */
const refusal = (code) => Object.assign(new Error(code), { code });

/** Whether the phone is one with no library: only then is it answered here. @param {Whose} who */
const without = (who) => who.kind === "guest" || who.mode === "demo";

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

/** Each id once, as a body names them. @param {unknown} v @returns {string[]} */
function idsOf(v = []) {
  if (!Array.isArray(v) || !v.every((id) => typeof id === "string" && id !== "")) throw refusal("bad_request");
  return [...new Set(v)];
}

/** A typed name as it is kept; one the Library refuses is refused here. @param {unknown} v */
function nameOf(v) {
  const name = typeof v === "string" ? v.normalize("NFC").trim() : "";
  if (name === "" || nameRefusal(name)) throw refusal("bad_request");
  return name;
}

/** @param {readonly {name: string}[]} rows */
const taken = (rows) => {
  const names = new Set(rows.map((r) => r.name.toLowerCase()));
  return (/** @type {string} */ name) => names.has(name.toLowerCase());
};

/** What the view says of a staged file's conversion, in the library's words. @param {Staged} r @returns {WireRow["derived"]} */
function derivedOf({ type, derived, held, extra }) {
  if (derived) {
    return {
      state: "ready",
      ...(derived.pages === null ? {} : { pages: derived.pages }),
      ...(derived.motion ? { motion: /** @type {const} */ (true) } : {}),
      ...(extra?.fontsMissing.length ? { fontsMissing: extra.fontsMissing } : {}),
    };
  }
  if (!isFormat(type) || presentable(type, false) || FORMATS[type].kind === "text") return { state: "ready" };
  if (!held) return { state: "preparing" };
  // A PowerPoint deck still opens on the PC, so it can be chosen all the same.
  if (held !== "day") return isNative(type) ? { state: "ready" } : { state: "failed", code: "internal" };
  return { state: isNative(type) ? "preparing" : "failed", code: "daily_limit" };
}

/** @returns {Wire & {links: WireLink[]}} */
const empty = () => ({
  folders: [],
  files: [],
  links: [],
  trash: { count: 0, bytes: 0, files: [], links: [], folders: [] },
});

/** The live rows a batch or a folder is made of. @param {Wire} w */
const live = (w) => [...w.folders, ...w.files, ...(w.links ?? [])];

/**
 * Opens the library of the page's pairing; null for a page that has one on the server, which stays the server's.
 * @param {Page} page the page's one state, read at every ask
 * @param {{store: Store, api: Api, origin: string, prefs?: () => object, catalog?: () => Under, now?: () => number, uuid?: () => string}} deps
 *   `store`: this tab's sessionStorage; `origin`: the page's, whose hosts no link may name; `prefs`: how the list stands now,
 *   which no account keeps for it; `catalog`: what the server lists for everyone, a demo's own files, folders and links
 */
export function openSessionLibrary(
  page,
  {
    store,
    api,
    origin,
    prefs = () => ({}),
    catalog = () => ({ folders: [], files: [], links: [] }),
    now = Date.now,
    uuid = () => crypto.randomUUID(),
  },
) {
  const { pid } = page;
  // By the claim's own answer: the view may still be the pairing's before it, and a member's files are not shown here.
  const isMember = () => page.info !== null && !without(page.info);
  const viewNow = () => (page.view && without(page.view) ? page.view : null);
  if (pid === null || page.info === null || isMember()) return null;
  const own = ownHostsOf([origin]);

  /** The address as a link keeps it, or null: the server judges it again by the same rule. @param {unknown} v */
  const addressOf = (v) => {
    const url = typeof v === "string" && v.length <= URL_MAX ? cleanLink(v) : null;
    return url && url.length <= URL_MAX && !hostRefused(new URL(url), own) ? url : null;
  };

  /** @type {Wire} */
  let w = empty();
  /** What each trashed folder took with it, by the folder's id. @type {Record<string, Under>} */
  let held = {};
  /** The folder each file lay in that a session has now: no row here any more, but its item stands in that folder. @type {Record<string, string>} */
  let filed = {};
  /** Files deleted here that the pairing's view may still name. @type {Set<string>} */
  const gone = new Set();
  /** What came from the catalog, once each: moved or deleted here it does not come again. @type {Set<string>} */
  let listed = new Set();
  /** The session is over: nothing is answered of it any more, and nothing kept. */
  let over = false;

  /** Each file put through `file` and each link through `link`, live, in the trash and in a trashed folder. @param {(r: WireRow) => WireRow[]} file @param {(l: WireLink) => WireLink[]} link */
  function through(file, link) {
    const { trash } = w;
    w = {
      ...w,
      files: w.files.flatMap(file),
      links: (w.links ?? []).flatMap(link),
      trash: { ...trash, files: trash.files.flatMap(file), links: (trash.links ?? []).flatMap(link) },
    };
    held = Object.fromEntries(
      Object.entries(held).map(([id, u]) => [
        id,
        { folders: u.folders, files: u.files.flatMap(file), links: u.links.flatMap(link) },
      ]),
    );
    // Counts the trash again.
    w = E.purged(w, []);
  }

  /**
   * What the tab stored for this very pairing, each part read as what it must be, or nothing of it: another session's folders
   * never show, and an address is judged again before it is drawn.
   */
  function restore() {
    /** @type {any} */
    let kept;
    try {
      kept = JSON.parse(store.get(KEY) ?? "null");
      if (kept.pid !== pid) throw new Error("another session's");
      const under = [kept.w, ...Object.values(kept.held)];
      const rows = [...under.flatMap((u) => [...u.folders, ...u.files, ...u.links]), ...kept.w.trash.folders];
      const trashed = [...kept.w.trash.files, ...kept.w.trash.links];
      const named = (/** @type {unknown} */ r) => isRecord(r) && typeof r.id === "string" && typeof r.name === "string";
      if (![...rows, ...trashed].every(named)) throw new Error("not rows");
      if (!kept.w.trash.folders.every((/** @type {{id: string}} */ f) => Object.hasOwn(kept.held, f.id)))
        throw new Error("a folder with nothing said of it");
      w = { ...empty(), ...kept.w };
      held = kept.held;
      filed = isRecord(kept.filed) ? /** @type {typeof filed} */ (kept.filed) : {};
      listed = new Set(idsOf(kept.listed));
      through(
        (f) => [f],
        (l) => (addressOf(l.url) === l.url ? [l] : []),
      );
    } catch {
      w = empty();
      held = {};
      filed = {};
      listed = new Set();
      store.remove(KEY);
    }
  }

  /** A thumbnail is this page's own object, which a reload ends. */
  const save = () =>
    store.set(
      KEY,
      JSON.stringify({ pid, w, held, filed, listed: [...listed] }, (key, value) =>
        key === "thumb" ? undefined : value,
      ),
    );

  /** What of the catalog has not come yet, and the picture of each file of it that a reload took. */
  function list() {
    const { folders, files, links } = catalog();
    const pics = new Map(files.map((f) => [f.id, f.thumb]));
    const pictured = (/** @type {WireRow} */ f) => {
      const thumb = f.thumb ?? pics.get(f.id);
      return [thumb && listed.has(f.id) ? { ...f, thumb } : f];
    };
    through(pictured, (l) => [l]);
    const fresh = (/** @type {{id: string}} */ r) => !listed.has(r.id);
    w = {
      ...w,
      folders: [...w.folders, ...folders.filter(fresh)],
      files: [...w.files, ...files.filter(fresh)],
      links: [...(w.links ?? []), ...links.filter(fresh)],
    };
    for (const { id } of [...folders, ...files, ...links]) listed.add(id);
  }

  /** The files as the pairing holds them now: what a session has is no longer among them, nor what its approval left out. */
  function meet() {
    list();
    const view = viewNow();
    const runs = !!view && IN_SESSION.includes(/** @type {typeof IN_SESSION[number]} */ (view.state));
    if (!view || !(runs || LIVE_CLAIM.includes(/** @type {typeof LIVE_CLAIM[number]} */ (view.state)))) return;
    for (const id of gone) if (!view.staged.some((r) => r.id === id)) gone.delete(id);
    const staged = new Map(view.staged.filter((r) => r.ready && !gone.has(r.id)).map((r) => [r.id, r]));
    if (runs)
      for (const { id, folderId } of w.files) if (folderId && !listed.has(id) && !staged.has(id)) filed[id] = folderId;
    /** @param {WireRow} f @returns {WireRow[]} */
    const again = (f) => {
      if (listed.has(f.id)) return [f];
      const r = staged.get(f.id);
      staged.delete(f.id);
      if (!r) return [];
      const { thumb: _, ...row } = f;
      const thumb = page.adds.find((a) => a.fileId === f.id)?.thumb;
      return [{ ...row, bytes: r.size, derived: derivedOf(r), ...(thumb ? { thumb } : {}) }];
    };
    through(again, (l) => [l]);
    const at = now();
    const fresh = [...staged.values()].flatMap((r) => {
      // Where it was picked, while that is there.
      const folderId = folder(page.adds.find((a) => a.fileId === r.id)?.folderId ?? null)?.id;
      /** @type {WireRow} */
      const row = {
        ...(folderId && { folderId }),
        ...{ id: r.id, name: r.name, ext: r.type, bytes: r.size, status: "ready", createdAt: at, updatedAt: at },
        ...{ kind: isFormat(r.type) ? FORMATS[r.type].glyph : "document", space: null, disabled: false },
        derived: { state: "none" },
      };
      staged.set(r.id, r);
      return again(row);
    });
    w = { ...w, files: [...w.files, ...fresh] };
  }

  const folder = (/** @type {string | null} */ id) => w.folders.find((f) => f.id === id);
  /** A body's folder: null is the top. Your Page is no place here. @param {unknown} id @param {unknown} space */
  function placeOf(id, space) {
    const to = id ?? null;
    if (to !== null && typeof to !== "string") throw refusal("bad_request");
    if (space === PAGE || (to !== null && !folder(to))) throw refusal("not_found");
    return to;
  }
  /** The folders from the top down to `id`; 0 for the top. @param {string | null} id */
  function depthOf(id) {
    let n = 0;
    for (let at = folder(id); at && n <= FOLDERS; at = folder(at.parentId)) n++;
    return n;
  }
  /** The levels `id` and its folders take. @param {string} id @returns {number} */
  const heightOf = (id) => 1 + Math.max(0, ...w.folders.filter((f) => f.parentId === id).map((f) => heightOf(f.id)));
  /** A folder's name counts among folders alone. @param {string | null} to @param {string} name @param {string} [self] */
  const folderName = (to, name, self) =>
    freeName(name, taken(w.folders.filter((f) => f.parentId === to && f.id !== self)), { folder: true });
  /** @param {{folderId?: string | undefined}} row */
  const placeIs = (row) => row.folderId ?? null;

  /** @param {string} id @param {number} at */
  function intoTrash(id, at) {
    const next = E.trashed(w, [id], at, TRASH_DAYS);
    if (folder(id)) {
      const stays = new Set(live(next).map((r) => r.id));
      const left = (/** @type {{id: string}} */ r) => !stays.has(r.id);
      const under = {
        folders: w.folders.filter(left),
        files: w.files.filter(left),
        links: (w.links ?? []).filter(left),
      };
      held = { ...held, [id]: under };
    }
    w = next;
  }

  /** A folder back with all it took, to the top once its own is gone. @param {string} id @returns {string[]} what came back in it */
  function outOfTrash(id) {
    const under = /** @type {Under} */ (held[id]);
    const top = under.folders.find((f) => f.id === id);
    const parentId = folder(top?.parentId ?? null)?.id ?? null;
    const name = folderName(parentId, top?.name ?? "");
    const folders = under.folders.map((f) => (f.id === id ? { ...f, parentId, name } : f));
    w = E.putBack(w, { ...w, ...under, folders }, [id]);
    const { [id]: _, ...rest } = held;
    held = rest;
    return live({ ...w, ...under }).flatMap((r) => (r.id === id ? [] : [r.id]));
  }

  /**
   * A folder into the one of its name in `to`, and so on for the folders in it; what the trash holds of it goes along, so a
   * Restore lands there. @param {string} id @param {string | null} to
   */
  function join(id, to) {
    const twinOf = (/** @type {string | null} */ at, /** @type {string} */ self) => {
      const name = folder(self)?.name.toLowerCase();
      return w.folders.find((f) => f.parentId === at && f.id !== self && f.name.toLowerCase() === name)?.id;
    };
    const into = twinOf(to, id);
    if (!into) return;
    for (const kid of w.folders.filter((f) => f.parentId === id)) if (twinOf(into, kid.id)) join(kid.id, into);
    w = E.merged(w, [id], to);
    const follow = (/** @type {any} */ r) => [r.folderId === id ? { ...r, folderId: into } : r];
    through(follow, follow);
    for (const [file, at] of Object.entries(filed)) if (at === id) filed[file] = into;
    held = Object.fromEntries(
      Object.entries(held).map(([at, u]) => [
        at,
        { ...u, folders: u.folders.map((f) => (f.parentId === id ? { ...f, parentId: into } : f)) },
      ]),
    );
  }

  /** A call over many ids answers each: none landed, and the first refusal is the answer's too (library-front.ts batchAnswer). */
  const many = (/** @type {{done: string[], refused: Refused[]}} */ b, /** @type {object} */ extra = {}, ok = 200) => {
    const code = b.done.length ? undefined : b.refused[0]?.code;
    return answer({ ...(code ? { code } : {}), ...b, ...extra }, code ? (STATUS[code] ?? 500) : ok);
  };

  /** The ids of a batch body by kind; none at all is no ask. @param {Record<string, unknown>} body @param {string} [files] the files' key */
  function batchOf(body, files = "files") {
    const items = { files: idsOf(body[files]), folders: idsOf(body.folders), links: idsOf(body.links) };
    if (!items.files.length && !items.folders.length && !items.links.length) throw refusal("bad_request");
    return items;
  }

  function tree() {
    const view = viewNow();
    const staged = (view?.staged ?? []).filter((r) => !gone.has(r.id));
    const bytes = (/** @type {boolean} */ ready) => staged.reduce((n, r) => n + (r.ready === ready ? r.size : 0), 0);
    const maxFileBytes = view?.dropMaxBytes ?? 0;
    const inside = (/** @type {Under | undefined} */ u) =>
      u ? u.folders.length + u.files.length + u.links.length - 1 : 0;
    return answer({
      folders: w.folders,
      files: w.files,
      links: w.links ?? [],
      trash: { ...w.trash, folders: w.trash.folders.map((f) => ({ ...f, space: null, items: inside(held[f.id]) })) },
      quota: { used: bytes(true) + sentBytes(view), reserved: bytes(false), limit: view?.sessionMaxBytes ?? 0 },
      limits: {
        ...{ filesPerDay: MAX_ITEMS, folderDepth: DEPTH, maxFolders: FOLDERS, trashDays: TRASH_DAYS },
        ...{ maxFileBytes, largeFileChoiceBytes: maxFileBytes },
      },
      prefs: prefs(),
      switches: { uploads: "on", previews: "on", export: "off" },
      account: { state: "active", admin: false },
    });
  }

  /** @param {Record<string, unknown>} body */
  function newFolder({ name, parentId, space }) {
    const to = placeOf(parentId, space);
    const typed = nameOf(name);
    const count = w.folders.length + Object.values(held).reduce((n, u) => n + u.folders.length, 0);
    if (depthOf(to) >= DEPTH || count >= FOLDERS) throw refusal("bad_request");
    const [id, at] = [uuid(), now()];
    const made = { id, parentId: to, name: folderName(to, typed), createdAt: at, updatedAt: at, space: null };
    w = E.withFolder(w, made);
    return answer({ id }, 201);
  }

  /** @param {Record<string, unknown>} body */
  async function newLink({ url: typed, name, folderId, space }) {
    const url = addressOf(typed);
    const given = name === undefined ? undefined : nameOf(name);
    if (!url) throw refusal("bad_request");
    const to = placeOf(folderId, space);
    // The id the approval's item has too (routes/files.ts `sentLinks`), so one address is one link: asked for again, it
    // comes to where it is asked for.
    const id = toHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url)));
    const all = [w.links ?? [], w.trash.links ?? [], ...Object.values(held).map((u) => u.links)].flat();
    const links = all.filter((l) => !listed.has(l.id));
    if (!links.some((l) => l.id === id) && links.length + (viewNow()?.staged ?? []).length >= MAX_ITEMS)
      throw refusal("library_full");
    through(
      (f) => [f],
      (l) => (l.id === id ? [] : [l]),
    );
    const at = now();
    const beside = taken((w.links ?? []).filter((l) => placeIs(l) === to));
    /** @type {WireLink & {space: null}} */
    const link = {
      ...{ id, name: freeName(given ?? hostName(url), beside, { folder: true }), url },
      ...{ createdAt: at, updatedAt: at, space: null, ...(to === null ? {} : { folderId: to }) },
    };
    w = E.withLink(w, link);
    return answer(link, 201);
  }

  /** @param {string} kind @param {string} id @param {Record<string, unknown>} body */
  function rename(kind, id, body) {
    const row = (kind === "folder" ? w.folders : kind === "link" ? (w.links ?? []) : w.files).find((r) => r.id === id);
    if (!row) throw refusal("not_found");
    if ("parentId" in row) {
      w = E.renamed(w, id, { name: folderName(row.parentId, nameOf(body.name), id) });
      return answer({});
    }
    const ext = "ext" in row ? `.${row.ext}` : "";
    const name = nameOf(typeof body.name === "string" && body.name.trim() ? `${body.name.trim()}${ext}` : "");
    const others = (ext ? w.files : (w.links ?? [])).filter((r) => r.id !== id && placeIs(r) === placeIs(row));
    const free = freeName(name, taken(others), { folder: !ext });
    w = E.renamed(w, id, { name: free });
    return answer({ ...row, name: free });
  }

  /** @param {Record<string, unknown>} body */
  function trash(body) {
    const { files, folders, links } = batchOf(body);
    const within = body.within === undefined ? null : new Set([...idsOf(body.within), ...files, ...folders, ...links]);
    const were = new Set(live(w).map((r) => r.id));
    /** @type {string[]} */
    const done = [];
    /** @type {Refused[]} */
    const refused = [];
    const at = now();
    // Folders first: a named file in a named folder goes with it, and comes back with it.
    for (const id of [...folders, ...files, ...links]) {
      const still = live(w).some((r) => r.id === id);
      const grown =
        within &&
        still &&
        folder(id) &&
        live(w).some((r) => !within.has(r.id) && !live(E.trashed(w, [id], at, 0)).includes(r));
      if (!were.has(id)) refused.push({ id, code: "not_found" });
      else if (grown) refused.push({ id, code: "folder_changed" });
      else {
        if (still) intoTrash(id, at);
        done.push(id);
      }
    }
    return many({ done, refused });
  }

  /** @param {Record<string, unknown>} body */
  function untrash(body) {
    const { files, folders, links } = batchOf(body);
    /** @type {string[]} */
    const done = [];
    /** @type {Refused[]} */
    const refused = [];
    /** @type {string[]} */
    const within = [];
    for (const id of [...folders, ...files, ...links]) {
      const rows = [...w.trash.folders, ...w.trash.files, ...(w.trash.links ?? [])];
      if (!rows.some((r) => r.id === id)) {
        refused.push({ id, code: "not_found" });
        continue;
      }
      if (held[id]) within.push(...outOfTrash(id));
      else w = E.restored(w, [id]);
      done.push(id);
    }
    return many({ done, refused }, { within });
  }

  /** @param {Record<string, unknown>} body */
  function move(body) {
    const { onClash = "keep_both", space } = body;
    if (!["keep_both", "replace", "merge"].includes(String(onClash))) throw refusal("bad_request");
    const { files, folders, links } = batchOf(body);
    const to = placeOf(body.to, space);
    const how = onClash === "keep_both" ? "keep" : String(onClash);
    /** @type {string[]} */
    const done = [];
    /** @type {Refused[]} */
    const refused = [];
    /** @type {string[]} */
    const replaced = [];
    /** The rows this call put there: a name one of them holds is never replaced or merged. @type {Set<string>} */
    const landed = new Set();
    const at = now();
    for (const id of [...files, ...links, ...folders]) {
      const row = live(w).find((r) => r.id === id);
      if (!row) {
        refused.push({ id, code: "not_found" });
        continue;
      }
      if (("parentId" in row ? row.parentId : placeIs(row)) !== to) {
        const isFolder = "parentId" in row;
        if (!E.movable(w, [id], to, false).length || (isFolder && depthOf(to) + heightOf(id) > DEPTH)) {
          refused.push({ id, code: "bad_request" });
          continue;
        }
        const kin = isFolder ? w.folders : "ext" in row ? w.files : (w.links ?? []);
        const ours = kin.some((r) => landed.has(r.id) && r.name.toLowerCase() === row.name.toLowerCase());
        const plan = E.plan(w, [id], to, new Map([[id, ours ? "keep" : how]]));
        if (plan.merged.length) join(id, to);
        w = E.moved(w, plan.moves);
        for (const old of plan.replaced) intoTrash(old, at);
        replaced.push(...plan.replaced);
        landed.add(id);
      }
      done.push(id);
    }
    return many({ done, refused }, { replaced });
  }

  /** @param {Record<string, unknown>} body */
  async function deleteNow(body) {
    const all = body.all === true;
    const { trash: t } = w;
    const everything = {
      files: t.files.map((r) => r.id),
      folders: t.folders.map((r) => r.id),
      links: (t.links ?? []).map((r) => r.id),
    };
    const { files, folders, links } = all ? everything : batchOf(body, "ids");
    const inTrash = (/** @type {string} */ id) => Object.values(everything).some((ids) => ids.includes(id));
    /** @type {Refused[]} */
    const refused = [];
    /** @type {string[]} */
    const done = [];
    let [due, offline] = [0, false];
    for (const id of [...folders, ...files, ...links]) {
      if (!inTrash(id)) {
        refused.push({ id, code: "not_found" });
        continue;
      }
      const under = held[id];
      let whole = true;
      for (const file of under ? under.files.map((f) => f.id) : files.includes(id) ? [id] : []) {
        // The catalog's is not the pairing's to delete.
        if (listed.has(file)) continue;
        const reply = await api.call("DELETE", `/api/stage/${encodeURIComponent(file)}`, {
          auth: /** @type {string} */ (pid),
        });
        if (reply.ok) {
          gone.add(file);
          const add = page.adds.findIndex((a) => a.fileId === file);
          if (add >= 0) page.adds.splice(add, 1);
          continue;
        }
        whole = false;
        offline ||= reply.error === "offline";
      }
      if (!whole) {
        refused.push({ id, code: "internal" });
        continue;
      }
      due += under ? under.folders.length + under.files.length + under.links.length : 1;
      done.push(id);
      w = E.purged(w, [id]);
      const { [id]: _, ...rest } = held;
      held = rest;
    }
    // No answer at all reads as one that never came.
    if (offline && !done.length) throw new Error("offline");
    if (!all) return many({ done, refused }, { due }, 202);
    return refused.length ? answer({ code: "internal" }, 500) : answer({ due }, 202);
  }

  /** @param {string} method @param {string} path below /api/library/ @param {Record<string, unknown>} body @returns {Response | Promise<Response>} */
  function ask(method, path, body) {
    const [first = "", second = ""] = path.split("/").map(decodeURIComponent);
    if (method === "GET" && path === "tree") return tree();
    if (method === "PATCH") {
      if (second && first !== "folders" && first !== "links") throw refusal("not_found");
      return second ? rename(first === "folders" ? "folder" : "link", second, body) : rename("file", first, body);
    }
    if (method === "POST") {
      if (path === "folders") return newFolder(body);
      if (path === "links") return newLink(body);
      if (path === "trash") return trash(body);
      if (path === "restore") return untrash(body);
      if (path === "move") return move(body);
      if (path === "trash/delete") return deleteNow(body);
      if (path === "copy") {
        const { files, folders, links } = batchOf(body);
        const refused = [...files, ...folders, ...links].map((id) => ({ id, code: "service_busy" }));
        return many({ done: [], refused }, { copies: [] });
      }
      const never = NEVER.get(second || first);
      if (never) throw refusal(never);
    }
    throw refusal("not_found");
  }

  /** @param {string} path @param {{method?: string | undefined, body?: unknown}} init */
  async function answered(path, { method = "GET", body }) {
    try {
      // A page between two pairings, or on another one, is told nothing of this one, and nothing of the server's either.
      if (over || page.pid !== pid || page.info === null) throw refusal("pairing_invalid");
      const sent = method === "GET" ? {} : JSON.parse(String(body));
      if (!isRecord(sent)) throw refusal("bad_request");
      meet();
      const reply = await ask(method, path, sent);
      // It may have ended or become another's page meanwhile, which keeps a store of its own.
      if (!over && page.pid === pid) save();
      return reply;
    } catch (e) {
      const { code } = /** @type {{code?: string}} */ (e);
      if (!code || !Object.hasOwn(STATUS, code)) throw e;
      return answer({ type: "about:blank", status: STATUS[code], code }, STATUS[code]);
    }
  }

  /** @type {NonNullable<typeof here.answer>} */
  const answers = (path, init) => {
    const below = /^\/api\/library\/(.*)$/.exec(path)?.[1];
    if (below === undefined) return null;
    // A member's phone now: the library is the server's again, and this one is over.
    if (isMember()) {
      here.answer = undefined;
      store.remove(KEY);
      return null;
    }
    return answered(below, /** @type {{method?: string, body?: unknown}} */ (init));
  };

  restore();
  here.answer = answers;
  /** The links added here: the catalog's have ids the server knows. */
  const added = () => (w.links ?? []).filter((l) => !listed.has(l.id));
  return {
    /** Of `ids` the links added here, as `POST /api/approve` takes them. @param {readonly string[]} ids */
    links: (ids) =>
      added()
        .filter((l) => ids.includes(l.id))
        .map(({ url, name }) => ({ url, name })),
    /** Whether it is a link added here, by its id or its address. @param {string} it */
    isLink: (it) => added().some((l) => l.id === it || l.url === it),
    /** Whether an address may be a link here. @param {string} url */
    takes: (url) => addressOf(url) !== null,
    /** Whether a file of the pairing is one of the library's, in the trash or deleted too. @param {string} id */
    knows: (id) =>
      gone.has(id) ||
      [w.files, w.trash.files, ...Object.values(held).map((u) => u.files)].flat().some((f) => f.id === id),
    folders: () => w.folders,
    /** The folder a file lies in, by its id, or a link, by its address: all a session's item says of it. @param {string} it */
    folderOf: (it) =>
      (w.files.find((f) => f.id === it) ?? w.links?.find((l) => l.url === it))?.folderId ?? filed[it] ?? null,
    /** The pairing is over; the page clears the store (phone/page.js `drop`). */
    end() {
      over = true;
    },
  };
}
