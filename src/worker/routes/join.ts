// Joining a session by its code: the audience's side under /j/, with limits of its own, and the owner's under /api/join.
// Order for the audience: config, Origin (PAIR-06, CROWD-14), the network's limit, and only then any object (CROWD-03).
// Nothing here logs a code, a key, a nickname or an address.
import { joinCode, joinLink } from "../../../public/js/shared/join.js";
import type { JoinShown, JoinTally } from "../../shared/contract/join.ts";
import { emptyBody } from "../../shared/contract/requests.ts";
import {
  answerBody,
  duelActBody,
  joinActBody,
  joinOpenBody,
  joinSeatBody,
  seatActBody,
} from "../../shared/contract/requests-join.ts";
import type { Config } from "../config.ts";
import { MAX_SEAT_FRAME_BYTES, pausedView } from "../do/crowd-rules.ts";
import { type CrowdHost, type CrowdRoom, crowdRef } from "../do/crowd-seam.ts";
import { gameOf } from "../do/duel.ts";
import { seatsOf } from "../do/modules.ts";
import type { Env } from "../env.ts";
import { withPolicy } from "../headers.ts";
import { bearer, checkOrigin, checkWrite, fail, json, readJson, setHeaders } from "../http.ts";
import { newRef, parseCredential, sha256Hex } from "../ids.ts";
import { fileRow, libDbOf } from "../library/store.ts";
import { notFound } from "../pages.ts";
import { type Route, route } from "../router.ts";
import type { Result } from "../seams/pairing.ts";
import { joiningOn } from "../settings.ts";
import { accessForUser, resolveListed } from "../source-access.ts";
import { crowdStub, directoryStub, userLibraryStub } from "../stubs.ts";
import { limited, netHash, respond, screenFor, withConfig } from "./common.ts";
import { defaultDeps, type Handler, memberFront } from "./library-front.ts";

const REF = /^[A-Za-z0-9_-]{22}$/;

/** Runs `call` with the pass or seat key the request carries, within what one key may ask. */
async function withKey(
  request: Request,
  env: Env,
  config: Config,
  call: (crowd: ReturnType<typeof crowdStub>, secret: string) => Promise<Response>,
  budget: "RL_SEAT" | "RL_PLAY" = "RL_SEAT",
): Promise<Response> {
  const key = bearer(request);
  const cred = key ? parseCredential(key) : null;
  if (!key || !cred) return fail("pairing_invalid");
  const tooMany = await limited(env, budget, request, config, await sha256Hex(key));
  return tooMany ?? call(crowdStub(env, cred.ref), cred.secret);
}

/**
 * A page: the code in its address is asked about by the page's script alone, never by a link preview (CROWD-07). While
 * joining is off it is missing as any other is, whatever the code.
 */
const page: Route = route(["GET", "HEAD"], "/j/:code", "app", async (request, env) => {
  if (!(await joiningOn(env))) return withPolicy(await notFound(env, request), "landing");
  const file = new Request(new URL("/j", request.url), { method: request.method, headers: request.headers });
  return setHeaders(await env.ASSETS.fetch(file), { "X-Robots-Tag": "noindex" });
});

/** What a phone without a socket sees. */
const poll = (path: string, budget?: "RL_PLAY"): Route =>
  route(
    ["GET"],
    path,
    "api",
    withConfig(async (request, env, config) => {
      const tooMany = await limited(env, "RL_JOIN", request, config);
      if (tooMany) return tooMany;
      return withKey(
        request,
        env,
        config,
        async (crowd, secret) => ((await joiningOn(env)) ? respond(await crowd.seen(secret)) : json(pausedView())),
        budget,
      );
    }),
  );

