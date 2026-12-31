// What can stand on the stage: the room screen's own viewer, steered from the phone. The one list of it, for the pages
// and the Worker.

/** The viewers a file stands in (`show`, derived on the server). A PDF opens in a window of its own. @type {readonly string[]} */
const VIEWED = ["deck", "image", "video", "text"];

/**
 * The item the stage holds: the one shown, else the first. It may be one that cannot stand there.
 * @template {{id: string}} T
 * @param {readonly T[]} items @param {{item: string} | null | undefined} shown @returns {T | null}
 */
export const staged = (items, shown) => items.find((i) => i.id === shown?.item) ?? items[0] ?? null;

/**
 * Whether an item can stand on the stage: a deck (converting or not), a photo, a video, a text or a module.
 * @param {{kind: string, show?: string | null | undefined} | null | undefined} item
 */
export const stands = (item) => item?.kind === "module" || (item?.kind === "file" && VIEWED.includes(item.show ?? ""));
