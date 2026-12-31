// What every /api/library route shares (seam: library): the member front (origin and JSON checks, the per-IP meter, the
// session, the member's own limits) and the Idempotency-Key wrapper.
// The routes themselves are routes/library.ts (reads), library-write.ts and library-links.ts.

import { emptyBody } from "../../shared/contract/requests.ts";
import { type Config, sameConfig } from "../config.ts";
import type { Env } from "../env.ts";
import { checkWrite, fail, json } from "../http.ts";
import { idemError, idempotency } from "../idem.ts";
import { newRef } from "../ids.ts";
import { type Batch, liveFolder } from "../library/folders.ts";
import type { Member, Resolved } from "../library/member.ts";
import { resolveMember } from "../library/member.ts";
import type { Space } from "../library/place.ts";
import { libDbOf } from "../library/store.ts";
import { keepPublic } from "../public/keep.ts";
import type { Saved } from "../public/save.ts";
import { pagesFor } from "../public/site.ts";
import { switchesNow } from "../settings.ts";
import { spendWithSettings } from "../spend/guard.ts";
import { countRows, rowsWait } from "../spend/rows.ts";
import { userLibraryStub } from "../stubs.ts";
import { limited, withConfig } from "./common.ts";

export { emptyBody as empty };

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

/** The library's own among all the switches in force (`effectiveAll`). */
export const switchesIn = (all: Awaited<ReturnType<typeof switchesNow>>): Switches => ({
  uploads: all.uploads as SwitchValue,
  previews: all.previews as SwitchValue,
  export: all.export as SwitchValue,
});

