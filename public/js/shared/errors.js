// Error code to HTTP status and user-facing state. Pure: shared by the browser and the Worker.
/** @import {ErrorCode, PhoneStateKey, ScreenStateKey} from "../../../src/shared/protocol.ts" */

/** @type {Record<ErrorCode, {status: number, phone: PhoneStateKey | null, screen: ScreenStateKey | null}>} */
export const ERRORS = {
  // pairing
  code_malformed: { status: 400, phone: "typed_wrong", screen: null },
  code_unknown: { status: 404, phone: "typed_wrong", screen: null }, // a QR scan shows "expired" instead
  code_expired: { status: 410, phone: "expired", screen: null },
  code_taken: { status: 409, phone: "taken", screen: null },
  rate_limited: { status: 429, phone: "rate_limited", screen: null },
  pairing_invalid: { status: 401, phone: "expired", screen: null },
  screen_gone: { status: 410, phone: "expired", screen: "service_down" },
  wrong_state: { status: 409, phone: "taken", screen: null },
  session_ended: { status: 410, phone: "ended", screen: "ended" },
  // file source
  auth_required: { status: 401, phone: "first_use", screen: null },
  admin_consent_required: { status: 403, phone: "needs_admin", screen: null },
  consent_declined: { status: 403, phone: "canceled", screen: null },
  no_files: { status: 200, phone: "empty", screen: null },
  file_not_found: { status: 404, phone: "error", screen: "error" },
  file_type_refused: { status: 415, phone: "error", screen: null },
  source_throttled: { status: 503, phone: "error", screen: "error" },
  source_unavailable: { status: 502, phone: "error", screen: "error" },
  // open path (the /f/ client is PowerPoint; these states reach people through the Screen object)
  link_unknown: { status: 404, phone: null, screen: "error" },
  link_expired: { status: 410, phone: null, screen: "error" },
  link_exhausted: { status: 410, phone: null, screen: "error" },
  link_revoked: { status: 410, phone: "ended", screen: "ended" },
  link_binding_failed: { status: 403, phone: null, screen: "error" },
  upstream_failed: { status: 502, phone: "error", screen: "error" },
  launch_timeout: { status: 504, phone: "open_fallback", screen: "open_fallback" },
  pdf_unavailable: { status: 404, phone: "error", screen: "error" },
  mint_limit: { status: 429, phone: null, screen: "error" },
  // guest drop
  drop_disabled: { status: 403, phone: "guest_off", screen: null },
  pass_required: { status: 403, phone: "guest_pass_needed", screen: null },
  length_required: { status: 411, phone: "error", screen: null },
  too_large: { status: 413, phone: "error", screen: null },
  bad_type: { status: 415, phone: "error", screen: null },
  bad_structure: { status: 422, phone: "error", screen: null },
  macro_content: { status: 422, phone: "error", screen: null },
  storage_full: { status: 507, phone: "busy", screen: null },
  session_full: { status: 409, phone: "error", screen: null },
  upload_aborted: { status: 400, phone: "error", screen: null },
  already_uploaded: { status: 409, phone: "taken", screen: null },
  // http
  bad_request: { status: 400, phone: "error", screen: "error" },
  unsupported_media_type: { status: 415, phone: "error", screen: "error" },
  forbidden_origin: { status: 403, phone: "error", screen: "error" },
  unauthorized: { status: 401, phone: "expired", screen: "error" },
  not_found: { status: 404, phone: "error", screen: "error" },
  method_not_allowed: { status: 405, phone: "error", screen: "error" },
  internal: { status: 500, phone: "service_down", screen: "error" },
  // client only, never sent by the server
  offline: { status: 0, phone: "offline", screen: "offline" },
  service_down: { status: 0, phone: "service_down", screen: "service_down" },
  network_blocked: { status: 0, phone: "network_blocked", screen: "network_blocked" },
};

export const SUPPORT = "hi@bloop.here";
// The support line and service down's, one wording on every page (design.md section 3).
export const orEmail = (/** @type {string} */ retry) => `${retry}, or email ${SUPPORT}`;
/** How a failure of the service's own ends, on every page that says it; a page with a mail app links the address. */
export const IF_IT_LASTS = `if this lasts, email ${SUPPORT}`;
// Bloop being down has two wordings, everywhere: no answer came is "Bloop Isn't Responding", one that says it is busy is
// "Bloop Is Busy". This is the first as a sentence, for a page with no title to put it in.
export const down = (/** @type {string} */ retry) =>
  `Bloop isn't responding, ${orEmail(retry.charAt(0).toLowerCase() + retry.slice(1))}`;
// The one offline wording: a title where there is one, the line alone where there is not.
export const OFFLINE_TITLE = "You're Offline";
export const OFFLINE_LINE = "Check your connection, then try again";
/** The one offline toast, on every page: amber (the person only has to reconnect), no line. */
export const OFFLINE_TOAST = /** @type {const} */ ({ title: OFFLINE_TITLE, body: "", tone: "warning" });
/** Out of space, in the library's toasts and a refused file's. */
export const NO_SPACE_TITLE = "Not Enough Space";
export const NO_SPACE_LINE = "Delete files or empty the trash";
/** The line of a failure that is the service's, not the person's. */
export const TRY_LATER = "Try again in a moment";
/** The one string that names the session (design.md section 3). */
export const SESSION_ENDED = "Session Ended";
/** A 200 that is not bloop's: the network is the problem, and who can fix it is named. */
export const BLOCKED = "This Network Blocks Bloop";
/** A file a daily cap kept from converting, on every page that says so (the library pane, the screen, the phone). */
export const HELD = "Can't be prepared today";
/** A file whose conversion was refused or failed for any other reason, on the screen and the phone. */
export const UNPREPARED = "Can't be prepared";
export const TYPED_WRONG = "Check the code on the screen";
