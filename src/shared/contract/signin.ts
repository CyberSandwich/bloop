// Contract, sign-in: the mailed code, passkeys, invites, Google, Microsoft and the OneDrive door. The passkey options are
// in account.ts, which the proof of a signed-in person uses too.
//
// By code: POST /api/auth/code/request {email, turnstile}, then /verify {challengeId, code, next?}. By passkey: POST
// /api/auth/passkey/options {}, core/webauthn.js `get`, then /verify. An invite link: /api/invite/peek {token}, then
// /accept (which mails the code), then /verify. Every verify that signs in sets the session cookie: go to `next`.
// A provider: navigate to /auth/<provider>/start?next=. A known identity comes back signed in; an unknown one lands on
// `/signin?next=<page>#oidc=<provider>` for the code mailed to it (POST /api/auth/oidc/verify), with `&codes=wait`,
// `&codes=known` or `&codes=none` as in the answer to a code request; a failure on `/signin#oidc=failed`,
// or `/settings#connect=failed` for a connection. The callbacks are the provider's, not the pages'.
//
// Page modules: public/js/auth/net.js (every call) and auth/login.js.

import { z } from "zod";
import { codeSent } from "./account.ts";
import { emptyBody } from "./requests.ts";
import {
  codeRequestBody,
  codeVerifyBody,
  inviteAcceptBody,
  invitePeekBody,
  oidcStartQuery,
  oidcVerifyBody,
  passkeyVerifyBody,
} from "./requests-signin.ts";
import { ALWAYS, type RouteEntry, WRITE } from "./route.ts";

export const authSettings = z.strictObject({
  /** The widget's site key; null while unset, and no form that mails can be sent. */
  turnstileSiteKey: z.string().nullable(),
  providers: z.strictObject({ google: z.boolean(), microsoft: z.boolean() }),
  signup: z.enum(["open", "full", "off"]),
  /** Where the public pages are, for the report form's way back; absent while they are off. */
  publicPages: z.string().optional(),
});
/** Whom a sign-in code is mailed to now: the whole site's state, the same for every address that asks. */
const codesReach = z.enum(["usual", "wait", "known", "none"]);
export type CodesReach = z.infer<typeof codesReach>;
/**
 * `wait`: sign-up is on, and a new address may have to wait for its code; `known`: sign-up is on, and still only an address
 * with an account or an invite gets one; `none`: no code leaves now.
 */
export const codeAsked = codeSent.extend({ codes: codesReach });
/** `next` is a page of ours to go to; the server replaces one it does not know with the library. */
export const signedInResponse = z.strictObject({ signedIn: z.literal(true), next: z.string() });
export const disconnected = z.strictObject({ signedIn: z.literal(false) });
export const inviteHint = z.strictObject({ valid: z.literal(true), hint: z.string() });
export const connection = z.strictObject({
  id: z.string(),
  provider: z.enum(["google", "microsoft"]),
  email: z.string().nullable(),
  hd: z.string().nullable(),
  createdAt: z.number(),
  lastUsedAt: z.number().nullable(),
});
export const connectionsResponse = z.strictObject({
  connections: z.array(connection),
  /** The providers that are set up, which can be connected. */
  available: z.array(z.enum(["google", "microsoft"])),
});
export const connectionStarted = z.strictObject({ url: z.string() });

const COOKIE = "The sign-in cookie, which the browser sends.";
const NONE = "None.";
const PUBLIC_WRITE = [...WRITE, "rate_limited"] as const;
const MEMBER_WRITE = [...WRITE, "rate_limited", "auth_required"] as const;

const AUTH = { RL_AUTH: 40 } as const;
const CODE = { RL_CODE: 60 } as const;
const INVITE = { RL_INVITE: 40 } as const;
const MEMBER = { RL_MEMBER_IP: 300, RL_MEMBER: 120 } as const;

const providerStart = {
  methods: ["GET"],
  summary: "A navigation that goes to the provider to sign in.",
  access: "public",
  credential: NONE,
  before: "The provider is set up (GET /api/auth/config `providers`).",
  limits: "Per address.",
  rates: AUTH,
  query: oidcStartQuery,
  answers: { 302: { kind: "redirect", note: "To the provider, with its state sealed in a cookie." } },
  errors: [...ALWAYS, "rate_limited", "not_found"],
  duplicate: "makes another",
  status: "used",
} as const;

