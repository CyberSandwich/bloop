// Adding files to /library: U's upload pill, fetched by intent, and the checks Add Files makes before the picker.
import { quotaShare, T } from "../core/copy-library.js";
import { MIB } from "../shared/units.js";
import { need } from "./lazy.js";
import { load, ready } from "./nav.js";
import { els, state } from "./state.js";
import { guard, reloadAction, say, setTick } from "./writes.js";

/** @type {Promise<{add: (files: Iterable<File>, how?: {tick?: boolean}) => number[]} | null> | null} */
let pill = null;
export function uploads() {
  if (!state.list) return Promise.resolve(null);
  const maxMB = Math.floor(state.list.limits.maxFileBytes / MIB);
  pill ??= import("../core/upload-pill.js")
    .then((m) =>
      m.mountUploads({
        maxMB,
        upNext: (/** @type {string} */ id) => setTick(id, true),
        trigger: els.add,
        onBatch: (/** @type {import("../core/upload/rec.js").Batch} */ batch) =>
          void need("intake").then((i) => i?.onBatch(batch)),
      }),
    )
    .catch(() => {
      pill = null;
      say({ title: T.uploadNotLoaded, body: T.reloadLine, action: reloadAction, error: true });
      return null;
    });
  return pill;
}

/** Add Files explains a paused switch or a full library instead of opening the picker (design-surfaces.md "Library"). */
export function canAdd() {
  if (!state.list) return false;
  if (state.list.switches.uploads !== "on") {
    say({ title: T.paused, body: T.pausedBody });
    return false;
  }
  if (quotaShare(state.list.quota) >= 1) {
    say({ title: T.noSpace, body: T.noSpaceBody, error: true });
    return false;
  }
  return guard();
}

/** Files from the picker, a paste or a drop (entries, for folders): screened, walked and added by intake. @param {Iterable<any>} sources @param {boolean} [tick] */
export async function addFiles(sources, tick = false) {
  const chosen = [...sources];
  if (chosen.length === 0) return;
  const intake = await ready("intake");
  await intake?.add(chosen, tick);
  setTimeout(() => void load(true), 1500);
}
