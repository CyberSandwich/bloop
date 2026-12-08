// The file manager's writes (lazy region "writes"): one path every change takes. A write paints at once over the last
// answer the server gave, sends, and on a refusal takes back its own edit alone (a later write in flight keeps its own);
// the rows it moves fold out, glide or fade in as the list redraws. Each write that can be undone leaves an Undo toast
// and a step for Cmd+Z. The commands are registered over pending.js's stand-ins, keeping their names, keys and `when`.
/** @import {State} from "./state.js" */
/** @import {Host} from "./commands.js" */
/** @import {Wire, Move, Clash} from "./edits.js" */
import { createApi } from "../core/api.js";
import { choose } from "../core/choose.js";
import { F } from "../core/copy-library.js";
import { C } from "../core/copy-library-chrome.js";
import { W } from "../core/copy-library-writes.js";
import { fade, fold, glide, timing } from "../core/motion.js";
import { still } from "../core/still.js";
import { dismissToast, toast } from "../core/toast.js";
import { cleanLink } from "../shared/links.js";
import { commandById, go, register } from "./commands.js";
import { askLink, resolveClashes } from "./dialogs.js";
import * as E from "./edits.js";
import { dropsOn } from "./gesture.js";
import { LIBRARY_ICONS } from "./icons.js";
import { askName, mountRename } from "./rename.js";
import { searching, store } from "./state.js";
import { build, isLink, orderOf } from "./tree.js";

const api = createApi();

/** Days the trash keeps an item when the answer does not say (config library.trashDays). */
const TRASH_DAYS = 30;

/** @typedef {import("../core/api.js").Reply<any>} Reply */
/**
 * @typedef {{edit: (w: Wire) => Wire, after: number | null}} Edit a write's change, kept over the server's answer until a
 *   read sent after the write finished has it (`after`: how many reads had been sent when it finished; null while it is in flight)
 * @typedef {{value: any, edit: Edit, refused: unknown[]}} Written a write the server took
 * @typedef {{done: string[], refused: {id: string, code: string}[], replaced: string[]}} Landed what the requests of a batch that took said
 * @typedef {{failed: "transient" | "refused" | "nothing", part?: Landed}} Failed a write that did not land: `transient`
 *   (offline, a 5xx, or some of its requests had landed: `part` says what they did) may succeed if tried again; `refused`
 *   (a 4xx) will not; `nothing` sent nothing
 * @typedef {{id: number, ids: readonly string[], run: () => Promise<Written | Failed>, restores: boolean,
 *   folders: readonly string[], after: number, seen: Set<string> | null, toast?: import("../core/toast.js").Toast}} Step one change Undo can take
 *   back, with the items it acts on (Undo holds them like any write; a purge of one drops the step). `restores`: Undo
 *   brings items back from the trash. `folders`: Undo trashes these whole, so it ends once a read shows something in them
 *   that the first read after the write (`after`: reads sent when it finished, as an Edit's) did not (`seen`); its `toast`
 *   goes with it
 * @typedef {{ids: readonly string[], run?: Step["run"]} & Pick<Partial<Step>, "restores" | "folders">} Undo what a write
 *   acts on (which no other write may hold) and how its Undo goes
 */

/** The last answer the server gave, the edits drawn over it, and what was drawn. */
let base = /** @type {Wire | null} */ (null);
/** @type {Edit[]} */
let edits = [];
let shown = /** @type {Wire | null} */ (null);
/** The steps Cmd+Z and a toast's Undo take back, the latest last. @type {Step[]} */
let undos = [];
let stepSeq = 0;
/** The ids a write is sending now: a second write on the same ids is ignored. @type {Set<string>} */
const busy = new Set();
/** What Copy holds: the ids Paste copies. @type {string[]} */
let clip = [];

/** @param {State} s */
const daysOf = (s) => Number(/** @type {any} */ (s.answer)?.limits?.trashDays) || TRASH_DAYS;
/** @param {string | null} id */
const nameOf = (id) => (id === null ? F.rootName : (store.get().tree?.byId.get(id)?.name ?? ""));
/** The ids a command acts on: the one it was pointed at, else the selection. @param {string | undefined} arg */
const targets = (arg) => (arg ? [arg] : [...store.get().sel]);
/** Where a new item goes: the folder in view, the top from any other view. @param {State} s */
const destOf = (s) => (s.view === "files" && !searching(s) ? s.folder : null);

/** @param {string} url @param {unknown} body */
const post = (url, body) => api.call("POST", url, { body, headers: { "Idempotency-Key": crypto.randomUUID() } });

/** The most links one request takes on every batch route but Delete Now. */
const LINKS_BATCH = 60;
/** What one Delete Now request takes of each kind (routes/library-write.ts deleteBody); a larger selection goes in several. */
const DELETE_CAPS = { files: 400, folders: 90, links: 30 };

/**
 * Delete Now's requests for `items`: each kind in parts under its cap, `links` only where there are some.
 * @param {ReturnType<typeof E.itemsOf>} items
 */
