// The phone's session controls. The remote: the phone commands what the screen shows (`POST /api/control`, pid), and
// the screen reports its own taps, and its viewer's page after a reload, so the phone's highlight stays true
// (`POST /api/screen/shown`, sid); live, a confirmed owner's phone commands, or a guest's what it sent itself, and
// only a file the screen shows itself takes it (PAIR-13). A link item's Open asks the screen to open it (`POST /api/control/link`, pid) and the screen
// answers (`POST /api/screen/opened`, sid), LINK-02. The length: the phone sets when the session ends
// (`POST /api/session/length`, pid), in both modes. The live pick: the phone's choice of the number on the screen
// (`POST /api/match`, pid). An act in a module (`POST /api/control/module`, pid) has a rate limit of its own,
// which the read of its file for Save (`GET /api/control/module/file`, pid) shares.
// Order: config, CSRF checks (PAIR-06), the per-IP rate limit, the capped body and Zod, the per-credential rate limit,
// one Screen object call.

import type { z } from "zod";
import {
  lengthBody,
  linkAnswerBody,
  linkAskBody,
  matchBody,
  moduleCommand,
  notesQuery,
  screenReport,
  shownCommand,
} from "../../shared/contract/requests.ts";
import type { ModuleCommand, ModuleSave, ScreenReport, ShownCommand } from "../../shared/protocol.ts";
import type { Config } from "../config.ts";
import type { Env, RateLimitName } from "../env.ts";
import { checkWrite, fail, json, readJson } from "../http.ts";
import { idemError, idempotency } from "../idem.ts";
import { sha256Hex } from "../ids.ts";
import { type Route, route } from "../router.ts";
import type { Result } from "../seams/pairing.ts";
import { switchesNow } from "../settings.ts";
import { modulesFor } from "../source-access.ts";
import type { screenStub } from "../stubs.ts";
import { limited, withConfig, withScreen } from "./common.ts";

/** Up to the most a phone may set at once; the Screen object holds a demo to its own cap. */
const cappedLength = (config: Config) =>
  lengthBody.extend({ seconds: lengthBody.shape.seconds.max(config.sessionMaxMinutes * 60) });

/** A report without `base` (an old page) orders as the newest: it was never ordered against a phone turn before either (REL-13). */
function withBase(report: z.infer<typeof screenReport>): ScreenReport {
  if (report.base !== undefined) return { ...report, base: report.base };
  console.log(JSON.stringify({ evt: "screen.report_no_base" }));
  return { ...report, base: Number.MAX_SAFE_INTEGER };
}

type Call<B, T> = (
  stub: ReturnType<typeof screenStub>,
  credential: string,
  body: B,
  sent: { request: Request; text: string; env: Env; config: Config },
) => Promise<Result<T>>;

/**
 * One session write from a credential holder. `RL_CONTROL` is the controls' own binding, so a video's range reads on
 * `/f/` (`RL_FETCH`) never refuse a tap behind the same address. Per IP (`RL_CONTROL_IP`, sized for a building) it
 * bounds a stranger, then per credential (`RL_CONTROL`) one
 * session (PAIR-13, SESS-01). The second key is the credential's hash, not the screen ref: a ref is not secret (every
 * `/f/` token carries it), so a ref key would let anyone holding one of the screen's links spend its budget.
 */
const control = <B, T>(
  path: string,
  body: (config: Config) => z.ZodType<B>,
  call: Call<B, T>,
  budget: RateLimitName = "RL_CONTROL",
): Route =>
  route(
    ["POST"],
    path,
    "api",
    withConfig(async (request, env, config) => {
      // The CSRF checks and the per-IP limit before the body is read, so a refused request costs no read.
      const perAddress = budget === "RL_CONTROL" ? "RL_CONTROL_IP" : budget;
      const refused = checkWrite(request, config.origin) ?? (await limited(env, perAddress, request, config));
      if (refused) return refused;
      const parsed = await readJson(request, body(config));
      if (!parsed.ok) return parsed.response;
      const { text } = parsed;
      return withScreen(
        request,
        env,
        async (stub, credential): Promise<Result<T>> =>
          (await limited(env, budget, request, config, await sha256Hex(credential)))
            ? { ok: false, error: "rate_limited" }
            : call(stub, credential, parsed.value, { request, text, env, config }),
        (view) => json(view),
      );
    }),
  );

export const controlRoutes: readonly Route[] = [
  control(
    "/api/control",
    () => shownCommand,
    (stub, pid, c: ShownCommand) => stub.control(pid, c),
  ),
  control(
    "/api/screen/shown",
    () => screenReport,
    (stub, sid, c) => stub.reportShown(sid, withBase(c)),
  ),
  control(
    "/api/control/link",
    () => linkAskBody,
    (stub, pid, { item }) => stub.openLink(pid, item),
  ),
  control(
    "/api/control/module",
    () => moduleCommand,
    async (stub, pid, c: ModuleCommand, { env, config }) => {
      const owner = async () => {
        const pinned = await stub.pinnedUser(pid);
        return pinned.ok ? pinned.value.userId : null;
      };
      // Switched off in mid-lecture, a module stays on the stage and takes no more acts.
      const open = await modulesFor(env, config, owner);
      const on = await switchesNow(env);
      return stub.moduleAct(pid, c, { open, text: on.crowd === "on" && on.crowd_text === "on" });
    },
    "RL_MODULE",
  ),
  route(
    ["GET"],
    "/api/control/module/file",
    "api",
    withConfig(async (request, env, config) => {
      const refused = await limited(env, "RL_MODULE", request, config);
      if (refused) return refused;
      const query = notesQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
      if (!query.success) return fail("bad_request");
      return withScreen(
        request,
        env,
        async (stub, pid): Promise<Result<ModuleSave>> =>
          (await limited(env, "RL_MODULE", request, config, await sha256Hex(pid)))
            ? { ok: false, error: "rate_limited" }
            : stub.moduleFile(pid, query.data.item),
        (save) => json(save),
      );
    }),
  ),
  control(
    "/api/screen/opened",
    () => linkAnswerBody,
    (stub, sid, a) => stub.linkOpened(sid, a.n, a.opened, a.refused),
  ),
  control("/api/session/length", cappedLength, (stub, pid, { seconds }) => stub.setLength(pid, seconds)),
  control(
    "/api/match",
    () => matchBody,
    async (stub, pid, { choice }, { request, text }) => {
      // A retried pick answers as the first did (REL-14); the Screen scopes the key to this pairing.
      const idem = await idempotency(request, text, "pairing", {
        find: (_owner, keyHash, since) => stub.matchIdemFind(pid, keyHash, since),
      });
      if (idem.kind === "bad" || idem.kind === "conflict") return { ok: false, error: idemError(idem) };
      if (idem.kind === "replay") return { ok: true, value: idem.stored };
      const fresh = idem.kind === "fresh" ? { keyHash: idem.keyHash, bodyHash: idem.bodyHash } : undefined;
      return stub.match(pid, choice, fresh);
    },
  ),
];
