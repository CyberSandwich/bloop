// Contract, files: the phone's list, approving from it, the links a screen opens and the speaker notes.
//
// A worked sequence: after the claim, GET /api/files gives rows and folders; POST /api/approve {ids} with 1 to 30 of
// those ids, in no particular order. The screen gets `state` then `open {item, links}`. To open something again, or
// another way, the screen asks POST /api/screen/link {purpose, item, approvedAt}; `approvedAt` is the view's.
//
// On `auth_required` the phone page signs in: `location.assign("/signin?next=/a")`. With the OneDrive source only,
// `auth_required` and `consent_declined` go to `/auth/start`, which connects the drive.
//
// Page modules: core/files.js (the list), phone/choose.js (ticking), phone/actions.js (approving), public/js/launcher.js
// (the screen's links and fallbacks), core/notes.js and core/live-pages.js (notes and the phone's page preview).

import { z } from "zod";
import { fileItem, linkItem, linkSet, listFolder, phoneView } from "./pairing.ts";
import { addBody, approveBody, linkBody, notesQuery, slideQuery } from "./requests.ts";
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
  /** A module file's module id and face, as the library's row has them (library.ts). */
  module: z.string().optional(),
  face: z.string().optional(),
});
export type FileEntry = z.infer<typeof fileEntry>;
export const linkEntry = linkItem.extend({ id: z.string(), folderId: z.string().nullable().optional() });
export type LinkEntry = z.infer<typeof linkEntry>;
export const entry = z.discriminatedUnion("kind", [fileEntry, linkEntry]);
export type Entry = z.infer<typeof entry>;
export const filesResponse = z.strictObject({
  items: z.array(entry),
  folders: z.array(listFolder).optional(),
  /** The ids of files, links and folders the person marked in the library to come ticked; absent when there are none. */
  preselected: z.array(z.string()).optional(),
  /** `on`: this person may make and present a module, so the phone offers New Module. Absent otherwise. */
  modules: z.literal("on").optional(),
});
export type FilesResponse = z.infer<typeof filesResponse>;

export type LinkPurpose = (typeof LINK_PURPOSES)[number];
export const linkResponse = z.strictObject({
  item: z.number().int().min(0),
  id: z.string().optional(),
  links: linkSet,
});
export type LinkResponse = z.infer<typeof linkResponse>;

/** One paragraph of a note: in a list or not, `level` deep in it, its words in runs of one look. A break in it is "\n". */
export const noteLine = z.strictObject({
  list: z.enum(["bullet", "number"]).optional(),
  level: z.number().int().min(0).max(8).optional(),
  runs: z.array(
    z.strictObject({ text: z.string(), bold: z.literal(true).optional(), italic: z.literal(true).optional() }),
  ),
});
export type NoteLine = z.infer<typeof noteLine>;
/** `rich`: the same notes with PowerPoint's bold, italics and lists, one entry a page; absent where only the words are known. */
export const notesResponse = z.strictObject({
  notes: z.array(z.string()),
  rich: z.array(z.array(noteLine)).optional(),
});

/**
 * By item id, the library's id (no version) of each item that is the member's own file, module or saved link; to a guest,
 * the id its file had in `staged`, and for a link the SHA-256 of its address, in hex. An item that is not in it, one a member added from the phone, has nothing in the
 * library. An item's id never names another file, so an answer stays true: ask again only for an item that was not there.
 */