export const defaultDeps: LibraryDeps = {
  resolve: (request, env, config) => resolveMember(request, env, config),
  switches: async (env) => switchesIn(await switchesNow(env)),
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
/**
 * `write` adds the Origin and JSON checks, and waits when the account has written its database rows for the day. `act` is
 * a write that the day's rows never hold back: it starts or ends something live, or asks for itself.
 */
type Kind = "read" | "write" | "act";

/**
 * The space a new item goes to: its folder's, or at a top the one asked for. Null for the page's while the member has no
 * page to fill: the route then answers `not_found`. A folder that is not there is the write's own to refuse.
 */
export async function placeFor(
  ctx: Ctx,
  folderId: string | null,
  asked: Space | undefined,
): Promise<{ space: Space } | null> {
  const folder = folderId === null ? null : await liveFolder(libDbOf(ctx.env.DB), ctx.member.userId, folderId);
  const space = folderId === null ? (asked ?? null) : (folder?.space ?? null);
  return space === null || (await pagesFor(ctx.env, ctx.member.userId)) ? { space } : null;
}

/** A rename reaches the member's live sessions behind the answer; the library has the name whether they hear of it or not. */
export const tellRename = ({ env, member, execution }: Ctx, id: string): void =>
  execution.waitUntil(
    userLibraryStub(env, member.userId)
      .nameChanged(member.userId, id)
      .catch(() => console.error(JSON.stringify({ evt: "rename_untold" }))),
  );

/** The front of every route: config, the request checks, the member, then the platform limit. */
export const memberFront =
  (deps: LibraryDeps) =>
  (handler: Handler, kind: Kind) =>
  (request: Request, env: Env, match: URLPatternResult, execution: ExecutionContext): Promise<Response> | Response =>
    withConfig(async (req, e, config, execution) => {
      const refused = kind === "read" ? null : checkWrite(req, config.origin);
      if (refused) return refused;
      const now = deps.now();
      // The coarse per-IP meter comes before the first session read (AUTH-19).
      const flood = await limited(e, "RL_MEMBER_IP", req, config);
      if (flood) return flood;
      const who = await deps.resolve(req, e, config, now);
      if (!who.ok) return who.response;
      const tooMany = await limited(e, "RL_LIBRARY", req, config, who.member.userId);
      if (tooMany) return tooMany;
      const { member } = who;
      if (kind === "read") return handler({ request: req, execution, env: e, config, member, now }, match);
      const spend = await spendWithSettings(e);
      const wait = kind === "write" ? await rowsWait(spend, member.userId) : null;
      if (wait !== null) return fail("rate_limited", undefined, wait);
      const { db, written } = countRows(e.DB);
      const counted = sameConfig(e, { ...e, DB: db });
      const work = async () => {
        try {
          const answer = await handler({ request: req, execution, env: counted, config, member, now }, match);
          // Before the answer: what the member took away is off their public page once they read that it is done.
          if (answer.ok) await keepPublic(counted, member.userId, execution);
          return answer;
        } finally {
          const rows = written();
          if (rows > 0) execution.waitUntil(spend.record("library_rows", rows, member.userId));
        }
      };
      // Left to the runtime too, so a caller that drops does not leave its rows uncounted.
      const done = work();
      execution.waitUntil(done.catch(() => {}));
      return done;
    })(request, env, match, execution);

/**
 * A call over many ids answers each one: `{done, refused: [{id, code}]}`. Some landed: 200 (or `ok`). None did: the
 * first refusal's status and `code`, so a client that reads only the status still sees a refusal.
 */
export function batchAnswer(b: Batch | Saved, extra: object = {}, ok = 200): Response {
  const first = b.refused[0];
  const status = b.done.length === 0 && first ? fail(first.code).status : ok;
  return json({ ...(status === ok ? {} : { code: first?.code }), ...b, ...extra }, status);
}

/**
 * A keyed call holds its key this long past its last renewal, three of which fit: a working call of any length keeps
 * it, and a dead one lets its twin go ahead after at most this.
 */
const CLAIM_MS = 10_000;
const CLAIM_POLL_MS = 100;
/** Before each try to store an answer: a restart of the member's object, or a lost connection, is over in a moment. */
const STORE_AFTER_MS = [0, 200, 1000];

/**
 * `work` once per Idempotency-Key (ADR 0017, through idem.ts; the Durable Object keeps the answer for a day): the same
 * key and body again answer the first request's reply without doing the work. A refusal is not kept, so its retry is
 * judged afresh. Of two requests of one key at once the second waits for the first. The work is also left to the
 * runtime, so a caller that drops does not end it. Done work is answered as done even where nothing could be stored of
 * it: an error would have the caller do it again.
 */
export async function once(
  ctx: Ctx,
  scope: string,
  bodyText: string,
  work: () => Promise<Response>,
  claimMs: number = CLAIM_MS,
): Promise<Response> {
  const answer = keyed(ctx, scope, bodyText, work, claimMs);
  ctx.execution.waitUntil(answer.catch(() => {}));
  return answer;
}

async function keyed(
  ctx: Ctx,
  scope: string,
  bodyText: string,
  work: () => Promise<Response>,
  claimMs: number,
): Promise<Response> {
  // A new stub for each call: after a restart of the object the old one fails every later call.
  const library = () => userLibraryStub(ctx.env, ctx.member.userId);
  const holder = newRef();
  let claimed: string | null = null;
  let renewing: ReturnType<typeof setInterval> | null = null;
  let stored = true;
  try {
    const idem = await idempotency<string>(
      ctx.request,
      bodyText,
      ctx.member.userId,
      {
        // The claim comes before the read, so a twin reads only once the first has stored its answer or given up.
        find: async (_owner, keyHash) => {
          const name = `${scope}:${keyHash}`;
          const claim = () => library().claim(name, holder, claimMs);
          try {
            while (!(await claim())) {
              await new Promise((resolve) => setTimeout(resolve, CLAIM_POLL_MS));
            }
            claimed = name;
            // A renewal that fails leaves the claim to lapse, which is what a dead call does.
            renewing = setInterval(() => void claim().catch(() => {}), claimMs / 3);
          } catch (e) {
            // For up to 300 s after a deploy an awake object runs the code before it.
            if (!(e instanceof Error && e.message.includes("does not implement"))) throw e;
          }
          const hit = await library().idemGet(name);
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
      const store = () => library().idemPut(`${scope}:${idem.keyHash}`, idem.bodyHash, JSON.stringify(first));
      stored = await STORE_AFTER_MS.reduce(async (before, wait) => {
        if (await before) return true;
        await new Promise((resolve) => setTimeout(resolve, wait));
        return store().then(
          () => true,
          () => false,
        );
      }, Promise.resolve(false));
    }
    return answer;
  } finally {
    clearInterval(renewing);
    // With no answer stored a twin would do the work again at once: the claim then runs out by itself, as one whose
    // release is lost.
    if (claimed !== null && stored)
      await library()
        .release(claimed, holder)
        .catch(() => {});
  }
}

/** Where preview links point: the file origin, which keeps a served file out of the app's own origin (LIB-05). Without one
 * no link is minted; only the test harness may fall back to the app's origin. */
export const fileBase = (config: Config): string | null =>
  config.library.fileOrigin ?? (config.testTiming ? config.origin : null);

/** A token expires on a boundary of this, so the list answer (and its ETag) holds still between refreshes. */
export { PICTURE_MS as TOKEN_STEP_MS } from "../../../public/js/shared/units.js";
