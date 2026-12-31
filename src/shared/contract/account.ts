// Contract, account: who is signed in, their sessions and passkeys, proving it is them again, moving the address, their
// audit trail, the export and erasure. Sign-in itself and the connected providers are in signin.ts.
//
// The export button: `if (await proveFresh()) location.assign("/api/me/export.zip?k=" + crypto.randomUUID());`
// `proveFresh` (public/js/auth/stepup.js, loaded on intent, with /css/auth.css on the page) asks the person to prove it
// is them by passkey or mailed code, with the reauth routes below (public/js/auth/net.js). The download is a
// navigation: keep the same `k` when the browser retries it. A refused navigation goes to `/settings#export=<why>`
// (limit, busy, paused, failed), so prove first.
// Signed out, a member's route answers `auth_required`, but a navigation to export.zip goes to `/settings#export=failed`.
// GET /api/me and POST /api/email/revert need no session.

import { z } from "zod";
import {
  challengeId,
  emptyBody,
  exportKey,
  passkeyOptionsBody,
  reauthCodeBody,
  reauthPasskeyBody,
} from "./requests.ts";
import {
  auditPageQuery,
  emailRequestBody,
  emailRevertBody,
  registerPasskeyBody,
  renamePasskeyBody,
} from "./requests-account.ts";
import { ALWAYS, type RouteEntry, WRITE } from "./route.ts";

export const passkeyOptions = z.strictObject({
  /** For core/webauthn.js `get`. */
  options: z.looseObject({ challenge: z.string() }),
  challengeId,
});
export const codeSent = z.strictObject({ challengeId, ttlSeconds: z.number().int() });
export const reauthed = z.strictObject({ reauthed: z.literal(true) });

export const meResponse = z.strictObject({
  /** Where the files come from. */
  source: z.enum(["mock", "graph", "library"]),
  /** False also for a session that may no longer act; nothing below `launchMode` comes then. */
  signedIn: z.boolean(),
  /** Absent signed out; null for the local demo account. */
  email: z.string().nullable().optional(),
  /** Absent for the OneDrive source's sign-in, which answers only `source`, `signedIn` and `email`. */
  launchMode: z.enum(["preview", "open"]).optional(),
  admin: z.boolean().optional(),
  /** "deleting": show the deletion and offer to restore it. */
  status: z.enum(["active", "deleting"]).optional(),
  /** When the account is erased; null unless deleting. */
  deleteAfter: z.number().int().nullable().optional(),
  /** A signed-in answer of the library source always has it: the account page words Delete Account with it. */
  deleteGraceDays: z.number().int().optional(),
  /** How many the person has. */
  passkeys: z.number().int().optional(),
  /** Library bytes. */
  quota: z.strictObject({ used: z.number().int(), total: z.number().int() }).optional(),
  /**
   * What one person may add: the largest file, and how many decks become slides in a day. `decksUsed`: how many did
   * since 00:00 UTC, only where the request says `?today`; absent when the count cannot be read.
   */
  limits: z
    .strictObject({
      fileBytes: z.number().int(),
      decksDay: z.number().int(),
      decksUsed: z.number().int().optional(),
    })
    .optional(),
  /** The WebAuthn user handle, for the browser's signal API. */
  userHandle: z.string().optional(),
});
export const signedOut = z.strictObject({ signedIn: z.literal(false) });
export const sessionEntry = z.strictObject({
  id: z.string(),
  label: z.string().nullable(),
  method: z.enum(["code", "entra", "google", "microsoft", "passkey"]).nullable(),
  createdAt: z.number(),
  lastSeenAt: z.number(),
  /** This device: it ends by /api/me/signout, not by DELETE. */
  current: z.boolean(),
});
export const sessionList = z.array(sessionEntry);
export const passkeyEntry = z.strictObject({
  id: z.string(),
  name: z.string(),
  createdAt: z.number(),
  lastUsedAt: z.number().nullable(),
  backedUp: z.boolean(),
});
export const passkeyList = z.array(passkeyEntry);
export const passkeyNamed = z.strictObject({ id: z.string(), name: z.string() });
export const restored = z.strictObject({ signedIn: z.literal(true), deleting: z.literal(false) });
const text = z.string().nullable();
/** One audit row, as the IT export and the member's data.json also write it. */
export const auditRow = z.strictObject({
  id: z.number().int(),
  time: z.string(),
  session: text,
  room: text,
  mode: text,
  kind: text,
  actor: text,
  type: z.string(),
  user: text,
  file_name: text,
  source: text,
  purpose: text,
  /** With `type` "start.failed": launch_no_fetch, fetch_refused, fo_fallback, timeout or ended_early. */
  cause: text,
  reason: text,
  bytes: z.number().nullable(),
  ip_match: z.boolean().nullable(),
  method: text,
  client: text,
  count: z.number().nullable(),
  ends_at: text,
});
export const auditPage = z.strictObject({
  rows: z.array(auditRow),
  /** Send as `beforeId` for the next page; null on the last. */
  nextId: z.number().int().nullable(),
});
export const erased = z.strictObject({
  /** True: the account is in its deletion grace and can be restored. False: it is gone. */
  signedIn: z.boolean(),
  deleting: z.literal(true).optional(),
});
export const emailMoved = z.strictObject({ email: z.string() });
export const emailReverted = z.strictObject({ reverted: z.literal(true) });

