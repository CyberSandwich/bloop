// A text file on the big screen, as one of the viewer's Shots (viewer-media.js): the Library's own page of it, as large as a
// room reads, at the place the phone has scrolled it to. Loaded with the first text on the stage.
/** @import {Shot} from "./viewer-media.js" */
import { createApi } from "./core/api.js";
import { placeText } from "./core/text-place.js";
import { el } from "./core/ui.js";
import { need, warmText } from "./library/regions.js";

export { warmText };

/**
 * @param {Shot} shot filled in as it comes
 * @param {string} url the original's link
 * @param {{bytes: number, ext: string, moved: (at: number) => void}} o `moved`: a hand here has scrolled it
 * @param {() => void} onChange
 */
export async function set(shot, url, { bytes, ext, moved }, onChange) {
  const part = await need("text");
  const head = await part?.readHead(createApi(), url, bytes);
  const nodes = part && head ? await part.pageView(ext, head).catch(() => null) : null;
  if (shot.stopped) return;
  if (nodes) {
    const node = el("div", { class: "fm-text stage-text", role: "document", tabindex: "0" }, nodes);
    shot.node = node;
    shot.text = placeText(node, moved);
  }
  shot.ready = !!nodes;
  shot.failed = !nodes;
  onChange();
}