export const ownResponse = z.strictObject({ own: z.record(z.string(), z.string()) });
export type OwnResponse = z.infer<typeof ownResponse>;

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
    before:
      "A confirmed claim; from the library or a demo also in a session, to add from. A guest has no list: its answer is empty, and it presents what it added (`staged`).",
    limits: "Per address, then per screen; a library list holds at most 2,000 files.",
    rates: { RL_CONTROL_IP: 1200, RL_FILES: 20 },
    answers: { 200: filesResponse },
    errors: [...ALWAYS, ...PHONE, ...SOURCE, "no_files", "wrong_state", "match_required", "rate_limited"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/approve",
    summary: "Show these on the screen: the first presents at once, if it can stand in the screen's page.",
    access: "phone",
    credential: `${PID} A signed-in owner's cookie goes with it.`,
    before:
      "Live: the ids were in the last GET /api/files answer; a guest has none (`file_not_found`) and names its own files in `staged`. A guest's or a demo's phone gives web addresses in `links`; one that is not https at a public host is `bad_request`, a member's `wrong_state`, since its links have ids. 1 to 30 in all, every staged one `ready` in the view (else `wrong_state`). Set no time limit on the request: a slow approve lands.",
    limits: "Per address, then per pairing.",
    rates: { RL_CONTROL_IP: 1200, RL_CONTROL: 300 },
    body: approveBody,
    answers: { 200: phoneView },
    errors: [
      ...WRITE,
      ...PHONE,
      ...SOURCE,
      "wrong_state",
      "session_ended",
      "match_required",
      "screen_outdated",
      "rate_limited",
    ],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/session/items",
    summary: "Add these to the session that runs, behind its items; the screen shows none of them until told to.",
    access: "phone",
    credential: `${PID} A signed-in owner's cookie goes with it.`,
    before:
      "Approved. A member names entries of the library alone (`ids`; `staged` or `links` is `wrong_state`); a guest's or a demo's phone names what it sent as for /api/approve, a guest no `ids` (`file_not_found`), and what it sent meets the switches of POST /api/stage (`drop_disabled`). OneDrive is `wrong_state`. All are added or none: one not in the list, or listed as `preparing` and not a deck, is `file_not_found`; one the session has already is `wrong_state` (the answer to a repeat too), and more than 30 in all `session_full`.",
    limits: "Per address, then per screen; one budget with GET /api/files.",
    rates: { RL_CONTROL_IP: 1200, RL_FILES: 20 },
    body: addBody,
    answers: { 200: phoneView },
    errors: [
      ...WRITE,
      ...PHONE,
      ...SOURCE,
      "wrong_state",
      "session_ended",
      "session_full",
      "screen_outdated",
      "match_required",
      "drop_disabled",
      "pass_required",
      "rate_limited",
    ],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["GET"],
    path: "/api/session/own",
    summary:
      "Which file, module or link of the member's library each item of the session is, or which of its added files for a guest; no view says it.",
    access: "phone",
    credential: `${PID} An owner's: and the sign-in it was claimed with.`,
    before: "Approved, live, with the library or a guest's phone; a demo or OneDrive is `wrong_state`.",
    limits: "Per address, then per pairing.",
    rates: { RL_CONTROL_IP: 1200, RL_CONTROL: 300 },
    answers: { 200: ownResponse },
    errors: [...ALWAYS, ...PHONE, "auth_required", "wrong_state", "session_ended", "rate_limited"],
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
    rates: { RL_FETCH: 900 },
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
    rates: { RL_BUNDLE: 1800 },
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
    summary:
      "The speaker notes of an approved item, one string a page, and their look where it is known; none for a source without notes.",
    access: "phone",
    credential: PID,
    before: "Approved.",
    limits: "Per address, then per pairing; one budget with the remote's commands.",
    rates: { RL_CONTROL_IP: 1200, RL_CONTROL: 300 },
    query: notesQuery,
    answers: { 200: notesResponse },
    errors: [...ALWAYS, ...PHONE, "bad_request", "rate_limited", "wrong_state", "file_not_found", "auth_required"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["GET"],
    path: "/api/notes/slide",
    summary:
      "One page of a converted deck as a picture, for the phone's preview; with `small=1` the small picture of any converted file.",
    access: "phone",
    credential: PID,
    before:
      "An item with `derived.slides`: a library file, or one that a guest or a demo's phone added; of these also before the approval, by the `id` in `staged`. With `small=1` also a file the owner's phone added, once its copy in their library is converted.",
    limits: "Per address, one budget with the library's previews; then per pairing, one with the remote's commands.",
    rates: { RL_PREVIEW: 600, RL_CONTROL: 300 },
    query: slideQuery,
    answers: { 200: { kind: "image", note: "image/webp. Every miss is file_not_found." } },
    errors: [...ALWAYS, ...PHONE, "bad_request", "rate_limited", "file_not_found"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["GET"],
    path: "/api/session/picture/:id/:item",
    summary:
      "A saved link's picture, for an `<img>` on the presenting phone: the path is the item's `preview` in its view.",
    access: "member",
    credential: "The sign-in's cookie, the one the session was claimed with; no pairing is sent.",
    before: "Approved, live, a link item with a stored picture.",
    limits: "Per address; one budget with the library's previews.",
    rates: { RL_PREVIEW: 600 },
    answers: {
      200: { kind: "image", note: "image/png, jpeg, gif or webp. Every miss is not_found: draw the link's glyph." },
    },
    errors: [...ALWAYS, "auth_required", "rate_limited", "not_found"],
    duplicate: "safe",
    status: "used",
  },
] as const satisfies readonly RouteEntry[];
