// Contract, pairing: a room screen and a phone, from the code to the end of the session, with the remote.
//
// A worked sequence (screen S, phone P; every body is JSON):
//   S POST /api/screens {mode:"live"}                  -> {sid, room, view}; keep sid in sessionStorage
//   S opens /api/screen/ws?ref=<ref>, sends hello {sid} <- state {view}; ref is the sid's part before the dot
//   S draws view.code (QR: view.code.qrUrl); sends code.next before view.code.expiresAt
//   P POST /api/claim {code, kind:"owner"}             -> {pid, choices}; keep pid in localStorage
//   P opens /api/pair/ws?ref=<ref>, sends hello {pid}  <- state {view}
//   S draws view.match; P POST /api/match {choice}     -> {view}
//   P GET /api/files, POST /api/approve {ids}          -> view with state "approved" (files.ts)
//   S <- state, then open {item, links}; opens the link or draws the item; sends launched or POSTs /api/screen/shown
//   P POST /api/control {item, page, present, seq}     -> view; S <- state with view.shown
//   P POST /api/end {} (or S POST /api/screen/end)     -> state "ended"; S asks code.next for a new code
//
// Page modules to use as they are: public/js/core/api.js (every fetch), core/channel.js (the socket, its reconnecting
// and the polling fallback; give it the state route), core/remote.js (the remote's commands and `seq`), core/pick.js (the
// number pick), core/length.js (session length), core/states.js (what a view means to a page).

import { z } from "zod";
import { EXTS } from "../../../public/js/shared/formats.js";
import { FRAME_VERSION } from "../../../public/js/shared/frame.js";
import {
  claimBody,
  createBody,
  emptyBody,
  kind,
  lengthBody,
  linkAnswerBody,
  linkAskBody,
  match,
  matchBody,
  mode,
  openMode,
  screenReport,
  shown,
  shownCommand,
} from "./requests.ts";
import { PID, type RouteEntry, WRITE } from "./route.ts";
import { SESSION_STATES } from "./states.ts";
import { ITEM_KINDS } from "./values.ts";

/**
 * The remote's rules. core/remote.js holds them; a page that uses it has nothing to do but call `tap`.
 */
export const REMOTE_RULES = [
  "A command is absolute: it names the whole `shown`, so sending it again changes nothing.",
  "`seq` is the sender's clock in ms, above both the last one it sent and `view.seq` (a reload's clock may be behind).",
  "A command whose `seq` is not above the last applied from that sender is ignored; the answer is the current view.",
  "`view.shown` null: nobody has moved yet; the screen shows the first file's first page, not presenting.",
  "`step` is the builds shown on this page, absent is 0, -1 is all of them. A command to another page or item drops `step` and `steps`; `steps` is the screen's to report and is never sent by the phone.",
  "A new item starts at page 1, or where this phone last saw it, playing with sound, presenting only if it can.",
  "`black` hides the picture while presenting. The next tap only brings it back, on the page it was on, unless the tap stops presenting or picks another item.",
  "Pages: 1 to `derived.pages`; an unconverted demo deck has its pre-rendered pages (core/demo.js `pagesOf`), else 1.",
  "Show a tap at once, then the server's `shown`: of two views keep the larger `v`. While commands are out, draw your own last one.",
  "`awaits` is true from a phone's turn until the screen says it drew it (the `seen` frame, or a report on that view). A phone that waits longer than a second says so.",
  "A screen reports its own taps with the `v` of the last view it applied as `base`; a report older than the phone's last turn is ignored.",
  "After a socket gap the next `state` frame or the state route is the whole truth. `open` is not sent again: ask POST /api/screen/link.",
] as const;

export const sessionState = z.enum(SESSION_STATES);
export const endReason = z.enum(["phone", "screen", "auto", "canceled", "claim_timeout", "error", "account"]);
export const fileType = z.enum(EXTS as [string, ...string[]]) as unknown as z.ZodType<
  import("../protocol/core.ts").FileType,
  import("../protocol/core.ts").FileType
>;
const count = z.number().int().min(0);
/** Epoch ms. */
const time = z.number();

export const roomView = z.strictObject({ registered: z.boolean() });
export type RoomView = z.infer<typeof roomView>;
export const codeView = z.strictObject({ code: z.string(), expiresAt: time, qrUrl: z.string() });
export type CodeView = z.infer<typeof codeView>;

const itemKind = z.enum(ITEM_KINDS);
export type ItemKind = z.infer<typeof itemKind>;

