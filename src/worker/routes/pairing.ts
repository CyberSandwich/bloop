// Pairing routes (architecture section 6). Each handler: config, then the CSRF checks for writes
// (PAIR-06), then the platform rate limit, then Zod on the body, then one call into a Durable Object.

import { pairCode } from "../../../public/js/shared/codes.js";
import { claimBody, createBody } from "../../shared/contract/requests.ts";
import type { Config } from "../config.ts";
import type { Env } from "../env.ts";
import { checkOrigin, checkWrite, fail, json, readJson } from "../http.ts";
import { idemError, idempotency } from "../idem.ts";
import { newRef } from "../ids.ts";
import { type Route, route } from "../router.ts";
import { type GuestPolicy, policyInForce } from "../seams/guest-drop/index.ts";
import { claimOwner } from "../seams/pairing/idem.ts";
import type { GuestRefusal, Result } from "../seams/pairing.ts";
import { switchesNow } from "../settings.ts";
import { phoneIdentity } from "../source-access.ts";
import { refusal } from "../spend/client.ts";
import { spendWithSettings } from "../spend/guard.ts";
import { directoryStub, screenStub } from "../stubs.ts";
import { emptyBody, ipHash, limited, netHash, respond, withConfig, withScreen, write } from "./common.ts";

const REF = /^[A-Za-z0-9_-]{22}$/;
/** The screen's page says in its address that it can draw modules: a page from before them says nothing. */
const drawsModules = (request: Request): boolean => new URL(request.url).searchParams.get("modules") === "1";

/**
 * The demo and the guest policy in force: the stricter of each var and its switch. DEMO_ENABLED=false or
 * GUEST_DROP=off stops either, whatever its switch says.
 */
async function inForce(env: Env, config: Config): Promise<{ demo: boolean; guestDrop: GuestPolicy }> {
  const switches = await switchesNow(env);
  return {
    demo: config.demoEnabled && switches.demo === "on",
    guestDrop: policyInForce(config.guestDrop, switches.guest_drop),
  };
}

/**
 * What the guest drop answers a guest claim on a live code, so the Directory refuses it unrouted (PAIR-15); null when
 * it admits one. A claim carries no pass, so a pass policy refuses every guest claim here, as the Screen would.
 */
const guestRefusal = (policy: GuestPolicy): GuestRefusal | null =>
  policy === "off" ? "drop_disabled" : policy === "pass" ? "pass_required" : null;

/**
 * WebSocket upgrade: the Origin must be ours; the credential is the first frame, so the URL carries only the ref.
 * `RL_UPGRADE`, its own binding so reconnects never spend a tap's, is spent per screen and network (an IPv6 /48, as
 * the Screen object's pending cap counts) before the Screen object is reached (PAIR-10).
 */
async function upgrade(request: Request, env: Env, config: Config): Promise<Response> {
  const refused = checkOrigin(request, config.origin);
  if (refused) return refused;
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return fail("bad_request");
  const ref = new URL(request.url).searchParams.get("ref") ?? "";
  if (!REF.test(ref)) return fail("bad_request");
  const tooMany = await limited(env, "RL_UPGRADE", request, config, `${ref}.${await netHash(request, config)}`);
  if (tooMany) return tooMany;
  return screenStub(env, ref).fetch(request);
}

/** A write with no body that acts on the Screen object the caller's credential names. */
const bodyless = <T>(
  path: string,
  call: (stub: ReturnType<typeof screenStub>, credential: string) => Promise<Result<T>>,
  ok: (view: T) => Response = (view) => json(view),
): Route =>
  route(
    ["POST"],
    path,
    "api",
    withConfig(async (request, env, config) => {
      const refused = checkWrite(request, config.origin) ?? (await limited(env, "RL_PAIRING", request, config));
      if (refused) return refused;
      const body = await readJson(request, emptyBody);
      return body.ok ? withScreen(request, env, call, ok) : body.response;
    }),
  );

