// The file manager's writes (lazy region "writes"): one path every change takes. A write paints at once over the last
// answer the server gave, sends, and on a refusal takes back its own edit alone (a later write in flight keeps its own);
// the rows it moves fold out, glide or fade in as the list redraws. Each write that can be undone leaves an Undo toast
// and a step for Cmd+Z. The commands are registered over pending.js's stand-ins, keeping their names, keys and `when`.
/** @import {State} from "./state.js" */
/** @import {Host} from "./commands.js" */
/** @import {Wire, Move, Clash} from "./edits.js" */
/** @import {IconPart} from "../types.js" */
/** @import {Toast} from "../core/toast.js" */
import { createApi } from "../core/api.js";
import { choose } from "../core/choose.js";
import { C } from "../core/copy-library-chrome.js";
import { M } from "../core/copy-library-menus.js";
import { W } from "../core/copy-library-writes.js";
import { ICONS } from "../core/icons.js";
import { fade, fold, glide, timing } from "../core/motion.js";
import { placeBody } from "../core/place.js";
import { still } from "../core/still.js";
import { solved, toast } from "../core/toast.js";
import { OFFLINE_TOAST } from "../shared/errors.js";
import { askLink } from "./ask-link.js";
import { chosen } from "./chosen.js";
import { CHROME_ICONS } from "./chrome-icons.js";
import { commandById, go, register, takes } from "./commands.js";
import { resolveClashes } from "./dialogs.js";
import { drawnRows, inView, rowOf } from "./drawn.js";
import * as E from "./edits.js";
import { dropsOn } from "./gesture.js";
import { MENU_ICONS } from "./menu-icons.js";
import { landing } from "./picks.js";
import { crosses, destOf, pathOf } from "./places.js";
import { signInAgain } from "./read.js";
import { askName, mountRename } from "./rename.js";
import { choosing, dimmed, store as front, REPAINTS, searching, behind as store } from "./state.js";
import { build, isLink, orderOf, PAGE, placeName, placeOf } from "./tree.js";

const api = createApi();

/** Days the trash keeps an item when the answer does not say (config library.trashDays). */
const TRASH_DAYS = 30;

/** @typedef {import("../core/api.js").Reply<any>} Reply */
/** @typedef {{title: string, body: string, named: boolean}} Words a write's toast: the event, then what it acted on */
/** The toast words for an event on items: their name, or how many. @param {Parameters<typeof W.said>} args @returns {Words} */
const said = (...args) => ({ ...W.said(...args), named: true });
/**
 * @typedef {{edit: (w: Wire) => Wire, after: number | null}} Edit a write's change, kept over the server's answer until a
 *   read sent after the write finished has it (`after`: how many reads had been sent when it finished; null while it is in flight)
 * @typedef {{value: any, edit: Edit, refused: unknown[]}} Written a write the server took
 * @typedef {{done: string[], refused: {id: string, code: string}[], replaced: string[]}} Landed what the requests of a batch that took said
 * @typedef {{failed: "transient" | "refused" | "nothing", part?: Landed}} Failed a write that did not land: `transient`
 *   (offline, a 5xx, or some of its requests had landed: `part` says what they did) may succeed if tried again; `refused`
 *   (a 4xx) will not; `nothing` sent nothing
 * @typedef {{id: number, ids: readonly string[], run: () => Promise<Written | Failed>, restores: boolean, redo?: Step["run"], said?: Toast}} Step one change
 *   Undo can take back, with the items it acts on (Undo holds them like any write; a purge of one drops the step).
 *   `restores`: Undo brings items back from the trash. `redo`: the write again, only where it names the same items (a
 *   copy or a new folder would make new ones, so has none); `said`: the toast to replace when the step is taken or retaken
 * @typedef {{ids: readonly string[], run?: Step["run"]} & Pick<Partial<Step>, "restores" | "redo">} Undo what a write
 *   acts on (which no other write may hold) and how its Undo goes: `run` and `redo` send and draw, and remember nothing
 */

/** The last answer the server gave, the edits drawn over it, and what was drawn. */
let base = /** @type {Wire | null} */ (null);
/** @type {Edit[]} */
let edits = [];
let shown = /** @type {Wire | null} */ (null);
/** The steps Cmd+Z and a toast's Undo take back, the latest last. @type {Step[]} */
let undos = [];
/** The steps Cmd+Shift+Z takes up again, the latest undone last: the same steps, while undone. @type {Step[]} */
let redos = [];
let stepSeq = 0;
/** The ids a write is sending now: a second write on the same ids is ignored. @type {Set<string>} */
const busy = new Set();
/** What Copy holds: the ids Paste copies. @type {string[]} */
let clip = [];

/** @param {State} s */
const daysOf = (s) => Number(/** @type {any} */ (s.answer)?.limits?.trashDays) || TRASH_DAYS;
/** @param {string | null} id */
const nameOf = (id) => placeName(store.get(), id);
/** The ids a command acts on: the one it was pointed at, else the selection. @param {string | undefined} arg */
const targets = (arg) => (arg ? [arg] : chosen(front.get()));