/** The screen-safe derived flags: exactly these keys (PAIR-16). */
export const derivedFlags = z.strictObject({
  slides: z.boolean(),
  pdf: z.boolean(),
  pages: z.number().int().min(1).nullable(),
  motion: z.boolean(),
});
export type DerivedFlags = z.infer<typeof derivedFlags>;

/** Why a conversion gave no result: a daily cap (`day`), or any other refusal or failure. */
const held = z.enum(["day", "failed"]);
export type Held = z.infer<typeof held>;

/** One approved file: what a page may show of it. No source id or URL (SRC-01). */
export const fileItem = z.strictObject({
  kind: z.literal("file"),
  /** Server-assigned and opaque, unique in the session, fixed at approval. Ids repeat across sessions. */
  id: z.string(),
  name: z.string(),
  type: fileType,
  /** Bytes, when the source gave a size. */
  size: count.nullable(),
  /** Which viewer shows it, set by the server. */
  show: itemKind.optional(),
  /** What conversion produced; null for a demo, Graph or unconverted guest file. */
  derived: derivedFlags.nullable().optional(),
  /** Its conversion ended with no result: it stays the original for this session. */
  held: held.optional(),
});
export type FileItem = z.infer<typeof fileItem>;

/** One approved web link: https only, its host judged by the server (LINK-01). The screen shows a card, never a frame. */
export const linkItem = z.strictObject({
  kind: z.literal("link"),
  id: z.string(),
  url: z.string(),
  title: z.string(),
  /** A same-origin path to a thumbnail picture, never an absolute or third-party URL. */
  preview: z.string().exactOptional(),
});
export type LinkItem = z.infer<typeof linkItem>;

/** An approved item of a kind this version does not know: a card with its title, which nothing opens or turns. */
export const otherItem = z.strictObject({ kind: z.literal("other"), id: z.string(), title: z.string() });
export const item = z.discriminatedUnion("kind", [fileItem, linkItem, otherItem]);
export type Item = z.infer<typeof item>;

/** Phone-only extras on an item; never in a ScreenView. */
export const phoneItemExtra = z.strictObject({ notes: z.boolean(), fontsMissing: z.array(z.string()) });
export type PhoneItemExtra = z.infer<typeof phoneItemExtra>;

/**
 * The phone's last Open on a link item and how the screen answered (LINK-02). `n` grows with each ask, so a screen acts
 * on one ask once; `opened` is null until the screen reports whether its browser let the tab open.
 */
export const linkOpen = z.strictObject({
  item: z.string(),
  n: z.number().int(),
  opened: z.boolean().nullable(),
  /** The screen had no https link to open for this item. */
  refused: z.literal(true).optional(),
});
export type LinkOpen = z.infer<typeof linkOpen>;

/** A guest's upload in progress. Not sent by the present flow. */
const uploadView = z.strictObject({ bytes: count, total: count });

export const screenView = z.strictObject({
  state: sessionState,
  mode,
  kind: kind.nullable(),
  room: roomView,
  /** Only in "waiting". */
  code: codeView.nullable(),
  /** The two digits, from "claimed" to "open". */
  match: match.nullable(),
  /** The phone picked the match (always true for a demo); the ring closes on it. */
  confirmed: z.boolean(),
  /** From "approved"; files by name, then links by title. A link or a mint names an item by its index here. */
  items: z.array(item),
  /** Null until the remote or the screen's own tap sets it; null outside an approved session. */
  shown: shown.nullable(),
  /** True while the phone's latest turn is not yet drawn here: draw it, then send `seen`. */
  awaits: z.literal(true).optional(),
  /** Absent or null until the phone asks the screen to open a link. */
  linkOpen: linkOpen.nullable().optional(),
  openMode: openMode.nullable(),
  endsAt: time.nullable(),
  /** When this session was approved: unique per session, so a link request names the session it is for. */
  approvedAt: time.nullable(),
  /** The server will not move the end past this; null before approval. */
  latestEnd: time.nullable(),
  endReason: endReason.nullable(),
  upload: uploadView.nullable().meta({ leaving: true }),
  /** A file at least this many bytes offers the choice of how to open it. */
  choiceBytes: count,
  /** Files a guest phone added and nobody approved yet: a count and nothing else (DROP-17). 0 for an owner. */
  stagedCount: count,
  /** The last `control` seq applied from this screen (0 before any). */
  seq: count,
  /** Applied changes so far: of two views, the larger `v` is the newer; equal ones are one state. */
  v: count,
  /** The server's clock when the view was made. */
  now: time,
});
export type ScreenView = z.infer<typeof screenView>;

