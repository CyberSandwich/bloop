// A refused change as a toast, for the account and admin pages: the network, the limit or the service named when that
// is what happened, else the page's own line. A canceled question or proof never gets here.
import { COPY } from "../core/copy-auth.js";
import { toast } from "../core/toast.js";
import { refusalLine } from "./rules.js";

/** @param {{error?: string}} res @param {string} [fallback] */
export const failed = (res, fallback = COPY.actionFailed) =>
  toast({ title: COPY.failTitle, body: refusalLine(res.error ?? "", fallback), tone: "error" });