/** @param {string} url @param {unknown} body */
const post = (url, body) =>
  api.call("POST", url, {
    body,
    headers: { "Idempotency-Key": crypto.randomUUID() },
  });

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

/** The selection let go, as a write that takes it begins; a chooser's ticks are what will be presented, and stay. */
const release = () => {
  if (!choosing(store.get())) store.set({ sel: new Set(), multi: false, selmode: false });
};

/** What names the view in front: a selection is given back only where it was made. */
const PLACE = /** @type {const} */ (["view", "folder", "space", "group", "q"]);
/** The selection last given back: the next read says which of it is still in view (`arrived`). @type {ReadonlySet<string> | null} */
let given = null;
/** The selection `was` had, given back unless another view or another selection is there now. @param {State} was */
function giveBack(was) {
  const s = store.get();
  if (choosing(was) || s.sel.size || PLACE.some((k) => s[k] !== was[k])) return;
  given = was.sel;
  store.set({ sel: was.sel, multi: was.multi, selmode: was.selmode });
}

/**
 * Runs `go` on the ids not already being written (none left: nothing runs), the selection let go at once, and given back
 * when `go` answers that it did nothing.
 * @template T @param {readonly string[]} ids @param {(ids: string[]) => Promise<T>} go what it did; false, null or undefined: nothing
 * @returns {Promise<T | undefined>}
 */
async function exclusive(ids, go) {
  const free = ids.filter((id) => !busy.has(id));
  if (!free.length) return undefined;
  const was = store.get();
  release();
  for (const id of free) busy.add(id);
  try {
    const did = await go(free);
    if (!did) giveBack(was);
    return did;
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
  /** @type {{done: string[], refused: {id: string, code: string}[], replaced: string[], copies: {id: string, copy: string}[]}} */
  const all = { done: [], refused: [], replaced: [], copies: [] };
  /** What each answer said was put under the folders it restored (`/api/library/restore`), when it said. @type {unknown[]} */
  const within = [];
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
    all.copies.push(...(reply.value?.copies ?? []));
    within.push(reply.value?.within);
  }
  // One answer without it (a Restore of too many) leaves the whole without: no Undo is offered.
  const joined = within.every(Array.isArray) ? { within: within.flat() } : {};
  return {
    ok: true,
    status: 200,
    headers: new Headers(),
    value: { ...value, ...all, ...joined },
  };
}

/** @typedef {{answer: Wire, tree: import("./tree.js").Tree}} Drawn */
/** An answer with edits over it, and its tree. @param {Wire} from @param {readonly Edit[]} over @returns {Drawn} */
function drawnOf(from, over) {
  const answer = over.reduce((w, e) => e.edit(w), from);
  return { answer, tree: build(answer, store.get().now) };
}

/** Draws the server's answer with the edits over it. @param {Partial<State>} [patch] @param {Drawn | null} [made] that, where it was built already */
function paint(patch = {}, made = base && drawnOf(base, edits)) {
  if (!made) return;
  shown = made.answer;
  store.set({ ...made, ...patch });
}

/** A read came in: it is the new base, and the edits it already holds go. @param {State} s */
function arrived(s) {
  if (s.answer === shown || !s.answer) return;
  if (given && given === s.sel) {
    const inTrash = s.view === "trash";
    store.set({
      sel: new Set(
        [...given].filter((id) => !!s.tree?.byId.has(id) && s.tree.trash.some((it) => it.id === id) === inTrash),
      ),
    });
  }
  given = null;
  base = /** @type {Wire} */ (s.answer);
  shown = base;
  edits = edits.filter((e) => e.after === null || e.after >= s.read);
  if (edits.length) paint();
}

/**
 * The list moves to `next`: rows that leave fold shut (the rows below close up), then the list redraws, rows that stayed
 * glide from where they stood to where they sort, and new ones fade in. Reduced motion: the redraw alone.
 * @param {State} s the state before @param {State} next
 * @param {() => void} draw
 */
async function moveRows(s, next, draw) {
  if (still()) {
    draw();
    return store.flush();
  }
  const [was, now] = [new Set(orderOf(s)), new Set(orderOf(next))];
  const before = drawnRows();
  const gone = [...was].flatMap((id) => (now.has(id) ? [] : (before.get(id) ?? [])));
  // An open folder's rows leave with it.
  const kids = gone.flatMap((r) => {
    const group = r.nextElementSibling;
    return group instanceof HTMLElement && group.matches(".fm-kids") ? [group] : [];
  });
  const folding = gone.length ? fold([...gone, ...kids], false) : null;
  await folding?.done;
  const at = new Map([...drawnRows()].map(([id, row]) => [id, row.getBoundingClientRect()]));
  draw();
  store.flush();
  // The folded rows are kept by list.js for when they come back (an Undo): the held fold goes, so they come back open.
  folding?.cancel();
  // Every place is read before the first row moves: a read after a move lays the whole list out again.
  const places = [...drawnRows()].map(([id = "", row]) => ({ id, row, to: row.getBoundingClientRect() }));
  const opts = timing();
  for (const { id, row, to } of places) {
    const from = was.has(id) ? at.get(id) : undefined;
    if (!now.has(id) || (!inView(to) && !(from && inView(from)))) continue;
    if (from) glide(row, from, to, false, opts);
    else if (!was.has(id)) fade(row, false, opts);
  }
}