/** A staged file as its own phone sees it: no key, no digest, no thumbnail (DROP-18). */
const stagedView = z.strictObject({
  id: z.string(),
  name: z.string(),
  type: fileType,
  size: count,
  /** False while the bytes are still arriving or being checked; Approve waits for every ticked row. */
  ready: z.boolean(),
});

const extra = { extra: phoneItemExtra.optional() };
export const phoneView = z.strictObject({
  state: sessionState,
  mode,
  kind,
  room: roomView,
  /** Null while the pick is open: the phone never holds the real match before it is picked. */
  match: match.nullable(),
  /** Unconfirmed only: the three choices. */
  choices: z.array(match).nullable(),
  confirmed: z.boolean(),
  /** When the first item was shown, so the elapsed time survives a reload. */
  firstShownAt: time.nullable(),
  items: z.array(
    z.discriminatedUnion("kind", [fileItem.extend(extra), linkItem.extend(extra), otherItem.extend(extra)]),
  ),
  /** Files this phone added that are not yet approved; empty from approval on. */
  staged: z.array(stagedView),
  shown: shown.nullable(),
  /** True until the screen has drawn this phone's latest turn. */
  awaits: z.literal(true).optional(),
  linkOpen: linkOpen.nullable().optional(),
  openMode: openMode.nullable(),
  /** True once the screen was given a download link for any item; it stays on the ended view. */
  downloaded: z.boolean().optional(),
  /** True once the screen handed a file to PowerPoint; it stays on the ended view. */
  launched: z.boolean().optional(),
  /** When the session ends by itself; with `now`, the countdown. */
  endsAt: time.nullable(),
  endReason: endReason.nullable(),
  /** The largest file this phone may add, and the most one session's added files may total. */
  dropMaxBytes: count,
  sessionMaxBytes: count,
  /** The longest length the phone offers. */
  maxMinutes: count,
  /** The server will not move the end past this; null before approval. */
  latestEnd: time.nullable(),
  /** The last `control` seq applied from this phone (0 before any). */
  seq: count,
  v: count,
  now: time,
});
export type PhoneView = z.infer<typeof phoneView>;

/** One mint fills one field: the link for the purpose asked, the others stay null. */
export const linkSet = z.strictObject({
  /** `ms-powerpoint:ofv|u|<url>`, pptx only. */
  protocol: z.string().nullable(),
  download: z.string().nullable(),
  /** A PDF file's own view, or a deck's PDF rendition. */
  pdf: z.string().nullable(),
  /** An image or video, inline. */
  view: z.string().nullable(),
  /** The bundle base of a converted item, `.../b/<token>/`. */
  bundle: z.string().nullable().optional(),
});
export type LinkSet = z.infer<typeof linkSet>;

export const screenCreated = z.strictObject({
  /** `<ref>.<secret>`: the screen's credential. */
  sid: z.string(),
  room: roomView,
  view: screenView,
  /** The file host the screen asks GET /fo/ping on; null when none is set, and for a demo, whose files are the app's own. */
  fo: z.string().nullable(),
});
export const claimResponse = z.strictObject({
  /** `<ref>.<secret>`: the phone's credential. */
  pid: z.string(),
  room: roomView,
  /** Always null: the phone picks from `choices`. */
  match: match.nullable(),
  mode,
  kind,
  /** Always false; ignore it. */
  needsAuth: z.boolean().meta({ leaving: true }),
  dropMaxBytes: count,
  choices: z.array(match).nullable(),
});
export type ClaimResponse = z.infer<typeof claimResponse>;
export const matchResponse = z.strictObject({ view: phoneView });
export type MatchResponse = z.infer<typeof matchResponse>;

// ---- Request bodies -------------------------------------------------------------------------------------------------

// ---- Frames ---------------------------------------------------------------------------------------------------------
// Every frame is JSON `{v: 1, t, ...}`, at most 4 KB (public/js/shared/frame.js `encodeFrame`). The URL carries only
// `?ref=`; the first frame is the credential, due within 5 s. `{"v":1,"t":"ping"}` is answered with a pong. A socket
// closes with 1008 (a bad frame or credential), 1011 (a fault) or 1000; core/channel.js handles all of it.
const frame = <T extends string>(t: T) => z.strictObject({ v: z.literal(FRAME_VERSION as 1), t: z.literal(t) });

