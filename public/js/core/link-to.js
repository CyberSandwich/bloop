// A link to somebody else's site, in a new tab. https only (LINK-01): the server allows nothing else, and the page checks
// again before it makes a link.
import { el } from "./ui.js";

export const linkTo = (
  /** @type {string} */ url,
  /** @type {Record<string, string>} */ attrs,
  /** @type {(Node | string)[]} */ kids,
) =>
  url.startsWith("https://")
    ? el("a", { ...attrs, href: url, target: "_blank", rel: "noopener noreferrer" }, kids)
    : el("span", attrs, kids);
