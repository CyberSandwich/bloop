// A waiting room screen renews itself after a release (loaded as the screen starts). A room PC can hold its page for
// weeks, and an old page may not draw what a newer server sends.
import { HOUR_MS, MINUTE_MS } from "./shared/units.js";

/** Until the second look at a new build: a release under way is over by then. */
const AGAIN_MS = 5 * MINUTE_MS;

/** A page's or a script's build, as tools/build-prefix.mjs names it. */
const BUILD = /\/v\/([0-9a-f]+)\/js\/screen/;
/** The styles and scripts a page names. tools/build-prefix.mjs names each static import, and all are cached for good. */
const FILES = /(?:src|href)="(\/(?:v|js)\/[^"]+)"/g;

/**
 * Takes a file whole into the browser's cache, asking the server also for one it holds. Not through `api`, whose reads
 * are never stored.
 * @param {string} path
 */
async function intoCache(path) {
  const res = await fetch(path, { cache: "no-cache" });
  await res.arrayBuffer();
  return res.ok;
}

/** The builds this tab has reloaded for. Not a `bloop.` key: a session's end sweeps those, and a build is tried once. */
const TRIED_KEY = "builds";

/** Read again before every use: another reload of this tab may have written it. @param {Storage} storage */
const tried = (storage) => (storage.getItem(TRIED_KEY) ?? "").split(" ");

/**
 * Once an hour, asks whether `/s` names a build this page is not, and reloads for it when a second look minutes later
 * finds the same: only while the screen waits for a phone, and once per build, so two builds that answer in turn (a
 * release under way) cannot keep it reloading.
 * @param {object} o
 * @param {{call: (method: "GET", path: string, options: object) => Promise<any>}} o.api
 * @param {() => void} o.reload
 * @param {() => boolean} o.waiting whether the last view heard has no phone
 * @param {() => Promise<boolean>} o.refresh hears the server's present view; false when there was no answer
 * @param {(path: string) => Promise<boolean>} [o.load] false when the file is not there
 * @param {string} [o.url] this script's address
 * @param {() => Storage} [o.storage] may throw where storage is blocked
 */
export function renewAfterRelease({
  api,
  waiting,
  refresh,
  reload,
  load = intoCache,
  url = import.meta.url,
  storage = () => sessionStorage,
}) {
  const own = BUILD.exec(url)?.[1];
  // Local development has no build.
  if (!own) return;

  /** The new build, once every file its page starts with is here; else null. */
  async function look() {
    if (!waiting()) return null;
    const page = await api.call("GET", "/s", { as: "blob", file: true });
    const html = page.ok ? await page.value.text() : "";
    const build = BUILD.exec(html)?.[1];
    if (!build || build === own || tried(storage()).includes(build)) return null;
    // Every file the new page starts with is here before this one is let go. Else a network that fails half way, or a
    // release under way that answers with the new page and the old files, leaves a dead wall with no script to mend it.
    const here = await Promise.all(Array.from(html.matchAll(FILES), (m) => load(/** @type {string} */ (m[1]))));
    return here.every(Boolean) ? build : null;
  }

  async function renew() {
    const build = await look();
    if (!build) return;
    await new Promise((done) => setTimeout(done, AGAIN_MS));
    if ((await look()) !== build || !waiting()) return;
    // A line that died shows "waiting" for a while after a phone paired: the server is asked, last of all.
    if (!(await refresh()) || !waiting()) return;
    const kept = storage();
    const note = [...tried(kept), build].join(" ").trim();
    kept.setItem(TRIED_KEY, note);
    // Not kept, the next page would reload again for the same build.
    if (kept.getItem(TRIED_KEY) === note) reload();
  }

  // Whatever fails (no network, storage blocked), this page goes on as it is.
  setInterval(() => void renew().catch(() => {}), HOUR_MS);
}
