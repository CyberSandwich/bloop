// Contract, uploads: a file sent in parts, into the signed-in person's library (/api/uploads) or, from a paired phone,
// into its session (/api/stage, Add a File). One protocol under both: create, send each part, complete.
//
// A worked sequence: POST /api/uploads {name, bytes, fingerprint} answers {uploadId, partBytes, parts, done, urls};
// PUT each part not in `done` to its url, exactly `partBytes` long, the last one the remainder; POST
// /api/uploads/:id/urls {parts} for more urls, up to 8 at a time; then POST /api/uploads/:id/complete. A create of the
// same file again answers the same upload, so a lost page starts where it was. After a network gap GET
// /api/uploads/:id says which parts are stored. A phone uses the /api/stage routes the same way, by the id its create
// answered or the staged file's own id in its view.
//
// Page module: core/upload.js (the queue, resume, retries; `guest` for the phone's).

import { z } from "zod";
import { emptyBody } from "./requests.ts";
import { completeBody, libraryCreateBody, partUrlsBody, stageCreateBody } from "./requests-uploads.ts";
import { ALWAYS, PID, type RouteEntry, WRITE } from "./route.ts";

const count = z.number().int().min(0);
const partNumber = z.number().int().min(1);

export const partUrl = z.strictObject({ n: partNumber, url: z.string() });
export const uploadOpened = z.strictObject({
  uploadId: z.string(),
  fileId: z.string(),
  partBytes: z.number().int(),
  parts: z.number().int(),
  /** The parts already stored: send the others. */
  done: z.array(partNumber),
  /** Read by no page today; pages from before it was the only way still need it. */
  mode: z.literal("proxy"),
  expiresAt: z.number(),
  /** For the first pending parts; ask /urls for the rest. */
  urls: z.array(partUrl),
});
/** The library already holds this file: nothing was opened. Send `allowDuplicate: true` to keep both. */
export const uploadDuplicate = z.strictObject({
  duplicate: z.strictObject({ fileId: z.string(), name: z.string(), folder: z.string() }),
});
export const uploadedFile = z.strictObject({
  id: z.string(),
  status: z.enum(["checking", "ready", "refused"]),
  /** Why a refused file was refused. */
  refusal: z.string().optional(),
});
export const uploadCompleted = z.strictObject({
  state: z.enum(["ready", "refused", "checking"]),
  file: uploadedFile,
});
export const stageCompleted = uploadCompleted.extend({
  /** A signed-in owner's phone only: whether the file was also saved to their library. */
  library: z.enum(["saved", "already", "refused"]).optional(),
});
export const uploadState = z.strictObject({
  id: z.string(),
  name: z.string(),
  bytes: z.number().int(),
  partBytes: z.number().int(),
  parts: z.number().int(),
  done: z.array(partNumber),
  state: z.enum(["open", "completing", "completed", "aborted"]),
  file: uploadedFile.optional(),
});
export type UploadState = z.infer<typeof uploadState>;
export const uploadList = z.strictObject({
  uploads: z.array(
    z.strictObject({
      id: z.string(),
      fileId: z.string(),
      name: z.string(),
      bytes: z.number().int(),
      parts: z.number().int(),
      /** How many parts are stored. */
      done: count,
      createdAt: z.number(),
    }),
  ),
});
const partStored = z.strictObject({ n: partNumber, etag: z.string() });

// ---- Routes ---------------------------------------------------------------------------------------------------------
const COOKIE = "The sign-in cookie, which the browser sends.";
const BEFORE_PART = "An open upload of the caller's own.";
const PART_HEADERS = "`Content-Type: application/octet-stream`; `Content-Length` exactly the part's size.";
const PART_BODY = "The body is the part's bytes.";
const JSON_HEADERS = "`Content-Length`, which a browser sends: without it `length_required`; 4 KiB at most.";

/** A JSON write: the checks on its headers come first. */
const JSON_WRITE = [...WRITE, "length_required", "too_large", "rate_limited"] as const;
/** A part or a cancel: only the Origin is checked. */
const RAW_WRITE = [...ALWAYS, "forbidden_origin", "rate_limited"] as const;
const MEMBER = ["auth_required", "not_found"] as const;
/** What the phone's credential and its session may answer on every stage route. */
const STAGE = [
  "unauthorized",
  "pairing_invalid",
  "screen_gone",
  "session_ended",
  "wrong_state",
  "match_required",
  "drop_disabled",
  "pass_required",
] as const;
const LEAVING = ["pass_required"] as const;