const COOKIE = "The sign-in cookie, which the browser sends.";
const MEMBER = [...WRITE, "rate_limited", "auth_required"] as const;
const READ = [...ALWAYS, "rate_limited", "auth_required"] as const;
const MEMBER_RATES = { RL_MEMBER_IP: 300, RL_MEMBER: 120 } as const;
const PASSKEY_RATES = { RL_MEMBER_IP: 300, RL_PASSKEY: 60 } as const;
const CODE_RATES = { RL_MEMBER_IP: 300, RL_CODE: 60 } as const;
const PER_PERSON = "Per address, then per person.";
const NONE = "No content.";

const signOut = {
  methods: ["POST"],
  access: "member",
  credential: COOKIE,
  before: "Any live session, a suspended or deleting member's too.",
  limits: PER_PERSON,
  rates: MEMBER_RATES,
  body: emptyBody,
  answers: { 200: signedOut },
  errors: MEMBER,
  duplicate: "safe",
  status: "used",
} as const;

export const accountEntries = [
  {
    methods: ["GET"],
    path: "/api/me/export.zip",
    summary: "The person's files and records as one ZIP, downloaded by navigating to it.",
    access: "fresh",
    credential: COOKIE,
    before:
      'A proof under 5 minutes old: POST /api/me/reauth/code/request then /verify, or POST /api/auth/passkey/options {purpose:"reauth"} then POST /api/me/reauth/passkey. `proveFresh` does all of it.',
    limits: "3 new exports a day; one at a time. A download resumes by Range for a day.",
    rates: { RL_MEMBER_IP: 300, RL_LIBRARY: 120 },
    query: z.looseObject({ k: exportKey }),
    answers: {
      200: { kind: "zip", note: "An attachment. A refusal is problem+json, or the 302 for a navigation." },
      206: { kind: "zip", note: "A resumed range." },
      302: { kind: "redirect", note: "A refused navigation: to `/settings#export=limit|busy|paused|failed`." },
      416: { kind: "empty", note: "The range cannot be met." },
    },
    errors: [
      ...ALWAYS,
      "rate_limited",
      "auth_required",
      "forbidden_origin",
      "bad_request",
      "export_paused",
      "reauth_required",
      "export_busy",
      "export_limit",
    ],
    duplicate: "keyed",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/me/reauth/code/request",
    summary: "Mail a code to prove it is them again.",
    access: "member",
    credential: COOKIE,
    before: "Signed in.",
    limits: "Per address, then per person; 3 codes per 15 minutes and 10 a day.",
    rates: { RL_MEMBER_IP: 300, RL_CODE: 60 },
    body: emptyBody,
    answers: { 202: codeSent },
    errors: MEMBER,
    duplicate: "makes another",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/me/reauth/code/verify",
    summary: "The mailed code. The answer renews the session cookie; the proof lasts 5 minutes.",
    access: "member",
    credential: COOKIE,
    before: "A challengeId from /request.",
    limits: "Per address, then per person; 5 tries a code, 10 minutes.",
    rates: { RL_MEMBER_IP: 300, RL_CODE: 60 },
    body: reauthCodeBody,
    answers: { 200: reauthed },
    errors: [...MEMBER, "code_invalid"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/auth/passkey/options",
    summary: "The options of a passkey ceremony; `reauth` for a signed-in person's own passkeys.",
    access: "public",
    credential: "For `reauth`, the sign-in cookie.",
    before: "For `reauth`: the person has a passkey (else `passkey_invalid`).",
    limits: "Per address.",
    rates: { RL_PASSKEY: 60 },
    body: passkeyOptionsBody,
    answers: { 200: passkeyOptions },
    errors: [...WRITE, "rate_limited", "auth_required", "passkey_invalid"],
    duplicate: "makes another",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/me/reauth/passkey",
    summary: "The passkey's assertion. The answer renews the session cookie; the proof lasts 5 minutes.",
    access: "member",
    credential: COOKIE,
    before: "Options with purpose `reauth`.",
    limits: "Per address, then per person.",
    rates: { RL_MEMBER_IP: 300, RL_PASSKEY: 60 },
    body: reauthPasskeyBody,
    answers: { 200: reauthed },
    errors: [...MEMBER, "passkey_invalid"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["GET"],
    path: "/api/me",
    summary: "Who is signed in here, and what the account pages need of them. Never clears a cookie.",
    access: "public",
    credential: `${COOKIE} None is fine.`,
    before: "Nothing.",
    limits: "Per address, then per person when signed in.",
    rates: { RL_MEMBER_IP: 300 },
    answers: { 200: meResponse },
    errors: [...ALWAYS, "rate_limited"],
    duplicate: "safe",
    status: "used",
  },
  {
    ...signOut,
    path: "/api/me/signout",
    summary: "End this session and its live screen. A dead session's cookies are cleared with the refusal.",
  },
  {
    ...signOut,
    path: "/api/me/signout-all",
    summary: "End every session and live screen of the person, and forget this device.",
  },
  {
    methods: ["GET"],
    path: "/api/me/sessions",
    summary: "Where the person is signed in, most recently used first.",
    access: "member",
    credential: COOKIE,
    before: "Signed in.",
    limits: PER_PERSON,
    rates: MEMBER_RATES,
    answers: { 200: sessionList },
    errors: READ,
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["DELETE"],
    path: "/api/me/sessions/:id",
    summary: "Sign another device out, ending its live screen.",
    access: "member",
    credential: COOKIE,
    before: "An id from the list, not the current one (that is `bad_request`).",
    limits: PER_PERSON,
    rates: MEMBER_RATES,
    body: emptyBody,
    answers: { 204: { kind: "empty", note: NONE } },
    errors: [...MEMBER, "not_found"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["GET"],
    path: "/api/me/passkeys",
    summary: "The person's passkeys, newest first.",
    access: "member",
    credential: COOKIE,
    before: "Signed in.",
    limits: PER_PERSON,
    rates: MEMBER_RATES,
    answers: { 200: passkeyList },
    errors: READ,
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["PATCH"],
    path: "/api/me/passkeys/:id",
    summary:
      "Rename a passkey: at most 40 characters of letters, marks, digits, spaces, hyphens, apostrophes and emoji.",
    access: "member",
    credential: COOKIE,
    before: "Signed in.",
    limits: PER_PERSON,
    rates: MEMBER_RATES,
    body: renamePasskeyBody,
    answers: { 200: passkeyNamed },
    errors: [...MEMBER, "not_found"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["DELETE"],
    path: "/api/me/passkeys/:id",
    summary: "Remove a passkey.",
    access: "fresh",
    credential: COOKIE,
    before: "A proof under 5 minutes old (`proveFresh`).",
    limits: PER_PERSON,
    rates: MEMBER_RATES,
    body: emptyBody,
    answers: { 204: { kind: "empty", note: NONE } },
    errors: [...MEMBER, "reauth_required", "not_found"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/me/passkeys/options",
    summary: "The options of registering a passkey.",
    access: "fresh",
    credential: COOKIE,
    before: "A proof under 5 minutes old.",
    limits: PER_PERSON,
    rates: PASSKEY_RATES,
    body: emptyBody,
    answers: { 200: passkeyOptions },
    errors: [...MEMBER, "reauth_required"],
    duplicate: "makes another",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/me/passkeys",
    summary: "Register the passkey the browser made.",
    access: "fresh",
    credential: COOKIE,
    before: "Options from /api/me/passkeys/options, and a proof under 5 minutes old.",
    limits: PER_PERSON,
    rates: PASSKEY_RATES,
    body: registerPasskeyBody,
    answers: { 201: passkeyNamed },
    errors: [...MEMBER, "reauth_required", "passkey_invalid"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/me/restore",
    summary: "Stop the account's deletion during its grace.",
    access: "member",
    credential: COOKIE,
    before: "Signed in; a deleting member passes. An account closed for its holder cannot be restored.",
    limits: PER_PERSON,
    rates: MEMBER_RATES,
    body: emptyBody,
    answers: { 200: restored },
    errors: [...MEMBER, "restore_too_late"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["GET"],
    path: "/api/me/audit",
    summary: "What is on record about the person, most recent first, a page at a time.",
    access: "member",
    credential: COOKIE,
    before: "Signed in.",
    limits: PER_PERSON,
    rates: MEMBER_RATES,
    query: auditPageQuery,
    answers: { 200: auditPage },
    errors: [...READ, "bad_request", "source_unavailable"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["DELETE"],
    path: "/api/me",
    summary: "Erase the account: a member's after a grace, in which signing in can restore it.",
    access: "fresh",
    credential: COOKIE,
    before: "A proof under 5 minutes old; a OneDrive sign-in needs none.",
    limits: "Per address.",
    rates: { RL_MEMBER_IP: 300 },
    body: emptyBody,
    answers: { 200: erased },
    errors: [...MEMBER, "reauth_required", "source_unavailable"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/me/email/request",
    summary: "Mail a code to the new address. The answer is the same whether or not that address is free or admitted.",
    access: "fresh",
    credential: COOKIE,
    before: "A proof under 5 minutes old; no earlier change still revocable (else `forbidden`).",
    limits: "Per address, then per person; 3 codes per 15 minutes and 10 a day.",
    rates: CODE_RATES,
    body: emailRequestBody,
    answers: { 202: codeSent },
    errors: [...MEMBER, "reauth_required", "email_invalid", "forbidden"],
    duplicate: "makes another",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/me/email/verify",
    summary:
      "The code from the new address moves the account; other sessions end, and the old address gets a 7-day undo link.",
    access: "fresh",
    credential: COOKIE,
    before: "A challengeId from /request, and a proof under 5 minutes old.",
    limits: "Per address, then per person; 5 tries a code.",
    rates: CODE_RATES,
    body: reauthCodeBody,
    answers: { 200: emailMoved },
    errors: [...MEMBER, "reauth_required", "forbidden", "code_invalid"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/email/revert",
    summary: "The old address's undo link: the address moves back, every session and passkey ends.",
    access: "public",
    credential: "The token in the mailed link.",
    before:
      "A live link, used once. `code_invalid` also when the account's devices were ended while it was being used; the link is then spent.",
    limits: "Per address.",
    rates: { RL_CODE: 60 },
    body: emailRevertBody,
    answers: { 200: emailReverted },
    errors: [...WRITE, "rate_limited", "code_invalid"],
    duplicate: "safe",
    status: "used",
  },
] as const satisfies readonly RouteEntry[];
