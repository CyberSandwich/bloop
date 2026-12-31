// What the pages of a browser run asked of /api, what they were answered or pushed, and where they were pressed, in order.
// A failed run prints it: "never happened" alone does not tell a press that missed from an answer that never came.

/** Longer runs keep their end. */
const KEPT = 80;
/** A page with no socket asks these every few seconds: told only when refused or lost, or they would push the rest out. */
const POLLS = ["GET /api/pair/state", "GET /api/screen/state"];

export function createTrail() {
  const began = Date.now();
  /** @type {string[]} */
  const lines = [];
  /** The calls under way, by page and request. @type {Map<string, string>} */
  const calls = new Map();
  const note = (/** @type {string} */ page, /** @type {string} */ what) => {
    lines.push(`${((Date.now() - began) / 1000).toFixed(2)} ${page}: ${what}`);
    if (lines.length > KEPT) lines.shift();
  };
  return {
    note,
    /** One DevTools event of a page that has `Network` enabled. @param {string} page @param {string} method @param {any} params */
    event(page, method, params) {
      const id = `${page} ${params?.requestId}`;
      if (method === "Network.requestWillBeSent") {
        const { pathname } = new URL(params.request.url);
        if (!pathname.startsWith("/api/")) return;
        const call = `${params.request.method} ${pathname}`;
        calls.set(id, call);
        if (!POLLS.includes(call)) note(page, `${call} sent`);
      } else if (method === "Network.webSocketFrameReceived") {
        /** @type {any} */
        let frame;
        try {
          frame = JSON.parse(params.response.payloadData);
        } catch {
          return;
        }
        if (frame?.t === "state") note(page, `pushed ${frame.view.state}, v ${frame.view.v}`);
        else if (frame?.t === "error") note(page, `pushed error ${frame.code}`);
      } else if (calls.has(id)) {
        const call = calls.get(id) ?? "";
        const { status = 0 } = params.response ?? {};
        if (method === "Network.responseReceived") {
          if (status !== 200 || !POLLS.includes(call)) note(page, `${call} answered ${status}`);
        }
        if (method === "Network.loadingFailed") note(page, `${call} failed: ${params.errorText}`);
      }
    },
    text: () => lines.join("\n"),
  };
}