function deleteRequests({ files, folders, links }) {
  const count = Math.max(
    1,
    Math.ceil(files.length / DELETE_CAPS.files),
    Math.ceil(folders.length / DELETE_CAPS.folders),
    Math.ceil(links.length / DELETE_CAPS.links),
  );
  /** @param {string[]} ids @param {number} max @param {number} i */
  const part = (ids, max, i) => ids.slice(i * max, (i + 1) * max);
  return Array.from({ length: count }, (_, i) => {
    const some = part(links, DELETE_CAPS.links, i);
    return {
      ids: part(files, DELETE_CAPS.files, i),
      folders: part(folders, DELETE_CAPS.folders, i),
      ...(some.length && { links: some }),
    };
  });
}

/**
 * A batch route's requests for `items`, in turn: links past the route's cap go in requests of their own.
 * @param {string} url @param {ReturnType<typeof E.itemsOf>} items @param {number} max @param {Record<string, unknown>} [extra]
 */
const postItems = (url, items, max, extra = {}) =>
  inTurn(E.batches(items, max).map((body) => () => post(url, { ...body, ...extra })));

/** The selection let go, as a write that takes it begins. */
const release = () => store.set({ sel: new Set(), multi: false, selmode: false });

/**
 * Runs `go` on the ids not already being written (none left: nothing runs), the selection let go at once.
 * @template T @param {readonly string[]} ids @param {(ids: string[]) => Promise<T>} go @returns {Promise<T | undefined>}
 */
async function exclusive(ids, go) {
  const free = ids.filter((id) => !busy.has(id));
  if (!free.length) return undefined;
  release();
  for (const id of free) busy.add(id);
  try {
    return await go(free);
  } finally {
    for (const id of free) busy.delete(id);
  }
}

/**
 * Holds the stand-in ids of rows the server has not named yet while `go` runs: nothing may write them (it would be refused).
 * @template T @param {string[]} ids @param {() => Promise<T>} go @returns {Promise<T>}
 */
function holding(ids, go) {
  for (const id of ids) busy.add(id);
  return go().finally(() => {
    for (const id of ids) busy.delete(id);
  });
}

/**
 * Several requests as one answer: each in turn, the first that fails is the answer (`partial` once an earlier one had
 * landed), and the batches' refusals are joined.
 * @param {(() => Promise<Reply>)[]} sends @returns {Promise<Reply>}
 */
async function inTurn(sends) {
  /** @type {{done: string[], refused: {id: string, code: string}[], replaced: string[]}} */
  const all = { done: [], refused: [], replaced: [] };
  /** @type {any} */
  let value = {};
  for (const [i, send] of sends.entries()) {
    const reply = await send();
    if (!reply.ok) {
      // A batch inside this one that half landed says what its requests did.
      const inner = /** @type {{part?: Landed}} */ (reply).part;
      all.done.push(...(inner?.done ?? []));
      all.refused.push(...(inner?.refused ?? []));
      all.replaced.push(...(inner?.replaced ?? []));
      return i || inner ? /** @type {Reply} */ ({ ...reply, partial: true, part: all }) : reply;
    }
    value = reply.value;
    all.done.push(...(reply.value?.done ?? []));
    all.refused.push(...(reply.value?.refused ?? []));
    all.replaced.push(...(reply.value?.replaced ?? []));
  }
  return { ok: true, status: 200, headers: new Headers(), value: { ...value, ...all } };
}

/** Draws the server's answer with the edits over it. @param {Partial<State>} [patch] */
function paint(patch = {}) {
  if (!base) return;
  shown = edits.reduce((w, e) => e.edit(w), base);
  store.set({ answer: shown, tree: build(shown, store.get().now), ...patch });
}

/** A read came in: it is the new base, and the edits it already holds go. @param {State} s */
function arrived(s) {
  if (s.answer === shown || !s.answer) return;
  base = /** @type {Wire} */ (s.answer);
  shown = base;
  edits = edits.filter((e) => e.after === null || e.after >= s.read);
  if (undos.some((step) => step.folders.length)) {
    const kids = childrenOf(base);
    for (const step of undos.filter((x) => grown(x, s.read, kids))) end(step);
  }
  if (edits.length) paint();
}

/** Every item of a read under its folder, refused uploads and links included. @param {Wire} w @returns {Map<string, string[]>} */
function childrenOf(w) {
  /** @type {Map<string, string[]>} */
  const kids = new Map();
  /** @type {[string, string | null | undefined][]} */
  const rows = [
    ...w.folders.map((f) => /** @type {[string, string | null]} */ ([f.id, f.parentId])),
    ...[...w.files, ...(w.links ?? [])].map((f) => /** @type {[string, string | undefined]} */ ([f.id, f.folderId])),
  ];
  for (const [id, parent] of rows) if (parent) kids.set(parent, [...(kids.get(parent) ?? []), id]);
  return kids;
}

/**
 * Whether the Undo must end: the read numbered `read` shows more inside the folders it would trash than the first read
 * after its write (the one numbered `after + 1`) did. If that read was overtaken, nothing says what was there: it ends.
 * @param {Step} step @param {number} read @param {Map<string, string[]>} kids
 */
