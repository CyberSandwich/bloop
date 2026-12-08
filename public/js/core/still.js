// Reduced motion (design.md, Motion): a caller that moves something ends in the same state without the movement, and asks here.

/** Whether the user asks for no movement. Read at the moment of use: the setting can change while a page is open. */
export const still = () => !!globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** A token from base.css :root, read at the moment of use. @param {string} name e.g. "--ease-out" */
export const token = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** A duration token in milliseconds. @param {string} name e.g. "--dur-fade" */
export const ms = (name) => Number.parseFloat(token(name));