const audience: readonly Route[] = [
  route(
    ["POST"],
    "/j/open",
    "api",
    withConfig(async (request, env, config) => {
      const refused = checkWrite(request, config.origin) ?? (await limited(env, "RL_JOIN", request, config));
      if (refused) return refused;
      const body = await readJson(request, joinOpenBody);
      if (!body.ok) return body.response;
      if (!(await joiningOn(env))) return fail("join_paused");
      const given = body.value.code;
      const net = await netHash(request, config);
      // A link names its crowd and holds its own key: no typed code is looked up, and nothing is counted.
      const link = joinLink(given);
      if (link) return respond(await crowdStub(env, link.slice(0, 22)).look(link, net));
      const code = joinCode(given);
      if (!code) return fail("code_unknown");
      const found = await directoryStub(env, "join").route(code, net, Date.now());
      if (!found.ok) return fail(found.error);
      return respond(await crowdStub(env, found.ref).look(code, net));
    }),
  ),
  route(
    ["POST"],
    "/j/seat",
    "api",
    withConfig(async (request, env, config) => {
      const refused = checkWrite(request, config.origin) ?? (await limited(env, "RL_JOIN", request, config));
      if (refused) return refused;
      const body = await readJson(request, joinSeatBody);
      if (!body.ok) return body.response;
      return withKey(request, env, config, async (crowd, secret) =>
        (await joiningOn(env)) ? respond(await crowd.sit(secret, body.value.name)) : fail("join_paused"),
      );
    }),
  ),
  poll("/j/state"),
  // A player waits for the other's move, so its polls and acts have a limit of their own.
  poll("/j/game", "RL_PLAY"),
  route(
    ["POST"],
    "/j/game",
    "api",
    withConfig(async (request, env, config) => {
      const refused = checkWrite(request, config.origin) ?? (await limited(env, "RL_JOIN", request, config));
      if (refused) return refused;
      const body = await readJson(request, seatActBody, MAX_SEAT_FRAME_BYTES);
      if (!body.ok) return body.response;
      return withKey(
        request,
        env,
        config,
        async (crowd, secret) =>
          (await joiningOn(env)) ? respond(await crowd.act(secret, body.value)) : fail("join_paused"),
        "RL_PLAY",
      );
    }),
  ),
  // The owner's own phone in a game with no Screen. With joining off it can still be ended, and nothing else of it is asked.
  route(
    ["POST"],
    "/j/duel",
    "api",
    withConfig(async (request, env, config) => {
      const refused = checkWrite(request, config.origin) ?? (await limited(env, "RL_JOIN", request, config));
      if (refused) return refused;
      const body = await readJson(request, duelActBody);
      if (!body.ok) return body.response;
      if (body.value.act !== "end" && !(await joiningOn(env))) return fail("join_paused");
      const act = async (crowd: Crowd, secret: string) => respond(await crowd.duelAct(secret, body.value));
      return withKey(request, env, config, act, "RL_PLAY");
    }),
  ),
  route(
    ["GET"],
    "/j/duel/file",
    "api",
    withConfig(async (request, env, config) => {
      const tooMany = await limited(env, "RL_JOIN", request, config);
      if (tooMany) return tooMany;
      if (!(await joiningOn(env))) return fail("join_paused");
      const read = async (crowd: Crowd, secret: string) => respond(await crowd.duelFile(secret));
      return withKey(request, env, config, read, "RL_PLAY");
    }),
  ),
  route(
    ["POST"],
    "/j/answer",
    "api",
    withConfig(async (request, env, config) => {
      const refused = checkWrite(request, config.origin) ?? (await limited(env, "RL_JOIN", request, config));
      if (refused) return refused;
      const body = await readJson(request, answerBody, MAX_SEAT_FRAME_BYTES);
      if (!body.ok) return body.response;
      return withKey(
        request,
        env,
        config,
        async (crowd, secret) =>
          (await joiningOn(env)) ? respond(await crowd.answer(secret, body.value)) : fail("join_paused"),
        "RL_PLAY",
      );
    }),
  ),
  route(
    ["GET"],
    "/j/ws",
    "api",
    withConfig(async (request, env, config) => {
      const refused = checkOrigin(request, config.origin);
      if (refused) return refused;
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return fail("bad_request");
      const ref = new URL(request.url).searchParams.get("ref") ?? "";
      if (!REF.test(ref)) return fail("bad_request");
      const tooMany = await limited(env, "RL_JOIN", request, config);
      if (tooMany) return tooMany;
      return (await joiningOn(env)) ? crowdStub(env, ref).fetch(request) : fail("join_paused");
    }),
  ),
];

type Crowd = ReturnType<typeof crowdStub>;

/** One call of the owner's phone about its session's crowd; the Screen object says whether it may, and what it hangs on. */
async function forOwner(
  request: Request,
  env: Env,
  config: Config,
  call: (crowd: Crowd, room: CrowdRoom, host: CrowdHost, ref: string) => Promise<Result<unknown>>,
): Promise<Response> {
  const screen = screenFor(request, env);
  if (!screen) return fail("unauthorized");
  const tooMany = await limited(env, "RL_CONTROL", request, config, await sha256Hex(screen.credential));
  if (tooMany) return tooMany;
  const host: CrowdHost = screen.stub;
  const room = await host.crowdRoom(screen.credential);
  if (!room.ok) return fail(room.error);
  const ref = await crowdRef(config, room.value.sessionId);
  const crowd = crowdStub(env, ref);
  const done = await call(crowd, room.value, host, ref);
  if (!done.ok) return fail(done.error);
  const { seats, players } = room.value;
  const tally = { ...(await crowd.tally()), seats, players, open: await joiningOn(env) };
  return json(tally satisfies JoinTally);
}

