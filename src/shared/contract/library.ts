// Contract, library: a member's files, folders and links, the trash, and the screens showing them. The member's two
// exports are with the account.
//
// The page reads everything at once (GET /api/library/tree, with its ETag) and reads it again after a write. Every write
// is an absolute state: sent twice, it lands the same result. A write over many ids answers each one in
// `{done, refused}`; when none landed, the status is the first refusal's and `code` names it, in JSON rather than
// problem+json.

import { z } from "zod";
import { emptyBody } from "./requests.ts";
import {
  libraryCopyBody,
  libraryDeleteBody,
  libraryFolderBody,
  libraryItemsBody,
  libraryLinkBody,
  libraryMoveBody,
  libraryNameBody,
  libraryPrefsBody,
  libraryPreviewBody,
  libraryTrashBody,
} from "./requests-library.ts";
import { ALWAYS, type RouteEntry, WRITE } from "./route.ts";

const count = z.number().int().min(0);
const time = z.number();

/** What a conversion read from a file, for its Information rows. */
export const libraryInfo = z.strictObject({
  w: count.optional(),
  h: count.optional(),
  durationMs: count.optional(),
  taken: z.string().optional(),
  camera: z.string().optional(),
  lens: z.string().optional(),
  fnum: z.number().optional(),
  shutter: z.string().optional(),
  iso: count.optional(),
  software: z.string().optional(),
  colorSpace: z.string().optional(),
  profile: z.string().optional(),
  codec: z.string().optional(),
  fps: z.number().optional(),
  audio: z.string().optional(),
});

export const libraryFile = z.strictObject({
  id: z.string(),
  name: z.string(),
  ext: z.string(),
  /** The row's glyph. */
  kind: z.enum(["deck", "document", "sheet", "image", "video"]),
  bytes: count,
  status: z.enum(["checking", "ready", "refused"]),
  /** Why a `refused` file was refused. */
  refusal: z.string().optional(),
  createdAt: time,
  updatedAt: time,
  lastPresentedAt: time.optional(),
  openedAt: time.optional(),
  folderId: z.string().optional(),
  trashedAt: time.optional(),
  purgeAfter: time.optional(),
  disabled: z.boolean(),
  derived: z.strictObject({
    state: z.enum(["none", "preparing", "ready", "failed"]),
    /** Why it failed or waits for tomorrow; `internal` for a fault with no words of its own. */
    code: z.string().optional(),
    done: count.optional(),
    total: count.optional(),
    pages: count.optional(),
    fontsMissing: z.array(z.string()).optional(),
    info: libraryInfo.optional(),
  }),
  /** A picture on the file host, good for a few minutes. */
  thumb: z.string().optional(),
});
export type LibraryFile = z.infer<typeof libraryFile>;

export const libraryLink = z.strictObject({
  id: z.string(),
  name: z.string(),
  url: z.string(),
  title: z.string().optional(),
  site: z.string().optional(),
  folderId: z.string().optional(),
  icon: z.string().optional(),
  pic: z.string().optional(),
  createdAt: time,
  updatedAt: time,
  trashedAt: time.optional(),
  purgeAfter: time.optional(),
});
export type LibraryLink = z.infer<typeof libraryLink>;

/** A live folder of the whole tree. */
export const libraryFolder = z.strictObject({
  id: z.string(),
  parentId: z.string().nullable(),
  name: z.string(),
  createdAt: time,
  updatedAt: time,
});
/** A trashed folder with what it holds: the trash's top folders. */
export const libraryFolderCount = z.strictObject({
  id: z.string(),
  name: z.string(),
  items: count,
  purgeAfter: time.optional(),
});

const bytes = z.number().min(0);
const quota = z.strictObject({ used: bytes, reserved: bytes, limit: bytes });
const trashCount = { count, bytes: count };
export const libraryLimits = z.strictObject({
  folderDepth: count,
  maxFolders: count,
  trashDays: count,
  maxFileBytes: count,
  largeFileChoiceBytes: count,
});
const inForce = z.enum(["on", "readonly", "off"]);
const switches = z.strictObject({ uploads: inForce, previews: inForce, export: inForce });
const account = z.strictObject({ state: z.literal("active"), admin: z.boolean() });
/** Any of sort, trashSort, cols, types and pins (public/js/shared/prefs.js). */
const prefs = z.record(z.string(), z.unknown());

