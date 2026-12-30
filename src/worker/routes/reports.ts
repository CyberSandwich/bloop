// Abuse reports (seam: moderation; OSA-06): public in both launch modes. The page never sends a file id or name: a
// screen ref (`?s=`) is mapped to its latest session here. Write checks, the platform limit, Turnstile, then D1.

import { MINUTE_MS } from "../../../public/js/shared/units.js";
import { reportBody } from "../../shared/contract/requests-other.ts";
import { dbOf } from "../auth/db.ts";
import { mailAdmins, mailerFor, templateConfig } from "../auth/email.ts";
import { normalizeEmail } from "../auth/email-norm.ts";
import { newReport } from "../auth/templates.ts";
import { verifyTurnstile } from "../auth/turnstile.ts";
import { fail, json } from "../http.ts";
import { base64url, newRef } from "../ids.ts";
import { copyLimit, holdFiles, holdPeriod, ordinaryCopiesFull } from "../library/hold.ts";
import { copyFailing } from "../library/wiring.ts";
import { judgeOwner } from "../public/keep.ts";
import { publisherOf } from "../public/publisher.ts";
import { acknowledge, filedAs, hideReported, namedBy } from "../public/review.ts";
import { keepSetup } from "../public/site.ts";
import { type Route, route } from "../router.ts";
import { screenStub } from "../stubs.ts";
import { limited, withConfig, write } from "./common.ts";

/** At most one admin mail per window of this length, counted from the epoch. */
const MAIL_WINDOW_MS = 10 * MINUTE_MS;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Room for 1,000 characters of any script plus a Turnstile token. */
const MAX_BODY_BYTES = 16_384;

/** Who reports an intimate image, as the admin reads it in front of the report's own words. */
const STANDING = {
  self: "Of the person reporting. Declared true.",
  acting: "By someone acting for the person in it. Declared true.",
  neither: "Neither of the person reporting nor for the person in it.",
};

/** A report id has the shape the admin routes accept (PUBLIC_ID): 16 bytes of the key's digest, so a resend names the same row. */
const keyedId = async (key: string): Promise<string> => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key.toLowerCase()));
  return base64url(new Uint8Array(digest).slice(0, 16));
};

interface Stored {
  category: string;
  created_at: number;
  file_id: string | null;
  guest_file_id: string | null;
  mailed_at: number | null;
  public_user_id: string | null;
}

/** What an open report has to keep, from its own row. Of something public `hideReported` keeps it, and copies nothing. */
function reportHold(id: string, row: Stored) {
  if (row.public_user_id) return null;
  const fileId = row.guest_file_id ?? (row.category === "child_safety" ? row.file_id : null);
  if (!fileId) return null;
  const keep = { keepMs: holdPeriod(row.category), maxBytes: copyLimit(row.category) };
  return { reportId: id, target: { fileIds: [fileId] }, ...keep };
}