const errorFrame = frame("error").extend({ code: z.string(), now: time });
export const screenFrameOut = z.discriminatedUnion("t", [
  frame("state").extend({ view: screenView }),
  /** The links for item `item` (an index into `view.items`), sent once per mint, after the state that names it. */
  frame("open").extend({ item: count, links: linkSet, now: time }),
  errorFrame,
  frame("pong"),
]);
export const phoneFrameOut = z.discriminatedUnion("t", [
  frame("state").extend({ view: phoneView }),
  errorFrame,
  frame("pong"),
]);

// ---- Routes ---------------------------------------------------------------------------------------------------------
const SID = "`Authorization: Bearer <sid>`; the screen keeps the sid in sessionStorage.";
const CREATED = "The screen exists (POST /api/screens).";
const CLAIMED = "The phone claimed a code (POST /api/claim).";
const SCREEN = [...WRITE, "unauthorized", "screen_gone"] as const;
const PHONE = [...WRITE, "unauthorized", "pairing_invalid", "screen_gone"] as const;
const CONTROL = "Per address, then per pairing or screen.";
const socket = { kind: "socket" as const, note: "A WebSocket; see the frames of this file." };
const gone = { kind: "empty" as const, note: "No such screen: an empty 410, read as `screen_gone`." };

const upgrade = <const P extends string>(path: P, who: "screen" | "phone") =>
  ({
    methods: ["GET"],
    path,
    summary: `The ${who}'s live updates.`,
    access: who,
    credential: `The first frame: hello {${who === "screen" ? "sid" : "pid"}}. The URL carries \`?ref=<ref>\` only.`,
    before: who === "screen" ? CREATED : CLAIMED,
    limits: "Per screen and network; 2 sockets waiting for their hello per network.",
    rates: { RL_UPGRADE: 30 },
    answers: { 101: socket, 410: gone },
    errors: ["internal", "forbidden_origin", "bad_request", "rate_limited"],
    duplicate: "safe",
    status: "used",
  }) as const satisfies RouteEntry;

/** What the two sides' actions share. Each side has its own helper so that its answer keeps its own type. */
const bodyless = <const P extends string>(path: P, summary: string) =>
  ({ methods: ["POST"], path, summary, limits: "None.", body: emptyBody, duplicate: "safe", status: "used" }) as const;

const screenAction = <const P extends string>(path: P, summary: string) =>
  ({
    ...bodyless(path, summary),
    access: "screen",
    credential: SID,
    before: CREATED,
    answers: { 200: screenView },
    errors: [...SCREEN, "wrong_state"],
  }) as const satisfies RouteEntry;

const phoneAction = <const P extends string>(path: P, summary: string) =>
  ({
    ...bodyless(path, summary),
    access: "phone",
    credential: PID,
    before: CLAIMED,
    answers: { 200: phoneView },
    errors: [...PHONE, "wrong_state"],
  }) as const satisfies RouteEntry;

