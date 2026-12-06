// The viewer's stand-in on the first load (design.md rule 6): the waiting screen needs no viewer, so viewer.js and its
// parts load when a view first holds an item or the launcher hands over a link to show. Until it is in, nothing is on
// stage; a link taken meanwhile waits and is replayed. A failed load is asked for again by the next view.
import { openTarget } from "./core/demo.js";
import { fetchOpen } from "./viewer-media.js";

/** @typedef {ReturnType<typeof import("./viewer.js").createViewer>} Viewer */

/** @param {Parameters<typeof import("./viewer.js").createViewer>[0]} deps @returns {Viewer} */
export function createLazyViewer(deps) {
  /** @type {Viewer | null} */
  let real = null;
  let loading = false;
  /** @type {((viewer: Viewer) => void)[]} */
  let waiting = [];

  function load() {
    if (real || loading) return;
    loading = true;
    import("./viewer.js").then(
      (m) => {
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
    render(view) {
      if (real) real.render(view);
      else if (view?.items.length) load();
    },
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
    presentable: () => real?.presentable() ?? false,
    arriving: () => real?.arriving() ?? false,
    present: (on) => real?.present(on),
  };
}