const createReport = withConfig(async (request, env, config, ctx) => {
  const body = await write(request, config, reportBody, MAX_BODY_BYTES);
  if (!body.ok) return body.response;
  const tooMany = await limited(env, "RL_REPORT", request, config);
  if (tooMany) return tooMany;
  const key = request.headers.get("Idempotency-Key");
  if (key !== null && !UUID.test(key)) return fail("bad_request");
  const { s, turnstile, declared, item, page, under18 } = body.value;
  if (item && page) return fail("bad_request");
  const category = filedAs(body.value.category, under18);
  const typed = body.value.email?.trim() ?? "";
  const email = typed ? normalizeEmail(typed) : null;
  if (typed && !email) return fail("email_invalid");
  // Asked of an intimate image alone. Who reports as the person in it, or for them, declares it and gives an email.
  const standing = category === "intimate_image" ? body.value.standing : undefined;
  if (standing && standing !== "neither") {
    if (!declared) return fail("bad_request");
    if (!email) return fail("email_invalid");
  }
  const told = standing ? `${STANDING[standing]} ${body.value.detail}` : body.value.detail;
  if (!(await verifyTurnstile(config, turnstile, { request, action: "report" })).ok) return fail("turnstile_failed");

  // A retry with the same key is the same row: the insert is ignored.
  const id = key ? await keyedId(key) : newRef();
  const now = Date.now();
  const db = dbOf(env.DB);
  // The file comes from the Screen object, and only for a ref that has a session: an invented ref wakes nothing.
  const known = s ? await db.prepare("SELECT 1 AS n FROM session WHERE screen_ref = ?1 LIMIT 1").bind(s).first() : null;
  const fileId = s && known ? await screenStub(env, s).shownLibraryFile() : null;
  const guestKey = s && known && !fileId ? await screenStub(env, s).shownGuestFile() : null;
  const guest = guestKey
    ? await db
        .prepare("SELECT id FROM guest_item WHERE r2_key = ?1 AND deleted_at IS NULL LIMIT 1")
        .bind(guestKey)
        .first<{ id: string }>()
    : null;
  // Also while public pages are off: what was open a moment ago can still be reported.
  const named = await namedBy(env, { ...(item && { item }), ...(page && { page }) });
  const about = named?.about ?? (item || page ? `An address nothing is at: ${item ?? page}.` : null);
  const detail = about ? `${about}\n${told}` : told;
  const insert = db
    .prepare(
      `INSERT OR IGNORE INTO report (id, created_at, channel, session_id, file_id, reporter_email, category, detail, guest_file_id,
         public_item_id, public_user_id)
       VALUES (?1, ?2, ?3, (SELECT id FROM session WHERE screen_ref = ?4 ORDER BY claimed_at DESC LIMIT 1), ?8, ?5, ?6, ?7, ?9,
         ?10, ?11)`,
    )
    .bind(
      ...[id, now, s ? "screen" : "site", s ?? null, email, category, detail, named?.fileId ?? fileId],
      ...[guest?.id ?? null, named?.itemId ?? null, named?.userId ?? null],
    );
  // With the row, the page's `rev`: a list an admin read before this report lets nothing out after it.
  const raise = db
    .prepare("UPDATE public_page SET rev = max(rev + 1, ?1) WHERE user_id = ?2 AND changes() > 0")
    .bind(now, named?.userId ?? null);
  const [made] = await db.batch([insert, raise]);
  // The switch is not asked: what a report hides while pages are off must not come back with them.
  if (named) await hideReported(env, publisherOf(keepSetup), id, now, named.dead);
  // The row, not this request, says what is left to do: a retry with the same key finishes what a cut-off one began.
  const stored = await db
    .prepare(
      "SELECT category, created_at, file_id, guest_file_id, mailed_at, public_user_id FROM report WHERE id = ?1 AND status = 'open'",
    )
    .bind(id)
    .first<Stored>();
  // The file is marked as held before anything else can end it: from the pending row on, its session's clean-up and its
  // owner's purge leave it alone, and the hourly job makes the copy should this request be cut off. A guest file is
  // always copied; a member's only for a child-safety report, since they could delete it before anyone looks.
  const hold = stored ? reportHold(id, stored) : null;
  let noCopy = false;
  if (hold) {
    const claim = await holdFiles(env, { ...hold, pendingOnly: true }, now).catch(() => null);
    noCopy = !!claim && claim.refused.length + claim.missing.length > 0;
    if (claim?.refused.length) {
      console.log(JSON.stringify({ evt: "report_copy_refused", reportId: id }));
      await db.prepare("UPDATE report SET copy_refused = 1 WHERE id = ?1").bind(id).run();
    }
  }
  // Shown in a room, and closed on its owner's public page too, as a report made there does: the hold is what closes it.
  if (hold && stored?.category === "child_safety" && stored.file_id) await judgeOwner(env, stored.file_id, ctx);
  // One admin mail per fixed window, for the first report of it (two at once agree on which); a child-safety or
  // intimate image report always mails. The rest wait in the Reports tab.
  if (stored && stored.mailed_at === null) {
    const window = await db
      .prepare(
        `SELECT (SELECT id FROM report WHERE created_at >= ?1 ORDER BY created_at, id LIMIT 1) AS first,
                (SELECT count(*) FROM report WHERE status = 'open') AS open`,
      )
      .bind(stored.created_at - (stored.created_at % MAIL_WINDOW_MS))
      .first<{ first: string; open: number }>();
    if (stored.category === "child_safety" || stored.category === "intimate_image" || window?.first === id) {
      const mailer = await mailerFor(env, config, ctx);
      const notice = newReport(
        {
          category: stored.category.replaceAll("_", " "),
          at: stored.created_at,
          open: window?.open ?? 0,
          noCopy,
          ordinaryFull: await ordinaryCopiesFull(env, config.guestMaxBytes),
        },
        templateConfig(config),
      );
      void mailAdmins(mailer, config, notice);
      // Marked once the mail is on its way: a request cut off before this mails again on retry, never not at all.
      await db.prepare("UPDATE report SET mailed_at = ?2 WHERE id = ?1").bind(id, now).run();
    }
  }
  if (named && made && made.meta.changes > 0) acknowledge(await mailerFor(env, config, ctx), config, email, category);
  // After the mail and the answer: nobody waits for a copy.
  if (hold) {
    ctx.waitUntil(
      holdFiles(env, hold, Date.now()).then(
        // A source that went since the claim; one already gone then is in the report's own mail.
        (made) =>
          made.missing.length > 0 && !noCopy ? copyFailing(env, config, { reportId: id, lost: true }) : undefined,
        () => {
          console.error(JSON.stringify({ evt: "report_copy_failed", reportId: id }));
          return copyFailing(env, config, { reportId: id, lost: false });
        },
      ),
    );
  }
  return json({ received: true }, 201);
});

export const reportRoutes: readonly Route[] = [route(["POST"], "/api/reports", "api", createReport)];
