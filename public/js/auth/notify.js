// A refused change as a toast, for the account and admin pages: the network, the limit or the service named when that
// is what happened, else the page's own line. A canceled question never gets here, and a proof put away says nothing.
import { COPY } from "../core/copy-auth.js";
import { toast } from "../core/toast.js";
import { OFFLINE_TOAST } from "../shared/errors.js";

/** @param {{error?: string, away?: boolean}} res @param {[string, string]} [fallback] the title and line for a cause the table does not name */
export const failed = (res, fallback = COPY.failOther) => {
  if (res.away) return;
  if (res.error === "offline") return toast(OFFLINE_TOAST);
  const known = Object.hasOwn(COPY.fail, res.error ?? "") ? COPY.fail[res.error ?? ""] : undefined;
  const [title, body] = known ?? fallback;
  toast({ title, body, tone: "error" });
};
