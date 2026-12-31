// Accounts, sign-in, invites, email and the admin and test address lists (ADRs 0013, 0014, 0026).
import { z } from "zod";
import { int, optional } from "./core.ts";

export const accountVars = {
  ACCOUNT_DELETE_GRACE_DAYS: int(1, 90)
    .default(7)
    .describe("A requested account deletion can be cancelled for this long, then the purge runs."),
  INACTIVE_DAYS: int(30, 3650).default(365).describe("An account unused this long gets the inactivity warning."),
  INACTIVE_GRACE_DAYS: int(1, 365).default(30).describe("An inactive account is deleted this long after its warning."),
  INVITE_TTL_DAYS: int(1, 30).default(7).describe("An invite link works this long."),
  PREVIEW_INVITE_CAP: int(1, 1000)
    .default(10)
    .describe(
      "Open invites plus members may not exceed this in total: invites in preview (AUTH-21), sign-up in any mode (AUTH-31).",
    ),
  EMAIL_CODE_TTL_SECONDS: int(60, 3600).default(600).describe("An emailed code works this long."),
  REAUTH_SECONDS: int(30, 3600)
    .default(300)
    .describe("A fresh proof (code or passkey) unlocks sensitive account actions this long."),
  EMAIL_FROM: z.email().default("hi@bloop.here").describe("The sender of every bloop email."),
  TURNSTILE_SITE_KEY: optional(z.string().min(1)).describe(
    "The public Turnstile widget key; unset means the widget is not rendered.",
  ),
  DEV_MAILBOX: z
    .enum(["0", "1"])
    .default("0")
    .describe(
      "Test only. 1 keeps outgoing mail in memory and serves it at GET /api/dev/mailbox; refused unless PUBLIC_ORIGIN is a local address.",
    ),
  CODE_PEPPER: optional(z.string().min(32)).describe(
    "Secret. 32 random bytes that key the email-code MACs and the known-device cookie; at least 32 characters.",
  ),
  TURNSTILE_SECRET_KEY: optional(z.string().min(1)).describe("Secret. Turnstile server key for siteverify."),
  TALLY_SIGNING_SECRET: optional(z.string().min(1)).describe(
    "Secret. Signs the Tally waitlist webhook; the webhook fails closed while it is unset.",
  ),
  ADMIN_EMAILS: optional(z.string()).describe(
    "Secret. Comma-separated addresses that hold the admin role, checked per request (ADR 0014). An entry that does not normalize admits nobody.",
  ),
  TEST_EMAILS: optional(z.string()).describe(
    "Secret. Comma-separated test addresses: the only invitees and sign-ins in preview mode (ADR 0026).",
  ),
  OIDC_GOOGLE_CLIENT_ID: optional(z.string().min(1)).describe(
    "Secret. The Google OAuth client id of Continue with Google; the button shows only while this and its secret are set.",
  ),
  OIDC_GOOGLE_CLIENT_SECRET: optional(z.string().min(1)).describe("Secret. The Google OAuth client's secret."),
  OIDC_MICROSOFT_CLIENT_ID: optional(z.string().min(1)).describe(
    "Secret. The Entra app (sign-in only, any directory and personal accounts) of Continue with Microsoft.",
  ),
  OIDC_MICROSOFT_CLIENT_SECRET: optional(z.string().min(1)).describe("Secret. The Entra sign-in app's client secret."),
};

/** Each provider's client id and secret variables. Set a provider's pair only once the privacy notice, the terms, the
 * Security page and the account export cover that log-in. */
export const OIDC_VARS = {
  google: ["OIDC_GOOGLE_CLIENT_ID", "OIDC_GOOGLE_CLIENT_SECRET"],
  microsoft: ["OIDC_MICROSOFT_CLIENT_ID", "OIDC_MICROSOFT_CLIENT_SECRET"],
} as const;
export type OidcProvider = keyof typeof OIDC_VARS;

/** The sign-in providers that are set up; the cookie key (COOKIE_KEY) seals their state. Null while none is. */
export interface OidcConfig {
  cookieKey: string;
  clients: Partial<Record<OidcProvider, { clientId: string; clientSecret: string }>>;
}

/** Account and sign-in settings (ADRs 0013, 0014, 0026). */
export interface AccountConfig {
  inactiveDays: number;
  inactiveGraceDays: number;
  deleteGraceDays: number;
  inviteTtlDays: number;
  previewInviteCap: number;
  codeTtlSeconds: number;
  reauthSeconds: number;
  emailFrom: string;
  turnstileSiteKey: string | null;
  /** Normalized, so a lookup is `.has(emailNorm)`. */
  adminEmails: ReadonlySet<string>;
  testEmails: ReadonlySet<string>;
  devMailbox: boolean;
  oidc: OidcConfig | null;
}
