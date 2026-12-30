// Contract, errors: the shape of every refusal, and what the person can do next for each code an entry names.
//
// A refusal is application/problem+json (RFC 9457) `{type, status, code}`. A 429 or 503 carries `Retry-After` in whole
// seconds: wait at least that long. Pages choose words by `code`, never by status; a code the page does not know reads as
// the general failure. An ok API answer carries `X-Bloop: 1`: a 200 without it is a network's block page, not bloop.
// core/api.js does all of this; call through it. The code to status tables are public/js/shared/errors.js and
// errors-app.js, the words of today's pages core/copy-phone.js, copy-ends.js and copy-screen.js.
import { z } from "zod";
import type { AppError, ErrorCode } from "../protocol/core.ts";

export type Code = ErrorCode | AppError;

export const problem = z.strictObject({
  type: z.literal("about:blank"),
  status: z.number().int(),
  code: z.string(),
  /** With `account_deleting`: when the account is erased. */
  deleteAfter: z.number().int().optional(),
});
export type Problem = z.infer<typeof problem>;

export const PROBLEM_TYPE = "application/problem+json";
/** The header on every ok API answer, and its value. */
export const MARKER = { name: "X-Bloop", value: "1" } as const;

const RETRY = "Try again in a moment.";
const RESCAN = "Scan or type the screen's code again.";
const FRESH_VIEW = "Read the state again and draw what it says; the action does not fit it.";
const BUG = "Nothing the person can do: the page sent something wrong. Show the general failure.";

export const NEXT: Readonly<Partial<Record<Code, string>>> = {
  bad_request: BUG,
  unsupported_media_type: BUG,
  forbidden_origin: BUG,
  method_not_allowed: BUG,
  not_found: "It is not there, or not there for you. Show the general failure.",
  internal: RETRY,
  rate_limited: "Wait for Retry-After, or a few seconds, then try again.",
  service_busy: "Wait for Retry-After, then try again.",
  unauthorized:
    "The screen's or phone's credential opens nothing: forget it. A screen starts again; a phone scans again.",
  pairing_invalid: "This pairing is over or is not this phone's: forget the pid and offer to scan again.",
  screen_gone: "The screen closed: forget the credential. A screen starts again; a phone scans again.",
  wrong_state: FRESH_VIEW,
  session_ended: "The session is over: show Session Ended and offer a new one.",
  match_required: "Pick the number the screen shows first.",
  match_wrong: `The wrong number ended the claim: ${RESCAN}`,
  code_malformed: "Check the code on the screen and type it again.",
  code_unknown: "Check the code on the screen and type it again.",
  code_expired: RESCAN,
  code_taken: "Another phone holds this screen: wait for it to end, or use the code it then shows.",
  drop_disabled: "Adding files is off here: sign in to send from the library.",
  pass_required: "Adding files needs a pass here: sign in to send from the library.",
  idempotency_key_reused: "Send the changed request under a new Idempotency-Key.",
  auth_required: "Sign in, then return to the screen's code.",
  admin_consent_required: "The organization's administrator must allow bloop first.",
  consent_declined: "Sign in again and allow access.",
  account_suspended: "The account is suspended: show the refusal and the support address.",
  account_deleting: "The account is being deleted: offer to restore it.",
  reauth_required: "Ask the person to prove it is them again (a passkey or a mailed code), then repeat the request.",
  no_files:
    "Not a failure: there is nothing to list. It comes with status 200 in place of the list; offer to add a file.",
  file_not_found: "Read the file list again: the file is gone or was not in it.",
  file_type_refused: "Choose another file type.",
  source_throttled: "Wait, then try again.",
  source_unavailable: RETRY,
  link_unknown: "Ask for a new link (POST /api/screen/link).",
  link_expired: "Ask for a new link (POST /api/screen/link).",
  link_exhausted: "Ask for a new link (POST /api/screen/link).",
  link_revoked: "The session that made the link is over: read the state and draw it.",
  link_binding_failed: "The link is for another network: ask for a new one from this screen.",
  upstream_failed: RETRY,
  pdf_unavailable: "Offer the download instead.",
  mint_limit: "No more links for this file in this session: end it and pair again.",
  code_invalid: "Type the newest code from the mail again, or ask for a new one.",
  passkey_invalid: "Try the passkey again, or use a mailed code.",
  email_invalid: "Type the address again.",
  turnstile_failed: "Run the check again.",
  export_busy: "Wait for the export already running to finish.",
  export_limit: "The day's exports are used up: try tomorrow.",
  export_paused: "Export is off for now: try later.",
  invite_dead: "Ask whoever invited you for a new link.",
  invite_refused: "Someone else is logged in, or the address is blocked: show the refusal the page has for it.",
  invite_not_admitted: "This address cannot join yet: show the refusal.",
  invite_cap: "The day's invites are used up: try tomorrow.",
  already_member: "This address has an account: log in instead.",
  signup_full: "No place is left: offer the waitlist.",
  restore_too_late: "The account can no longer be restored: say so and give the support address.",
  forbidden: "Not allowed now: show the refusal; an address change that can still be undone blocks the next one.",
  gate_incomplete: "What must be true before this is not: show what is still open.",
  switch_off_first: "The step stands behind a switch that is on: switch that off first.",
  quota_exceeded: "No room left: delete files or empty the trash.",
  library_full: "The library holds its most files: delete some first.",
  folder_changed: "The folder has changed since: read the library again before trashing it.",
  file_disabled: "This file is blocked; it cannot be opened or converted.",
  convert_unavailable: "Wait for Retry-After, then try the conversion again.",
  length_required: "Nothing to retry: the file cannot be sent as it is.",
  too_large: "Choose a smaller file.",
  bad_type: "Choose another file type.",
  upload_busy: "Another send is finishing it: wait and read the upload again.",
  upload_gone: "The upload is over: choose the file again to start a new one.",
  upload_aborted: "The upload is over: choose the file again to start a new one.",
  upload_not_found: "The upload is over: choose the file again to start a new one.",
  upload_expired: "The upload is over: choose the file again to start a new one.",
  part_invalid: "Send that part again, of its exact size.",
  size_mismatch: "The stored bytes did not match: add the file again.",
  storage_full: "No room for session files now: try later or send from the library.",
  session_full: "The session holds its most files: remove one first.",
  encrypted: "Save the file without a password and add it again.",
};
