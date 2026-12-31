// Shared vocabulary of the wire format: modes, file types, errors and the user-facing state keys.
import type { Ext } from "../../../public/js/shared/formats.js";
import type { AccountError, PairingAccountError } from "./account.ts";
import type { LibraryError } from "./library.ts";

export type Mode = "live" | "demo";
export type Kind = "owner" | "guest";
/** A format of the one table (public/js/shared/formats.js). A guest sends only the few names.js lists. */
export type FileType = Ext;
/** `view` is a photo or video shown in the screen page; `pdf` a PDF file's own view or a deck's rendition. */
export const OPEN_MODES = ["protocol", "download", "pdf", "view"] as const;
export type OpenMode = (typeof OPEN_MODES)[number];
/** `account`: the owner's account action ended it (endFromOwner); `auto`: its time ran out. */
export const END_REASONS = ["phone", "screen", "auto", "canceled", "claim_timeout", "error", "account"] as const;
export type EndReason = (typeof END_REASONS)[number];
export type Actor = "screen" | "phone" | "system" | "host" | "it";

type PairError =
  | "code_malformed"
  | "code_unknown"
  | "code_expired"
  | "code_taken"
  | "rate_limited"
  | "guests_paused"
  | "pairing_invalid"
  | "screen_gone"
  | "wrong_state"
  | "session_ended"
  | "name_refused";
export type SourceError =
  | "auth_required"
  | "admin_consent_required"
  | "consent_declined"
  | "no_files"
  | "file_not_found"
  | "file_type_refused"
  | "source_throttled"
  | "source_unavailable";
export type OpenError =
  | "link_unknown"
  | "link_expired"
  | "link_exhausted"
  | "link_revoked"
  | "link_binding_failed"
  | "upstream_failed"
  | "launch_timeout"
  | "pdf_unavailable"
  | "mint_limit";
export type DropError =
  | "drop_disabled"
  | "mp4_only"
  | "decks_spent"
  | "pass_required"
  | "length_required"
  | "too_large"
  | "bad_type"
  | "bad_structure"
  | "macro_content"
  | "storage_full"
  | "session_full"
  | "upload_aborted"
  | "already_uploaded";
type HttpError =
  | "bad_request"
  | "unsupported_media_type"
  | "forbidden_origin"
  | "unauthorized"
  | "not_found"
  | "method_not_allowed"
  | "internal";
type ClientError = "offline" | "service_down" | "network_blocked";
/** The codes the phone and screen pages know (public/js/shared/errors.js). */
export type ErrorCode = PairError | SourceError | OpenError | DropError | HttpError | ClientError;

/** The codes of the account, library and spend routes (public/js/shared/errors-app.js); their pages carry their own copy. */
export type AppError = AccountError | LibraryError | PairingAccountError;

// User-facing state keys: the slots in the shared state strings (design.md section 7).
export type PhoneStateKey =
  | "checking"
  | "pick" // the live match pick (design.md "Phone")
  | "match_wrong"
  | "early" // open mode, a live code refused signed out (design.md "Phone"); its words are core/early.js's
  | "rescan" // the code a resume after sign-in claimed was gone (design.md "Phone"); core/early.js's too
  | "match"
  | "choose"
  | "approve"
  | "first_use"
  | "needs_admin"
  | "empty"
  | "approving"
  | "opening"
  | "open"
  | "open_fallback"
  | "pdf_fallback"
  | "pdf_file"
  | "ended"
  | "canceled"
  | "expired"
  | "taken"
  | "offline"
  | "error"
  | "typed_wrong"
  | "framed"
  | "rate_limited"
  | "guest_pass_needed"
  | "guest_off"
  | "busy" // the three above: new strings, section 9
  | "guests_paused"
  | "service_down"
  | "network_blocked";
export type ScreenStateKey =
  | "waiting"
  | "scanned"
  | "choosing"
  | "approved"
  | "opening"
  | "open"
  | "open_fallback"
  | "pdf_fallback"
  | "pdf_file"
  | "files_waiting"
  | "ended"
  | "offline"
  | "service_down"
  | "network_blocked"
  | "error"
  | "rate_limited"
  | "demo_open"; // the page shows the approved file itself: a demo screen (DEMO-01), and a guest's photo or video anywhere
