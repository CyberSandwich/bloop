// Webhooks (seam: auth; WAIT-01). /api/hooks/tally fills the waitlist; the signed body is the only credential. Tally
// signs the body with HMAC-SHA256 under the form's signing secret and sends it base64 in `Tally-Signature` (no
// timestamp header; https://tally.so/help/webhooks), so freshness is the event's own `createdAt`.
import { z } from "zod";
import { DAY_MS, MINUTE_MS } from "../../../public/js/shared/units.js";
import { dbOf } from "../auth/db.ts";
import { normalizeEmail } from "../auth/email-norm.ts";
import { stripControls } from "../auth/templates.ts";
import { boundedBytes, fail, json } from "../http.ts";
import { fromBase64url, hmacHex, newRef, safeEqual, toHex } from "../ids.ts";
import { isEmailBlocked } from "../moderation/blocks.ts";
import { type Route, route } from "../router.ts";
import { withConfig } from "./common.ts";

const MAX_BODY_BYTES = 65_536;
/** Tally retries for a day after a failed delivery, so a body is fresh for two. */
const MAX_AGE_MS = 2 * DAY_MS;
const MAX_SKEW_MS = 5 * MINUTE_MS;
const MAX_ANSWERS_CHARS = 4000;

const payload = z.object({
  eventId: z.string().min(1).max(100),
  eventType: z.literal("FORM_RESPONSE"),
  createdAt: z.string(),
  data: z.object({
    fields: z.array(z.object({ label: z.string(), type: z.string(), value: z.unknown() })).max(100),
  }),
});

/** The hex of a base64 string, or "" when it is not base64. */
function hexOfBase64(text: string): string {
  try {
    return toHex(fromBase64url(text));
  } catch {
    return "";
  }
}

/** Short text answers by question; anything bulky or nested is dropped, and the total stays under MAX_ANSWERS_CHARS. */
function answersOf(fields: z.infer<typeof payload>["data"]["fields"]): string {
  const kept: Record<string, string | number | boolean> = {};
  for (const f of fields) {
    if (f.type === "INPUT_EMAIL" || f.type === "HIDDEN_FIELDS") continue;
    const v = f.value;
    if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") continue;
    const next = { ...kept, [f.label.slice(0, 120)]: typeof v === "string" ? v.slice(0, 500) : v };
    if (JSON.stringify(next).length > MAX_ANSWERS_CHARS) break;
    Object.assign(kept, next);
  }
  return JSON.stringify(kept);
}

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const tally = withConfig(async (request, env, config) => {
  const secret = config.secrets.tallySecret;
  if (!secret) return fail("unauthorized");
  const bytes = await boundedBytes(request, MAX_BODY_BYTES);
  if (bytes === null) return fail("bad_request");
  // Tally's `Tally-Signature`: base64 of HMAC-SHA256(secret, body).
  const given = hexOfBase64(request.headers.get("Tally-Signature") ?? "");
  if (!given || !safeEqual(given, await hmacHex(secret, bytes))) return fail("unauthorized");

  const parsed = payload.safeParse(parseJson(new TextDecoder().decode(bytes)));
  if (!parsed.success) return fail("bad_request");
  const { fields } = parsed.data.data;
  const age = Date.now() - Date.parse(parsed.data.createdAt);
  if (!(age <= MAX_AGE_MS && age >= -MAX_SKEW_MS)) return fail("bad_request");
  const raw = fields.find((f) => f.type === "INPUT_EMAIL" && typeof f.value === "string")?.value;
  const email = typeof raw === "string" ? normalizeEmail(raw) : null;
  if (!email) return fail("email_invalid");

  // A blocked address is acknowledged and dropped, so Tally does not retry it.
  const db = dbOf(env.DB);
  // An event already applied is acknowledged and ignored: a replay never recreates a row deleted since.
  const seen = await db.prepare("SELECT 1 AS hit FROM webhook_event WHERE id = ?").bind(parsed.data.eventId).first();
  if (!seen && !(await isEmailBlocked(db, config.secrets.codePepper, email))) {
    const source = fields.find((f) => f.type === "HIDDEN_FIELDS" && f.label === "source")?.value;
    const now = Date.now();
    await db.batch([
      db.prepare("INSERT OR IGNORE INTO webhook_event (id, at) VALUES (?, ?)").bind(parsed.data.eventId, now),
      db
        .prepare(
          `INSERT INTO waitlist (id, email_norm, email, source, answers, created_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (email_norm) DO UPDATE SET source = excluded.source, answers = excluded.answers`,
        )
        .bind(
          newRef(),
          email,
          email,
          typeof source === "string" ? stripControls(source).slice(0, 64) : null,
          answersOf(fields),
          now,
        ),
    ]);
  }
  return json({ received: true });
});

export const hookRoutes: readonly Route[] = [route(["POST"], "/api/hooks/tally", "api", tally)];
