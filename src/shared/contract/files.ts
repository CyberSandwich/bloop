// Contract, files: the phone's list, approving from it, the links a screen opens and the speaker notes.
//
// A worked sequence: after the pick, GET /api/files gives rows and folders; POST /api/approve {ids} with 1 to 12 of
// those ids, in no particular order. The screen gets `state` then `open {item, links}`. To open something again, or
// another way, the screen asks POST /api/screen/link {purpose, item, approvedAt}; `approvedAt` is the view's.
//
// On `auth_required` the phone page signs in: `location.assign("/signin?next=/a")`. With the OneDrive source only,
// `auth_required` and `consent_declined` go to `/auth/start`, which connects the drive.
//
// Page modules: core/files.js (the list), phone/choose.js (ticking), phone/actions.js (approving), public/js/launcher.js
// (the screen's links and fallbacks), core/notes.js and core/live-pages.js (notes and the phone's page preview).

import { z } from "zod";
import { fileItem, linkItem, linkSet, phoneView } from "./pairing.ts";
import { approveBody, linkBody, notesQuery, slideQuery } from "./requests.ts";
import { ALWAYS, PID, type RouteEntry, WRITE } from "./route.ts";
import type { LINK_PURPOSES } from "./values.ts";

/** A row of the phone's list; approve names entries by id. */
export const fileEntry = fileItem.extend({
  /** The source's id (an entry id, not an item id); opaque to the phone. */
  id: z.string(),
  modifiedAt: z.number(),
  /** The folder it sits in; null at the top; absent from a flat source. */
  folderId: z.string().nullable().optional(),
  /** Fonts its conversion had to stand in for; absent when none. The phone's alone, as `phoneItemExtra` is. */
  fontsMissing: z.array(z.string()).optional(),
  /**
   * Its conversion is not done; with `held` it does not start again today. A PowerPoint deck may be approved, and the screen shows its slides as they come; any
   * other type only once this is gone. Absent otherwise.
   */
  preparing: z.literal(true).optional(),
});
export type FileEntry = z.infer<typeof fileEntry>;
export const linkEntry = linkItem.extend({ id: z.string(), folderId: z.string().nullable().optional() });
export type LinkEntry = z.infer<typeof linkEntry>;
export const entry = z.discriminatedUnion("kind", [fileEntry, linkEntry]);
export type Entry = z.infer<typeof entry>;
/** A folder of the list, for display only: approve never takes a folder id. */
export const listFolder = z.strictObject({ id: z.string(), parentId: z.string().nullable(), name: z.string() });
export type ListFolder = z.infer<typeof listFolder>;
export const filesResponse = z.strictObject({ items: z.array(entry), folders: z.array(listFolder).optional() });
export type FilesResponse = z.infer<typeof filesResponse>;

export type LinkPurpose = (typeof LINK_PURPOSES)[number];
export const linkResponse = z.strictObject({ item: z.number().int().min(0), links: linkSet });
export type LinkResponse = z.infer<typeof linkResponse>;

export const notesResponse = z.strictObject({ notes: z.array(z.string()) });

// ---- Routes ---------------------------------------------------------------------------------------------------------
const PHONE = ["unauthorized", "pairing_invalid", "screen_gone"] as const;
/** What the source of the files may refuse with: the library's, then what only the OneDrive source adds. */
const ONEDRIVE = ["admin_consent_required", "consent_declined", "source_throttled", "source_unavailable"] as const;
const SOURCE = ["auth_required", "file_not_found", "file_type_refused", ...ONEDRIVE] as const;
const LINK = [
  ...ALWAYS,
  "rate_limited",
  "link_unknown",
  "link_expired",
  "link_exhausted",
  "link_revoked",
  "link_binding_failed",
  "upstream_failed",
  "file_not_found",
] as const;
const SCREEN = ["unauthorized", "rate_limited", "screen_gone"] as const;
const FILE_FAILS = "A refusal is problem+json; PowerPoint or the browser shows it, not a page.";

