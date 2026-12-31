// Add a File's upload routes (seam: uploads, flow: Add a File and live present): the library's multipart protocol
// under `/api/stage`, for the paired phone's own credential. Every call asks the Screen object first (`stageSession`):
// a phone that is not paired, or whose session is past its choosing, gets the Screen's answer and touches nothing.
// A file is staged in the Screen object from create, ready from a passed check, and gone at Cancel; the screen's view
// never carries one (DROP-17), and nothing here takes a thumbnail (DROP-18: the body is strict).

import { cleanName } from "../../../public/js/shared/file-name.js";
import { FORMATS, isModule, isNative } from "../../../public/js/shared/formats.js";
import { typeOfName } from "../../../public/js/shared/names.js";
import { emptyBody } from "../../shared/contract/requests.ts";
import { stageCreateBody } from "../../shared/contract/requests-uploads.ts";
import { dbOf } from "../auth/db.ts";
import type { Config } from "../config.ts";
import { convertDepsFor } from "../convert/deps.ts";
import { errorName } from "../cron.ts";
import type { Env } from "../env.ts";
import { fail, json, noContent, readJson } from "../http.ts";
import { type Kept, keepStaged } from "../library/from-stage.ts";
import { type Route, route } from "../router.ts";
import { guestDropFor } from "../seams/guest-drop/select.ts";
import { phoneIdentity } from "../source-access.ts";
import { shared } from "../spend/client.ts";
import { convertAdded, convertScope } from "../uploads/convert-ready.ts";
import { uploadContext } from "../uploads/deps.ts";
import { abortGuest, completeGuest, createGuest } from "../uploads/guest-pipeline.ts";
import type { Deps } from "../uploads/pipeline.ts";
import * as store from "../uploads/store.ts";
import { limited, netHash, pinHeld, screenFor, withConfig } from "./common.ts";
import { guard, type Handler, type Loader, ownedBy, putPart, readBy, urls } from "./uploads.ts";

/** The phone's upload the path names, when it belongs to the session the Screen object says this phone holds. */
const loadGuest: Loader = async (request, env, config, rate) => {
  const screen = screenFor(request, env);
  if (!screen) return { ok: false, response: fail("unauthorized") };
  const tooMany =
    (await limited(env, rate, request, config, screen.ref)) ??
    // A complete also by network, in a count of its own: one network may hold any number of screens.
    (rate === "RL_LIBRARY"
      ? await limited(env, "RL_CONTROL", request, config, `complete:${await netHash(request, config)}`)
      : null);
  if (tooMany) return { ok: false, response: tooMany };
  const session = await screen.stub.stageSession(screen.credential);
  if (!session.ok) return { ok: false, response: fail(session.error) };
  const segments = new URL(request.url).pathname.split("/");
  // The phone names a file by the id its view carries (a staged row) or an upload by the id its create answered.
  const db = dbOf(env.DB);
  const id = segments[3] ?? "";
  const row = (await store.get(db, id)) ?? (await store.byFileId(db, id));
  if (!row || row.ownerKind !== "guest" || row.sessionId !== session.value.sessionId) {
    return { ok: false, response: fail("not_found") };
  }
  return { ok: true, row, n: Number(segments[5]), screen, accountId: session.value.accountId };
};
const owned = ownedBy(loadGuest);

/** Also left to the runtime: a caller that drops must not end a create before the screen knows its file. */
const create = withConfig((request, env, config, ctx) => {
  const answer = add(request, env, config, ctx);
  ctx.waitUntil(answer.catch(() => {}));
  return answer;
});

async function add(request: Request, env: Env, config: Config, ctx: ExecutionContext): Promise<Response> {
  const refused = guard(request, config, "json");
  if (refused) return refused;
  const screen = screenFor(request, env);
  if (!screen) return fail("unauthorized");
  const tooMany = await limited(env, "RL_UPLOAD", request, config);
  if (tooMany) return tooMany;
  const { d, uploads, guestFiles, drops } = await uploadContext(env, config, ctx);
  if (guestFiles === "stopped") return fail("drop_disabled");
  // `readonly` stops new files in the Library, never one for the room: its space is held (GUEST_STORAGE_BUDGET_BYTES).
  if (uploads === "off") return fail("service_busy");
  const body = await readJson(request, stageCreateBody);
  if (!body.ok) return body.response;
  const name = cleanName(body.value.name);
  const type = typeOfName(name);
  if (name === "") return fail("bad_request");
  // A module is the owner's own, made in the Library: none enters a session as an added file, from any phone.
  if (!type || isModule(type)) return fail("bad_type");
  const session = await screen.stub.stageSession(screen.credential, drops);
  if (!session.ok) return fail(session.error);
  const { sessionId, maxBytes, byOwner, accountId, demo } = session.value;
  // With no account a video is shown as it is, never converted (convert/start.ts `switchRefusal`).
  if (accountId === null && FORMATS[type].kind === "video" && !isNative(type)) return fail("mp4_only");
  // A deck, or any type a screen cannot show as itself, is shown converted: where this phone's conversion is off it is
  // refused here, with its reason, not kept.
  if (FORMATS[type].kind === "deck" || !isNative(type)) {
    const gates = await convertDepsFor(env).gates();
    const allowed = gates.convert === "on" || (gates.convert === "account_only" && byOwner);
    if (gates.mode === "off" || !allowed) return fail("file_type_refused");
  }
  const { bytes, fingerprint } = body.value;
  const net = await netHash(request, config);
  const made = await createGuest(
    { ...d, spend: shared(d.spend, accountId, net) },
    { kind: "guest", sessionId, screenRef: screen.ref },
    { name, bytes, fingerprint, idemKey: null, ext: type },
    {
      maxFileBytes: maxBytes,
      budgetBytes: config.guestStorageBudgetBytes,
      sessionBytes: config.guestSessionMaxBytes,
      network: accountId === null ? net : null,
      // A demo's deck counts on its own meter, not the guests' day.
      decks: !demo,
    },
  );
  if (!made.ok) return fail(made.error, undefined, made.retryAfter);
  // The Screen object learns of the file once it is stored: a refusal there (a cap, a state that moved) closes it. A
  // repeated create tells it too, since the first may have ended before it did; a file it holds changes nothing.
  const { answer, r2Key, created } = made.value;
  const added = await screen.stub.stageAdd(screen.credential, {
    id: answer.fileId,
    ref: r2Key,
    name,
    type,
    size: bytes,
    ready: false,
  });
  if (!added.ok) {
    const row = await store.get(d.db, answer.uploadId);
    if (row) await abortGuest(d, row);
    return fail(added.error);
  }
  return json(answer, created ? 201 : 200);
}