function grown(step, read, kids) {
  if (!step.folders.length || read <= step.after) return false;
  /** @type {(id: string) => string[]} */
  const below = (id) => (kids.get(id) ?? []).flatMap((k) => [k, ...below(k)]);
  const now = new Set(step.folders.flatMap(below));
  if (!step.seen) {
    step.seen = now;
    return read > step.after + 1;
  }
  return [...now].some((id) => !step.seen?.has(id));
}

/** The drawn row of an id, if any. @param {string} id */
const rowOf = (id) =>
  /** @type {HTMLElement | null} */ (document.querySelector(`#list .fm-row[data-id="${CSS.escape(id)}"]`));

/**
 * The list moves to `next`: rows that leave fold shut (the rows below close up), then the list redraws, rows that stayed
 * glide from where they stood to where they sort, and new ones fade in. Reduced motion: the redraw alone.
 * @param {State} s the state before @param {State} next
 * @param {() => void} draw
 */
async function moveRows(s, next, draw) {
  const [was, now] = [orderOf(s), orderOf(next)];
  const gone = was.filter((id) => !now.includes(id)).flatMap((id) => rowOf(id) ?? []);
  // An open folder's rows leave with it.
  const kids = gone.flatMap((r) => {
    const group = r.nextElementSibling;
    return group instanceof HTMLElement && group.matches(".fm-kids") ? [group] : [];
  });
  if (gone.length) await fold([...gone, ...kids], false);
  const at = new Map(
    now.flatMap((id) => (was.includes(id) && rowOf(id) ? [[id, rowOf(id)?.getBoundingClientRect()]] : [])),
  );
  draw();
  store.flush();
  // The folded rows are kept by list.js for when they come back (an Undo): they come back open.
  for (const r of [...gone, ...kids]) for (const a of r.getAnimations()) a.cancel();
  for (const id of now) {
    const row = rowOf(id);
    const from = at.get(id);
    if (!row) continue;
    if (from) glide(row, from, row.getBoundingClientRect());
    else if (!was.includes(id)) fade(row, false);
  }
}

/**
 * One write: `edit` drawn at once (with `patch` to the state), `send` sent; a refusal takes back this edit alone and says
 * why. A batch that changed some of its items reads the library again to show where each is.
 * `into`: the folders it adds to (null: the top), so that it ends the Undo of what is made whole inside them. `says`: the
 * caller says what landed of a half-landed write itself.
 * @param {{edit: (w: Wire) => Wire, send: () => Promise<Reply>, patch?: Partial<State>, into?: (string | null)[], says?: boolean}} o
 * @param {Host} host
 * @returns {Promise<Written | Failed>}
 */
export async function write({ edit, send, patch = {}, into = [], says = false }, host) {
  if (!base) return { failed: "nothing" };
  const request = send();
  /** @type {Edit} */
  const mine = { edit, after: null };
  const s = store.get();
  const after = edits.concat(mine).reduce((w, e) => e.edit(w), base);
  await moveRows(s, { ...s, tree: build(after, s.now), ...patch }, () => {
    edits.push(mine);
    paint(patch);
  });
  const reply = await request;
  if (!reply.ok) {
    edits = edits.filter((e) => e !== mine);
    paint();
    const { partial, part } = /** @type {{partial?: boolean, part?: Landed}} */ (reply);
    if (!(says && part?.done.length)) refuse(reply, host);
    // Some of its requests had landed: what the library holds is for a read to say.
    if (partial) {
      landedInto(into);
      host.load();
    }
    return {
      failed: partial || reply.error === "offline" || (reply.status ?? 0) >= 500 ? "transient" : "refused",
      ...(part ? { part } : {}),
    };
  }
  mine.after = store.get().reads;
  landedInto(into);
  const refused = /** @type {unknown[]} */ (reply.value?.refused ?? []);
  if (refused.length) toast({ title: W.someLeft(refused.length), body: W.someLeftLine, error: true });
  host.load();
  return { value: reply.value, edit: mine, refused };
}

/**
 * A write landed in `into`: the Undo of what is made whole inside those folders or the ones they sit in ends. The first
 * read after that Undo's write may already hold the item added (a read served after this landed), so `grown` could not say.
 * @param {(string | null)[]} into
 */
function landedInto(into) {
  const chain = new Set(into.flatMap((id) => (id === null ? [] : [id])));
  for (const id of chain) for (const f of shown?.folders ?? []) if (f.id === id && f.parentId) chain.add(f.parentId);
  for (const step of undos.filter((x) => x.folders.some((f) => chain.has(f)))) end(step);
}

/** Ends a step whose Undo must not run: its toast goes with it. @param {Step} step */
function end(step) {
  undos = undos.filter((x) => x !== step);
  if (step.toast) dismissToast(step.toast);
}

/** Says why a write was refused; a library changed elsewhere is read again. @param {Reply} reply @param {Host} host */
function refuse(reply, host) {
  if (reply.ok) return;
  const code = String(reply.code ?? reply.error);
  if (reply.error === "offline") return toast({ title: W.offline, body: W.offlineLine });
  if (code === "not_found") {
    toast({ title: W.gone, body: W.goneLine });
    return host.load();
  }
  if (code === "quota_exceeded" || code === "library_full" || code === "storage_full")
    return toast({ title: W.noSpace, body: W.noSpaceLine, error: true });
  toast({ title: W.notSaved, body: W.checkConnection, error: true });
}

