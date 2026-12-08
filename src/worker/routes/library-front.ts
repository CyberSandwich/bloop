// What every /api/library route shares (seam: library): the member front (origin and JSON checks, the per-IP meter, the
// session, the member's own limit, then the live-change frame after an accepted write) and the Idempotency-Key wrapper.
// The routes themselves are routes/library.ts (reads), library-write.ts and library-links.ts.
import { z } from "zod";
import type { Config } from "../config.ts";
import type { Env } from "../env.ts";
import { checkOrigin, checkWrite, fail, json } from "../http.ts";
import { idemError, idempotency } from "../idem.ts";
import type { Member, Resolved } from "../library/member.ts";
import { resolveMember } from "../library/member.ts";
import { ID_MAX_CHARS } from "../library/store.ts";
import { readSettings } from "../settings.ts";
import { effectiveAll } from "../spend/switches.ts";
import { tellChanged, userLibraryStub } from "../stubs.ts";
import { limited, withConfig } from "./common.ts";

export const ID = z.string().min(1).max(ID_MAX_CHARS);
export const empty = z.strictObject({});

/** A switch's value in force: `on`, `readonly` (reads work, writes stop) or `off`. G's registry decides it. */
type SwitchValue = "on" | "readonly" | "off";
export interface Switches {
  uploads: SwitchValue;
  previews: SwitchValue;
  export: SwitchValue;
}

export interface LibraryDeps {
  resolve(request: Request, env: Env, config: Config, now: number): Promise<Resolved>;
  switches(env: Env): Promise<Switches>;
  now(): number;
}

/** The switches in force: the deploy-time vars and the `setting` rows, the stricter of each. */
async function switchesOf(env: Env): Promise<Switches> {
  const all = effectiveAll(env as unknown as Record<string, unknown>, await readSettings(env));
  return {
    uploads: all.uploads as SwitchValue,
    previews: all.previews as SwitchValue,
    export: all.export as SwitchValue,
  };
}

export const defaultDeps: LibraryDeps = {
  resolve: (request, env, config) => resolveMember(request, env, config),
  switches: switchesOf,
  now: Date.now,
};

export interface Ctx {
  request: Request;
  execution: Pick<ExecutionContext, "waitUntil">;
  env: Env;
  config: Config;
  member: Member;
  now: number;
}

export type Handler = (ctx: Ctx, match: URLPatternResult) => Response | Promise<Response>;
/** `write` adds the Origin and JSON checks; `upgrade` checks the Origin alone, before any session work. */
type Kind = "read" | "write" | "upgrade";

/** The front of every route: config, the request checks, the member, then the platform limit. */
export const memberFront =
  (deps: LibraryDeps) =>
  (handler: Handler, kind: Kind) =>
  (request: Request, env: Env, match: URLPatternResult, execution: ExecutionContext): Promise<Response> | Response =>
    withConfig(async (req, e, config, execution) => {
      const refused =
        kind === "write" ? checkWrite(req, config.origin) : kind === "upgrade" ? checkOrigin(req, config.origin) : null;
      if (refused) return refused;
      const now = deps.now();
      // The coarse per-IP meter comes before the first session read (AUTH-19).
      const flood = await limited(e, "RL_MEMBER_IP", req, config);
      if (flood) return flood;
      const who = await deps.resolve(req, e, config, now);
      if (!who.ok) return who.response;
      const tooMany = await limited(e, "RL_LIBRARY", req, config, who.member.userId);
      if (tooMany) return tooMany;
      const answer = await handler({ request: req, execution, env: e, config, member: who.member, now }, match);
      // The one seam of live changes: an accepted write tells the user's other open pages; a refusal changed nothing.
      if (kind === "write" && answer.ok) execution.waitUntil(tellChanged(e, who.member.userId));
      return answer;
    })(request, env, match, execution);

/**
 * `work` once per Idempotency-Key (ADR 0017, through idem.ts; the Durable Object keeps the answer for a day): the same
 * key and body again answer the first request's reply without doing the work. A refusal is not kept, so its retry is
 * judged afresh. Two requests of one key in flight at once are not told apart.
 */
export async function once(
  ctx: Ctx,
  scope: string,
  bodyText: string,
  work: () => Promise<Response>,
): Promise<Response> {
  const stub = userLibraryStub(ctx.env, ctx.member.userId);
  const idem = await idempotency<string>(
    ctx.request,
    bodyText,
    ctx.member.userId,
    {
      find: async (_owner, keyHash) => {
        const hit = await stub.idemGet(`${scope}:${keyHash}`);
        return hit ? { bodyHash: hit.bodyHash, stored: hit.answer } : null;
      },
    },
    ctx.now,
  );
  if (idem.kind === "bad" || idem.kind === "conflict") return fail(idemError(idem));
  if (idem.kind === "replay") {
    const first = JSON.parse(idem.stored) as { status: number; body: object };
    return json(first.body, first.status);
  }
  const answer = await work();
  if (idem.kind === "fresh" && answer.ok) {
    const first = { status: answer.status, body: await answer.clone().json() };
    await stub.idemPut(`${scope}:${idem.keyHash}`, idem.bodyHash, JSON.stringify(first));
  }
  return answer;
}

/** Where preview links point: the file origin, which keeps a served file out of the app's own origin (LIB-05). Without one
 * no link is minted; only the test harness may fall back to the app's origin. */
export const fileBase = (config: Config): string | null =>
  config.library.fileOrigin ?? (config.testTiming ? config.origin : null);

/** A token expires on a 150 s boundary, so the list answer (and its ETag) holds still between refreshes. */
export const TOKEN_STEP_MS = 150_000;
