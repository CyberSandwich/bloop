// Federated sign-in (seam: auth; AUTH-24 to AUTH-30): Google and Microsoft over the OAuth core (oauth.ts), and the table
// that links a provider's identity to a member. An identity is (issuer, subject), never an address: the address only
// finds the account or invite an unknown identity may be linked to, and only when the provider says it is verified.
import type { IDToken } from "oauth4webapi";
import type { Config, OidcConfig, OidcProvider } from "../config.ts";
import { newRef } from "../ids.ts";
import type { Db, Statement } from "./db.ts";
import {
  beginAuthorization,
  type Endpoint,
  entraEndpoint,
  issuerFor,
  type OAuthDeps,
  type Pending,
  redeem,
  type SignInError,
} from "./oauth.ts";

const GOOGLE_ISSUER = "https://accounts.google.com";
const MICROSOFT_AUTHORITY = "https://login.microsoftonline.com/common/v2.0";
/** The tenant id Microsoft gives every personal account: it owns the address, so the address is verified. */
const PERSONAL_TENANT = "9188040d-6c67-4b5b-b112-36a304b66dad";

/** Only the identity and the address: no profile, no access to anything of the user's. */
const SCOPE = "openid email";

const redirectUri = (config: Config, provider: OidcProvider): string => `${config.origin}/auth/${provider}/callback`;

function endpointFor(provider: OidcProvider, clients: OidcConfig["clients"]): Endpoint | null {
  const client = clients[provider];
  if (!client) return null;
  if (provider === "microsoft") return entraEndpoint(MICROSOFT_AUTHORITY, client.clientId, client.clientSecret);
  return {
    server: {
      issuer: GOOGLE_ISSUER,
      authorization_endpoint: `${GOOGLE_ISSUER}/o/oauth2/v2/auth`,
      token_endpoint: "https://oauth2.googleapis.com/token",
    },
    clientId: client.clientId,
    clientSecret: client.clientSecret,
    authority: null,
    // Google documents both spellings of its issuer; an identity is keyed by the first (assertedBy).
    altIssuers: ["accounts.google.com"],
  };
}

/** The authorize redirect and the pending sign-in; null while the provider is not set up. */
export async function beginLogin(provider: OidcProvider, oidc: OidcConfig, config: Config, now: number) {
  const ep = endpointFor(provider, oidc.clients);
  // An account chooser each time: a browser signed in to the wrong account must not skip past the choice.
  return ep ? beginAuthorization(ep, redirectUri(config, provider), SCOPE, now, { prompt: "select_account" }) : null;
}

/** What a validated ID token asserts. `verified` is whether the provider vouches that `email` is the user's own. */
export interface Asserted {
  provider: OidcProvider;
  issuer: string;
  subject: string;
  email: string | null;
  verified: boolean;
  hd: string | null;
}

const text = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
/** A claim a provider sends as a boolean or as the string form of one. */
const truthy = (v: unknown): boolean => v === true || v === "true" || v === 1 || v === "1";

/**
 * Google: `email_verified`; `hd` only names a Workspace domain, and is read from the token, never from the request.
 * Microsoft: the `email` claim of a multi-tenant app is not verified (a tenant admin can set any address), so it counts
 * only for a personal account (Microsoft owns the address) or with the `xms_edov` optional claim (AUTH-24).
 */
function assertedBy(provider: OidcProvider, claims: IDToken): Asserted | null {
  const [issuer, subject, email] = [text(claims.iss), text(claims.sub), text(claims.email)];
  if (!issuer || !subject) return null;
  if (provider === "google") {
    return {
      provider,
      issuer: GOOGLE_ISSUER,
      subject,
      email,
      verified: email !== null && truthy(claims.email_verified),
      hd: text(claims.hd),
    };
  }
  const tid = text(claims.tid);
  try {
    if (!tid || issuerFor(MICROSOFT_AUTHORITY, tid) !== issuer) return null;
  } catch {
    return null;
  }
  const verified = email !== null && (tid === PERSONAL_TENANT || truthy(claims.xms_edov));
  return { provider, issuer, subject, email, verified, hd: null };
}