/** Whether a write took: it is not a `Failed`. @param {Written | Failed} r @returns {r is Written} */
const landed = (r) => !("failed" in r);

/** A later change to an item ends the Undo of an earlier one (as a purge does), so an old Undo never undoes what was done on purpose after it. @param {readonly string[]} ids */
const drop = (ids) => {
  undos = undos.filter((s) => !s.ids.some((id) => ids.includes(id)));
};

/** @param {readonly string[]} ids the items the step acts on @param {Step["run"]} run @param {Pick<Partial<Step>, "restores" | "folders" | "after">} [how] @returns {Step} */
function remember(ids, run, { restores = false, folders = [], after = store.get().reads } = {}) {
  drop(ids);
  const step = { id: ++stepSeq, ids, run, restores, folders, after, seen: null };
  undos.push(step);
  return step;
}

/**
 * A write that finished: its toast says so and offers Undo (which takes back this change alone; Cmd+Z takes the latest).
 * A write some of whose items were refused says that instead, and leaves no Undo. Any write that took ends the Undo of an
 * earlier one on the ids it wrote, whether or not it has an Undo of its own (a merge has none).
 * @param {Written | Failed} result @param {string} title
 * @param {Undo | null} undo
 */
export function done(result, title, undo) {
  if (landed(result)) announce(result.refused, title, undo, result.edit.after ?? undefined);
}

/**
 * What a write that took, or the groups of one that half took, says and offers. `left`: items of the half-taken write
 * that did not move (its title then says so, still with the Undo).
 * @param {readonly unknown[]} refusals @param {string} title @param {Undo | null} undo
 * @param {number} [after] reads sent when the write finished @param {number} [left]
 */
function announce(refusals, title, undo, after, left = 0) {
  const refused = /** @type {{id?: string}[]} */ (refusals).map((r) => r.id);
  const refusing = refusals.length > 0;
  const written = (undo?.ids ?? []).filter((id) => !refused.includes(id));
  const step =
    undo?.run && (!refusing || left)
      ? remember(undo.ids, undo.run, { ...undo, ...(after === undefined ? {} : { after }) })
      : null;
  if (!step) drop(written);
  if (refusing && !left) return;
  const made = {
    title: left ? W.someLeft(left) : title,
    body: left ? W.someLeftLine : "",
    ...(left ? { error: true } : {}),
    ...(step
      ? {
          action: {
            label: commandById("undo")?.label ?? "",
            // A tap on this toast while it is going is not an Undo (the click event names the button's toast).
            run: /** @param {any} [e] */ (e) =>
              void (e?.currentTarget.closest(".toast.out") ? null : undoStep(step.id)),
          },
        }
      : {}),
  };
  if (step) step.toast = made;
  toast(made);
}

/** Takes back one step, if it is still there and none of its items is being written (it stays for the next tap). @param {number} id */
async function undoStep(id) {
  const step = undos.find((s) => s.id === id);
  if (!step) return;
  const ran = await exclusive(step.ids, async (free) => {
    if (free.length < step.ids.length) return false;
    const result = await step.run();
    // An Undo that may work if tried again (offline, a 5xx, a partial) keeps its step for the next tap; any other ends it.
    if (landed(result) || result.failed !== "transient") undos = undos.filter((s) => s !== step);
    return landed(result);
  });
  if (ran) toast({ title: W.undone, body: "", ms: 3000 });
}

/** Cmd+Z: the latest change. */
const undoLast = () => undos.length && undoStep(/** @type {Step} */ (undos.at(-1)).id);

/** What Empty Trash holds in `busy`: a second one is ignored while the first asks or sends. */
const EMPTYING = "*empty-trash";

/** The body a batch route takes for `ids` as `w` knows them, or null when it knows none. @param {Wire} w @param {readonly string[]} ids */
function bodyOf(w, ids) {
  const body = E.itemsOf(w, ids);
  return body.files.length || body.folders.length || body.links.length ? body : null;
}

/** Into the trash, with Undo putting each back where it was. @param {string[]} ids @param {Host} host */
const trash = (ids, host) => exclusive(ids, (free) => trashHeld(free, host));

/**
 * Trashes ids already held by the caller. `known` says which are files and which folders: a folder just restored is not
 * in the library answer until the next read, so Undo of that Restore passes the answer from before it. Nothing known:
 * nothing is sent, said or remembered.
 * @param {string[]} free @param {Host} host @param {Wire} [known] @param {string[]} [names]
 */
async function trashHeld(free, host, known = /** @type {Wire} */ (shown), names = free.map(nameOf)) {
  const body = bodyOf(known, free);
  if (!body) return /** @type {Failed} */ ({ failed: "nothing" });
  const s = store.get();
  const before = /** @type {Wire} */ (shown);
  const days = daysOf(s);
  const ok = await write(
    { edit: (w) => E.trashed(w, free, s.now, days), send: () => postItems("/api/library/trash", body, LINKS_BATCH) },
    host,
  );
  done(ok, W.movedToTrash(W.what(names)), { ids: free, run: () => putBack(before, free, host), restores: true });
  return ok;
}

