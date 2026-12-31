// How the Library names a place: a folder's id, null for the top of All Files, or PAGE for the top of Your Page, and how a
// write sends one to the server, which knows a folder (or none) and the space beside it.

export const PAGE = /** @type {const} */ ("page");

/** @param {string | null} place @returns {{folder: string | null, space?: "page"}} */
export const placed = (place) => (place === PAGE ? { folder: null, space: PAGE } : { folder: place });

/** `placed` as a write's body names it, the folder under `key`; a top is left out where `bare`. @param {string | null} place @param {string} key @param {boolean} [bare] */
export function placeBody(place, key, bare = false) {
  const { folder, space } = placed(place);
  return { ...(bare && folder === null ? {} : { [key]: folder }), ...(space ? { space } : {}) };
}
