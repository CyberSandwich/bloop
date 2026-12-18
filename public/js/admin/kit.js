// What the admin tabs share: reads and writes through the step-up, and the reason every write asks for. A tab module exports `mount(host)`, which draws the tab from the server's answer.
import { api, withProof } from "../auth/net.js";
import { failed } from "../auth/notify.js";
import { ask } from "../core/ask.js";
import { ADMIN as T } from "../core/copy-account.js";
import { COPY } from "../core/copy-auth.js";
import { el } from "../core/ui.js";

/** The answers that have a line of their own; any other failure reads as the tab's generic one. @type {Record<string, string>} */
const LINES = { reauth_required: T.passkeyFirst, gate_incomplete: T.openGate };
/** The toast of an answer that has a line of its own: its title, then that line. @type {Record<string, string>} */
const TITLES = { reauth_required: T.passkeyNeeded, gate_incomplete: T.gateTitle };

export { read } from "../auth/net.js";

/** The tab could not be drawn: the answer's own line, else the generic one. @param {HTMLElement} host @param {{error?: string}} res */
export const fault = (host, res) =>
  host.replaceChildren(el("p", { class: "body" }, [LINES[res.error ?? ""] ?? T.loadFailed]));

/**
 * One write: ask why (and whether), send it with the reason, and say what went wrong. True when it was done.
 * @param {object} o
 * @param {string} o.title @param {string} o.line @param {string} o.action
 * @param {string} o.path @param {"POST" | "PUT"} [o.method] @param {Record<string, unknown>} [o.body]
 * @param {boolean} [o.rose]
 * @param {string} [o.key] the body field the typed text goes in, `label` its prompt and `max` its length
 * @param {string} [o.label] @param {number} [o.max]
 */
export async function change({
  title,
  line,
  action,
  rose = false,
  method = "POST",
  path,
  body = {},
  key = "reason",
  label = T.reasonLabel,
  max,
}) {
  const typed = await ask({ title, line, action, rose, field: { label, max } });
  if (typed === null) return false;
  const res = await withProof(() => api.call(method, path, { body: { ...body, [key]: typed } }));
  if (!res.ok) {
    const own = TITLES[res.error ?? ""];
    failed(res, own ? [own, LINES[res.error ?? ""] ?? ""] : COPY.failOther);
  }
  return res.ok;
}

/** "guest_files" as "Guest Files". @param {string} name */
export const titleOf = (name) =>
  name.replace(/(^|_)([a-z])/g, (_, gap, letter) => `${gap ? " " : ""}${letter.toUpperCase()}`);
