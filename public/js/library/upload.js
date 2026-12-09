// The library's uploads: the engine the page drives (core/upload.js) bound to the store. A file is a row from the moment it is
// added, under the id the server's own row will have (the create's fileId) once that is known, so the row the list reads
// back takes its place without a swap. A file this page no longer holds (the page was reloaded) is a paused row until it
// is chosen again. Bytes move in `sent` (row id to fraction), so a percent never rebuilds the tree or a row.
/** @import {Batch, FileSnap} from "../core/upload/rec.js" */
/** @import {Host} from "./commands.js" */
/** @import {Item, Tree} from "./tree.js" */

import { createApi } from "../core/api.js";
import { F } from "../core/copy-library.js";
import { C } from "../core/copy-library-chrome.js";
import { V } from "../core/copy-library-pane.js";
import { crossfade, fade, glide, timing } from "../core/motion.js";
import { codeToast } from "../core/refusal.js";
import { still } from "../core/still.js";
import { toast } from "../core/toast.js";
import { el } from "../core/ui.js";
import { createUploader } from "../core/upload.js";
import { FORMATS } from "../shared/formats.js";
import { MIB } from "../shared/units.js";
import { CHROME_ICONS } from "./chrome-icons.js";
import { register } from "./commands.js";
import { resolveClashes } from "./dialogs.js";
import { move } from "./list.js";
import { paintUp } from "./media.js";
import { MENU_ICONS } from "./menu-icons.js";
import { ACCEPT, groupByFolder, refusedToast, screen, walk } from "./preflight.js";
import { store } from "./state.js";
import { fileItem } from "./tree.js";

const api = createApi();

/** A folder of a walked folder, made in `parent`; null when it was not (its files land in `parent`). @param {string} name @param {string | null} parent */
async function makeFolder(name, parent) {
  const made = await api.call("POST", "/api/library/folders", { body: { name, parentId: parent } });
  return made.ok ? String(made.value.id) : null;
}

/** A file on its way: its bytes are moving or about to. */
const MOVING = new Set(["queued", "fingerprinting", "starting", "uploading", "waiting", "checking", "user-paused"]);
/** The server holds the file: its row stands until the list read again has it. */
const HELD = new Set(["saved", "unsettled"]);
/** Refusals of the service, not of the file: told once per batch by `done`, never per file by `tell`. */
const SERVICE = new Set(["service_busy", "start_failed"]);
/** While anything converts or is checked, the list is read again after this, then twice as long each time up to the cap. */
const POLL_FIRST_MS = 2_000;
const POLL_MAX_MS = 30_000;

/**
 * A file on its way up, as a row: the server's row takes its place, under the same id, once the library lists it.
 * @param {{id: string, name: string, bytes: number, parent: string | null, at: number, paused: boolean}} up @returns {Item}
 */
export function upItem({ id, name, bytes, parent, at, paused }) {
  const ext = name.includes(".") ? (name.split(".").pop() ?? "").toLowerCase() : "";
  const item = fileItem(
    {
      id,
      name,
      ext,
      kind: ext in FORMATS ? FORMATS[/** @type {keyof typeof FORMATS} */ (ext)].glyph : "document",
      bytes,
      status: "checking",
      createdAt: at,
      updatedAt: at,
      selected: false,
      disabled: false,
      derived: { state: "none" },
      ...(parent ? { folderId: parent } : {}),
    },
    at,
  );
  return paused ? { ...item, paused, label: V.paused } : item;
}

/**
 * The tree with `rows` added where the library does not list their ids yet; a row whose folder the library does not
 * hold is listed at the top. The files in `gone` (each about to be replaced by a newcomer of its name) are left out, so the
 * newcomer takes their place instead of standing beside them until the server trashes them.
 * @param {Tree} tree @param {Item[]} rows @param {ReadonlySet<string>} [gone] @returns {Tree}
 */
