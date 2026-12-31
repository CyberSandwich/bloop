// What a visitor's browser is told with each answer: the app's own header policy (src/worker/headers.ts), read for a host
// that has no sign-in, no form and no script but its own. Every answer's headers are built here from nothing, so nothing
// an inner answer carries, a cookie least of all, passes through.
import { headersFor } from "../worker/headers.ts";

export type Answer = "page" | "picture" | "pdf" | "data";

const POLICY: Record<Answer, Record<string, string>> = {
  // A dead end, a redirect and robots.txt: nothing to run or fetch. A page's own policy is `pageHeaders`.
  page: {
    ...headersFor("landing"),
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "private, no-cache",
  },
  picture: { ...headersFor("file-image"), "Cache-Control": "private, max-age=300" },
  pdf: { ...headersFor("file-pdf"), "Cache-Control": "private, max-age=300", "Accept-Ranges": "bytes" },
  data: {
    ...headersFor("api"),
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "private, no-cache",
  },
};

/** `private`: a shared proxy on the way keeps nothing, so what is hidden is not left there. */
export const answerHeaders = (answer: Answer, more: Record<string, string> = {}): Headers =>
  new Headers({ ...POLICY[answer], ...more });

/**
 * A page or an item: the Library's policy, since its list and viewer run there (a video link plays in the same frames),
 * less all the app's own reach. It may fetch nothing but what lies under `/i/`: it can stand on the app's own origin,
 * where a script could otherwise call the app as whoever is logged in.
 * @param origin the public address, no slash at the end
 */
export function pageHeaders(origin: string, more: Record<string, string> = {}): Headers {
  const library = headersFor("library");
  const policy = (library["Content-Security-Policy"] as string)
    .replace("connect-src 'self'", `connect-src ${origin}/i/`)
    .replace(" media-src 'self';", "")
    .replace(" worker-src 'self';", "");
  return answerHeaders("page", {
    "Content-Security-Policy": policy,
    "Permissions-Policy": library["Permissions-Policy"] as string,
    ...more,
  });
}
