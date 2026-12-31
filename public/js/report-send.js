// One report on its way to the server: the bot check, its key and the request. /report asks for this as it starts and
// offers Send only once it is here, so none of it is part of the first load.
import { api, lazyTurnstile } from "./auth/net.js";
import { failed } from "./auth/notify.js";

/** @param {HTMLElement} host of the bot check */
export function reportSender(host) {
  const challenge = lazyTurnstile(host, "report");
  /** A report's key by what it says: sent again it is the same report, changed it is another. */
  const keys = /** @type {Map<string, string>} */ (new Map());
  return {
    /** Says why a send failed. It is here with the sender: a failure is often a lost network, with nothing left to load. */
    failed,
    warm: () => challenge.warm(),
    /** @param {Record<string, unknown>} said the report, without the bot check's token */
    async send(said) {
      const text = JSON.stringify(said);
      const key = keys.get(text) ?? crypto.randomUUID();
      keys.set(text, key);
      const turnstile = await challenge.token();
      if (!turnstile) return { ok: /** @type {const} */ (false), error: /** @type {const} */ ("network_blocked") };
      return api.call("POST", "/api/reports", {
        // The server reads and checks every field (src/worker/routes/reports.ts).
        body: /** @type {import("../../src/shared/protocol.ts").BodyOf<"POST", "/api/reports">} */ (
          /** @type {unknown} */ ({ ...said, turnstile })
        ),
        headers: { "Idempotency-Key": key },
        timeout: 30_000,
        // It finishes should the page be left.
        keepalive: true,
      });
    },
  };
}
