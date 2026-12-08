// Add a File's upload routes (seam: uploads, flow: Add a File and live present): the library's multipart protocol
// under `/api/stage`, for the paired phone's own credential. Every call asks the Screen object first (`stageSession`):
// a phone that is not paired, or whose session is past its choosing, gets the Screen's answer and touches nothing.
// A file is staged in the Screen object from create, ready from a passed check, and gone at Cancel; the screen's view
// never carries one (DROP-17), and nothing here takes a thumbnail (DROP-18: the body is strict).
import { z } from "zod";
import { cleanName } from "../../../public/js/shared/file-name.js";
import { FORMATS, isNative } from "../../../public/js/shared/formats.js";
import { typeOfName } from "../../../public/js/shared/names.js";
import { dbOf } from "../auth/db.ts";
import { convertDepsFor } from "../convert/deps.ts";
import { fail, json, noContent, readJson } from "../http.ts";
import { type Route, route } from "../router.ts";
import { guestDropFor } from "../seams/guest-drop/select.ts";
import { uploadContext } from "../uploads/deps.ts";
import { abortGuest, completeGuest, createGuest } from "../uploads/guest-pipeline.ts";
import * as store from "../uploads/store.ts";
import { limited, screenFor, withConfig } from "./common.ts";
import { createBody, guard, type Handler, type Loader, ownedBy, putPart, readBy, urls } from "./uploads.ts";

/** The phone's upload the path names, when it belongs to the session the Screen object says this phone holds. */
const loadGuest: Loader = async (request, env, config, rate) => {
  const screen = screenFor(request, env);
  if (!screen) return { ok: false, response: fail("unauthorized") };
  const tooMany = await limited(env, rate, request, config, screen.ref);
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
  return { ok: true, row, n: Number(segments[5]), screen };
};
const owned = ownedBy(loadGuest);

const create = withConfig(async (request, env, config, ctx) => {
  const refused = guard(request, config, "json");
  if (refused) return refused;
  const screen = screenFor(request, env);
  if (!screen) return fail("unauthorized");
  const tooMany = await limited(env, "RL_UPLOAD", request, config);
  if (tooMany) return tooMany;
  const { d, uploads, guestFiles } = await uploadContext(env, config, ctx);
  if (guestFiles === "stopped") return fail("drop_disabled");
  if (uploads !== "on") return fail("service_busy");
  const body = await readJson(request, createBody);
  if (!body.ok) return body.response;
  const name = cleanName(body.value.name);
  const type = typeOfName(name);
  if (name === "") return fail("bad_request");
  if (!type) return fail("bad_type");
  const session = await screen.stub.stageSession(screen.credential);
  if (!session.ok) return fail(session.error);
  const { sessionId, maxBytes, kind } = session.value;
  // A deck, or any type a screen cannot show as itself, is shown converted: where this phone's conversion is off it is
  // refused here, with its reason, not kept.
  if (FORMATS[type].kind === "deck" || !isNative(type)) {
    const gates = await convertDepsFor(env).gates();
    const allowed = gates.convert === "on" || (gates.convert === "account_only" && kind === "owner");
    if (gates.mode === "off" || !allowed) return fail("file_type_refused");
  }
  const { bytes, fingerprint } = body.value;
  const made = await createGuest(
    d,
    { kind: "guest", sessionId, screenRef: screen.ref },
    { name, bytes, fingerprint, idemKey: null, ext: type },
    {
      maxFileBytes: maxBytes,
      budgetBytes: config.guestStorageBudgetBytes,
      sessionBytes: config.guestSessionMaxBytes,
    },
  );
  if (!made.ok) return fail(made.error, undefined, made.retryAfter);
  if (!made.value.created) return json(made.value.answer);
  // The Screen object learns of the file once it is stored: a refusal there (a cap, a state that moved) closes it.
  const row = await store.get(d.db, made.value.answer.uploadId);
  if (!row) return fail("internal");
  const added = await screen.stub.stageAdd(screen.credential, {
    id: row.fileId,
    ref: row.r2Key,
    name,
    type,
    size: bytes,
    ready: false,
  });
  if (!added.ok) {
    await abortGuest(d, row);
    return fail(added.error);
  }
  return json(made.value.answer, 201);
});

const complete: Handler = async ({ request, env, config, row, d, screen }) => {
  const body = await readJson(request, z.strictObject({}));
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
    await guestDropFor(env, config)
      .purge(row.sessionId, null, [row.fileId])
      .catch(() => console.error("guest_delete_failed"));
    return fail(ready.error);
  }
  return json(answer);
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
  route(["PUT"], "/api/stage/:id/parts/:n", "api", owned("RL_UPLOAD_PART", "raw", putPart)),
  route(["POST"], "/api/stage/:id/complete", "api", owned("RL_LIBRARY", "json", complete)),
  route(["GET"], "/api/stage/:id", "api", readBy(loadGuest)),
  route(["DELETE"], "/api/stage/:id", "api", owned("RL_UPLOAD_PART", "raw", cancel, { always: true })),
];
