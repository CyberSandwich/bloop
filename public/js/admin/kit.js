// What the admin tabs share: reads and writes through the step-up, the reason every write asks for, and a list that comes a page
// at a time. A tab module exports `mount(host)`, which draws the tab from the server's answer.
import { action, fault as notLoaded, redraw } from "../auth/cards.js";
import { api, read, withProof } from "../auth/net.js";
import { failed } from "../auth/notify.js";
import { ask, textField } from "../core/ask.js";
import { ADMIN as T } from "../core/copy-admin.js";
import { COPY } from "../core/copy-auth.js";
import { INVITES } from "../core/copy-invites.js";
import { solved, toast } from "../core/toast.js";
import { el, icon } from "../core/ui.js";

export { read } from "../auth/net.js";

/** A tab that could not be read, by its name. @param {HTMLElement} host @param {{ok: boolean, error?: string}} res @param {() => Promise<unknown>} again @param {string} name */
export const fault = (host, res, again, name) => notLoaded(host, res, again, name, INVITES.proof);

/**
 * One write: ask why (and whether), send it with the reason, and say how it went. A refusal brings the question back as it was
 * typed; a proof that was not given ends it. The server's answer when it was done (true where there is none), else false; null
 * where a refusal in `ends` says that what it was about has changed.
 * @param {object} o
 * @param {string} o.title @param {string} [o.line] @param {string} o.action @param {string} [o.other] core/ask.js
 * @param {string} o.path @param {"POST" | "PUT"} [o.method]
 * @param {HTMLElement[]} [o.fields] what it asks besides the reason
 * @param {(picked: string) => Record<string, unknown>} [o.body] what it sends besides the reason, by the label pressed
 * @param {boolean} [o.rose]
 * @param {string} [o.key] the body field the typed text goes in, `label` its prompt and `max` its length
 * @param {string} [o.label] @param {number} [o.max] @param {string} [o.value] what stands in that field at first
 * @param {(call: () => ReturnType<typeof api.call>) => ReturnType<typeof api.call>} [o.send] sends the call itself, more than once
 * @param {Record<string, [string, string]>} [o.fails] the refusals with words of their own, by code
 * @param {string[]} [o.ends] the refusals that end the question, by code
 * @param {string | ((value: any) => string)} [o.done] the toast once it is done
 */
export async function change({
  title,
  line,
  action,
  other,
  rose,
  method = "POST",
  path,
  fields = [],
  body = () => ({}),
  key = "reason",
  label = T.reasonLabel,
  max,
  value,
  send = (call) => call(),
  fails = {},
  ends = [],
  done,
}) {
  const why = textField({ label, max, value });
  for (;;) {
    const picked = await ask({ title, line, action, other, rose, fields: [...fields, why] });
    if (picked === null) return false;
    const all = { ...body(picked), [key]: why.value.trim() };
    const res = await withProof(() => send(() => api.call(method, path, { body: all })));
    if (res.ok) {
      solved();
      if (done) toast({ title: typeof done === "string" ? done : done(res.value), body: "", tone: "success" });
      return res.value ?? true;
    }
    const error = /** @type {string} */ (res.error);
    const proof = error === "reauth_required";
    failed(res, proof ? INVITES.proof : (fails[error] ?? COPY.failOther));
    if (proof) return false;
    if (ends.includes(error)) return null;
  }
}

/**
 * A list the server gives a page at a time, with Show More under it while there is more.
 * @param {HTMLElement} host @param {string} path @param {"members" | "reports"} name the answer's list
 * @param {(rows: any[], answer: any) => Node[]} draw the cards of every row so far
 * @param {string} feature Show More's @param {() => Promise<unknown>} again
 */
export async function listed(host, path, name, draw, feature, again) {
  const first = await read(path);
  if (!first.ok) return fault(host, first, again, titleOf(name));
  /** @type {any[]} */
  const rows = [...first.value[name]];
  let next = first.value.next;
  const more = async () => {
    const page = await read(`${path}?after=${encodeURIComponent(next)}`);
    if (!page.ok) return fault(host, page, again, titleOf(name));
    const at = rows.length;
    rows.push(...page.value[name]);
    next = page.value.next;
    show();
    // The pressed button is gone, so focus goes to the first new row rather than being dropped.
    const row = [...host.querySelectorAll(".row")].find((r) => r.getAttribute("data-key") === rows[at]?.id);
    row?.querySelector("button")?.focus();
  };
  const show = () =>
    redraw(host, [
      ...draw(rows, first.value),
      ...(next ? [el("div", { class: "more" }, [action(T.showMore, feature, more, "secondary")])] : []),
    ]);
  show();
}

/**
 * A menu field with its own arrow (auth.css `.select`).
 * @param {string} label @param {[string, string][]} options value and words @param {Record<string, string>} [attrs]
 */
export function menu(label, options, attrs = {}) {
  const pick = el(
    "select",
    { class: "field", "aria-label": label, autocomplete: "off", ...attrs },
    options.map(([value, words]) => el("option", { value }, [words])),
  );
  return { pick, node: el("span", { class: "select" }, [pick, icon(["m6 9 6 6 6-6"])]) };
}

/** "guest_files" as "Guest Files". @param {string} name */
export const titleOf = (name) =>
  name.replace(/(^|_)([a-z])/g, (_, gap, letter) => `${gap ? " " : ""}${letter.toUpperCase()}`);