/** The folders `ids` sit in as `w` holds them, live or in the trash (null: the top), which a restore may put them back into. @param {Wire} w @param {readonly string[]} ids @returns {(string | null)[]} */
const homes = (w, ids) =>
  /** @type {any[]} */ ([
    ...w.folders,
    ...w.trash.folders,
    ...w.files,
    ...(w.links ?? []),
    ...w.trash.files,
    ...(w.trash.links ?? []),
  ])
    .filter((r) => ids.includes(r.id))
    .map((r) => r.folderId ?? r.parentId ?? null);

/** Undo of a trash: each back as `before` held it. @param {Wire} before @param {string[]} ids @param {Host} host */
const putBack = (before, ids, host) =>
  write(
    {
      edit: (w) => E.putBack(w, before, ids),
      into: homes(before, ids),
      send: () => postItems("/api/library/restore", E.itemsOf(before, ids), LINKS_BATCH),
    },
    host,
  );

/** Trash's Restore, with Undo sending them back. @param {string[]} ids @param {Host} host */
const restore = (ids, host) =>
  exclusive(ids, async (free) => {
    const before = /** @type {Wire} */ (shown);
    const names = free.map(nameOf);
    const body = bodyOf(before, free);
    if (!body) return;
    const ok = await write(
      {
        edit: (w) => E.restored(w, free),
        send: () => postItems("/api/library/restore", body, LINKS_BATCH),
        into: homes(before, free),
      },
      host,
    );
    done(ok, W.restored(W.what(names)), {
      ids: free,
      run: () => trashHeld(free, host, before, names),
      folders: E.itemsOf(before, free).folders,
    });
  });

/**
 * Delete Now (`ids`) or Empty Trash (`ids` "all"): asked first, never undone. The trash then empty, Trash is no place to
 * stay (commands.js `nav`).
 * @param {string[] | "all"} ids @param {Host} host
 */
const purge = (ids, host) =>
  exclusive(ids === "all" ? [EMPTYING] : ids, async (free) => {
    const all = ids === "all";
    const names = all ? [] : free.map(nameOf);
    const answer = await choose({
      tone: "danger",
      mark: LIBRARY_ICONS["triangle-alert"],
      title: all ? W.emptyTrashTitle : W.deleteTitle(W.what(names)),
      line: W.cantUndo,
      buttons: [
        { value: "cancel", label: C.act.cancel },
        { value: "delete", label: all ? C.act.emptyTrash : C.act.deleteNow, rose: true },
      ],
    });
    if (answer.value !== "delete") return;
    // What the trash holds is read now: it may have changed while the dialog was open.
    const before = /** @type {Wire} */ (shown);
    const gone = all
      ? [...before.trash.files, ...before.trash.folders, ...(before.trash.links ?? [])].map((r) => r.id)
      : free;
    const url = "/api/library/trash/delete";
    const send = all
      ? () => post(url, { all: true })
      : () => inTurn(deleteRequests(E.itemsOf(before, free)).map((body) => () => post(url, body)));
    const ok = await write({ edit: (w) => E.purged(w, all ? "all" : free), send }, host);
    if (!landed(ok)) return;
    // What is gone for good cannot be brought back: the steps that would are dropped. Emptying the trash took whatever it
    // held when the server read it, which this page may not know (a Replace trashing a holder meanwhile): every step
    // that restores goes too.
    drop(gone);
    if (all) undos = undos.filter((s) => !s.restores);
    if (store.get().view === "trash" && !store.get().tree?.trash.length) go("files", null);
    done(ok, all ? W.trashEmptied : W.deleted(W.what(names)), null);
  });

/**
 * Moves (or with `copy`, copies) `ids` into `to` (null: the top). A name `to` already holds is asked about first (Replace,
 * Keep Both, Merge); nothing moves into itself or a folder inside it. Undo moves each back under its old name, and brings
 * back what a Replace sent to the trash; a merge has no Undo (what joined where is the server's).
 * @param {readonly string[]} ids @param {string | null} to @param {boolean} copy @param {Host} host
 * @returns {Promise<boolean>} whether anything moved
 */
