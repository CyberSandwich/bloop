// Save to Library (seam: library): copies of what somebody's public page shows (public/save.ts), at the top of the
// member's library. For every member while pages are open, also where only an admin has one: a page that can be read can
// be saved from.
import { saveBody } from "../../shared/contract/requests-public.ts";
import { fail, readJson } from "../http.ts";
import { savePublished } from "../public/save.ts";
import { openSetup, whileOn } from "../public/site.ts";
import { type Route, route } from "../router.ts";
import { refusal, shared } from "../spend/client.ts";
import { spendWithSettings } from "../spend/guard.ts";
import { convertWhenReady } from "../uploads/convert-ready.ts";
import { batchAnswer, defaultDeps, type Handler, memberFront, once } from "./library-front.ts";

/** Every id a page can have, 25 characters each. */
const SAVE_BODY_BYTES = 16 * 1024;

const save: Handler = async (ctx) => {
  const parsed = await readJson(ctx.request, saveBody, SAVE_BODY_BYTES);
  if (!parsed.ok) return parsed.response;
  const { userId } = ctx.member;
  // Before the replay key: while pages are off nothing is written.
  const setup = await openSetup(ctx.env);
  if (!setup) return fail("not_found");
  return once(ctx, "save", parsed.text, async () => {
    const meter = shared(await spendWithSettings(ctx.env), userId);
    const saved = await savePublished(
      {
        setup,
        userId,
        now: ctx.now,
        limits: ctx.config.library,
        // The manifest and the copy, read for its hashes and again to be stored (class B), and one write (class A).
        spend: async () => {
          const taken = [await meter.charge("B", 3), await meter.charge("A", 1)].find((t) => !t.ok);
          return taken ? refusal(taken).code : null;
        },
        ready: (file) => convertWhenReady(ctx.env, ctx.execution)({ ...file, userId, version: 1 }),
      },
      parsed.value,
    );
    return typeof saved === "string" ? fail(saved) : batchAnswer(saved, {}, 201);
  });
};

export const saveRoutes: readonly Route[] = whileOn([
  route(["POST"], "/api/library/save", "api", memberFront(defaultDeps)(save, "write")),
]);
