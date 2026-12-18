// Helpers every route module shares: configuration, the write checks, the platform rate limit, one
// call into a Screen object. Each handler: config, CSRF checks and Zod for writes (`write`, PAIR-06), rate limit, work.
import { z } from "zod";
import { PUBLIC_ID } from "../auth/sessions.ts";
import { type Config, configFor } from "../config.ts";
import type { Env, RateLimitName } from "../env.ts";
import { bearer, checkWrite, fail, json, readJson } from "../http.ts";
import { hmacHex, parseCredential } from "../ids.ts";
import { network } from "../net.ts";
import { clientIpOrLocal, ipHash, spendLimit } from "../rate-limit.ts";
import type { Handler } from "../router.ts";
import type { Pinned } from "../seams/open-path/lookups.ts";
import type { Result } from "../seams/pairing.ts";
import { screenStub } from "../stubs.ts";

/** A sign-in or reauth challenge's public id, and the six digits mailed for it. */
export const challengeId = z.string().regex(PUBLIC_ID);
export const code = z.string().regex(/^\d{6}$/);

/** The body of a write that takes no input: `{}` or nothing, and no other key. */
export const emptyBody = z.object({}).strict();

export type WithConfig = (
  request: Request,
  env: Env,
  config: Config,
  ctx: ExecutionContext,
) => Response | Promise<Response>;

/** Fails closed with 500 when the configuration is invalid. */
export const withConfig =
  (handler: WithConfig): Handler =>
  (request, env, _match, ctx) => {
    const config = configFor(env);
    if (!config.ok) {
      console.error(`config invalid: ${config.problems.join("; ")}`);
      return fail("internal");
    }
    return handler(request, env, config.config, ctx);
  };

export const respond = <T>(result: Result<T>, status = 200): Response =>
  result.ok ? json(result.value, status) : fail(result.error);

export { ipHash };

/** The same, of the client's network (an IPv6 /64), for caps one host could dodge by rotating addresses. */
export const netHash = (request: Request, config: Config): Promise<string> =>
  hmacHex(config.hashPepper, network(clientIpOrLocal(request)));

/** The platform limit `name` for this request (`spendLimit`): null to go on, else the answer. */
export const limited = (
  env: Env,
  name: RateLimitName,
  request: Request,
  config: Config,
  key?: string,
): Promise<Response | null> => spendLimit(env[name], name, request, config, key);

/** A write route: checks, then the JSON body (4 KiB, or `max` bytes). */
export async function write<T>(
  request: Request,
  config: Config,
  schema: z.ZodType<T>,
  max?: number,
): Promise<{ ok: true; value: T } | { ok: false; response: Response }> {
  const refused = checkWrite(request, config.origin);
  return refused ? { ok: false, response: refused } : readJson(request, schema, max);
}

/** The Screen object a Bearer credential names, with the credential and its ref; null when it is not well formed. */
export function screenFor(request: Request, env: Env) {
  const value = bearer(request);
  const cred = value ? parseCredential(value) : null;
  return value && cred ? { stub: screenStub(env, cred.ref), credential: value, ref: cred.ref } : null;
}

/**
 * The pairing's pin when the phone's cookie holds it (ADR 0015): the cookie user is the pinned one and, when the cookie
 * names a session (`publicId`), the session that claimed, not any session of the same user. Null otherwise.
 */
export async function pinHeld(
  screen: NonNullable<ReturnType<typeof screenFor>>,
  userId: string | null,
  publicId: string | null,
): Promise<Pinned | null> {
  const pinned = await screen.stub.pinnedUser(screen.credential);
  if (!pinned.ok || pinned.value.userId !== userId) return null;
  return publicId !== null && pinned.value.sessionPublicId !== publicId ? null : pinned.value;
}

/** Runs `call` against the Screen object a credential names, or answers 401. */
export async function withScreen<T>(
  request: Request,
  env: Env,
  call: (stub: ReturnType<typeof screenStub>, credential: string) => Promise<Result<T>>,
  ok: (value: T) => Response,
): Promise<Response> {
  const screen = screenFor(request, env);
  if (!screen) return fail("unauthorized");
  const result = await call(screen.stub, screen.credential);
  return result.ok ? ok(result.value) : fail(result.error);
}
