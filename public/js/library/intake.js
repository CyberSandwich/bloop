// What /library does with files as they are added: the pre-flight (library/preflight.js), then a row on the page the
// moment a file is added. Loaded on the first drag, paste or Add Files intent.
/** @import {Entry} from "./preflight.js" */
import { thumbOf as makeThumb } from "../core/thumb.js";
import { thumbShelf } from "../core/thumb-shelf.js";
import { MIB } from "../shared/units.js";
import { uploads } from "./add.js";
import { load } from "./nav.js";
import { groupByFolder, refusedToast, screen, walk } from "./preflight.js";
import { paintHooks, render } from "./row-view.js";
import { els, state } from "./state.js";
import { refuse, say, send } from "./writes.js";

/** The upload engine's snapshot, as far as intake reads it (core/upload/rec.js `Batch`). @typedef {{files: {id: number, name: string, size: number, state: string, uploadId?: string, fileId?: string}[]}} Batch */

/** A file in one of these is no longer on its way: its row is the server's, and its preview is let go. */
const SETTLED = ["saved", "refused", "canceled", "paused", "unsettled", "duplicate", "skipped"];

export function start() {
  /** The previews of the files being added, by every id their row has: the batch's, the upload's, the file's. */
  const previews = thumbShelf(makeThumb);
  /** The previews asked for, so a file in the batch is asked once. @type {Set<string>} */
  const asked = new Set();
  /** @type {Map<number, File>} */
  const files = new Map();
  let shown = "";
  /** Files the server has registered plus files it has saved: each step up is something new for the list. */
  let known = 0;
  /** @type {Batch | null} */
  let last = null;
  /** The rows of files on their way. @type {any[]} */
  let local = [];

  /**
   * All Files' rows with the files being added on top, each from its first moment; once the server lists an upload its
   * own row stands there, and keeps the picture.
   * @param {any[]} rows
   */
  const merge = (rows) => {
    const listed = new Set(rows.map((r) => r.upload));
    const live = new Set(local.map((r) => r.upload));
    return [
      ...local.filter((r) => !listed.has(r.upload)),
      ...rows.map((r) => {
        if (r.upload === undefined) return r;
        // An open upload this page holds no file for is paused: choosing the same file again resumes it.
        const thumb = thumbOf(r);
        return { ...r, paused: !live.has(r.upload), ...(thumb ? { thumb } : {}) };
      }),
    ];
  };
  /** @param {Batch} batch */
  function onBatch(batch) {
    last = batch;
    // A registered upload (its open row, the space it reserves) and a saved file are the server's now: the list is
    // read again.
    const now = batch.files.filter((f) => f.uploadId).length + batch.files.filter((f) => f.state === "saved").length;
    if (now > known) void load(true);
    known = now;
    for (const f of batch.files) {
      const key = `local:${f.id}`;
      const file = files.get(f.id);
      if (SETTLED.includes(f.state)) {
        previews.drop(key);
        asked.delete(key);
      } else if (file && !asked.has(key)) {
        asked.add(key);
        void previews.show(key, file).then((url) => {
          if (!url) return;
          if (last) onBatch(last);
          render();
        });
      }
      for (const id of [f.uploadId, f.fileId]) if (id) previews.alias(key, id);
    }
    local = batch.files
      .filter((f) => !SETTLED.includes(f.state))
      .map((f) => {
        const url = previews.get(`local:${f.id}`);
        return {
          id: `local:${f.id}`,
          name: f.name,
          ext: f.name.split(".").pop() ?? "",
          bytes: f.size,
          status: "checking",
          updatedAt: Date.now(),
          selected: false,
          disabled: false,
          derived: { state: "none" },
          upload: f.uploadId ?? "local",
          ...(url ? { thumb: url } : {}),
        };
      });
    // The page is drawn again when the set of rows changes, not at every percent.
    const key = local.map((r) => r.id).join();
    if (key !== shown) render();
    shown = key;
  }

  /**
   * Adds what was dropped, pasted or picked. `tick` ticks each file once it is ready (a drop onto Up Next, D21).
   * @param {Iterable<Entry | File>} sources @param {boolean} [tick]
   */
  async function add(sources, tick = false) {
    const list = state.list;
    if (!list) return;
    const all = await walk(sources);
    const free = Math.max(0, list.quota.limit - list.quota.used - list.quota.reserved);
    const { take, refused } = screen(all, {
      accept: els.pick.accept,
      free,
      maxFileBytes: list.limits.maxFileBytes,
    });
    if (refused.length) say(refusedToast(refused, Math.floor(list.limits.maxFileBytes / MIB)));
    if (take.length === 0) return;
    const up = await uploads();
    if (!up) return;
    /** The folder of each path made so far, so a folder's files share the one. @type {Map<string, string | undefined>} */
    const made = new Map([["", state.folder ?? undefined]]);
    const room = Math.max(0, list.limits.folderDepth - (list.path?.length ?? 0));
    for (const [key, group] of groupByFolder(take, room)) {
      let parent = made.get("");
      let path = "";
      for (const name of key ? key.split("/") : []) {
        path += `/${name}`;
        if (!made.has(path)) {
          const answer = await send("POST", "/api/library/folders", { name, parentId: parent ?? null });
          if (!answer.ok) refuse(answer);
          made.set(path, answer.ok ? answer.value.id : parent);
        }
        parent = made.get(path);
      }
      // The engine reports once while adding, before the ids are known; the report is read again with the files.
      for (const [i, id] of up.add(group, { tick, ...(parent ? { folder: parent } : {}) }).entries())
        files.set(id, /** @type {File} */ (group[i]));
    }
    if (last) onBatch(last);
  }

  /** @param {{id: string, upload?: string}} row the picture being added, for its tile */
  const thumbOf = (row) => previews.get(row.id) ?? previews.get(row.upload ?? "");

  /**
   * Stops a row's upload in the engine when this page is sending it (a local row, or the server's row of one of ours);
   * false when it is not ours to stop. @param {{id: string, upload?: string}} row
   */
  async function cancel(row) {
    const f = last?.files.find((x) => `local:${x.id}` === row.id || (!!x.uploadId && x.uploadId === row.upload));
    const up = f && !SETTLED.includes(f.state) ? await uploads() : null;
    if (!f || !up) return false;
    up.cancel(f.id);
    return true;
  }
  // Last: the page draws with `merge` at once, and it reads what is declared above.
  paintHooks.rowsOf = merge;
  render();
  // The pill is fetched with the first intent, so a drop does not wait for it.
  void uploads();
  return { add, onBatch, thumbOf, cancel };
}
