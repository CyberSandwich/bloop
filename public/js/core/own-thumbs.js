// The small pictures this page made of files it holds (core/thumb.js), each by a key that stands where a server's thumbnail
// has its address. They are drawn, never loaded: a page takes no blob: picture (src/worker/headers.ts).
import { drawer } from "./tiles.js";

const KEY = "own:";
let count = 0;
/** Each with the file it is of, which stays on the device's disk. @typedef {{drawing: HTMLCanvasElement, file: File}} Own */
/** @type {Map<string, Own>} */
const drawings = new Map();
/** Those of files that are in a session by now: the server has none of an added file (DROP-18). @type {Map<string, Own>} */
const sent = new Map();
/** A session's item says no more of its file than this. @param {{name: string, size: number | null}} file */
const fileKey = ({ name, size }) => `${size} ${name}`;

/** @param {HTMLCanvasElement} drawing @param {File} file @returns {string} its key */
export function holdThumb(drawing, file) {
  count += 1;
  drawings.set(KEY + count, { drawing, file });
  return KEY + count;
}
/** @param {string} key */
export const dropThumb = (key) => void drawings.delete(key);

/** A copy to put in a row (tiles.js). */
drawer.draw = (src) => {
  if (!src.startsWith(KEY)) return undefined;
  const from = drawings.get(src)?.drawing;
  if (!from) return null;
  const to = document.createElement("canvas");
  [to.className, to.width, to.height] = ["thumb", from.width, from.height];
  to.ariaHidden = "true";
  to.getContext("2d")?.drawImage(from, 0, 0);
  return to;
};

/** The files go into the session: their pictures stay for as long as the page. @param {readonly {name: string, size: number, thumb: string | null}[]} added */
export function keepThumbs(added) {
  for (const a of added) {
    const own = drawings.get(a.thumb ?? "");
    if (own) sent.set(fileKey(a), own);
  }
}
/** @param {{name: string, size: number | null}} file */
export const sentThumb = (file) => sent.get(fileKey(file))?.drawing ?? null;
/** The file itself, for as long as the page that sent it is open. @param {{name: string, size: number | null}} file */
export const sentFile = (file) => sent.get(fileKey(file))?.file ?? null;