export function withRows(tree, rows, gone = new Set()) {
  // A paused row the library also lists (its file row exists while the upload is open) is the library's row, marked paused.
  /** @type {Map<string, Item>} */
  const marked = new Map();
  for (const r of rows) {
    const held = tree.byId.get(r.id);
    if (r.paused && held) marked.set(r.id, { ...held, paused: r.paused, label: r.label });
  }
  const added = rows
    .filter((r) => !tree.byId.has(r.id))
    .map((r) => (r.parent === null || tree.byId.get(r.parent)?.isFolder ? r : { ...r, parent: null }));
  if (added.length === 0 && marked.size === 0 && gone.size === 0) return tree;
  const mark = (/** @type {Item[]} */ list) => list.filter((i) => !gone.has(i.id)).map((i) => marked.get(i.id) ?? i);
  const kids = new Map([...tree.kids].map(([parent, list]) => [parent, mark(list)]));
  for (const r of added) kids.set(r.parent, [...(kids.get(r.parent) ?? []), r]);
  const byId = new Map(tree.byId);
  for (const [id, item] of marked) byId.set(id, item);
  for (const r of added) byId.set(r.id, r);
  return { ...tree, all: [...mark(tree.all), ...added], kids, byId };
}

/** Whether the library's row has taken `row`'s place for good: it lists the id, and the page is not still waiting for the file. @param {Item} row @param {Tree} tree */
export const serverOwns = (row, tree) => tree.byId.has(row.id) && !row.paused;

/** The row's id: the server's file id once the create answered, else the engine's own. @param {FileSnap} f */
export const rowId = (f) => f.fileId ?? `up:${f.id}`;

/**
 * One toast per kind for the files the service refused: with every byte sent the upload held and only preparing failed
 * ("Couldn't Prepare"); otherwise the bytes were not stored ("Couldn't Upload"). Retry asks again for all of a toast's files.
 * @param {FileSnap[]} files @param {(f: FileSnap) => void} retry
 * @returns {import("../core/toast.js").Toast[]}
 */
export function serviceToasts(files, retry) {
  return [
    { title: V.couldntPrepare, group: files.filter((f) => f.loaded >= f.size) },
    { title: V.couldntUpload, group: files.filter((f) => f.loaded < f.size) },
  ].flatMap(({ title, group }) => {
    const [one] = group;
    if (!one) return [];
    return {
      title,
      body: group.length === 1 ? one.name : V.uploadedMany(group.length),
      named: group.length === 1,
      tone: /** @type {const} */ ("error"),
      action: { label: V.retry, run: () => group.forEach(retry) },
    };
  });
}

/**
 * Binds an engine to the store. `deps` are the engine's fakes and the page's API, for the unit tests.
 * @param {{engine?: Parameters<typeof createUploader>[0]["deps"], post?: (name: string, parent: string | null) => Promise<string | null>}} [deps]
 */
