// The viewer's stand-in on the first load (design.md rule 6): the waiting screen needs no viewer, so viewer.js and its
// parts load once a phone pairs (`warm`), so they are in before its person has picked a file. Until then nothing is on
// stage; a link taken meanwhile waits and is replayed. A failed load is asked for again by the next view. The fetch
// PowerPoint would make is here too: the page needs it before the viewer is in.
import { createApi } from "./core/api.js";
import { openTarget } from "./core/demo.js";

/** @typedef {Omit<ReturnType<typeof import("./viewer.js").createViewer>, "presentable" | "arriving" | "picks" | "pick">} Viewer what the page asks of it */

const api = createApi();

/** The stage's, then what stands round it until it is presented (viewer-bar.js): the account's own view of a file. */
const SHEETS = ["top-pill", "stage", "files", "library-menus", "library-pane", "library-large", "viewer-bar"];

/** The fetch PowerPoint would make: a HEAD, on this origin only. @returns {boolean} */
export function fetchOpen(/** @type {string} */ link) {
  const url = openTarget(link, location.origin);
  if (!url) return false;
  void api.call("HEAD", url, { file: true });
  return true;
}

/** @param {Parameters<typeof import("./viewer.js").createViewer>[0]} deps @returns {Viewer & {warm: () => void, rests: () => boolean}} */
export function createLazyViewer(deps) {
  /** @type {Viewer | null} */
  let real = null;
  let loading = false;
  /** @type {((viewer: Viewer) => void)[]} */
  let waiting = [];

  function load() {
    if (real || loading) return;
    loading = true;
    // Its sheet comes beside it: nothing stands on a stage without one.
    Promise.all([
      import("./viewer.js"),
      import("./core/sheet.js").then((m) => Promise.all(SHEETS.map((name) => m.styled(`/css/${name}.css`)))),
    ]).then(
      ([m]) => {
        real = m.createViewer(deps);
        for (const call of waiting.splice(0)) call(real);
        deps.onChange();
      },
      () => {
        loading = false;
        waiting = [];
      },
    );
  }

  return {
    warm: load,
    render(view) {
      if (real) real.render(view);
      else if (view?.items.length) load();
    },
    base: () => real?.base() ?? 0,
    shown: () => real?.shown() ?? null,
    park: (line) => real?.park(line),
    take(url, item, mode) {
      if (real) return real.take(url, item, mode);
      const target = openTarget(url, location.origin);
      if (mode !== "view") return !!target && fetchOpen(target);
      waiting.push((viewer) => viewer.take(url, item, mode));
      load();
      return true;
    },
    item: () => real?.item() ?? null,
    at: () => real?.at() ?? 0,
    waits: () => real?.waits() ?? false,
    present: () => real?.present(),
    // Until it is in, the page says Connected.
    rests: () => !real,
  };
}
