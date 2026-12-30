// Accounts, sign-in, invites, the admin routes and the launch mode (ADRs 0013, 0014, 0026).

/** Accounts, sign-in, invites and the admin routes (ADRs 0013, 0014, 0026). */
export type AccountError =
  | "email_invalid"
  | "code_invalid"
  | "invite_dead"
  | "invite_refused"
  | "invite_not_admitted"
  | "invite_cap"
  | "already_member"
  | "signup_full"
  | "turnstile_failed"
  | "reauth_required"
  | "restore_too_late"
  | "gate_incomplete"
  | "switch_off_first"
  | "forbidden"
  | "account_suspended"
  | "passkey_invalid"
  | "account_deleting";
/**
 * Live pairing with accounts (ADR 0015) and the spend guard's refusal. match_wrong: a wrong pick canceled the claim.
 * idempotency_key_reused: an Idempotency-Key came again with a different body (IETF idempotency-key draft: 422).
 */
export type PairingAccountError = "match_required" | "service_busy" | "match_wrong" | "idempotency_key_reused";

/** The launch mode (ADR 0026): preview shows today's product, open adds accounts, the library and the open pages. */
export type LaunchMode = "preview" | "open";