export function start({ engine, post = makeFolder } = {}) {
  /** @type {Host} */
  let host = { load() {}, ready: Promise.resolve() };
  /** Where each file was added and when, by the engine's id. @type {Map<number, {parent: string | null, at: number}>} */
  const added = new Map();
  /** The row id each engine file had last, so a row renamed by the create keeps its selection. @type {Map<number, string>} */
  const named = new Map();
  /** What was already told of a file (a refusal, a duplicate), by `id:state`. @type {Set<string>} */
  const told = new Set();
  /** Rows the list has read back: they stay the server's, even after the file leaves the list. @type {Set<string>} */
  const listed = new Set();
  /** Rows that came in since the list was drawn: they fade in once it is. @type {Set<string>} */
  const fresh = new Set();
  /** @type {Item[]} */
  let rows = [];
  /**
   * The files a Replace will trash, out of the list while their newcomer is on its way: the old file's id, the newcomer's
   * engine id (-1 until the engine numbers it). Kept until the library stops listing the old file, or the newcomer fails.
   * @type {Map<string, number>}
   */
  const replaced = new Map();
  /** @type {Batch | null} */
  let last = null;
  let wasActive = false;
  /** The tree as the library last answered it, and the one this put the rows into. @type {Tree | null} */
  let base = null;
  /** @type {Tree | null} */
  let mine = null;

  const up = createUploader({ onChange, ...(engine ? { deps: engine } : {}) });

  /** The rows on their way, in the library's tree; a row the library lists (the server's, same id) is the server's for good. */
  function put() {
    if (!base) return;
    for (const r of rows) if (serverOwns(r, base)) listed.add(r.id);
    rows = rows.filter((r) => !listed.has(r.id));
    const shown = new Set(base.all.map((i) => i.id));
    for (const old of replaced.keys()) if (!shown.has(old)) replaced.delete(old);
    mine = withRows(base, rows, new Set(replaced.keys()));
    store.set({ tree: mine });
  }

  /** @param {Batch} b */
  function onChange(b) {
    last = b;
    /** @type {Map<string, string>} */
    const renamed = new Map();
    /** @type {Record<string, number>} */
    const sent = {};
    /** @type {Item[]} */
    const next = [];
    let reread = false;
    for (const f of b.files) {
      const id = rowId(f);
      const was = named.get(f.id);
      if (was && was !== id) renamed.set(was, id);
      named.set(f.id, id);
      if (MOVING.has(f.state) || f.state === "paused" || HELD.has(f.state)) {
        const where = added.get(f.id) ?? { parent: null, at: Date.now() };
        if (!listed.has(id))
          next.push(
            rows.find((r) => r.id === id && !!r.paused === (f.state === "paused")) ??
              upItem({ id, name: f.name, bytes: f.size, ...where, paused: f.state === "paused" }),
          );
        sent[id] = HELD.has(f.state) ? 1 : f.fraction;
        if (!was) fresh.add(id);
      }
      if (HELD.has(f.state) && !told.has(`${f.id}:held`)) {
        told.add(`${f.id}:held`);
        reread = true;
      }
      tell(f);
    }
    // A newcomer that will not land (refused, cancelled, skipped) leaves the file it was to replace in its place.
    const failed = [...replaced].filter(([, n]) => {
      const state = b.files.find((f) => f.id === n)?.state;
      return state !== undefined && !MOVING.has(state) && !HELD.has(state) && state !== "paused";
    });
    for (const [old] of failed) replaced.delete(old);
    const changed = failed.length > 0 || next.length !== rows.length || next.some((r, i) => r !== rows[i]);
    rows = next;
    if (renamed.size) rename(renamed);
    store.set({ sent });
    if (changed) put();
    reveal();
    if (wasActive && !b.active) done(b);
    wasActive = b.active;
    if (reread) host.load();
  }

  /** A refusal or a duplicate is said once, with what can be done about it. @param {FileSnap} f */
  function tell(f) {
    const key = `${f.id}:${f.state}`;
    if (told.has(key)) return;
    if (f.state === "refused" && SERVICE.has(f.error ?? "")) return;
    if (f.state === "refused") {
      told.add(key);
      const maxMB = Math.floor((store.get().answer?.limits?.maxFileBytes ?? 0) / MIB) || undefined;
      const said = codeToast(f.name, f.error ?? "", maxMB);
      toast({
        ...said,
        tone: "error",
        ...(f.retry ? { action: { label: V.retry, run: () => up.retry(f.id) } } : {}),
      });
    } else if (f.state === "duplicate") {
      told.add(key);
      toast({
        title: V.already,
        body: f.name,
        named: true,
        tone: "warning",
        icon: MENU_ICONS.copy,
        action: { label: V.keepBoth, run: () => up.keepBoth(f.id) },
        tappedAway: () => up.skip(f.id),
      });
    }
  }

  /**
   * The files the service refused, one toast per kind: with every byte sent the upload held and only preparing failed.
   * Retry asks again for all of that toast's files.
   * @param {Batch} b
   */
  function refusedByService(b) {
    const mine = b.files.filter(
      (f) => f.state === "refused" && SERVICE.has(f.error ?? "") && !told.has(`${f.id}:refused`),
    );
    for (const f of mine) told.add(`${f.id}:refused`);
    for (const t of serviceToasts(mine, (f) => {
      told.delete(`${f.id}:refused`);
      up.retry(f.id);
    }))
      toast(t);
  }

  /** The files a batch saved, told once it ends. @param {Batch} b */
  function done(b) {
    refusedByService(b);
    const saved = b.files.filter((f) => HELD.has(f.state) && !told.has(`${f.id}:done`));
    for (const f of saved) told.add(`${f.id}:done`);
    const [one] = saved;
    if (one)
      toast({
        title: V.uploaded,
        body: saved.length === 1 ? one.name : V.uploadedMany(saved.length),
        named: saved.length === 1,
        tone: "success",
        icon: CHROME_ICONS.upload,
      });
  }

  /** The selection follows a row the create renamed. @param {Map<string, string>} renamed */
  function rename(renamed) {
    const s = store.get();
    const to = (/** @type {string} */ id) => renamed.get(id) ?? id;
    store.set({
      sel: new Set([...s.sel].map(to)),
      focus: s.focus === null ? null : to(s.focus),
      anchor: s.anchor === null ? null : to(s.anchor),
    });
  }

  /** New rows fade and slide in once the list has drawn them (still, they are simply there). */
  function reveal() {
    if (fresh.size === 0) return;
    store.flush();
    const opts = timing();
    for (const id of fresh) {
      const row = /** @type {HTMLElement | null} */ (document.querySelector(`.fm-row[data-id="${CSS.escape(id)}"]`));
      if (!row) continue;
      const at = row.getBoundingClientRect();
      fade(row, false, opts);
      glide(row, { ...at, top: at.top + at.height / 2 }, at, false, opts);
    }
    fresh.clear();
  }

  /**
   * Asks, as a move does, about each file whose name `parent` already holds: Replace (the old file goes to the trash),
   * Keep Both (the server numbers it) or Cancel (the file is not added).
   * @param {File[]} group @param {string | null} parent
   * @returns {Promise<{files: File[], replacing: Map<File, string>}>} `replacing`: each Replace and the file it trashes
   */
  async function askClashes(group, parent) {
    const held = new Map(
      (store.get().tree?.kids.get(parent) ?? []).filter((i) => !i.isFolder).map((i) => [i.name.toLowerCase(), i.id]),
    );
    const meets = group.flatMap((file, key) =>
      held.has(file.name.toLowerCase()) ? [{ key: String(key), name: file.name, folder: false, merge: false }] : [],
    );
    if (!meets.length) return { files: group, replacing: new Map() };
    const where = parent === null ? F.rootName : (store.get().tree?.byId.get(parent)?.name ?? "");
    const answers = await resolveClashes(meets, where);
    const files = group.filter((_, key) => answers.get(String(key)) !== "cancel");
    const replacing = new Map(
      group.flatMap((file, key) =>
        answers.get(String(key)) === "replace" ? [[file, held.get(file.name.toLowerCase()) ?? ""]] : [],
      ),
    );
    return { files, replacing };
  }

  /**
   * Adds what was dropped, pasted or picked into `to` (null: the top), folders walked and made first.
   * @param {Iterable<File>} sources @param {string | null} to
   */
  async function take(sources, to) {
    const s = store.get();
    const answer = s.answer;
    if (!answer) return;
    if (answer.switches?.uploads !== "on")
      return void toast({ title: C.up.paused, body: C.up.pausedBody, tone: "warning" });
    const all = await walk(sources);
    const { limit, used, reserved } = answer.quota;
    const { maxFileBytes, folderDepth } = answer.limits;
    const { take: going, refused } = screen(all, {
      accept: ACCEPT,
      free: Math.max(0, limit - used - reserved),
      maxFileBytes,
    });
    if (refused.length) toast(refusedToast(refused, Math.floor(maxFileBytes / MIB)));
    if (going.length === 0) return;
    const depth = to ? pathOf(store.get().tree, to).length : 0;
    /** The folder each walked path landed in, so a folder's files share it. @type {Map<string, string | null>} */
    const made = new Map([["", to]]);
    /** @type {string[]} */
    const ids = [];
    for (const [path, group] of groupByFolder(going, Math.max(0, folderDepth - depth))) {
      let parent = to;
      let at = "";
      for (const name of path ? path.split("/") : []) {
        at += `/${name}`;
        if (!made.has(at)) made.set(at, (await post(name, parent)) ?? parent);
        parent = made.get(at) ?? parent;
      }
      const { files, replacing } = await askClashes(group, parent);
      const now = Date.now();
      // Out of the list before the engine's first change draws the newcomers, so the two never stand side by side.
      for (const old of replacing.values()) replaced.set(old, -1);
      const engineIds = up.add(files, parent ?? undefined, new Set(replacing.keys()));
      for (const [i, id] of engineIds.entries()) {
        const old = replacing.get(/** @type {File} */ (files[i]));
        if (old) replaced.set(old, id);
        added.set(id, { parent, at: now });
        ids.push(`up:${id}`);
      }
    }
    if (made.size > 1) host.load();
    // What arrived is selected (not ticked) where it landed, as a new folder is; a create that answers renames it.
    const [first] = ids;
    if (first) store.set({ sel: new Set(ids), multi: false, anchor: first, focus: first });
  }

  /** The picker that finds a paused row's file again; its change resumes the row. */
  const again = /** @type {HTMLInputElement} */ (el("input", { type: "file", hidden: "" }));
  /** @type {number | null} */
  let resuming = null;
  again.addEventListener("change", () => {
    const [file] = again.files ?? [];
    if (file && resuming !== null) void up.resume(resuming, file);
    again.value = "";
  });

  register([
    {
      // A paused row's Choose File: the same file resumes the upload, another starts afresh in its place.
      id: "resume",
      label: V.chooseFile,
      keys: [],
      when: (s, arg) => !!(arg ?? s.focus) && rows.some((r) => r.id === (arg ?? s.focus) && r.paused),
      run(arg) {
        const f = last?.files.find((x) => rowId(x) === arg && x.state === "paused");
        if (!f) return;
        resuming = f.id;
        again.click();
      },
    },
  ]);

  let wait = POLL_FIRST_MS;
  /** The last read was this poll's own: only those stretch the wait, never the reads an upload asks for. */
  let polled = false;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  /** A hidden page (a covered window counts) reads when it is shown again, never skips the read for good. */
  function poll() {
    if (document.visibilityState !== "visible")
      return void document.addEventListener("visibilitychange", poll, { once: true });
    polled = true;
    host.load();
  }
  /**
   * While the library holds a file converting or being checked, it is read again, less often the longer that takes (the
   * page has no live feed of the server's changes yet). @param {Tree} tree the library as last read
   */
  function follow(tree) {
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", poll);
    const waiting = tree.all.some((i) => i.status === "converting" || i.status === "uploading");
    wait = waiting && polled ? Math.min(POLL_MAX_MS, wait * 2) : POLL_FIRST_MS;
    polled = false;
    if (waiting) timer = setTimeout(poll, wait);
  }

  // The list read again comes without the rows on their way: they are put back in the same pass.
  store.on(["tree"], (s) => {
    if (!s.tree || s.tree === mine) return;
    base = s.tree;
    follow(base);
    if (rows.length || replaced.size) put();
  });
  // The fills and percents in the list and the pane move in place; a redraw of either paints them again.
  store.on(["sent"], (s) => paintUp(document, s.sent));
  base = store.get().tree;
  if (base) follow(base);
  handOver();

  return {
    take,
    /** The page's own host, the one that reads the library again; chrome.js binds it as the page starts. @param {Host} page */
    bind(page) {
      host = page;
    },
    up,
  };
}