/**
 * One write: `edit` drawn at once (with `patch` to the state), `send` sent; a refusal takes back this edit alone and says
 * why. A batch that changed some of its items reads the library again to show where each is.
 * `says`: the caller says what landed of a half-landed write itself.
 * @param {{edit: (w: Wire) => Wire, send: () => Promise<Reply>, patch?: Partial<State>, says?: boolean}} o
 * @param {Host} host
 * @returns {Promise<Written | Failed>}
 */
export async function write({ edit, send, patch = {}, says = false }, host) {
  if (!base) return { failed: "nothing" };
  const request = send();
  host.writing ??= new Set();
  const { writing } = host;
  writing.add(request);
  const over = () => writing.delete(request);
  request.then(over, over);
  /** @type {Edit} */
  const mine = { edit, after: null };
  const s = store.get();
  const made = drawnOf(base, [...edits, mine]);
  await moveRows(s, { ...s, ...made, ...patch }, () => {
    edits.push(mine);
    // Drawn as built, unless a read, another write or an upload drew the list while the rows folded.
    if (store.get().tree === s.tree) paint(patch, made);
    else paint(patch);
  });
  const reply = await request;
  if (!reply.ok) {
    edits = edits.filter((e) => e !== mine);
    paint();
    const { partial, part } = /** @type {{partial?: boolean, part?: Landed}} */ (reply);
    if (!(says && part?.done.length)) refuse(reply, host);
    // Some of its requests had landed, or its answer was lost on the way: what the library holds is for a read to say.
    if (partial || reply.error === "offline" || (reply.status ?? 0) >= 500) host.load();
    return {
      failed: partial || reply.error === "offline" || (reply.status ?? 0) >= 500 ? "transient" : "refused",
      ...(part ? { part } : {}),
    };
  }
  mine.after = store.get().reads;
  solved(W.notSaved);
  solved(W.noSpace);
  const refused = /** @type {{code?: string}[]} */ (reply.value?.refused ?? []);
  if (refused.some((r) => r.code === "folder_changed")) changed();
  else if (refused.length)
    toast({
      title: W.unchanged(refused.length),
      body: W.unchangedWhy(refused.map((r) => r.code)),
      tone: "warning",
    });
  host.load();
  return { value: reply.value, edit: mine, refused };
}

/** An Undo that trashes a folder found more in it than its write had put there. */
const changed = () => toast({ title: W.folderChanged, body: W.folderChangedLine, tone: "warning" });

/** Says why a write was refused; a library changed elsewhere is read again. @param {Reply} reply @param {Host} host */
function refuse(reply, host) {
  if (reply.ok) return;
  const code = String(reply.code ?? reply.error);
  if (reply.error === "offline") return toast({ ...OFFLINE_TOAST, icon: CHROME_ICONS["wifi-off"] });
  // The session ended: to Log In and back, as a read of the library goes (read.js). With no account behind the list it is the
  // pairing's end, which its page says.
  if (reply.status === 401) return store.get().bare ? undefined : signInAgain();
  if (code === "not_found") {
    toast({ title: W.gone, body: "", tone: "warning" });
    return host.load();
  }
  if (code === "folder_changed") {
    changed();
    return host.load();
  }
  if (code === "quota_exceeded" || code === "library_full" || code === "storage_full")
    return toast({ title: W.noSpace, body: W.noSpaceLine, tone: "error" });
  toast({ title: W.notSaved, body: W.notSavedLine, tone: "error" });
}

/** Whether a write took: it is not a `Failed`. @param {Written | Failed} r @returns {r is Written} */
const landed = (r) => !("failed" in r);
/** Whether any of it took: not where the server refused each item, but where it was cut short. @param {Written | Failed} r */
const didSome = (r) => (landed(r) ? !r.refused.length || !!r.value?.done?.length : !!r.part?.done.length);

/** A later change to an item ends the Undo of an earlier one (as a purge does), so an old Undo never undoes what was done on purpose after it. @param {readonly string[]} ids */
const drop = (ids) => {
  redos = [];
  undos = undos.filter((s) => !s.ids.some((id) => ids.includes(id)));
};

/** @param {readonly string[]} ids the items the step acts on @param {Step["run"]} run @param {Pick<Partial<Step>, "restores" | "redo">} [how] @returns {Step} */
function remember(ids, run, { restores = false, redo } = {}) {
  drop(ids);
  const step = { id: ++stepSeq, ids, run, restores, ...(redo && { redo }) };
  undos.push(step);
  return step;
}

