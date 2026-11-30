// What the admin tabs share: reads and writes through the step-up, the reason every write asks for, and the table that
// stacks on a narrow screen. A tab module exports `mount(host)`, which draws the tab from the server's answer.
import { api, withProof } from "../auth/net.js";
import { failed } from "../auth/notify.js";
import { ask } from "../core/ask.js";
import { ADMIN as T } from "../core/copy-account.js";
import { COPY } from "../core/copy-auth.js";
import { el } from "../core/ui.js";

/** The answers that have a line of their own; any other failure reads as the tab's generic one. @type {Record<string, string>} */
const LINES = { reauth_required: T.passkeyFirst, gate_incomplete: T.openGate };

/** A read of one of the panel's routes. @param {string} path */
export const read = (path) => withProof(() => api.get(path));

/** The tab could not be drawn: the answer's own line, else the generic one. @param {HTMLElement} host @param {{error?: string}} res */
export const fault = (host, res) =>
  host.replaceChildren(el("p", { class: "body" }, [LINES[res.error ?? ""] ?? T.loadFailed]));

/**
 * One write: ask why (and whether), send it with the reason, and say what went wrong. True when it was done.
 * @param {object} o
 * @param {string} o.title @param {string} o.line @param {string} o.action
 * @param {string} o.path @param {"POST" | "PUT"} [o.method] @param {Record<string, unknown>} [o.body]
 * @param {boolean} [o.rose]
 */
export async function change({ title, line, action, rose = false, method = "POST", path, body = {} }) {
  const reason = await ask({ title, line, action, rose, field: { label: T.reasonLabel } });
  if (reason === null) return false;
  const res = await withProof(() => api.call(method, path, { body: { ...body, reason } }));
  if (!res.ok) failed(res, LINES[res.error ?? ""] ?? COPY.actionFailed);
  return res.ok;
}

/** "guest_files" as "Guest Files". @param {string} name */
export const titleOf = (name) =>
  name.replace(/(^|_)([a-z])/g, (_, gap, letter) => `${gap ? " " : ""}${letter.toUpperCase()}`);

/** @param {number} ms */
export const when = (ms) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/**
 * A `.legal` table that stacks below 640: each cell carries its column's name above it. The first column heads its row.
 * @param {string[]} heads @param {(Node | string)[][][]} rows rows of cells, each cell its children
 */
export function table(heads, rows) {
  const cell = (/** @type {number} */ i, /** @type {(Node | string)[]} */ kids) =>
    i === 0
      ? el("th", { scope: "row" }, kids)
      : el("td", {}, [el("span", { class: "label" }, [heads[i] ?? ""]), ...kids]);
  return el("div", { class: "legal" }, [
    el("table", {}, [
      el("thead", {}, [
        el(
          "tr",
          {},
          heads.map((h) => el("th", { scope: "col" }, [h])),
        ),
      ]),
      el(
        "tbody",
        {},
        rows.map((cells) =>
          el(
            "tr",
            {},
            cells.map((kids, i) => cell(i, kids)),
          ),
        ),
      ),
    ]),
  ]);
}