export const libraryTree = z.strictObject({
  folders: z.array(libraryFolder),
  files: z.array(libraryFile),
  links: z.array(libraryLink),
  trash: z.strictObject({
    ...trashCount,
    files: z.array(libraryFile),
    links: z.array(libraryLink),
    folders: z.array(libraryFolderCount),
  }),
  quota,
  limits: libraryLimits,
  prefs,
  /** `public` is absent while public pages are off: then no page shows a trace of them. */
  switches: switches.extend({ public: z.literal("on").optional() }),
  account,
});
export type LibraryTree = z.infer<typeof libraryTree>;

export const libraryScreens = z.strictObject({
  screens: z.array(
    z.strictObject({ sessionId: z.string(), label: z.string(), fileIds: z.array(z.string()), startedAt: time }),
  ),
});

const batch = {
  done: z.array(z.string()),
  refused: z.array(z.strictObject({ id: z.string(), code: z.string() })),
};
/** The names of the screens that still show something this call trashed. */
const leftScreens = z.array(z.string()).optional();
const within = z.array(z.string()).optional();
const copies = z.array(z.strictObject({ id: z.string(), copy: z.string() }));
const trashedMany = z.strictObject({ ...batch, leftScreens });
const restoredMany = z.strictObject({ ...batch, within });
const movedMany = z.strictObject({ ...batch, replaced: z.array(z.string()), leftScreens });
const copiedMany = z.strictObject({ ...batch, copies, within });
/** No id landed: the same answer, with the first refusal's `code` and status. */
export const libraryRefused = z.strictObject({ ...batch, code: z.string() });
const restoredRefused = libraryRefused.extend({ within });
const movedRefused = libraryRefused.extend({ replaced: z.array(z.string()) });
const copiedRefused = libraryRefused.extend({ copies, within });

const COOKIE = "The sign-in cookie, which the browser sends.";
const KEY = "`Idempotency-Key`, a UUID, optional: the same key and body within a day answer the first answer again.";
const MEMBER = ["auth_required", "account_deleting", "rate_limited"] as const;
const READ = [...ALWAYS, ...MEMBER] as const;
const WRITES = [...WRITE, ...MEMBER] as const;
const KEYED = [...WRITES, "idempotency_key_reused"] as const;

const member = {
  access: "member",
  credential: COOKIE,
  before: "Signed in.",
  limits: "Per address, then per person.",
  rates: { RL_MEMBER_IP: 300, RL_LIBRARY: 120 },
} as const;