/**
 * A write that finished: its toast says so and offers Undo (which takes back this change alone; Cmd+Z takes the latest).
 * A write some of whose items were refused says that instead, and leaves no Undo. Any write that took ends the Undo of an
 * earlier one on the ids it wrote, whether or not it has an Undo of its own (a merge has none).
 * @param {Written | Failed} result @param {Words} words
 * @param {Undo | null} undo @param {IconPart[]} glyph the toast's tile
 */
export function done(result, words, undo, glyph) {
  if (landed(result)) announce(result.refused, words, undo, 0, glyph);
}

/**
 * What a write that took, or the groups of one that half took, says and offers. `left`: items of the half-taken write
 * that did not move (its title then says so, still with the Undo).
 * @param {readonly unknown[]} refusals @param {Words} words @param {Undo | null} undo
 * @param {number} [left] @param {IconPart[]} [glyph]
 */
function announce(refusals, words, undo, left = 0, glyph) {
  const refused = /** @type {{id?: string}[]} */ (refusals).map((r) => r.id);
  const refusing = refusals.length > 0;
  const written = (undo?.ids ?? []).filter((id) => !refused.includes(id));
  const step = undo?.run && (!refusing || left) ? remember(undo.ids, undo.run, undo) : null;
  if (!step) drop(written);
  if (refusing && !left) return;
  /** @type {Toast} */
  const made = {
    ...(left ? { title: W.unchanged(left), body: "" } : words),
    tone: left ? "warning" : "success",
    ...(glyph && !left ? { icon: glyph } : {}),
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
  if (step) step.said = made;
  toast(made);
}

/**
 * Takes back one step (or with `redoing`, takes it up again), if it is still there and none of its items is being written
 * (it stays for the next tap). A step taken back waits in `redos` if it can be redone; one taken up again is back in `undos`.
 * Not while the page shows something else: a toast from before may still stand there, and what it acts on be on a screen.
 * @param {number} id @param {boolean} [redoing]
 */
async function turn(id, redoing = false) {
  if (store.get().away) return;
  const held = () => (redoing ? redos : undos);
  const step = held().find((s) => s.id === id);
  const go = redoing ? step?.redo : step?.run;
  if (!step || !go) return;
  const ran = await exclusive(step.ids, async (free) => {
    if (free.length < step.ids.length) return false;
    const result = await go();
    // One that may work if tried again (offline, a 5xx, a partial) keeps its step for the next tap; any other ends it,
    // a refusal (a folder that grew) included.
    if (landed(result) || result.failed !== "transient") {
      if (redoing) redos = redos.filter((s) => s !== step);
      else undos = undos.filter((s) => s !== step);
    }
    return landed(result) && result.refused.length === 0;
  });
  if (!ran) return;
  /** @type {Toast} */
  const made = redoing
    ? {
        title: W.redone,
        body: "",
        tone: "success",
        icon: CHROME_ICONS["redo-2"],
        ms: 3000,
        replaces: step.said,
      }
    : {
        title: W.undone,
        body: "",
        tone: "success",
        icon: CHROME_ICONS["undo-2"],
        ms: 3000,
        replaces: step.said,
      };
  step.said = made;
  if (redoing) undos.push(step);
  else if (step.redo) redos.push(step);
  toast(made);
}

const undoStep = (/** @type {number} */ id) => turn(id);

/** Cmd+Z: the latest change. */
const undoLast = () => undos.length && undoStep(/** @type {Step} */ (undos.at(-1)).id);

/** Cmd+Shift+Z: the latest change taken back. */
const redoLast = () => redos.length && turn(/** @type {Step} */ (redos.at(-1)).id, true);

/** What Empty Trash holds in `busy`: a second one is ignored while the first asks or sends. */
const EMPTYING = "*empty-trash";

/** The body a batch route takes for `ids` as `w` knows them, or null when it knows none. @param {Wire} w @param {readonly string[]} ids */
function bodyOf(w, ids) {
  const body = E.itemsOf(w, ids);
  return body.files.length || body.folders.length || body.links.length ? body : null;
}

/** Into the trash, with Undo putting each back where it was. @param {string[]} ids @param {Host} host */
const trash = (ids, host) =>
  exclusive(ids, async (free) => {
    const before = /** @type {Wire} */ (shown);
    const names = free.map(nameOf);
    const again = () => trashHeld(free, host, undefined, before);
    const result = await again();
    done(
      result,
      said(W.movedToTrash, names),
      { ids: free, run: () => putBack(before, free, host), redo: again, restores: true },
      CHROME_ICONS["trash-2"],
    );
    return didSome(result);
  });

/**
 * Trashes ids already held by the caller, and says and remembers nothing: Trash does (above), and an Undo is no change of
 * its own. `known` says which are files and which folders: a folder just restored is not in the library answer until the
 * next read, so Undo of that Restore passes the answer from before it. Nothing known: nothing is sent. `within` (an
 * Undo's): the ids the write being undone put inside the folders, which the server trashes only while they hold no more
 * (LIB-12).
 * @param {string[]} free @param {Host} host @param {string[]} [within] @param {Wire} [known]
 */
async function trashHeld(free, host, within, known = /** @type {Wire} */ (shown)) {
  const body = bodyOf(known, free);
  if (!body) return /** @type {Failed} */ ({ failed: "nothing" });
  const s = store.get();
  const days = daysOf(s);
  return write(
    {
      edit: (w) => E.trashed(w, free, s.now, days),
      send: () => postItems("/api/library/trash", body, LINKS_BATCH, within ? { within } : {}),
    },
    host,
  );
}

/** Undo of a trash: each back as `before` held it. @param {Wire} before @param {string[]} ids @param {Host} host */
const putBack = (before, ids, host) =>
  write(
    {
      edit: (w) => E.putBack(w, before, ids),
      send: () => undoTrash(before, ids),
    },
    host,
  );

/**
 * Back out of the trash as an Undo, so visitors of Your Page have at once what they had; a plain Restore waits for Confirm.
 * @param {Wire} before @param {readonly string[]} ids
 */
const undoTrash = (before, ids) =>
  postItems("/api/library/restore", E.itemsOf(before, ids), LINKS_BATCH, { undo: true });

/** Trash's Restore, with Undo sending them back. @param {string[]} ids @param {Host} host */
const restore = (ids, host) =>
  exclusive(ids, async (free) => {
    const before = /** @type {Wire} */ (shown);
    const names = free.map(nameOf);
    const body = bodyOf(before, free);
    if (!body) return false;
    const again = () =>
      write(
        {
          edit: (w) => E.restored(w, free),
          send: () => postItems("/api/library/restore", body, LINKS_BATCH),
        },
        host,
      );
    const ok = await again();
    // A Restore of more than the server names (`within` left out) has no Undo.
    const within = landed(ok) ? ok.value?.within : undefined;
    done(
      ok,
      said(W.restored, names),
      {
        ids: free,
        ...(within && {
          run: () => trashHeld(free, host, within, before),
          redo: again,
        }),
      },
      MENU_ICONS["rotate-ccw"],
    );
    return didSome(ok);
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
      mark: ICONS["triangle-alert"],
      title: all ? W.emptyTrashTitle : W.deleteTitle(W.whatTitle(names)),
      line: W.cantUndo,
      buttons: [
        { value: "cancel", label: C.act.cancel },
        {
          value: "delete",
          label: all ? C.act.emptyTrash : C.act.deleteNow,
          rose: true,
        },
      ],
    });
    if (answer.value !== "delete") return false;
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
    if (!landed(ok)) return didSome(ok);
    // What is gone for good cannot be brought back: the steps that would are dropped. Emptying the trash took whatever it
    // held when the server read it, which this page may not know (a Replace trashing a holder meanwhile): every step
    // that restores goes too.
    drop(gone);
    if (all) undos = undos.filter((s) => !s.restores);
    if (store.get().view === "trash" && !store.get().tree?.trash.length) go("files", null);
    done(
      ok,
      all ? { title: W.trashEmptied, body: "", named: false } : said(W.deleted, names),
      null,
      CHROME_ICONS["trash-2"],
    );
    return true;
  });