/** A row's picture that stands for a passing state: an upload's kind tile over its fill, or the converting ring. */
const PASSING = ".fm-row.upload, .fm-row:has(.fm-conv)";
/** The parts of a row's picture box that are not its picture. */
const NOT_PICTURE = ".fm-box, .fm-chev, .fm-mark";

/** The picture in a row's box, without the tick and the chevrons. @param {Element | null | undefined} row */
const pictureOf = (row) => [...(row?.querySelector(".fm-pic")?.children ?? [])].filter((n) => !n.matches(NOT_PICTURE));

/**
 * Round each redraw of the list (list.js `move`): a row whose upload or conversion just ended hands its picture over to
 * the next one with a cross-fade, and a row that just failed takes the failure's wash once.
 */
function handOver() {
  const inner = move.rows;
  move.rows = (s, draw) =>
    inner(s, () => {
      const was = new Map(
        [...document.querySelectorAll(PASSING)].map((r) => [
          /** @type {HTMLElement} */ (r).dataset.id,
          {
            up: r.classList.contains("upload"),
            pic: pictureOf(r).map((n) => /** @type {HTMLElement} */ (n.cloneNode(true))),
          },
        ]),
      );
      draw();
      paintUp(document, store.get().sent);
      for (const [id, old] of was) {
        const row = document.querySelector(`.fm-row[data-id="${CSS.escape(id ?? "")}"]`);
        if (!row || (old.up ? row.classList.contains("upload") : row.querySelector(".fm-conv"))) continue;
        if (row.querySelector(".fm-failed")) {
          row.classList.add("is-failed-now");
          row.addEventListener("animationend", () => row.classList.remove("is-failed-now"), { once: true });
        }
        if (still()) continue;
        const pic = row.querySelector(".fm-pic");
        const now = /** @type {HTMLElement[]} */ (pictureOf(row));
        pic?.prepend(...old.pic);
        crossfade(now, old.pic);
      }
    });
}

/** The folders from the top down to `id`. @param {Tree | null} tree @param {string} id @returns {string[]} */
function pathOf(tree, id) {
  /** @type {string[]} */
  const path = [];
  for (let at = tree?.byId.get(id); at; at = at.parent ? tree?.byId.get(at.parent) : undefined) path.unshift(at.id);
  return path;
}