export const signinEntries = [
  {
    methods: ["GET"],
    path: "/api/auth/config",
    summary: "What the sign-in and invite pages may offer.",
    access: "public",
    credential: NONE,
    before: "Nothing.",
    limits: "Per address. May be cached briefly.",
    rates: AUTH,
    answers: { 200: authSettings },
    errors: [...ALWAYS, "rate_limited"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/auth/code/request",
    summary:
      "Mail a sign-in code. The answer is the same for every well-formed address; `codes` says whom codes go to now.",
    access: "public",
    credential: NONE,
    before: "A Turnstile token of action `signin`.",
    limits: "Per address of the client; codes per mailbox are limited too.",
    rates: CODE,
    body: codeRequestBody,
    answers: { 202: codeAsked },
    errors: [...PUBLIC_WRITE, "email_invalid", "turnstile_failed"],
    duplicate: "makes another",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/auth/code/verify",
    summary: "The mailed code. Signs in, or makes the account when sign-up is open or an invite waits.",
    access: "public",
    credential: "The mailed code; a returning browser also sends its device cookie.",
    before: "A challengeId from /request.",
    limits: "Per address; a few tries a code, for a few minutes.",
    rates: CODE,
    body: codeVerifyBody,
    answers: { 200: signedInResponse },
    errors: [...PUBLIC_WRITE, "code_invalid", "signup_full"],
    duplicate: "makes another",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/auth/passkey/verify",
    summary: "The passkey's assertion, which signs in.",
    access: "public",
    credential: "The passkey's assertion, with the ceremony cookie the options set.",
    before: "Options with purpose `signin`.",
    limits: "Per address.",
    rates: { RL_PASSKEY: 60 },
    body: passkeyVerifyBody,
    answers: { 200: signedInResponse },
    errors: [...PUBLIC_WRITE, "passkey_invalid"],
    duplicate: "makes another",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/invite/peek",
    summary: "Whether an invite link still works, and a masked hint of its address. Writes nothing.",
    access: "public",
    credential: "The invite's token, from the link.",
    before: "Nothing.",
    limits: "Per address.",
    rates: INVITE,
    body: invitePeekBody,
    answers: { 200: inviteHint },
    errors: [...PUBLIC_WRITE, "invite_dead"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/invite/accept",
    summary: "Mail the code to the invited address.",
    access: "public",
    credential: "The invite's token.",
    before: "A Turnstile token of action `invite`.",
    limits: "Per address of the client; codes per mailbox are limited too.",
    rates: INVITE,
    body: inviteAcceptBody,
    answers: { 202: codeSent },
    errors: [
      ...PUBLIC_WRITE,
      "turnstile_failed",
      "invite_dead",
      "invite_refused",
      "invite_not_admitted",
      "already_member",
    ],
    duplicate: "makes another",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/invite/verify",
    summary: "The invite's code, which makes the account and signs in.",
    access: "public",
    credential: "The mailed code.",
    before: "A challengeId from /accept.",
    limits: "Per address.",
    rates: INVITE,
    body: codeVerifyBody,
    answers: { 200: signedInResponse },
    errors: [...PUBLIC_WRITE, "invite_dead", "invite_refused", "invite_not_admitted"],
    duplicate: "makes another",
    status: "used",
  },
  { ...providerStart, path: "/auth/google/start" },
  { ...providerStart, path: "/auth/microsoft/start" },
  {
    methods: ["POST"],
    path: "/api/auth/oidc/verify",
    summary: "The code mailed after a provider sign-in: connects it and signs in, a new member while sign-up is open.",
    access: "public",
    credential: "The mailed code, with the sealed cookie of the provider's sign-in.",
    before: "Landed on `/signin#oidc=<provider>`.",
    limits: "Per address.",
    rates: CODE,
    body: oidcVerifyBody,
    answers: { 200: signedInResponse },
    errors: [...PUBLIC_WRITE, "not_found", "code_invalid"],
    duplicate: "makes another",
    status: "used",
  },
  {
    methods: ["GET"],
    path: "/api/me/connections",
    summary: "The sign-ins connected to the account, and those that can be.",
    access: "member",
    credential: COOKIE,
    before: "Signed in.",
    limits: "Per address, then per person.",
    rates: MEMBER,
    answers: { 200: connectionsResponse },
    errors: [...ALWAYS, "rate_limited", "auth_required"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/me/connections/:provider/start",
    summary: "Connect a provider: go to the `url` answered.",
    access: "fresh",
    credential: COOKIE,
    before: "A proof under 5 minutes old.",
    limits: "Per address, then per person.",
    rates: MEMBER,
    body: emptyBody,
    answers: { 200: connectionStarted },
    errors: [...MEMBER_WRITE, "reauth_required", "not_found"],
    duplicate: "makes another",
    status: "used",
  },
  {
    methods: ["DELETE"],
    path: "/api/me/connections/:id",
    summary: "Disconnect a sign-in. Send `{}` as JSON.",
    access: "fresh",
    credential: COOKIE,
    before: "A proof under 5 minutes old.",
    limits: "Per address, then per person.",
    rates: MEMBER,
    body: emptyBody,
    answers: { 204: { kind: "empty", note: "Disconnected." } },
    errors: [...MEMBER_WRITE, "reauth_required", "not_found"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["GET"],
    path: "/auth/start",
    summary: "A navigation that connects OneDrive; only where the files come from there.",
    access: "public",
    credential: NONE,
    before: "GET /api/me answers `source: graph`.",
    limits: "Per address.",
    rates: AUTH,
    answers: { 302: { kind: "redirect", note: "To Microsoft. It comes back to /a, or to a page naming the failure." } },
    errors: [...ALWAYS, "rate_limited", "source_unavailable"],
    duplicate: "makes another",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/me/disconnect",
    summary: "Forget the OneDrive access and end every session.",
    access: "member",
    credential: COOKIE,
    before: "Signed in, where the files come from OneDrive.",
    limits: "Per address.",
    rates: { RL_AUTH: 40, RL_MEMBER_IP: 300 },
    body: emptyBody,
    answers: { 200: disconnected },
    errors: [...MEMBER_WRITE, "source_unavailable"],
    duplicate: "safe",
    status: "used",
  },
] as const satisfies readonly RouteEntry[];