/**
 * Moves (or with `copy`, copies) `ids` into `to` (null: the top). A name `to` already holds is asked about first (Replace,
 * Keep Both, Merge); nothing moves into itself or a folder inside it. Undo moves each back under its old name, and brings
 * back what a Replace sent to the trash; a merge has no Undo (what joined where is the server's).
 * @param {readonly string[]} ids @param {string | null} to @param {boolean} copy @param {Host} host
 * @returns {Promise<boolean>} whether anything moved
 */
async function moveTo(ids, to, copy, host) {
  store.set({ moving: null });
  const moved = await exclusive(ids, async (free) => {
    const before = /** @type {Wire} */ (shown);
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
    const again = () =>
      write(
        {
          edit: (w) => E.merged(E.moved(E.trashed(w, plan.replaced, s.now, days), plan.moves), plan.merged, to),
          says: true,
          send: () =>
            inTurn(
              plan.groups.map(
                ([onClash, group]) =>
                  () =>
                    postItems("/api/library/move", E.itemsOf(before, group), LINKS_BATCH, {
                      ...placeBody(to, "to"),
                      onClash,
                    }),
              ),
            ),
        },
        host,
      );
    const ok = await again();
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
    const named = ids.map((id) => E.nameIn(before, id));
    // Undo brings back what the server says it trashed, not what was planned.
    const replaced = /** @type {string[]} */ (took.replaced ?? []);
    announce(
      took.refused ?? [],
      merged.length === ids.length ? said(W.merged, named, where, "into") : said(W.moved, named, where),
      {
        ids: [...ids, ...replaced],
        restores: replaced.length > 0,
        // A cut-short move would send groups that already landed again: only a whole one is redone.
        ...(merged.length
          ? {}
          : {
              run: () => moveBack(before, moves, replaced, host),
              ...(whole && { redo: again }),
            }),
      },
      whole ? 0 : list.length - ids.length,
      CHROME_ICONS["folder-input"],
    );
    return true;
  });
  return moved ?? false;
}