export async function moveTo(ids, to, copy, host) {
  store.set({ moving: null });
  const moved = await exclusive(ids, async (free) => {
    const before = /** @type {Wire} */ (shown);
    if (copy && E.itemsOf(before, free).links.length) noLinkCopy();
    const list = E.movable(before, free, to, copy);
    if (!list.length) return false;
    if (copy) return copyInto(list, to, host);
    const where = nameOf(to);
    const clashes = E.clashes(before, list, to);
    const answers = clashes.length ? await resolveClashes(clashes, where) : new Map();
    const plan = E.plan(before, list, to, answers);
    if (!plan.groups.length) return false;
    const s = store.get();
    const days = daysOf(s);
    const ok = await write(
      {
        edit: (w) => E.merged(E.moved(E.trashed(w, plan.replaced, s.now, days), plan.moves), plan.merged, to),
        into: [to],
        says: true,
        send: () =>
          inTurn(
            plan.groups.map(
              ([onClash, group]) =>
                () =>
                  postItems("/api/library/move", E.itemsOf(before, group), LINKS_BATCH, { to, onClash }),
            ),
          ),
      },
      host,
    );
    // A move cut short by a failed group still offers Undo for the groups that landed, which the server names.
    const took = landed(ok) ? ok.value : ok.part;
    if (!took) return false;
    const whole = landed(ok);
    const moves = whole ? plan.moves : plan.moves.filter((m) => took.done.includes(m.id));
    const merged = whole ? plan.merged : plan.merged.filter((id) => took.done.includes(id));
    const ids = [...moves.map((m) => m.id), ...merged];
    // What the groups that did not land hold is unknown: no older Undo on it stands.
    if (!whole) drop(list);
    if (!ids.length) return false;
    const what = W.what(ids.map((id) => E.nameIn(before, id)));
    // Undo brings back what the server says it trashed, not what was planned.
    const replaced = /** @type {string[]} */ (took.replaced ?? []);
    announce(
      took.refused ?? [],
      merged.length === ids.length ? W.mergedInto(what, where) : W.moved(what, where),
      {
        ids: [...ids, ...replaced],
        restores: replaced.length > 0,
        ...(merged.length ? {} : { run: () => moveBack(before, moves, replaced, host) }),
      },
      whole ? (ok.edit.after ?? undefined) : undefined,
      whole ? 0 : list.length - ids.length,
    );
    return true;
  });
  return moved ?? false;
}

/**
 * Undo of a move: each item back to the folder `before` held it in, under the name it had (a Keep Both numbered it), and
 * what a Replace trashed restored.
 * @param {Wire} before @param {readonly Move[]} moves @param {readonly string[]} replaced @param {Host} host
 */
function moveBack(before, moves, replaced, host) {
  const back = E.movesBack(
    before,
    moves.map((m) => m.id),
  );
  /** @type {Map<string | null, string[]>} */
  const byFolder = new Map();
  for (const m of back) byFolder.set(m.to, [...(byFolder.get(m.to) ?? []), m.id]);
  const renames = back.filter((m) => moves.find((x) => x.id === m.id)?.name !== m.name);
  return write(
    {
      edit: (w) => E.putBack(E.moved(w, back), before, replaced),
      into: [...byFolder.keys()],
      send: () =>
        inTurn([
          ...[...byFolder].map(
            ([to, group]) =>
              () =>
                postItems("/api/library/move", E.itemsOf(before, group), LINKS_BATCH, { to }),
          ),
          ...renames.map((m) => () => renameRequest(before, m.id, m.name)),
          ...(replaced.length
            ? [() => postItems("/api/library/restore", E.itemsOf(before, replaced), LINKS_BATCH)]
            : []),
        ]),
    },
    host,
  );
}

/**
 * The request that names an item: a file is named by its stem (the server keeps its extension), a folder or a link whole.
 * @param {Wire} w @param {string} id @param {string} name
 */
export function renameRequest(w, id, name) {
  if (w.links?.some((l) => l.id === id))
    return api.call("PATCH", `/api/library/links/${encodeURIComponent(id)}`, { body: { name } });
  const file = w.files.find((f) => f.id === id);
  const stem =
    file && name.toLowerCase().endsWith(`.${file.ext.toLowerCase()}`) ? name.slice(0, -file.ext.length - 1) : name;
  return file
    ? api.call("PATCH", `/api/library/${encodeURIComponent(id)}`, { body: { name: stem } })
    : api.call("PATCH", `/api/library/folders/${encodeURIComponent(id)}`, { body: { name } });
}

/** A copy's body: the copy route takes no link. @param {ReturnType<typeof E.itemsOf>} items */
const pickedFrom = ({ files, folders }) => ({ files, folders });

/** Links are never copied (an address is added again): Copy, Paste and a copy by drag say so. */
const noLinkCopy = () => toast({ title: W.noLinkCopy, body: W.noLinkCopyLine, error: true });

/** The new ids of the copies whose source is one of `folders`. @param {{id: string, copy: string}[]} copies @param {readonly string[]} folders */
const copiesOf = (copies, folders) => copies.filter((c) => folders.includes(c.id)).map((c) => c.copy);

/** Copies into `to`, each under the name a copy takes there; Undo sends the copies to the trash (Finder). @param {string[]} ids @param {string | null} to @param {Host} host */
async function copyInto(ids, to, host) {
  const before = /** @type {Wire} */ (shown);
  const stand = (/** @type {string} */ id) => `${id}~copy`;
  const sources = E.itemsOf(before, ids);
  const ok = await holding(ids.map(stand), () =>
    write(
      {
        edit: (w) => E.copied(w, ids, to, stand),
        send: () => post("/api/library/copy", { ...pickedFrom(sources), to }),
        into: [to],
      },
      host,
    ),
  );
  if (!landed(ok)) return false;
  /** @type {string[]} */
  const made = (ok.value?.copies ?? []).map((/** @type {{copy: string}} */ c) => c.copy);
  // Until the read after it, the copies are drawn under their real ids, so an Undo or a rename reaches them.
  ok.edit.edit = (w) =>
    E.copied(
      w,
      ids,
      to,
      (id) => ok.value?.copies?.find((/** @type {{id: string}} */ c) => c.id === id)?.copy ?? stand(id),
    );
  paint();
  const what = W.what(ids.map((id) => E.nameIn(before, id)));
  done(
    ok,
    W.copiedTo(what, nameOf(to)),
    made.length
      ? { ids: made, run: () => trashHeld(made, host), folders: copiesOf(ok.value.copies, sources.folders) }
      : null,
  );
  return true;
}

