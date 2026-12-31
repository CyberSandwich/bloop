// The open path's two routes: `/f/:token/:name`, which PowerPoint or the browser fetches, and
// `POST /api/screen/link`, where the screen asks for one more link (download, PDF, relaunch).
// Order for /f/: config, per-IP rate limit, token shape, the Screen object's link rules (checkLink), the per-screen or
// per-view-link rate limit, the counted fetch (useLink), the source, the answer. `/b/` (routes/fileorigin.ts) shares
// the first six steps through `acceptLink`.
// Every refusal before the Screen object is the same 404 as an unknown token (OPEN-01).

import { linkBody } from "../../shared/contract/requests.ts";
import type { Config } from "../config.ts";
import type { Env } from "../env.ts";
import { withPolicy } from "../headers.ts";
import { attachment, bearer, fail, json } from "../http.ts";
import { sha256Hex } from "../ids.ts";
import { type Route, route } from "../router.ts";
import type { Resolved } from "../seams/file-source/index.ts";
import type { GuestDrop } from "../seams/guest-drop/index.ts";
import { QuotaExhausted } from "../seams/guest-drop/index.ts";
import { guestDropFor } from "../seams/guest-drop/select.ts";
import { serveOriginal } from "../seams/open-path/bundle.ts";
import { sourceFailure } from "../seams/open-path/index.ts";
import { clientClass, parseToken, readsInRanges } from "../seams/open-path/links.ts";
import { openPathFor } from "../seams/open-path/select.ts";
import type { UsedLink } from "../seams/pairing.ts";
import { accessForUser } from "../source-access.ts";
import { screenStub } from "../stubs.ts";
import { ipHash, limited, netHash, withConfig, withScreen, write } from "./common.ts";

/**
 * One log line per /f/ request, for field test T3 (`wrangler tail`): what Office sends, not who. No token, no IP,
 * no raw User-Agent: the class of client, the method, whether a query or a Range came along, and the status.
 */
export function logFetch(request: Request, response: Response): void {
  console.log(
    JSON.stringify({
      evt: "open.fetch",
      method: request.method,
      client: clientClass(request.headers.get("User-Agent")),
      query: new URL(request.url).search !== "",
      range: request.headers.has("Range"),
      status: response.status,
    }),
  );
}

/** A guest upload as a Resolved, read from the bucket. The reference is the object key. */
function guestResolved(used: UsedLink, drop: GuestDrop): Resolved {
  const { file } = used;
  return {
    name: file.name,
    type: file.type,
    size: file.size ?? null,
    url: null,
    body: async (range) => {
      try {
        const object = await drop.read(file.ref, range);
        return object
          ? { ok: true, stream: object.body, length: range ? range.length : object.size }
          : { ok: false, error: "file_not_found" };
      } catch (e) {
        // The month's R2 read cap: the open path answers it as `upstream_failed` (502), the existing "the file's store cannot serve it now" state.
        if (e instanceof QuotaExhausted) return { ok: false, error: "source_throttled" };
        throw e;
      }
    },
  };
}

/** The file the link is for, resolved now (never at approve time: download URLs expire in minutes). */
async function resolveFor(env: Env, config: Config, used: UsedLink, request: Request): Promise<Resolved | Response> {
  if (used.file.source === "guest") {
    return used.purpose === "pdf" && used.file.type !== "pdf"
      ? fail("pdf_unavailable")
      : guestResolved(used, guestDropFor(env, used.userId === null ? await netHash(request, config) : undefined));
  }
  const access = await accessForUser(
    env,
    config,
    used.mode,
    used.userId ? { userId: used.userId, sessionPublicId: used.phoneSession } : null,
  );
  if (!access.ok) return fail("upstream_failed");
  const resolved =
    used.purpose === "pdf"
      ? await access.source.resolvePdf(access.ctx, used.file.ref)
      : await access.source.resolve(access.ctx, used.file.ref, used.purpose);
  return resolved.ok ? resolved.file : sourceFailure(resolved.error);
}

