// A link's Information for the pane and the sheet: its kind (the site it names), what its site said it is called, its
// address (copied whole, shown without the scheme) and when it was added. A row with nothing to say is left out. What the
// site said is read from the library's answer: only this region wants it, so a row's item does not carry it.
/** @import {Item} from "./tree.js" */
/** @import {WireLink} from "../shared/links.js" */
import { F } from "../core/copy-library.js";
import { M } from "../core/copy-library-menus.js";
import { linkAddress } from "./columns.js";
import { whenOf } from "./when.js";

/**
 * @param {Item} it @param {number} now
 * @param {{links?: WireLink[], trash?: {links?: WireLink[]}} | null} answer the library's answer, live links and trashed
 * @returns {[label: string, shown: string, copied?: string][]}
 */
export function linkRows(it, now, answer) {
  const said = [...(answer?.links ?? []), ...(answer?.trash?.links ?? [])].find((l) => l.id === it.id);
  return [
    [F.col.kind, said?.site || F.link],
    ...(said?.title ? [/** @type {[string, string]} */ ([M.link.title, said.title])] : []),
    ...(it.url ? [/** @type {[string, string, string]} */ ([M.link.address, linkAddress(it.url), it.url])] : []),
    [M.link.added, whenOf(it.created, now)],
  ];
}