export const libraryEntries = [
  {
    ...member,
    methods: ["GET"],
    path: "/api/library/tree",
    summary: "The whole library: folders, files, links, the trash, the quota, the limits and the preferences.",
    headers: "`If-None-Match` with the last ETag answers 304.",
    answers: { 200: libraryTree, 304: { kind: "empty", note: "Unchanged since the ETag sent." } },
    errors: READ,
    duplicate: "safe",
    status: "used",
  },
  {
    ...member,
    methods: ["POST"],
    path: "/api/library/:id/preview",
    summary: "A base address on the file host for one file's viewer bundle or original, good for 5 minutes.",
    body: libraryPreviewBody,
    answers: { 200: z.strictObject({ base: z.string(), exp: time }) },
    errors: [...WRITES, "not_found", "file_disabled", "service_busy"],
    duplicate: "makes another",
    status: "used",
  },
  {
    ...member,
    methods: ["PATCH"],
    path: "/api/library/:id",
    summary: "Rename a file; the extension stays.",
    body: libraryNameBody,
    answers: { 200: libraryFile },
    errors: [...WRITES, "not_found"],
    duplicate: "safe",
    status: "used",
  },
  {
    ...member,
    methods: ["POST"],
    path: "/api/library/:id/retry",
    summary: "Convert a file whose conversion failed, again.",
    before: "`derived.state` is `failed`.",
    body: emptyBody,
    answers: { 202: libraryFile },
    errors: [...WRITES, "not_found", "file_disabled", "convert_unavailable"],
    duplicate: "safe",
    status: "used",
  },
  {
    ...member,
    methods: ["POST"],
    path: "/api/library/trash",
    summary: "Files, folders and links into the trash. `within` (an Undo): refuse a folder that holds anything else.",
    headers: KEY,
    body: libraryTrashBody,
    answers: { 200: trashedMany, 404: libraryRefused, 409: libraryRefused },
    errors: [...KEYED, "not_found", "folder_changed"],
    duplicate: "keyed",
    status: "used",
  },
  {
    ...member,
    methods: ["POST"],
    path: "/api/library/restore",
    summary: "Files, folders and links out of the trash.",
    headers: KEY,
    body: libraryItemsBody,
    answers: { 200: restoredMany, 404: restoredRefused },
    errors: [...KEYED, "not_found"],
    duplicate: "keyed",
    status: "used",
  },
  {
    ...member,
    methods: ["POST"],
    path: "/api/library/trash/delete",
    summary: "Delete for good now: the ids named (`ids` are files), or `all` the trash.",
    headers: KEY,
    body: libraryDeleteBody,
    answers: {
      202: z.union([z.strictObject({ due: count }), z.strictObject({ ...batch, due: count })]),
      404: libraryRefused.extend({ due: count }),
    },
    errors: [...KEYED, "not_found"],
    duplicate: "keyed",
    status: "used",
  },
  {
    ...member,
    methods: ["POST"],
    path: "/api/library/move",
    summary: "Files, folders and links into a folder (`to`; null is the top).",
    headers: KEY,
    body: libraryMoveBody,
    answers: { 200: movedMany, 400: movedRefused, 404: movedRefused },
    errors: [...KEYED, "not_found"],
    duplicate: "keyed",
    status: "used",
  },
  {
    ...member,
    methods: ["POST"],
    path: "/api/library/copy",
    summary: "Copies of files and folders in a folder.",
    headers: KEY,
    body: libraryCopyBody,
    answers: {
      201: copiedMany,
      400: copiedRefused,
      404: copiedRefused,
      409: copiedRefused,
      429: copiedRefused,
      500: copiedRefused,
      503: copiedRefused,
      507: copiedRefused,
    },
    errors: [...KEYED, "not_found", "quota_exceeded", "library_full", "service_busy"],
    duplicate: "keyed",
    status: "used",
  },
  {
    ...member,
    methods: ["POST"],
    path: "/api/library/folders",
    summary: "A new folder; a name already there is numbered.",
    headers: KEY,
    body: libraryFolderBody,
    answers: { 201: z.strictObject({ id: z.string() }) },
    errors: [...KEYED, "not_found"],
    duplicate: "keyed",
    status: "used",
  },
  {
    ...member,
    methods: ["PATCH"],
    path: "/api/library/folders/:id",
    summary: "Rename a folder.",
    body: libraryNameBody,
    answers: { 200: z.strictObject({}) },
    errors: [...WRITES, "not_found"],
    duplicate: "safe",
    status: "used",
  },
  {
    ...member,
    methods: ["POST"],
    path: "/api/library/links",
    summary: "Add a link; its title, icon and picture are fetched before the answer.",
    headers: KEY,
    limits: "Per address, then per person; the fetch has a limit of its own.",
    rates: { RL_MEMBER_IP: 300, RL_LIBRARY: 120, RL_LINK: 10 },
    body: libraryLinkBody,
    answers: { 201: libraryLink },
    errors: [...KEYED, "not_found", "library_full", "service_busy"],
    duplicate: "keyed",
    status: "used",
  },
  {
    ...member,
    methods: ["PATCH"],
    path: "/api/library/links/:id",
    summary: "Rename a link.",
    body: libraryNameBody,
    answers: { 200: libraryLink },
    errors: [...WRITES, "not_found"],
    duplicate: "safe",
    status: "used",
  },
  {
    ...member,
    methods: ["PUT"],
    path: "/api/me/prefs",
    summary: "Save the library's view preferences; a key sent replaces that key, the rest stay.",
    body: libraryPrefsBody,
    answers: { 200: z.strictObject({ prefs }) },
    errors: WRITES,
    duplicate: "safe",
    status: "used",
  },
  {
    ...member,
    methods: ["GET"],
    path: "/api/me/screens",
    summary: "The screens now showing this member's files.",
    answers: { 200: libraryScreens },
    errors: READ,
    duplicate: "safe",
    status: "offered",
  },
  {
    ...member,
    methods: ["DELETE"],
    path: "/api/me/screens/:sessionId",
    summary: "End one of those screens; one already gone answers 0.",
    body: emptyBody,
    answers: { 200: z.strictObject({ ended: count }) },
    errors: WRITES,
    duplicate: "safe",
    status: "offered",
  },
] as const satisfies readonly RouteEntry[];