/**
 * The link rules every file-origin request of a screen's link runs: the per-IP limit, the token's shape, the Screen
 * object's check, the link's own limit and the counted fetch. A `/b/` request takes only a bundle link and a `/f/`
 * request anything else, so one kind of token never opens the other's path.
 */
export async function acceptLink(
  request: Request,
  env: Env,
  config: Config,
  token: string,
  bundle: boolean,
): Promise<{ ok: true; used: UsedLink } | { ok: false; response: Response }> {
  const refuse = (response: Response) => ({ ok: false as const, response });
  // A converted deck is read a page at a time (many assets per page), so `/b/` has its own, larger budgets; `/f/`
  // keeps `RL_FETCH`. Both stay per address and per token, so the file origin cannot be scraped (VID-02).
  const limit = bundle ? "RL_BUNDLE" : "RL_FETCH";
  const tooMany = await limited(env, limit, request, config);
  if (tooMany) return refuse(tooMany);
  const parsed = parseToken(token);
  if (!parsed) return refuse(fail("link_unknown"));
  const [tokenHash, ip] = [await sha256Hex(token), await ipHash(request, config)];
  const via = { method: request.method, client: clientClass(request.headers.get("User-Agent")) };
  const screen = screenStub(env, parsed.screenRef);
  const checked = await screen.checkLink(tokenHash, ip, via);
  if (!checked.ok) return refuse(fail(checked.error));
  if ((checked.value.purpose === "bundle") !== bundle) return refuse(fail("link_unknown"));
  // The per-IP limit above does not bound one screen's reads (VID-02). Charged between the check and the count, so a
  // guessed token never spends it and a 429 never spends a fetch. A view or bundle link, which is read in many
  // ranges, has its own budget, so one leaked link cannot lock the screen's other links out.
  const keyed = await limited(
    env,
    limit,
    request,
    config,
    readsInRanges(checked.value.purpose) ? tokenHash : parsed.screenRef,
  );
  if (keyed) return refuse(keyed);
  const used = await screen.useLink(tokenHash, ip, via);
  return used.ok ? { ok: true, used: used.value } : refuse(fail(used.error));
}

async function serveLink(request: Request, env: Env, config: Config, match: URLPatternResult): Promise<Response> {
  const accepted = await acceptLink(request, env, config, match.pathname.groups.token ?? "", false);
  if (!accepted.ok) return accepted.response;
  const { used } = accepted;
  // Narrows the type: acceptLink already refused a bundle link on this path.
  if (used.purpose === "bundle") return fail("link_unknown");
  const file = await resolveFor(env, config, used, request);
  if (file instanceof Response) return file;
  if (!used.phone) return openPathFor(config.openPathMode, config.downloadHosts).serve(request, file, used.purpose);
  // Its page reads the start of a text file through the same link, hence in ranges whatever the type.
  const answer = await serveOriginal(request, file);
  if (!answer.ok) return answer;
  answer.headers.set("Content-Disposition", attachment(used.file.name));
  return withPolicy(answer, "file-original");
}

export const openRoutes: readonly Route[] = [
  // GET and HEAD only: the router answers every other method (OPTIONS, PROPFIND, writes) 405 with `Allow`.
  route(["GET", "HEAD"], "/f/:token/:name", "api", (request, env, match, ctx) =>
    withConfig((req, e, config) => serveLink(req, e, config, match))(request, env, match, ctx),
  ),

  route(
    ["POST"],
    "/api/screen/link",
    "api",
    withConfig(async (request, env, config) => {
      const body = await write(request, config, linkBody);
      if (!body.ok) return body.response;
      // Per screen: a session needs 210 links at most (30 items, a bundle and 6 others each), far under 300 a minute.
      const cred = bearer(request);
      const tooMany = cred ? await limited(env, "RL_CONTROL", request, config, `link:${await sha256Hex(cred)}`) : null;
      if (tooMany) return tooMany;
      const { purpose, item, id, approvedAt } = body.value;
      return withScreen(
        request,
        env,
        (stub, sid) => stub.mintFallback(sid, purpose, item ?? null, approvedAt, id),
        (minted) => json(minted),
      );
    }),
  ),
];