export const pairingRoutes: readonly Route[] = [
  route(
    ["POST"],
    "/api/screens",
    "api",
    withConfig(async (request, env, config) => {
      const body = await write(request, config, createBody);
      if (!body.ok) return body.response;
      const demo = body.value.mode === "demo";
      const tooMany = await limited(env, demo ? "RL_DEMO_CREATE" : "RL_CREATE", request, config);
      if (tooMany) return tooMany;
      if (demo && !(await inForce(env, config)).demo) return fail("not_found");
      // The minute's count lets a building start at once; the hour's keeps one network to what it could always open.
      if (!demo) {
        const hour = await (await spendWithSettings(env)).take("screen_create", 1, await netHash(request, config));
        if (!hour.ok && hour.reason === "cap_hit") return fail("rate_limited", undefined, hour.retryAfterSeconds);
      }
      const screenRef = newRef();
      // The cap is the last check, so a refused create leaves nothing behind.
      if (demo) {
        const net = await (await spendWithSettings(env)).take("demo_network", 1, await netHash(request, config));
        if (!net.ok && net.reason === "cap_hit") return fail("rate_limited", undefined, net.retryAfterSeconds);
        const { demoHoldMs, demoMaxConcurrent, demoMaxPerIp } = config;
        const held = await directoryStub(env).demoReserve(
          screenRef,
          await netHash(request, config),
          demoHoldMs,
          demoMaxConcurrent,
          demoMaxPerIp,
        );
        if (!held) return fail("rate_limited");
        const taken = await (await spendWithSettings(env)).take("demo_session", 1);
        if (!taken.ok) {
          await directoryStub(env).demoRelease(screenRef);
          const { code, retryAfterSeconds } = refusal(taken);
          return fail(code, undefined, retryAfterSeconds);
        }
      }
      const created = await screenStub(env, screenRef).create({
        screenRef,
        mode: body.value.mode,
        roomId: null,
      });
      if (!created.ok) return respond(created);
      return json({ ...created.value, fo: demo ? null : config.library.fileOrigin }, 201);
    }),
  ),

  route(["GET"], "/api/screen/ws", "api", withConfig(upgrade)),

  route(
    ["GET"],
    "/api/screen/state",
    "api",
    withConfig(async (request, env, config) => {
      const tooMany = await limited(env, "RL_PAIRING", request, config);
      if (tooMany) return tooMany;
      const ip = await ipHash(request, config);
      return withScreen(
        request,
        env,
        (stub, sid) => stub.screenView(sid, ip, drawsModules(request)),
        (view) => json(view),
      );
    }),
  ),

  bodyless("/api/screen/restart", (stub, sid) => stub.restart(sid)),

  // Clears the lectern browser's storage even if the page script was tampered with (RES-01).
  bodyless(
    "/api/screen/end",
    (stub, sid) => stub.endFromScreen(sid),
    (view) => json(view, 200, { "Clear-Site-Data": '"storage"' }),
  ),

  route(
    ["POST"],
    "/api/claim",
    "api",
    withConfig(async (request, env, config) => {
      // The CSRF checks and the per-IP limit before the body is read, so a refused request costs no read.
      const refused = checkWrite(request, config.origin) ?? (await limited(env, "RL_CLAIM", request, config));
      if (refused) return refused;
      const body = await readJson(request, claimBody);
      if (!body.ok) return body.response;
      const code = pairCode(body.value.code);
      if (!code) return fail("code_malformed");
      const kind = body.value.kind ?? "owner";
      // The cookie first, so a signed-out owner never spends a live code (PAIR-15).
      // The mock source stands in for an account with no cookie; every other source needs the sign-in.
      const phone = config.fileSource === "mock" ? null : await phoneIdentity(request, env, config);
      const userId = phone?.userId ?? null;
      const signedIn = phone !== null || config.fileSource === "mock";
      const allowed = await inForce(env, config);
      const who = { kind, signedIn, account: userId, guestRefusal: guestRefusal(allowed.guestDrop) };
      const found = await directoryStub(env).lookup(code, await netHash(request, config), Date.now(), who);
      if (!found.ok) return fail(found.error);
      if (found.demo && !allowed.demo) return fail("not_found");
      const screen = screenStub(env, found.screenRef);
      // A replay answers the first claim, so a lost answer never reads as `code_taken` (REL-14). Routing a code
      // spends nothing, so the replay is read after the lookup that names its screen, and before the demo limit.
      const owner = await claimOwner(config.hashPepper, userId, request.headers.get("X-Bloop-Nonce"));
      const idem =
        owner === null
          ? ({ kind: "off" } as const)
          : await idempotency(request, body.text, owner, {
              find: (o, keyHash, since) => screen.idemFind(o, keyHash, since),
            });
      if (idem.kind === "bad" || idem.kind === "conflict") return fail(idemError(idem));
      if (idem.kind === "replay") return json(idem.stored);
      if (found.demo) {
        const slow = await limited(env, "RL_DEMO_CLAIM", request, config);
        if (slow) return slow;
      }
      // Someone with no account: counted for their network and charged to the month's share. A member's claim never
      // is, so guests cannot stop it.
      if (userId === null && (kind === "guest" || found.demo)) {
        const spend = await spendWithSettings(env);
        const taken = await spend.take("guest_claim", 1, await netHash(request, config));
        if (!taken.ok && taken.reason === "cap_hit") {
          // The guests' month is spent: no wait of minutes helps, so it reads as what it is.
          const month = taken.meter === "stranger_spend" && taken.period === "month";
          return fail(month ? "guests_paused" : "rate_limited", undefined, taken.retryAfterSeconds);
        }
      }
      const claimed = await screen.claim(
        code,
        { kind, userId, phoneSession: phone?.sessionPublicId ?? null, passHash: null },
        idem.kind === "fresh" && owner !== null ? { owner, keyHash: idem.keyHash, bodyHash: idem.bodyHash } : undefined,
      );
      return respond(claimed);
    }),
  ),

  route(["GET"], "/api/pair/ws", "api", withConfig(upgrade)),

  route(
    ["GET"],
    "/api/pair/state",
    "api",
    withConfig(
      async (request, env, config) =>
        (await limited(env, "RL_PAIRING", request, config)) ??
        withScreen(
          request,
          env,
          (stub, pid) => stub.phoneView(pid),
          (view) => json(view),
        ),
    ),
  ),

  bodyless("/api/cancel", (stub, pid) => stub.cancel(pid)),

  bodyless("/api/end", (stub, pid) => stub.endFromPhone(pid)),
];