/**
 * New Folder: made in the folder in view under a free name, selected, and its name opened for typing (rename.js). With
 * `ids`, the folder is made beside them (their shared folder, else the one in view) and they move into it. Undo takes the
 * items back out and the folder to the trash (Finder).
 * @param {Host} host @param {string[]} [ids]
 */
export async function newFolder(host, ids = []) {
  const s = store.get();
  const before = /** @type {Wire} */ (shown);
  const parents = new Set(ids.map((id) => s.tree?.byId.get(id)?.parent ?? null));
  const to = parents.size === 1 ? /** @type {string | null} */ ([...parents][0]) : destOf(s);
  if (s.view !== "files" || searching(s) || s.folder !== to) go("files", to);
  const name = E.newName(before, to, ids.length ? W.withItems : W.untitled);
  const stand = `new~${crypto.randomUUID()}`;
  const folder = (/** @type {string} */ id) => ({ id, parentId: to, name, createdAt: s.now, updatedAt: s.now });
  const into = (/** @type {string} */ id) => ids.map((x) => ({ id: x, to: id, name: E.nameIn(before, x) }));
  /** @type {string | null} */
  let made = null;
  const ok = await holding([stand], () =>
    write(
      {
        edit: (w) => E.moved(E.withFolder(w, folder(made ?? stand)), into(made ?? stand)),
        send: async () => {
          const reply = await post("/api/library/folders", { name, parentId: to });
          if (!reply.ok || !ids.length) return reply;
          made = reply.value.id;
          const moved = await postItems("/api/library/move", E.itemsOf(before, ids), LINKS_BATCH, { to: made });
          return moved.ok ? moved : /** @type {Reply} */ ({ ...moved, partial: true });
        },
        patch: { sel: new Set([stand]), focus: stand, multi: false, selmode: false, moving: store.get().moving },
        into: [to],
      },
      host,
    ),
  );
  if (!landed(ok)) return null;
  made ??= ok.value.id;
  const id = /** @type {string} */ (made);
  paint({ sel: new Set([id]), focus: id });
  remember(
    [id, ...ids],
    () =>
      write(
        {
          edit: (w) => E.trashed(E.moved(w, E.movesBack(before, ids)), [id], store.get().now, daysOf(store.get())),
          send: () =>
            inTurn([
              ...(ids.length
                ? [() => postItems("/api/library/move", E.itemsOf(before, ids), LINKS_BATCH, { to })]
                : []),
              () => post("/api/library/trash", { folders: [id] }),
            ]),
        },
        host,
      ),
    { folders: [id], after: ok.edit.after ?? undefined },
  );
  return id;
}

/**
 * Add Link: asks for the address, which goes into the folder in view as a row named for its host; the server fetches what
 * its site says before it answers, and the row takes the title, icon and picture then. Undo sends the link to the trash.
 * @param {Host} host
 */
async function addLink(host) {
  const url = cleanLink((await askLink()) ?? "");
  if (!url) return;
  const s = store.get();
  const to = destOf(s);
  const site = new URL(url).hostname.replace(/^www\./, "");
  const stand = `link~${crypto.randomUUID()}`;
  /** @param {string} id @returns {import("../shared/links.js").WireLink} */
  const link = (id) => ({ id, name: site, url, folderId: to ?? undefined, createdAt: s.now, updatedAt: s.now });
  const ok = await holding([stand], () =>
    write(
      {
        edit: (w) => E.withLink(w, link(stand)),
        send: () => post("/api/library/links", { url, folderId: to }),
        into: [to],
      },
      host,
    ),
  );
  if (!landed(ok)) return;
  const made = ok.value;
  ok.edit.edit = (w) => E.withLink(w, made);
  paint({ sel: new Set([made.id]), focus: made.id });
  done(ok, W.linkAdded(site), { ids: [made.id], run: () => trashHeld([made.id], host) });
}

/** A typed name's refusal, worded (copy-library-writes.js). @param {import("./tree.js").Item} it @param {string} typed */
function refusalOf(it, typed) {
  const problem = shown ? E.nameProblem(shown, it.id, typed) : null;
  if (!problem) return null;
  if (problem.code === "taken") return W.taken(problem.name);
  if (problem.code === "reserved") return W.refusal.reserved(problem.name.split(".")[0] ?? "");
  return W.refusal[problem.code];
}

/** Renames an item, with Undo naming it back. @param {string} id @param {string} typed @param {Host} host */
async function rename(id, typed, host) {
  const before = /** @type {Wire} */ (shown);
  const [old, name] = [E.nameIn(before, id), E.fullName(before, id, typed)];
  const named = (/** @type {string} */ to) =>
    write({ edit: (w) => E.renamed(w, id, { name: to }), send: () => renameRequest(before, id, to) }, host);
  done(await named(name), W.renamedTo(name), { ids: [id], run: () => named(old) });
}