const complete: Handler = async ({ request, env, config, ctx, row, d, uploads, screen, accountId }) => {
  const body = await readJson(request, emptyBody);
  if (!body.ok) return body.response;
  if (!screen) return fail("internal");
  const out = await completeGuest(d, row);
  if (!out.ok) return fail(out.error, undefined, out.retryAfter);
  const answer = { state: out.value.state, file: out.value.file };
  if (out.value.state === "refused") {
    await screen.stub.stageRemove(screen.credential, row.fileId);
    return json(answer);
  }
  const ready = await screen.stub.stageReady(screen.credential, row.fileId, out.value.type, out.value.bytes);
  if (!ready.ok) {
    // The session moved on while the bytes were landing: nothing may keep them.
    await guestDropFor(env)
      .purge(row.sessionId, null, [row.fileId])
      .catch(() => console.error("guest_delete_failed"));
    return fail(ready.error);
  }
  // Now, not at the approval, or a file that looks ready keeps the room waiting.
  const scope = convertScope(await netHash(request, config), ready.value.mode === "demo");
  // The file is stored and staged: a failure here is logged, never its answer. The approval asks again.
  ctx.waitUntil(
    convertAdded(env, ctx, { ids: [row.fileId], screenRef: screen.ref, scope, accountId }).catch((e) =>
      console.error(JSON.stringify({ evt: "convert_start_error", error: errorName(e) })),
    ),
  );
  // After the stage took the file, so a refused staging leaves no library copy behind. A retried complete answers from
  // the settled row and gets here again: the save finds the library file it made (from-stage.ts).
  const library = accountId === null ? undefined : await keepForOwner(request, env, config, d, uploads, row, screen);
  return json(library ? { ...answer, library } : answer);
};

/**
 * What a signed-in owner's phone adds is also saved to their Library; a guest or a signed-out demo owner (no account)
 * is not asked, and their file stays in the session. The phone's cookie must hold the pairing's pin, as for its file
 * list (`pinHeld`).
 */
async function keepForOwner(
  request: Request,
  env: Env,
  config: Config,
  d: Deps,
  uploads: string,
  row: store.UploadRow,
  screen: NonNullable<ReturnType<typeof screenFor>>,
): Promise<Kept> {
  const who = await phoneIdentity(request, env, config);
  const pinned = who && uploads === "on" ? await pinHeld(screen, who.userId, who.sessionPublicId) : null;
  return who && pinned ? keepStaged(env, d, who.userId, row) : "refused";
}

/** A part's send, and where it closed the upload, the file leaves the pairing with it. */
const part: Handler = async (call) => {
  const answer = await putPart(call);
  const { d, row, screen } = call;
  if (answer.status === 410 && screen && (await store.get(d.db, row.id))?.abortedAt != null) {
    await screen.stub.stageRemove(screen.credential, row.fileId);
  }
  return answer;
};

/** Cancel: the upload closes if it is open, and the file leaves the pairing, whether its bytes finished or not. */
const cancel: Handler = async ({ row, d, screen }) => {
  if (!screen) return fail("internal");
  const aborted = await abortGuest(d, row);
  if (!aborted.ok) return fail(aborted.error);
  const removed = await screen.stub.stageRemove(screen.credential, row.fileId);
  return removed.ok ? noContent() : fail(removed.error);
};

export const stageRoutes: readonly Route[] = [
  route(["POST"], "/api/stage", "api", create),
  route(["POST"], "/api/stage/:id/urls", "api", owned("RL_UPLOAD_PART", "json", urls)),
  route(["PUT"], "/api/stage/:id/parts/:n", "api", owned("RL_UPLOAD_PART", "raw", part)),
  route(["POST"], "/api/stage/:id/complete", "api", owned("RL_LIBRARY", "json", complete)),
  route(["GET"], "/api/stage/:id", "api", readBy(loadGuest)),
  route(["DELETE"], "/api/stage/:id", "api", owned("RL_UPLOAD_PART", "raw", cancel, { always: true })),
];
