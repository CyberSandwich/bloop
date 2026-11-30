// Abuse reports (seam: moderation; OSA-06): public in both launch modes. The page never sends a file id or name: a
// screen ref (`?s=`) is mapped to its latest session here. Write checks, the platform limit, Turnstile, then D1.
import { z } from "zod";
import { MINUTE_MS } from "../../../public/js/shared/units.js";
import { dbOf } from "../auth/db.ts";
import { mailAdmins, mailerFor, templateConfig } from "../auth/email.ts";
import { normalizeEmail } from "../auth/email-norm.ts";
import { PUBLIC_ID } from "../auth/sessions.ts";
import { newReport } from "../auth/templates.ts";
import { verifyTurnstile } from "../auth/turnstile.ts";
import { fail, json } from "../http.ts";
import { base64url, newRef } from "../ids.ts";
import { type Route, route } from "../router.ts";
import { screenStub } from "../stubs.ts";
import { limited, withConfig, write } from "./common.ts";

const CATEGORIES = ["child_safety", "intimate_image", "illegal_content", "copyright", "other"] as const;
/** At most one admin mail per window of this length, counted from the epoch. */
const MAIL_WINDOW_MS = 10 * MINUTE_MS;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Room for 1,000 characters of any script plus a Turnstile token. */
const MAX_BODY_BYTES = 16_384;

const reportBody = z
  .object({
    category: z.enum(CATEGORIES),
    detail: z.string().trim().min(1).max(1000),
    email: z.string().max(320).optional(),
    s: z.string().regex(PUBLIC_ID).optional(),
    turnstile: z.string().min(1).max(2048),
  })
  .strict();

/** A report id has the shape the admin routes accept (PUBLIC_ID): 16 bytes of the key's digest, so a resend names the same row. */
const keyedId = async (key: string): Promise<string> => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key.toLowerCase()));
  return base64url(new Uint8Array(digest).slice(0, 16));
};

const createReport = withConfig(async (request, env, config, ctx) => {
  const body = await write(request, config, reportBody, MAX_BODY_BYTES);
  if (!body.ok) return body.response;
  const tooMany = await limited(env, "RL_REPORT", request, config);
  if (tooMany) return tooMany;
  const key = request.headers.get("Idempotency-Key");
  if (key !== null && !UUID.test(key)) return fail("bad_request");
  const { category, detail, s, turnstile } = body.value;
  const typed = body.value.email?.trim() ?? "";
  const email = typed ? normalizeEmail(typed) : null;
  if (typed && !email) return fail("email_invalid");
  if (!(await verifyTurnstile(config, turnstile, { request, action: "report" })).ok) return fail("turnstile_failed");

  // A retry with the same key is the same row: the insert is ignored and nobody is mailed twice.
  const id = key ? await keyedId(key) : newRef();
  const now = Date.now();
  const db = dbOf(env.DB);
  // The file comes from the Screen object, and only for a ref that has a session: an invented ref wakes nothing.
  const known = s ? await db.prepare("SELECT 1 AS n FROM session WHERE screen_ref = ?1 LIMIT 1").bind(s).first() : null;
  const fileId = s && known ? await screenStub(env, s).shownLibraryFile() : null;
  const inserted = await db
    .prepare(
      `INSERT OR IGNORE INTO report (id, created_at, channel, session_id, file_id, reporter_email, category, detail)
       VALUES (?1, ?2, ?3, (SELECT id FROM session WHERE screen_ref = ?4 ORDER BY claimed_at DESC LIMIT 1), ?8, ?5, ?6, ?7)`,
    )
    .bind(id, now, s ? "screen" : "site", s ?? null, email, category, detail, fileId)
    .run();
  // One admin mail per fixed window, for the first report of it (two at once agree on which); a child-safety report
  // always mails. The rest wait in the Reports tab.
  if (inserted.meta.changes === 1) {
    const window = await db
      .prepare(
        `SELECT (SELECT id FROM report WHERE created_at >= ?1 ORDER BY created_at, id LIMIT 1) AS first,
                (SELECT count(*) FROM report WHERE status = 'open') AS open`,
      )
      .bind(now - (now % MAIL_WINDOW_MS))
      .first<{ first: string; open: number }>();
    if (category === "child_safety" || window?.first === id) {
      const mailer = await mailerFor(env, config, ctx);
      const notice = newReport(
        { category: category.replaceAll("_", " "), at: now, open: window?.open ?? 0 },
        templateConfig(config),
      );
      void mailAdmins(mailer, config, notice);
    }
  }
  return json({ received: true }, 201);
});

export const reportRoutes: readonly Route[] = [route(["POST"], "/api/reports", "api", createReport)];