/** The commands whose stand-ins pending.js keeps, each taking over its own id. @type {Record<string, (arg: string | undefined, host: Host) => unknown>} */
const RUN = {
  trash: (arg, host) => trash(targets(arg), host),
  restore: (arg, host) => restore(targets(arg), host),
  "delete-now": (arg, host) => purge(targets(arg), host),
  "empty-trash": (_arg, host) => purge("all", host),
  move: (arg) => {
    const s = store.get();
    store.set({ moving: { ids: targets(arg), from: destOf(s) }, sel: new Set(), multi: false, selmode: false });
  },
  "move-cancel": () => store.set({ moving: null }),
  "move-here": (_arg, host) => {
    const { moving, folder } = store.get();
    if (moving) void moveTo(moving.ids, folder, false, host);
  },
  // A drop on a folder (its id, or "root"): the selection dragged there.
  "move-to": (arg, host) => dropInto(arg, false, host),
  "copy-to": (arg, host) => dropInto(arg, true, host),
  copy: (arg) => {
    const items = targets(arg).flatMap((id) => store.get().tree?.byId.get(id) ?? []);
    // What Paste copies is files and folders: a link is copied as its address, as text only.
    clip = items.filter((it) => !isLink(it)).map((it) => it.id);
    const names = items.map((it) => it.name);
    const text = items.map((it) => (isLink(it) ? it.url : it.name));
    void navigator.clipboard?.writeText(text.join("\n")).catch(() => {});
    toast({ title: W.copied(W.copiedWhat(names)), body: "", ms: 2000 });
  },
  paste: (_arg, host) => void exclusive(clip, (free) => copyInto(free, destOf(store.get()), host)),
  undo: () => undoLast(),
  rename: (arg, host) => {
    const [id] = targets(arg);
    const it = id === undefined ? undefined : store.get().tree?.byId.get(id);
    if (it) askName(it, refusalOf, (typed) => void rename(it.id, typed, host));
  },
  "new-folder": async (_arg, host) => {
    const id = await newFolder(host);
    if (id) commandById("rename")?.run(id, host);
  },
  "add-link": (_arg, host) => addLink(host),
  "folder-with": async (_arg, host) => {
    const id = await exclusive([...store.get().sel], (free) => newFolder(host, free));
    if (id) commandById("rename")?.run(id, host);
  },
};

/** The commands whose `when` reads what only this region holds. @type {Record<string, import("./commands.js").Command["when"]>} */
const WHEN = {
  paste: (s) => clip.length > 0 && s.view !== "trash",
  undo: () => undos.length > 0,
};

/** A drop on a folder: the rows dragged land there, and the folder pulses once they have. @param {string | undefined} arg @param {boolean} copy @param {Host} host */
async function dropInto(arg, copy, host) {
  if (!arg) return;
  const to = arg === "root" ? null : arg;
  const landed = await moveTo([...store.get().sel], to, copy, host);
  const folder = to === null || !landed || still() ? null : rowOf(to);
  folder?.animate({ scale: [1, 1.03, 1] }, timing());
}

/** The rows a move carries: dimmed and out of reach while Move is choosing where. @param {State} s */
function markMoving(s) {
  const ids = s.moving?.ids ?? [];
  const byId = s.tree?.byId ?? new Map();
  for (const r of document.querySelectorAll("#list .fm-row")) {
    const row = /** @type {HTMLElement} */ (r);
    const id = row.dataset.id ?? "";
    // A row moving, or inside a folder that is: it cannot take the drop.
    const on = ids.length > 0 && !dropsOn(byId, ids, id);
    const off = on || (byId.get(id)?.status ?? "ready") !== "ready";
    row.classList.toggle("is-moving", on);
    row.classList.toggle("is-off", off);
  }
}

/** Wires the writes, once: each stand-in in pending.js gives way to its command here. */
export function start() {
  base = /** @type {Wire | null} */ (store.get().answer);
  shown = base;
  store.on(["answer"], arrived);
  register(
    Object.entries(RUN).flatMap(([id, run]) => {
      const stub = commandById(id);
      return stub ? [{ ...stub, run, when: WHEN[id] ?? stub.when }] : [];
    }),
  );
  // While Move is choosing, a tap on a folder goes into it and a tap on anything else does nothing.
  for (const id of ["row", "pic", "toggle", "range"]) {
    const plain = commandById(id);
    if (!plain) continue;
    register([
      {
        ...plain,
        run(arg, host) {
          const { moving, tree } = store.get();
          if (!moving) return plain.run(arg, host);
          const item = arg ? tree?.byId.get(arg) : undefined;
          if (item?.isFolder && !moving.ids.includes(item.id)) go("files", item.id);
        },
      },
    ]);
  }
  store.on(["tree", "view", "folder", "group", "found", "sort", "trashSort", "cols", "open", "moving"], markMoving);
  markMoving(store.get());
  mountRename(store);
  return {};
}