/**
 * The library as it is now, for an Undo that names an item: a name given since in another tab or on another device stays.
 * Null where the read failed: the write then says what is wrong. @param {Host} host
 */
async function heldNow(host) {
  const was = store.get().read;
  await host.load();
  // `arrived` hears of it now.
  store.flush();
  return store.get().read > was ? base : null;
}

/**
 * Undo of a move: each item back to the folder `before` held it in, under the name it had (a Keep Both numbered it, and it
 * has that name still), and what a Replace trashed restored.
 * @param {Wire} before @param {readonly Move[]} moves @param {readonly string[]} replaced @param {Host} host
 */
async function moveBack(before, moves, replaced, host) {
  const planned = E.movesBack(
    before,
    moves.map((m) => m.id),
  );
  /** @type {Map<string | null, string[]>} */
  const byFolder = new Map();
  const given = new Map(moves.map((m) => [m.id, m.name]));
  const now = planned.some((m) => given.get(m.id) !== m.name) ? await heldNow(host) : null;
  const back = planned.map((m) => {
    const name = now && E.nameIn(now, m.id);
    return name && name !== given.get(m.id) ? { ...m, name } : m;
  });
  for (const m of back) byFolder.set(m.to, [...(byFolder.get(m.to) ?? []), m.id]);
  const renames = planned.filter((m, i) => m === back[i] && given.get(m.id) !== m.name);
  return write(
    {
      edit: (w) => E.putBack(E.moved(w, back), before, replaced),
      send: () =>
        inTurn([
          ...[...byFolder].map(
            ([to, group]) =>
              () =>
                postItems("/api/library/move", E.itemsOf(before, group), LINKS_BATCH, placeBody(to, "to")),
          ),
          ...renames.map((m) => () => renameRequest(before, m.id, m.name)),
          ...(replaced.length ? [() => undoTrash(before, replaced)] : []),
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
    return api.call("PATCH", `/api/library/links/${encodeURIComponent(id)}`, {
      body: { name },
    });
  const file = w.files.find((f) => f.id === id);
  const stem =
    file && name.toLowerCase().endsWith(`.${file.ext.toLowerCase()}`) ? name.slice(0, -file.ext.length - 1) : name;
  return file
    ? api.call("PATCH", `/api/library/${encodeURIComponent(id)}`, {
        body: { name: stem },
      })
    : api.call("PATCH", `/api/library/folders/${encodeURIComponent(id)}`, {
        body: { name },
      });
}

/** Copies into `to`, each under the name a copy takes there; Undo sends the copies to the trash (Finder). @param {string[]} ids @param {string | null} to @param {Host} host */
async function copyInto(ids, to, host) {
  const before = /** @type {Wire} */ (shown);
  const stand = (/** @type {string} */ id) => `${id}~copy`;
  const ok = await holding(ids.map(stand), () =>
    write(
      {
        edit: (w) => E.copied(w, ids, to, stand),
        send: () =>
          inTurn(
            E.copyParts(E.itemsOf(before, ids)).map(
              (part) => () => post("/api/library/copy", { ...part, ...placeBody(to, "to") }),
            ),
          ),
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
  const names = ids.map((id) => E.nameIn(before, id));
  done(
    ok,
    said(W.copied, names, nameOf(to)),
    // A copy of more than the server names (`within` left out) has no Undo.
    made.length && ok.value.within ? { ids: made, run: () => trashHeld(made, host, ok.value.within) } : null,
    MENU_ICONS.copy,
  );
  return true;
}

/**
 * New Folder: made in the folder in view, or the one named (`into`, open in place), under a free name, selected, and its
 * name opened for typing (rename.js). With `ids`, the folder is made beside them (their shared folder, else the one in
 * view) and they move into it. Undo takes the items back out and the folder to the trash (Finder).
 * @param {Host} host @param {string[]} [ids] @param {string} [within]
 */
export async function newFolder(host, ids = [], within = undefined) {
  const s = store.get();
  const before = /** @type {Wire} */ (shown);
  const parents = new Set(ids.map((id) => s.tree?.byId.get(id)?.parent ?? null));
  const to = parents.size === 1 ? /** @type {string | null} */ ([...parents][0]) : destOf(s, within);
  // The server refuses a folder below its depth cap with a bare bad_request: say why before sending.
  const deepest = s.answer?.limits?.folderDepth;
  if (to && deepest && pathOf(s.tree, to).length >= deepest) {
    toast({ title: W.tooDeep, body: "", tone: "error" });
    return null;
  }
  // A folder named is open in the list already, so the view stays.
  if (!within && (s.view !== "files" || searching(s) || placeOf(s) !== to)) go("files", to);
  const name = E.newName(before, to, ids.length ? W.withItems : W.untitled);
  const stand = `new~${crypto.randomUUID()}`;
  const was = store.get();
  const picked = {
    ...landing([stand], false),
    ...(choosing(was) ? {} : { selmode: false }),
  };
  const folder = (/** @type {string} */ id) => ({
    id,
    ...E.rowPlace(to, "parentId"),
    name,
    createdAt: s.now,
    updatedAt: s.now,
  });
  const into = (/** @type {string} */ id) => ids.map((x) => ({ id: x, to: id, name: E.nameIn(before, x) }));
  /** @type {string | null} */
  let made = null;
  const ok = await holding([stand], () =>
    write(
      {
        edit: (w) => E.moved(E.withFolder(w, folder(made ?? stand)), into(made ?? stand)),
        send: async () => {
          const reply = await post("/api/library/folders", { name, ...placeBody(to, "parentId") });
          if (!reply.ok || !ids.length) return reply;
          made = reply.value.id;
          const moved = await postItems("/api/library/move", E.itemsOf(before, ids), LINKS_BATCH, { to: made });
          return moved.ok ? moved : /** @type {Reply} */ ({ ...moved, partial: true });
        },
        patch: { ...picked, moving: was.moving },
      },
      host,
    ),
  );
  if (!landed(ok)) {
    // The row that stood for it is gone: what was picked before it is again, unless something else was meanwhile.
    if (store.get().focus === stand)
      store.set(Object.fromEntries(Object.keys(picked).map((k) => [k, was[/** @type {keyof typeof picked} */ (k)]])));
    return null;
  }
  made ??= ok.value.id;
  const id = /** @type {string} */ (made);
  paint(landing([id], false));
  remember([id, ...ids], () =>
    write(
      {
        edit: (w) => E.trashed(E.moved(w, E.movesBack(before, ids)), [id], store.get().now, daysOf(store.get())),
        send: () => {
          let left = false;
          return inTurn([
            ...(ids.length
              ? [
                  async () => {
                    const back = await postItems(
                      "/api/library/move",
                      E.itemsOf(before, ids),
                      LINKS_BATCH,
                      placeBody(to, "to"),
                    );
                    left = back.ok && back.value.refused.length > 0;
                    return back;
                  },
                ]
              : []),
            // Items that did not come out stay in the folder: it is not trashed over them, and the toast says so.
            // The folder was made empty (its items go back out first): anything else in it now is new.
            async () =>
              left
                ? {
                    ok: true,
                    status: 200,
                    headers: new Headers(),
                    value: { done: [], refused: [] },
                  }
                : post("/api/library/trash", { folders: [id], within: [] }),
          ]);
        },
      },
      host,
    ),
  );
  return id;
}

/**
 * Add Link: asks for the address and a name, which goes into the folder in view, or the one named; unnamed, its host; the
 * server fetches what its site says before it answers, and the row takes the title, icon and picture then. Undo sends the
 * link to the trash.
 * @param {Host} host @param {string} [within]
 */
async function addLink(host, within) {
  const asked = await askLink();
  if (!asked) return;
  const { url, name } = asked;
  const s = store.get();
  const to = destOf(s, within);
  const first = name || new URL(url).hostname.replace(/^www\./, "");
  const stand = `link~${crypto.randomUUID()}`;
  /** @param {string} id @returns {import("../shared/links.js").WireLink} */
  const link = (id) => ({
    id,
    name: first,
    url,
    ...E.rowPlace(to, "folderId"),
    createdAt: s.now,
    updatedAt: s.now,
  });
  const ok = await holding([stand], () =>
    write(
      {
        edit: (w) => E.withLink(w, link(stand)),
        send: () => post("/api/library/links", { url, ...placeBody(to, "folderId"), ...(name ? { name } : {}) }),
      },
      host,
    ),
  );
  if (!landed(ok)) return;
  const made = ok.value;
  ok.edit.edit = (w) => E.withLink(w, made);
  paint(landing([made.id]));
  done(
    ok,
    { title: W.linkAdded, body: first, named: true },
    { ids: [made.id], run: () => trashHeld([made.id], host) },
    ICONS.link,
  );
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
    write(
      {
        edit: (w) => E.renamed(w, id, { name: to }),
        send: () => renameRequest(before, id, to),
      },
      host,
    );
  // Undo and Redo name it only while it still has the name this tab gave it: a later rename from another tab or device
  // stays.
  const turned = async (/** @type {string} */ from, /** @type {string} */ to) => {
    const held = await heldNow(host);
    const now = held ? E.nameIn(held, id) : from;
    if (now === from) return named(to);
    toast({ title: now ? W.keptName : W.gone, body: now && W.keptNameLine, tone: "warning" });
    return /** @type {Failed} */ ({ failed: "refused" });
  };
  done(
    await named(name),
    { title: W.renamed, body: name, named: true },
    { ids: [id], run: () => turned(name, old), redo: () => turned(old, name) },
    MENU_ICONS.pencil,
  );
}

/** The commands whose stand-ins pending.js keeps, each taking over its own id. @type {Record<string, (arg: string | undefined, host: Host) => unknown>} */
const RUN = {
  trash: (arg, host) => trash(targets(arg), host),
  restore: (arg, host) => restore(targets(arg), host),
  "delete-now": (arg, host) => purge(targets(arg), host),
  "empty-trash": (_arg, host) => purge("all", host),
  move: (arg) => {
    const s = store.get();
    const ids = targets(arg);
    release();
    store.set({ moving: { ids, from: destOf(s) } });
  },
  "move-cancel": () => store.set({ moving: null }),
  "move-here": (_arg, host) => {
    const s = store.get();
    if (s.moving) void moveTo(s.moving.ids, placeOf(s), false, host);
  },
  // A drop on a folder (its id, or "root"): the selection dragged there.
  "move-to": (arg, host) => dropInto(arg, false, host),
  "copy-to": (arg, host) => dropInto(arg, true, host),
  "to-page": (arg, host) => void moveTo(targets(arg), PAGE, true, host),
  copy: (arg) => {
    const items = targets(arg).flatMap((id) => store.get().tree?.byId.get(id) ?? []);
    clip = items.map((it) => it.id);
    const names = items.map((it) => it.name);
    const text = items.map((it) => (isLink(it) ? it.url : it.name));
    void navigator.clipboard?.writeText(text.join("\n")).catch(() => {});
    toast({
      ...said(W.copied, names),
      tone: "success",
      icon: MENU_ICONS.copy,
      ms: 2000,
    });
  },
  paste: (_arg, host) => void exclusive(clip, (free) => copyInto(free, destOf(store.get()), host)),
  undo: () => undoLast(),
  redo: () => redoLast(),
  rename: (arg, host) => {
    const [id] = targets(arg);
    const it = id === undefined ? undefined : store.get().tree?.byId.get(id);
    if (it) askName(it, refusalOf, (typed) => void rename(it.id, typed, host));
  },
  "new-folder": async (within, host) => {
    const id = await newFolder(host, [], within);
    if (id) commandById("rename")?.run(id, host);
  },
  "add-link": (within, host) => addLink(host, within),
  "folder-with": async (_arg, host) => {
    const id = await exclusive(chosen(store.get()), (free) => newFolder(host, free));
    if (id) commandById("rename")?.run(id, host);
  },
};

/** The commands whose `when` reads what only this region holds. @type {Record<string, import("./commands.js").Command["when"]>} */
const WHEN = {
  paste: (s) => clip.length > 0 && s.view !== "trash",
  undo: () => undos.length > 0,
  redo: () => redos.length > 0,
};

/** A drop on a folder: the rows dragged land there (between All Files and Your Page as copies), and the folder pulses once they have. @param {string | undefined} arg @param {boolean} copy @param {Host} host */
async function dropInto(arg, copy, host) {
  if (!arg) return;
  const to = arg === "root" ? null : arg;
  const s = store.get();
  const ids = s.dragged?.length ? [...s.dragged] : chosen(s);
  const landed = await moveTo(ids, to, copy || crosses(s.tree, ids, to), host);
  const folder = to === null || !landed || still() ? null : rowOf(to);
  folder?.animate({ scale: [1, 1.03, 1] }, timing());
}

/** The rows a Move dimmed, in the page or not: list.js keeps each for when its folder is in view again. @type {Set<HTMLElement>} */
let marked = new Set();
/** The rows a move carries: dimmed and out of reach while Move is choosing where. @param {State} s */
function markMoving(s) {
  if (!s.moving && !marked.size) return;
  const ids = s.moving?.ids ?? [];
  const byId = s.tree?.byId ?? new Map();
  // A row moving, or inside a folder that is: it cannot take the drop.
  const off = (/** @type {HTMLElement} */ row) => ids.length > 0 && !dropsOn(byId, ids, row.dataset.id ?? "");
  const rows = new Set([...marked, ...drawnRows().values()]);
  marked = new Set([...rows].filter(off));
  for (const row of rows) {
    row.classList.toggle("is-moving", marked.has(row));
    row.classList.toggle("is-off", marked.has(row) || dimmed(s, byId.get(row.dataset.id ?? "")));
  }
}

/** Wires the writes, once: each stand-in in pending.js gives way to its command here. */
export function start() {
  base = /** @type {Wire | null} */ (store.get().answer);
  shown = base;
  store.on(["answer"], arrived);
  for (const [id, run] of Object.entries(RUN)) takes(id, run, WHEN[id]);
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
  // With each redraw of the rows (list.js), which may make one anew.
  store.on([...REPAINTS, "chooser", "mine", "layout", "moving"], markMoving);
  markMoving(store.get());
  mountRename(front);
  // What Save to Library (save-from-page.js) sends and says goes the way of every write here.
  return { post, refuse, saySaved };
}

/**
 * Says what a save brought, as a copy is said: Undo sends it to the trash, `within` as a copy's does (trashHeld).
 * @param {string[]} ids @param {Host} host @param {string[]} [within]
 */
const saySaved = (ids, host, within) =>
  announce(
    [],
    said(M.cmd.saved, ids.map(nameOf)),
    { ids, run: () => trashHeld(ids, host, within) },
    0,
    MENU_ICONS.copy,
  );
