// What a visitor's browser is told with each answer: the app's own header policy (src/worker/headers.ts), read for a host
// that has no sign-in, no form and no script but its own. Every answer's headers are built here from nothing, so nothing
// an inner answer carries, a cookie least of all, passes through.
import { headersFor } from "../worker/headers.ts";

export type Answer = "page" | "picture" | "pdf";

const POLICY: Record<Answer, Record<string, string>> = {
  page: {
    ...headersFor("landing"),
    // The viewer's full screen; everything else stays off.
    "Permissions-Policy": (headersFor("landing")["Permissions-Policy"] as string).replace(
      "fullscreen=()",
      "fullscreen=(self)",
    ),
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "private, no-cache",
  },
  picture: { ...headersFor("file-image"), "Cache-Control": "private, max-age=300" },
  pdf: { ...headersFor("file-pdf"), "Cache-Control": "private, max-age=300", "Accept-Ranges": "bytes" },
};

/** `private`: a shared proxy on the way keeps nothing, so what is hidden is not left there. */
export const answerHeaders = (answer: Answer, more: Record<string, string> = {}): Headers =>
  new Headers({ ...POLICY[answer], ...more });