const owner: readonly Route[] = [
  route(
    ["POST"],
    "/api/join",
    "api",
    withConfig(async (request, env, config, ctx) => {
      const refused = checkWrite(request, config.origin) ?? (await limited(env, "RL_CONTROL_IP", request, config));
      if (refused) return refused;
      const body = await readJson(request, joinActBody);
      if (!body.ok) return body.response;
      const { act } = body.value;
      if (!(await joiningOn(env))) return fail("join_paused");
      const done = forOwner(request, env, config, async (crowd, room, host, ref) => {
        if (act === "players" && !room.players) return { ok: false, error: "wrong_state" };
        const tell = async (shown: JoinShown | null) => {
          const told = await host.joinShown(room, shown);
          // The session ended meanwhile: nothing would ever show the code, or end the crowd.
          if (!told.ok) await crowd.end();
          return told;
        };
        // Off the Screen first: should no new code come, it shows none rather than a dead one.
        if (act === "empty" || act === "players") {
          const off = await tell(null);
          if (!off.ok) return off;
        }
        const done =
          act === "show"
            ? await crowd.show(ref, room)
            : act === "players"
              ? await crowd.newPlayers(ref, room)
              : act === "empty"
                ? await crowd.empty()
                : { ok: true as const, value: await crowd.hide().then(() => null) };
        if (!done.ok) {
          // Refused with nobody put out: a code that stands is drawn again.
          const { shown } = act === "players" ? await crowd.tally() : { shown: null };
          if (shown) await tell(shown);
          return done;
        }
        const told = await tell(done.value);
        // The last player's tap may have closed the code between the two: the Screen shows no code that lets nobody in.
        const { shown } = done.value && told.ok ? await crowd.tally() : { shown: done.value };
        return shown?.code === done.value?.code ? told : tell(shown);
      });
      // To its end even if the phone goes away: half an act is a code that stands and is drawn nowhere.
      ctx.waitUntil(done);
      return done;
    }),
  ),
  route(
    ["GET"],
    "/api/join",
    "api",
    withConfig(
      async (request, env, config) =>
        (await limited(env, "RL_CONTROL_IP", request, config)) ??
        forOwner(request, env, config, async () => ({ ok: true, value: null })),
    ),
  ),
];

/**
 * A game between two phones starts from the member's own file, read as Approve reads it. Each game has a Crowd of a new
 * name, so that whoever once had a link can tell nothing of a later one (CROWD-01).
 */
const play: Handler = async (ctx, match) => {
  const { env, config, member } = ctx;
  const body = await readJson(ctx.request, emptyBody);
  if (!body.ok) return body.response;
  if (!(await joiningOn(env))) return fail("join_paused");
  const { userId, sessionPublicId } = member;
  const row = await fileRow(libDbOf(env.DB), userId, match.pathname.groups.id ?? "");
  const access = await accessForUser(env, config, "live", { userId, sessionPublicId });
  if (!access.ok) return access.response;
  const found = row && (await resolveListed(access, [`${row.id}:${row.version}`], true));
  const [item] = found?.ok ? found.items : [];
  const start = item && found?.ok ? found.starts[item.ref] : undefined;
  if (!row || item?.kind !== "module" || !start) return fail("not_found");
  if (!seatsOf(item.module).players) return fail("wrong_state");
  const game = { ...start, userId, bySession: sessionPublicId, fileId: row.id, module: item.module };
  for (let tries = 0; tries < 3; tries++) {
    const ref = newRef();
    const begun = await crowdStub(env, ref).duel(ref, game);
    if (!begun.ok || "key" in begun.value) return respond(begun);
    const { screenRef, sessionId } = begun.value.held;
    const opened = await crowdStub(env, gameOf(screenRef) ?? "").opened();
    if (opened.ok || opened.error !== "screen_gone") return respond(opened);
    // The list never heard of its end.
    await userLibraryStub(env, userId).screenEnded(sessionId);
  }
  return fail("internal");
};

export const joinRoutes: readonly Route[] = [
  ...audience,
  page,
  ...owner,
  route(["POST"], "/api/library/:id/play", "api", memberFront(defaultDeps)(play, "act")),
];
