// Counts the answers that say a limit was reached, by their code, where every answer leaves (index.ts).
import { MINUTE_MS } from "../../public/js/shared/units.js";
import type { AppError, ErrorCode } from "../shared/protocol.ts";
import type { Env } from "./env.ts";
import { metricsFor } from "./stores.ts";

type Code = ErrorCode | AppError;

/** Enough to show that many people met a limit at once, and little to write for a caller who draws one on purpose. */
const MANY = 10;
/**
 * The codes that say a limit was reached, each with the most rows it may write in a minute. `rate_limited` is what a
 * flood draws, so it writes one: its count is the minutes in which it was answered, never the answers.
 */
const CEILINGS: Partial<Record<Code, number>> = {
  rate_limited: 1,
  mint_limit: MANY,
  session_full: MANY,
  decks_spent: MANY,
  guests_paused: MANY,
  too_large: MANY,
  storage_full: MANY,
  quota_exceeded: MANY,
  library_full: MANY,
  page_full: MANY,
  invite_cap: MANY,
  signup_full: MANY,
  export_limit: MANY,
  join_limited: MANY,
  service_busy: MANY,
};

/** What this isolate has asked for in the current minute, so a flood past a ceiling costs D1 nothing at all. */
const asked = new Map<Code, { minute: number; n: number }>();

export async function countRefusal(env: Env, response: Response, now = Date.now()): Promise<void> {
  if (response.headers.get("Content-Type") !== "application/problem+json") return;
  // The clone is taken before the first await, while the body is still unread.
  const { code } = await response.clone().json<{ code: Code }>();
  const ceiling = CEILINGS[code];
  if (ceiling === undefined) return;
  const minute = Math.floor(now / MINUTE_MS);
  const last = asked.get(code);
  const n = last?.minute === minute ? last.n : 0;
  if (n >= ceiling) return;
  asked.set(code, { minute, n: n + 1 });
  const event = { at: now, mode: "", kind: "", roomId: null, name: "limit", cause: code } as const;
  await metricsFor(env).record(event, false, ceiling);
}
