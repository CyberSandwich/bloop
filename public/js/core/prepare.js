// What the phone does to a picked file before it is staged: a photo is compressed without its metadata, a video's
// location is blanked. Lazy (core/add.js), so a page that only lists never fetches the media modules.
import { HEIC, kindOf } from "./drop.js";

/** @typedef {{photo: () => Promise<typeof import("./photo.js")>, video: () => Promise<typeof import("./video.js")>}} MediaModules */
/** @type {MediaModules} */
const MEDIA = { photo: () => import("./photo.js"), video: () => import("./video.js") };

/**
 * The file to send. Never rejects: a module that fails to load (the venue's Wi-Fi dropped) is a refusal like any other.
 * @param {File} file
 * @param {number} maxBytes
 * @param {MediaModules} [load] the unit tests pass failing ones
 * @returns {Promise<{ok: true, file: File} | {ok: false, problem: "photo" | "heic" | "video" | "large"}>}
 */
export async function prepareFile(file, maxBytes, load = MEDIA) {
  const kind = kindOf(file.name);
  if (kind !== "photo" && kind !== "video") return { ok: true, file };
  try {
    if (kind === "video") {
      const out = await (await load.video()).stripLocation(file);
      return out.ok ? out : { ok: false, problem: "video" };
    }
    const out = await (await load.photo()).preparePhoto(file, maxBytes);
    if (out.ok) return out;
    if (out.reason === "large") return { ok: false, problem: "large" };
    return { ok: false, problem: out.reason === "decode" && HEIC.test(file.name) ? "heic" : "photo" };
  } catch {
    return { ok: false, problem: kind };
  }
}