export type FinishedLogin = { ok: true; asserted: Asserted } | { ok: false; error: SignInError };

/** Validates the callback (state, PKCE, nonce, issuer, audience) and reads who the provider says signed in. */
export async function finishLogin(
  provider: OidcProvider,
  oidc: OidcConfig,
  config: Config,
  callback: URL,
  pending: Pending,
  deps: OAuthDeps = {},
): Promise<FinishedLogin> {
  const ep = endpointFor(provider, oidc.clients);
  if (!ep) return { ok: false, error: "exchange" };
  const redeemed = await redeem(ep, callback, pending, redirectUri(config, provider), deps);
  if (!redeemed.ok) return redeemed;
  const asserted = assertedBy(provider, redeemed.claims);
  return asserted ? { ok: true, asserted } : { ok: false, error: "issuer" };
}

/** The member a known identity belongs to, and the address that member signs in with. */
export async function identityOwner(
  db: Db,
  issuer: string,
  subject: string,
): Promise<{ userId: string; emailNorm: string } | null> {
  const row = await db
    .prepare(
      `SELECT u.id, u.email_norm FROM oidc_identity i JOIN app_user u ON u.id = i.user_id
       WHERE i.issuer = ? AND i.subject = ? AND u.tid = 'email'`,
    )
    .bind(issuer, subject)
    .first<{ id: string; email_norm: string }>();
  return row ? { userId: row.id, emailNorm: row.email_norm } : null;
}

/**
 * The insert of a first link, as a batch statement that runs before the session's. A second link of the same identity
 * fails the unique index, so the batch writes nothing (a race between two members, or a replayed code).
 */
export function identityInsert(db: Db, userId: string, a: Asserted, now: number): Statement {
  return db
    .prepare(
      `INSERT INTO oidc_identity (id, provider, issuer, subject, user_id, email_at_link, hd, created_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(newRef(), a.provider, a.issuer, a.subject, userId, a.email, a.hd, now, now);
}

/**
 * Links an identity to a signed-in member (the member's own session and fresh proof are the proof). True when it is
 * linked to this member afterwards, which includes a repeat; false when another member holds it.
 */
export async function linkIdentity(db: Db, userId: string, a: Asserted, now: number): Promise<boolean> {
  const done = await db
    .prepare(
      `INSERT INTO oidc_identity (id, provider, issuer, subject, user_id, email_at_link, hd, created_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (issuer, subject) DO UPDATE SET last_used_at = excluded.last_used_at WHERE oidc_identity.user_id = excluded.user_id`,
    )
    .bind(newRef(), a.provider, a.issuer, a.subject, userId, a.email, a.hd, now, now)
    .run();
  return done.meta.changes === 1;
}

export const touchIdentity = (db: Db, issuer: string, subject: string, now: number): Promise<unknown> =>
  db
    .prepare("UPDATE oidc_identity SET last_used_at = ? WHERE issuer = ? AND subject = ?")
    .bind(now, issuer, subject)
    .run();

export interface Connection {
  id: string;
  provider: OidcProvider;
  email: string | null;
  hd: string | null;
  createdAt: number;
  lastUsedAt: number | null;
}

export async function connectionsOf(db: Db, userId: string): Promise<Connection[]> {
  const { results } = await db
    .prepare(
      `SELECT id, provider, email_at_link, hd, created_at, last_used_at FROM oidc_identity
       WHERE user_id = ? ORDER BY created_at`,
    )
    .bind(userId)
    .all<{
      id: string;
      provider: OidcProvider;
      email_at_link: string | null;
      hd: string | null;
      created_at: number;
      last_used_at: number | null;
    }>();
  return results.map((r) => ({
    id: r.id,
    provider: r.provider,
    email: r.email_at_link,
    hd: r.hd,
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at,
  }));
}

/**
 * Removes one of the member's own links. The member can always still sign in by an emailed code to their address,
 * so no removal leaves them without a way in.
 */
export async function disconnect(db: Db, userId: string, id: string): Promise<boolean> {
  const done = await db.prepare("DELETE FROM oidc_identity WHERE id = ? AND user_id = ?").bind(id, userId).run();
  return done.meta.changes === 1;
}
