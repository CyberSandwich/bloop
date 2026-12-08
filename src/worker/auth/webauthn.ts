// WebAuthn (seam: auth): the one file that imports `@simplewebauthn/server`. A ceremony is a challenge row, single use,
// five minutes, bound by a Strict binder cookie to the browser that asked (AUTH-12). The expected origin is exactly
// PUBLIC_ORIGIN and the rpID its host: never FILE_ORIGIN, never another local port. Attestation is none, user
// verification is required, ES256 and RS256 only. If the library ever fails on workerd, an ES256-only WebCrypto verifier
// replaces it behind these same functions.
import {
  type AuthenticationResponseJSON,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { z } from "zod";
import { MINUTE_MS } from "../../../public/js/shared/units.js";
import type { Config } from "../config.ts";
import { newRef, newSecret, sha256Hex } from "../ids.ts";
import { BIND_COOKIE, binderCookie, readCookie } from "./cookies.ts";
import { type BatchDb, blob, bytes } from "./db.ts";
import type { StoredPasskey } from "./passkeys.ts";

/** ES256 and RS256: the COSE ids the options offer and the verifier accepts. */
const ALGORITHMS = [-7, -257];
const CHALLENGE_TTL_MS = 5 * MINUTE_MS;

export type Purpose = "signin" | "register" | "reauth";

/** Why a passkey assertion was refused. Only the log carries it: every reason answers `passkey_invalid`. */
export type Refusal =
  | "no_binder"
  | "challenge_unknown"
  | "challenge_expired"
  | "binder_mismatch"
  | "challenge_scope"
  | "unknown_credential"
  | "foreign_credential"
  | "not_member"
  | "challenge_wrong"
  | "origin_mismatch"
  | "rpid_mismatch"
  | "user_not_present"
  | "user_unverified"
  | "counter_regression"
  | "signature_invalid"
  | "malformed";

/** One structured line of two constants: never an id, email, credential id or challenge. */
export function logRefusal(reason: Refusal, purpose: Purpose): void {
  console.log(JSON.stringify({ evt: "passkey_refused", purpose, reason }));
}

/**
 * The library reports each failure only as an Error message. Anchored at the start: some messages embed a string the
 * client chose, which must not pick the label.
 */
const LIBRARY_REASONS: [RegExp, Refusal][] = [
  [/^Unexpected authentication response challenge/, "challenge_wrong"],
  [/^Unexpected response origin/, "origin_mismatch"],
  [/^Unexpected RP ID hash/, "rpid_mismatch"],
  [/^User not present/, "user_not_present"],
  [/^User verification required/, "user_unverified"],
  [/^Response counter value/, "counter_regression"],
];

const b64 = z.string().min(1).max(2048);
/** What the browser posts (`credential.toJSON()`): shape-checked here, verified by the library. */
export const credentialShape = z.object({
  id: z.string().min(1).max(1400),
  rawId: z.string().min(1).max(1400),
  type: z.literal("public-key"),
  authenticatorAttachment: z.string().max(40).optional(),
  clientExtensionResults: z.record(z.string(), z.unknown()).default({}),
  response: z
    .object({
      clientDataJSON: b64,
      attestationObject: b64.optional(),
      authenticatorData: b64.optional(),
      signature: b64.optional(),
      userHandle: z.string().max(2048).nullish(),
      transports: z.array(z.string().max(30)).max(10).optional(),
    })
    .passthrough(),
});
export type Credential = z.infer<typeof credentialShape>;

const rpIdOf = (config: Pick<Config, "origin">): string => new URL(config.origin).hostname;

/** The row and the binder cookie of a new ceremony; `cookie` goes on the options response. */
async function remember(
  db: BatchDb,
  purpose: Purpose,
  userId: string | null,
  challenge: string,
  now: number,
): Promise<{ challengeId: string; cookie: string }> {
  const binder = newSecret();
  const challengeId = newRef();
  await db.batch([
    db.prepare("DELETE FROM auth_challenge WHERE expires_at <= ?").bind(now),
    db
      .prepare(
        "INSERT INTO auth_challenge (id, challenge, purpose, user_id, binder_hash, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .bind(challengeId, challenge, purpose, userId, await sha256Hex(binder), now + CHALLENGE_TTL_MS),
  ]);
  return { challengeId, cookie: binderCookie(binder) };
}

export interface Ceremony {
  options: unknown;
  challengeId: string;
  cookie: string;
}

export async function registrationCeremony(
  db: BatchDb,
  config: Config,
  user: { id: string; name: string },
  existing: StoredPasskey[],
  now: number,
): Promise<Ceremony> {
  const options = await generateRegistrationOptions({
    rpName: "bloop",
    rpID: rpIdOf(config),
    userName: user.name,
    userID: Uint8Array.from(new TextEncoder().encode(user.id)),
    attestationType: "none",
    excludeCredentials: existing.map((p) => ({ id: p.id, ...(p.transports ? { transports: p.transports } : {}) })),
    authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
    supportedAlgorithmIDs: ALGORITHMS,
  });
  return { options, ...(await remember(db, "register", user.id, options.challenge, now)) };
}

/** Sign-in is discoverable (no list); reauth names the member's own credentials. */
export async function assertionCeremony(
  db: BatchDb,
  config: Config,
  who: { purpose: "signin" } | { purpose: "reauth"; userId: string; credentials: StoredPasskey[] },
  now: number,
): Promise<Ceremony> {
  const options = await generateAuthenticationOptions({
    rpID: rpIdOf(config),
    userVerification: "required",
    ...(who.purpose === "reauth"
      ? {
          allowCredentials: who.credentials.map((p) => ({
            id: p.id,
            ...(p.transports ? { transports: p.transports } : {}),
          })),
        }
      : {}),
  });
  const userId = who.purpose === "reauth" ? who.userId : null;
  return { options, ...(await remember(db, who.purpose, userId, options.challenge, now)) };
}

/**
 * Deletes and returns the challenge in one statement: single use, right purpose, right user, right browser, not
 * expired. Null for every other case, which the route answers as `passkey_invalid`; the log says which.
 */
export async function consumeChallenge(
  db: BatchDb,
  request: Request,
  c: { id: string; purpose: Purpose; userId: string | null },
  now: number,
): Promise<string | null> {
  const binder = readCookie(request, BIND_COOKIE);
  if (!binder) return refused("no_binder", c.purpose);
  const binderHash = await sha256Hex(binder);
  const row = await db
    .prepare(
      `DELETE FROM auth_challenge WHERE id = ? AND purpose = ? AND user_id IS ? AND binder_hash = ? AND expires_at > ?
       RETURNING challenge`,
    )
    .bind(c.id, c.purpose, c.userId, binderHash, now)
    .first<{ challenge: string }>();
  if (row) return row.challenge;
  // A refused attempt deletes nothing, so the row is still there to explain itself.
  const why = await db
    .prepare("SELECT binder_hash, expires_at FROM auth_challenge WHERE id = ?")
    .bind(c.id)
    .first<{ binder_hash: string; expires_at: number }>();
  if (!why) return refused("challenge_unknown", c.purpose);
  if (why.expires_at <= now) return refused("challenge_expired", c.purpose);
  return refused(why.binder_hash === binderHash ? "challenge_scope" : "binder_mismatch", c.purpose);
}

function refused(reason: Refusal, purpose: Purpose): null {
  logRefusal(reason, purpose);
  return null;
}

export interface Registered {
  id: string;
  publicKey: ArrayBuffer;
  counter: number;
  transports: string[] | null;
  aaguid: string;
  backedUp: boolean;
}

export async function verifyRegistration(
  config: Config,
  challenge: string,
  credential: Credential,
): Promise<Registered | null> {
  try {
    const result = await verifyRegistrationResponse({
      response: credential as unknown as RegistrationResponseJSON,
      expectedChallenge: challenge,
      expectedOrigin: config.origin,
      expectedRPID: rpIdOf(config),
      requireUserPresence: true,
      requireUserVerification: true,
      supportedAlgorithmIDs: ALGORITHMS,
    });
    if (!result.verified) return null;
    const { credential: made, aaguid, credentialBackedUp } = result.registrationInfo;
    return {
      id: made.id,
      publicKey: blob(made.publicKey),
      counter: made.counter,
      transports: credential.response.transports ?? null,
      aaguid,
      backedUp: credentialBackedUp,
    };
  } catch {
    return null;
  }
}

/** The new counter and backup state when `credential` signed `challenge` for this origin with user verification. */
export async function verifyAssertion(
  config: Config,
  challenge: string,
  credential: Credential,
  stored: StoredPasskey,
  purpose: "signin" | "reauth",
): Promise<{ counter: number; backedUp: boolean } | null> {
  try {
    const result = await verifyAuthenticationResponse({
      response: credential as unknown as AuthenticationResponseJSON,
      expectedChallenge: challenge,
      expectedOrigin: config.origin,
      expectedRPID: rpIdOf(config),
      requireUserVerification: true,
      credential: {
        id: stored.id,
        publicKey: bytes(stored.publicKey),
        counter: stored.signCount,
        ...(stored.transports ? { transports: stored.transports } : {}),
      },
    });
    return result.verified
      ? { counter: result.authenticationInfo.newCounter, backedUp: result.authenticationInfo.credentialBackedUp }
      : refused("signature_invalid", purpose);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    return refused(LIBRARY_REASONS.find(([pattern]) => pattern.test(message))?.[1] ?? "malformed", purpose);
  }
}