export const pairingEntries = [
  {
    methods: ["POST"],
    path: "/api/screens",
    summary: "A new room screen.",
    access: "public",
    credential: "None.",
    before: "Nothing.",
    limits:
      "Per address, and one network's count in an hour; a demo screen has its own, and a cap on demo screens at once.",
    rates: { RL_CREATE: 120, RL_DEMO_CREATE: 12 },
    body: createBody,
    answers: { 201: screenCreated },
    errors: [...WRITE, "rate_limited", "not_found"],
    duplicate: "makes another",
    status: "used",
  },
  upgrade("/api/screen/ws", "screen"),
  {
    methods: ["GET"],
    path: "/api/screen/state",
    summary: "The screen's view. With no socket, poll it: each read also rotates a due code.",
    access: "screen",
    credential: SID,
    before: CREATED,
    limits: "None.",
    answers: { 200: screenView },
    errors: ["internal", "unauthorized", "screen_gone"],
    duplicate: "safe",
    status: "used",
  },
  screenAction("/api/screen/restart", "Drop the phone before approval and show a code again."),
  screenAction(
    "/api/screen/end",
    "End the session from the screen. The answer also clears the browser's storage (Clear-Site-Data).",
  ),
  {
    methods: ["POST"],
    path: "/api/claim",
    summary: "A phone takes a screen's code. `kind` owner (the default) needs a sign-in on a live screen.",
    access: "member",
    credential: "An owner's sign-in cookie, which the browser sends; a guest needs none.",
    before:
      "A code from the screen or its QR. On `auth_required`, sign in at `/signin?next=/a` and claim again with the same code and Idempotency-Key: core/early.js keeps them 5 minutes, core/boot-code.js takes them back.",
    headers:
      "`Idempotency-Key`: a UUID per attempt, sent again on retry. `X-Bloop-Nonce`: 32 random bytes, base64url, per tab, so a signed-out retry is recognized.",
    limits: "Per address, a demo code by its own too; 10 wrong codes in 10 minutes.",
    rates: { RL_CLAIM: 120, RL_DEMO_CLAIM: 20 },
    body: claimBody,
    answers: { 200: claimResponse },
    errors: [
      ...WRITE,
      "rate_limited",
      "code_malformed",
      "code_unknown",
      "code_expired",
      "code_taken",
      "auth_required",
      "drop_disabled",
      "pass_required",
      "not_found",
      "screen_gone",
      "idempotency_key_reused",
    ],
    leaving: ["pass_required"],
    duplicate: "keyed",
    status: "used",
  },
  upgrade("/api/pair/ws", "phone"),
  {
    methods: ["GET"],
    path: "/api/pair/state",
    summary: "The phone's view.",
    access: "phone",
    credential: PID,
    before: CLAIMED,
    limits: "None.",
    answers: { 200: phoneView },
    errors: ["internal", "unauthorized", "pairing_invalid", "screen_gone"],
    duplicate: "safe",
    status: "used",
  },
  phoneAction("/api/cancel", "Give the screen back before approval."),
  phoneAction("/api/end", "End the session from the phone."),
  {
    methods: ["POST"],
    path: "/api/match",
    summary: "The phone picks the number the screen shows, from `choices`. A wrong pick ends the claim.",
    access: "phone",
    credential: PID,
    before: "A claim answered `choices`.",
    headers: "`Idempotency-Key`: one UUID per tap, sent again if the number is tapped again.",
    limits: CONTROL,
    rates: { RL_CONTROL: 300 },
    body: matchBody,
    answers: { 200: matchResponse },
    errors: [...PHONE, "rate_limited", "wrong_state", "match_wrong", "idempotency_key_reused"],
    duplicate: "keyed",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/control",
    summary: "The remote: what the screen shall show. See REMOTE_RULES; use core/remote.js.",
    access: "phone",
    credential: PID,
    before: "Approved. Live: an owner's phone, on a deck, PDF, document, photo or video.",
    limits: CONTROL,
    rates: { RL_CONTROL: 300 },
    body: shownCommand,
    answers: { 200: phoneView },
    errors: [...PHONE, "rate_limited", "wrong_state", "file_not_found"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/screen/shown",
    summary: "The screen reports what it shows: its own taps, and its page after a reload.",
    access: "screen",
    credential: SID,
    before: "Approved.",
    limits: CONTROL,
    rates: { RL_CONTROL: 300 },
    body: screenReport,
    answers: { 200: screenView },
    errors: [...SCREEN, "rate_limited", "wrong_state", "file_not_found"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/control/link",
    summary: "The phone asks the screen to open a link item.",
    access: "phone",
    credential: PID,
    before: "Approved, with a link item.",
    limits: CONTROL,
    rates: { RL_CONTROL: 300 },
    body: linkAskBody,
    answers: { 200: phoneView },
    errors: [...PHONE, "rate_limited", "wrong_state", "file_not_found"],
    duplicate: "makes another",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/screen/opened",
    summary: "The screen says whether the tab opened for ask `n`.",
    access: "screen",
    credential: SID,
    before: "`view.linkOpen` with `opened` null.",
    limits: CONTROL,
    rates: { RL_CONTROL: 300 },
    body: linkAnswerBody,
    answers: { 200: screenView },
    errors: [...SCREEN, "rate_limited", "wrong_state"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["POST"],
    path: "/api/session/length",
    summary: "The phone sets when the session ends.",
    access: "phone",
    credential: PID,
    before: "Approved.",
    limits: CONTROL,
    rates: { RL_CONTROL: 300 },
    body: lengthBody,
    answers: { 200: phoneView },
    errors: [...PHONE, "rate_limited", "wrong_state", "session_ended"],
    duplicate: "safe",
    status: "used",
  },
  {
    methods: ["GET", "HEAD"],
    path: "/fo/ping",
    summary: "On the file host only: whether the screen can reach it, told to the server in hello `fo`.",
    access: "public",
    credential: "None.",
    before: "Nothing.",
    limits: "None.",
    answers: { 204: { kind: "empty", note: "Reachable." } },
    errors: ["internal", "not_found"],
    duplicate: "safe",
    status: "used",
  },
] as const satisfies readonly RouteEntry[];