const LIMITS = "Per address, then per person.";
const PART_LIMITS = "Per address, then per person; a budget of part sends an upload, which refills.";
const STAGE_LIMITS = "Per session.";

export const uploadsEntries = [
  {
    methods: ["GET"],
    path: "/api/uploads",
    summary: "The person's open uploads into the library, newest first, 20 at most.",
    access: "member",
    credential: COOKIE,
    before: "Signed in.",
    limits: LIMITS,
    rates: { RL_MEMBER_IP: 300, RL_LIBRARY: 120 },
    query: z.looseObject({ folderId: z.string().optional() }),
    answers: { 200: uploadList },
    errors: [...ALWAYS, "rate_limited", "auth_required"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/uploads",
    summary: "Open an upload into the library, or get the open one of the same file again.",
    access: "member",
    credential: COOKIE,
    before: "Signed in.",
    headers: `\`Idempotency-Key\`: a UUID per attempt, sent again on retry. ${JSON_HEADERS}`,
    limits: `${LIMITS} The library's room, its file count, the largest file and the day's uploads.`,
    rates: { RL_MEMBER_IP: 300, RL_LIBRARY: 120 },
    body: libraryCreateBody,
    answers: { 200: z.union([uploadOpened, uploadDuplicate]), 201: uploadOpened },
    errors: [
      ...JSON_WRITE,
      ...MEMBER,
      "service_busy",
      "idempotency_key_reused",
      "bad_type",
      "quota_exceeded",
      "library_full",
      "upload_busy",
      "upload_gone",
    ],
    duplicate: "keyed",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/uploads/:id/urls",
    summary: "Where to send these parts; a stored one is left out of the answer.",
    access: "member",
    credential: COOKIE,
    before: BEFORE_PART,
    headers: JSON_HEADERS,
    limits: LIMITS,
    rates: { RL_UPLOAD_IP: 3000, RL_UPLOAD_PART: 240 },
    body: partUrlsBody,
    answers: { 200: z.strictObject({ urls: z.array(partUrl) }) },
    errors: [...JSON_WRITE, ...MEMBER, "service_busy", "upload_gone"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["PUT"],
    path: "/api/uploads/:id/parts/:n",
    summary: `Store one part. ${PART_BODY}`,
    access: "member",
    credential: COOKIE,
    before: BEFORE_PART,
    headers: PART_HEADERS,
    limits: PART_LIMITS,
    rates: { RL_UPLOAD_IP: 3000, RL_UPLOAD_PART: 240 },
    answers: { 200: partStored },
    errors: [
      ...RAW_WRITE,
      ...MEMBER,
      "bad_request",
      "length_required",
      "service_busy",
      "upload_gone",
      "upload_aborted",
    ],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/uploads/:id/complete",
    summary: "Join the parts and check the file. `onClash` says what to do with a name the folder already holds.",
    access: "member",
    credential: COOKIE,
    before: "Every part stored (else `bad_request`: read the state and send the gaps).",
    headers: JSON_HEADERS,
    limits: LIMITS,
    rates: { RL_UPLOAD_IP: 3000, RL_LIBRARY: 120 },
    body: completeBody,
    answers: { 200: uploadCompleted },
    errors: [...JSON_WRITE, ...MEMBER, "service_busy", "upload_busy", "upload_gone", "size_mismatch"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["GET"],
    path: "/api/uploads/:id",
    summary: "The upload as it stands: the stored parts, and the file once completed.",
    access: "member",
    credential: COOKIE,
    before: "An upload of the caller's own.",
    limits: LIMITS,
    rates: { RL_UPLOAD_IP: 3000, RL_UPLOAD_PART: 240 },
    answers: { 200: uploadState },
    errors: [...ALWAYS, "rate_limited", ...MEMBER],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["DELETE"],
    path: "/api/uploads/:id",
    summary: "Cancel an open upload and give its room back; a finished one is left as it is.",
    access: "member",
    credential: COOKIE,
    before: "An upload of the caller's own.",
    limits: LIMITS,
    rates: { RL_UPLOAD_IP: 3000, RL_UPLOAD_PART: 240 },
    answers: { 204: { kind: "empty", note: "Cancelled, or already over." } },
    errors: [...RAW_WRITE, ...MEMBER, "upload_busy"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/stage",
    summary: "Add a File: open a phone's upload into its session, or get the open one of the same file again.",
    access: "phone",
    credential: PID,
    before: "A paired phone, confirmed, its session still choosing; a guest's or a demo's also while it runs.",
    headers: JSON_HEADERS,
    limits:
      "Per address. A session's file count and bytes, the room for all sessions' files, and a day's new guest files per network.",
    rates: { RL_UPLOAD: 120 },
    body: stageCreateBody,
    answers: { 200: uploadOpened, 201: uploadOpened },
    errors: [
      ...JSON_WRITE,
      ...STAGE,
      "service_busy",
      "bad_type",
      "file_type_refused",
      "mp4_only",
      "decks_spent",
      "guests_paused",
      "storage_full",
      "session_full",
      "upload_busy",
      "upload_gone",
    ],
    leaving: LEAVING,
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/stage/:id/urls",
    summary: "Where to send these parts of an added file.",
    access: "phone",
    credential: PID,
    before: BEFORE_PART,
    headers: JSON_HEADERS,
    limits: STAGE_LIMITS,
    rates: { RL_UPLOAD_PART: 240 },
    body: partUrlsBody,
    answers: { 200: z.strictObject({ urls: z.array(partUrl) }) },
    errors: [...JSON_WRITE, ...STAGE, "not_found", "service_busy", "upload_gone"],
    leaving: LEAVING,
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["PUT"],
    path: "/api/stage/:id/parts/:n",
    summary: `Store one part of an added file. ${PART_BODY}`,
    access: "phone",
    credential: PID,
    before: BEFORE_PART,
    headers: PART_HEADERS,
    limits: "Per session; a budget of part sends a file, past which the upload closes (`upload_gone`).",
    rates: { RL_UPLOAD_PART: 240 },
    answers: { 200: partStored },
    errors: [
      ...RAW_WRITE,
      ...STAGE,
      "not_found",
      "bad_request",
      "length_required",
      "guests_paused",
      "service_busy",
      "upload_gone",
      "upload_aborted",
    ],
    leaving: LEAVING,
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/stage/:id/complete",
    summary: "Join and check an added file: ready in the session, or refused and gone.",
    access: "phone",
    credential: `${PID} A signed-in owner's cookie goes with it, and then the file is saved to their library too.`,
    before: "Every part stored.",
    headers: JSON_HEADERS,
    limits: "Per session, then per address in a count of its own.",
    rates: { RL_LIBRARY: 120, RL_CONTROL: 300 },
    body: emptyBody,
    answers: { 200: stageCompleted },
    errors: [
      ...JSON_WRITE,
      ...STAGE,
      "not_found",
      "guests_paused",
      "service_busy",
      "upload_busy",
      "upload_gone",
      "size_mismatch",
    ],
    leaving: LEAVING,
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["GET"],
    path: "/api/stage/:id",
    summary: "An added file's upload as it stands.",
    access: "phone",
    credential: PID,
    before: "A file of this session.",
    limits: STAGE_LIMITS,
    rates: { RL_UPLOAD_PART: 240 },
    answers: { 200: uploadState },
    errors: [...ALWAYS, "rate_limited", ...STAGE, "not_found"],
    leaving: LEAVING,
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["DELETE"],
    path: "/api/stage/:id",
    summary: "Take an added file back out of the session, sent or not.",
    access: "phone",
    credential: PID,
    before: "A file of this session.",
    limits: STAGE_LIMITS,
    rates: { RL_UPLOAD_PART: 240 },
    answers: { 204: { kind: "empty", note: "Gone from the session." } },
    errors: [...RAW_WRITE, ...STAGE, "not_found", "upload_busy"],
    leaving: LEAVING,
    duplicate: "safe",
    status: "used",
  },
] as const satisfies readonly RouteEntry[];
