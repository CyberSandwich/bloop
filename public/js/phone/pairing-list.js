// The pairing's list (GET /api/files) once the chooser stands: what may be presented, by name and version. Its reads share
// one limit with adding to a session, so one hand sends them; and what of the ticks it names.
/** @import {Entry} from "../../../src/shared/protocol.ts" */
/** @import {Tree} from "../library/tree.js" */
import { loadFiles } from "../core/files.js";
import { leaves } from "../library/chosen.js";
import { closure } from "../library/places.js";
import { tickable } from "../library/tree.js";
import { isFormat, isNative } from "../shared/formats.js";
import { IN_SESSION } from "../shared/session.js";
import { api, c } from "./page.js";

/** 20 reads a minute are allowed (RL_FILES), the page's own and an add included. */
const GAP_MS = 5000;
/** As many as the list ever names (contract/files.ts): the oldest are cut off it. */
const LIST_MAX = 2000;

/** @typedef {{ok: true} | {ok: false, error: string, retryAfter?: number | undefined}} Answer */

/**
 * One reader: reads never overlap, start GAP_MS apart, and wait as long as a refusal says. Who asks while a read waits its
 * turn shares it; who asks while one is under way gets the next, since that one may not have what changed meanwhile.
 * @template {Answer} T
 * @param {() => Promise<T>} read
 * @param {{last: () => number, sent: (at: number) => void}} at when a read was last sent, by anybody on the page
 * @returns {() => Promise<T>}
 * @public tried on a false clock
 */
export function reader(read, { last, sent }) {
  /** @type {Promise<T> | null} */
  let next = null;
  /** @type {Promise<unknown>} */
  let under = Promise.resolve();
  let shut = 0;
  /** @returns {Promise<T>} */
  const ask = () => (next ??= turn());
  /** @returns {Promise<T>} */
  async function turn() {
    await under;
    const wait = Math.max(shut, last() + GAP_MS) - Date.now();
    if (wait > 0) await new Promise((done) => setTimeout(done, wait));
    next = null;
    sent(Date.now());
    const asked = read();
    under = asked.catch(() => {});
    const res = await asked;
    if (res.ok || res.error !== "rate_limited" || !res.retryAfter) return res;
    shut = Date.now() + res.retryAfter * 1000;
    return ask();
  }
  return ask;
}

/** The list again. */
export const askList = reader(() => loadFiles(api, /** @type {string} */ (c.pid)), {
  last: () => c.listedAt ?? 0,
  sent: (at) => {
    c.listedAt = at;
  },
});

/** The id a listed file has in the list on show: the library names it alone, the pairing with its version. @param {string} id */
export const idHere = (id) => (c.reload ? (id.split(":", 1)[0] ?? id) : id);

/** Whether the list was read before the file was converted: the server refuses it until a later one names it. @param {Entry} e */
const early = (e) => e.kind === "file" && !!e.preparing && !(isFormat(e.type) && isNative(e.type));

/** What the pairing may be asked to show, by the id it has in the list on show. */
const listed = () =>
  new Map([
    ...(c.files ?? []).filter((e) => !early(e)).map((e) => /** @type {const} */ ([idHere(e.id), e.id])),
    ...(c.view?.staged ?? []).map((r) => /** @type {const} */ ([r.id, r.id])),
  ]);

/** Whether the next read of the list will name a file this one has as not converted yet. @param {string} id as in the list on show */
export const soon = (id) => !!c.files?.some((e) => idHere(e.id) === id && early(e));

/** The ticked files as Approve names them. @param {Tree} tree @param {ReadonlySet<string>} sel */
export function sendable(tree, sel) {
  const known = listed();
  // A guest's own link is known to the phone alone.
  const nameOf = (/** @type {string} */ id) => known.get(id) ?? (c.sessionLibrary?.isLink(id) ? id : undefined);
  return leaves(tree, sel).flatMap((id) => (tickable(tree.byId.get(id)) && nameOf(id)) || []);
}

/** The ticked files the list does not name (yet): just uploaded, or none a screen may be shown. @param {Tree} tree @param {ReadonlySet<string>} sel */
export function unlisted(tree, sel) {
  const known = listed();
  return leaves(tree, sel).filter((id) => tickable(tree.byId.get(id)) && !known.has(id));
}

/** The list was cut: a file it does not name may only be too old for it. */
export const wasCut = () => (c.files?.length ?? 0) >= LIST_MAX;

/** A session runs: the list is there to add from. */
export const runs = () => !!c.view && IN_SESSION.includes(c.view.state);

/** A guest and a demo have no library on the server, whoever is signed in here: the phone keeps their folders and links itself. */
export const keeper = () => c.info?.kind === "guest" || c.info?.mode === "demo";

/**
 * A new list's first ticks: a demo's deck, a live one's preselected. None to add from: they are in the session already, and the
 * server refuses an add that names one that is.
 * @param {Tree} tree @returns {string[]}
 */
export function firstTicks(tree) {
  if (runs()) return [];
  // On a page that comes back to them the phone's own links are ticked as when they were added, with the files the view brings.
  const links = tree.all.flatMap(({ id }) => (c.sessionLibrary?.isLink(id) ? [id] : []));
  const deck = c.info?.mode === "demo" ? tree.all.find((it) => it.glyph === "deck") : undefined;
  // A preselected folder stands for what it holds now; its own tick follows its files (followed.js).
  const inside = new Set((c.preselected ?? []).flatMap((id) => closure(tree, idHere(id))));
  const marked = leaves(tree, inside).filter((id) => tickable(tree.byId.get(id)));
  return [...(deck ? [deck.id] : []), ...links, ...marked];
}

/** Whether the list takes no key, paste or tap: the page shows something else (`on` false), or what is ticked is being sent. @param {boolean} on */
export const isAway = (on) => !on || c.approving || !!c.sending;