export const filesEntries = [
  {
    methods: ["GET"],
    path: "/api/files",
    summary: "What the phone may approve: files and links, with their folders when the source has any.",
    access: "phone",
    credential: `${PID} A signed-in owner's cookie goes with it.`,
    before: "An owner's claim with the number picked.",
    limits: "Per screen; a library list holds at most 2,000 files.",
    rates: { RL_FILES: 20 },
    answers: { 200: filesResponse },
    errors: [...ALWAYS, ...PHONE, ...SOURCE, "no_files", "wrong_state", "match_required", "rate_limited"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/approve",
    summary: "Show these on the screen.",
    access: "phone",
    credential: `${PID} A signed-in owner's cookie goes with it.`,
    before:
      "An owner's phone: a guest's gets `wrong_state` and shows no Approve, the screen's Open button approves its files. Live: the ids were in the last GET /api/files answer. 1 to 12 ids in all, every staged one `ready` in the view (else `wrong_state`). Set no time limit on the request: a slow approve lands.",
    limits: "None.",
    body: approveBody,
    answers: { 200: phoneView },
    errors: [...WRITE, ...PHONE, ...SOURCE, "wrong_state", "session_ended", "match_required"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/screen/link",
    summary: "A link for one item: a relaunch, a fallback, or a viewer's bundle.",
    access: "screen",
    credential: "`Authorization: Bearer <sid>`; the screen keeps the sid in sessionStorage.",
    before: "Approved; send the view's `approvedAt`.",
    limits: "A file's first link is free, then 5 a session; bundle links are not counted.",
    rates: { RL_CONTROL: 300 },
    body: linkBody,
    answers: { 200: linkResponse },
    errors: [...WRITE, ...SCREEN, "wrong_state", "file_not_found", "link_revoked", "mint_limit"],
    duplicate: "makes another",
    status: "used",
  },
  {
    methods: ["GET", "HEAD"],
    path: "/f/:token/:name",
    summary: "The file, for PowerPoint or the browser. The URL is the one in the `open` frame's links.",
    access: "link",
    credential: "The secret URL.",
    before: "A link from the `open` frame or POST /api/screen/link.",
    limits: "Per address, then per screen or link; first fetch within 10 minutes, then 2 minutes, 10 fetches.",
    rates: { RL_FETCH: 300 },
    answers: {
      200: { kind: "file", note: FILE_FAILS },
      206: { kind: "file", note: "The range asked of a video." },
      302: { kind: "redirect", note: "To the source's own download, where it has one." },
      416: { kind: "empty", note: "The range cannot be met." },
    },
    errors: [...LINK, "pdf_unavailable"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["GET", "HEAD"],
    path: "/b/:token/:rel*",
    summary: "A converted item's pages and media, read by the viewer: the `bundle` base plus a name it knows.",
    access: "link",
    credential: "The secret URL.",
    before: "A bundle link.",
    limits: "Per address, then per token.",
    rates: { RL_BUNDLE: 600 },
    answers: {
      200: { kind: "file", note: FILE_FAILS },
      206: { kind: "file", note: "One range." },
      416: { kind: "empty", note: "The range cannot be met." },
    },
    errors: [...LINK, "not_found"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["GET"],
    path: "/api/notes",
    summary: "The speaker notes of an approved item, one string a page; none for a source without notes.",
    access: "phone",
    credential: PID,
    before: "Approved.",
    limits: "Per address, then per pairing; one budget with the remote's commands.",
    rates: { RL_CONTROL: 300 },
    query: notesQuery,
    answers: { 200: notesResponse },
    errors: [...ALWAYS, ...PHONE, "bad_request", "rate_limited", "wrong_state", "file_not_found", "auth_required"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["GET"],
    path: "/api/notes/slide",
    summary: "One page of a converted library deck as a picture, for the phone's preview.",
    access: "phone",
    credential: PID,
    before: "Approved, a library item with `derived.slides`.",
    limits: "Per address, then per pairing; one budget with the remote's commands.",
    rates: { RL_CONTROL: 300 },
    query: slideQuery,
    answers: { 200: { kind: "image", note: "image/webp. Every miss is file_not_found." } },
    errors: [...ALWAYS, ...PHONE, "bad_request", "rate_limited", "file_not_found"],
    duplicate: "safe",
    status: "used",
  },
] as const satisfies readonly RouteEntry[];
