// What /signin says that is not a page of its own: a warning or a refused request as a toast (the page stays as it is), and the
// line over a code on its way.
import { COPY } from "../core/copy-auth.js";
import { SIGNIN } from "../core/copy-signin.js";

/** A warning toast. @param {import("../core/copy-signin.js").Words} words */
export const tell = ([title, body]) =>
  import("../core/toast.js").then(({ toast }) => toast({ title, body, tone: "warning" }));

/** A refused request that is not about the typed address: the toast account and admin use. @param {{error?: string}} res */
export const refused = async (res) => (await import("./notify.js")).failed(res, COPY.failBlocked);

/**
 * What stands over the code field.
 * @param {string | undefined} codes whom codes go to now (the answer's `codes`) @param {string} who @param {string} usual
 */
export function sentLine(codes, who, usual) {
  if (codes === "none") return SIGNIN.sentNone;
  if (codes === "known") return SIGNIN.sentKnown(who);
  return codes === "wait" ? SIGNIN.sentWait(who) : usual;
}
