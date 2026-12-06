// Reduced motion (design.md, Motion): a caller that moves something ends in the same state without the movement, and asks here.

/** Whether the user asks for no movement. Read at the moment of use: the setting can change while a page is open. */
export const still = () => !!globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
