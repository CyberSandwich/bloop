// Pairing, the screen and phone views, items, WebSocket frames and the file list (seam: protocol).
import { type EndReason, type FileType, type Kind, type Mode, OPEN_MODES, type OpenMode } from "./core.ts";

/** Session states owned by the Screen object (section 2). */
export type SessionState =
  | "waiting"
  | "claimed"
  | "choosing"
  | "uploading"
  | "offered"
  | "approved"
  | "opening"
  | "open"
  | "ended"
  | "closed";

export interface RoomView {
  registered: boolean;
}
export interface CodeView {
  code: string;
  expiresAt: number;
  qrUrl: string;
}

/** One approved file: what a page may show of it. No source id or URL (SRC-01). */
export interface FileItem {
  kind: "file";
  /** Server-assigned and opaque, unique in the session, fixed at approval; not derived from the source. Ids repeat across sessions. */
  id: string;
  name: string; // display name
  type: FileType; // an original PDF shown as a PDF is not a fallback
  size: number | null; // bytes, when the source gave a size
  /** Which viewer shows it: `kindOf(type)` on the server (src/worker/items.ts), never sent by a client. */
  show?: ItemKind | undefined;
  /** What conversion produced; null for a demo, Graph or unconverted guest file. */
  derived?: DerivedFlags | null | undefined;
  /** Its conversion ended with no result: it stays the original for this session. */
  held?: Held | undefined;
}
/** Why a conversion gave no result: a daily cap (`day`), or any other refusal or failure. */
export type Held = "day" | "failed";
/** What an item is shown as. */
export const ITEM_KINDS = ["deck", "pdf", "doc", "sheet", "text", "image", "video"] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];
/** The screen-safe derived flags: exactly these keys (PAIR-16). */
export interface DerivedFlags {
  slides: boolean;
  pdf: boolean;
  pages: number | null;
  motion: boolean;
}
/** Phone-only extras on an item, for the owner's or guest's phone; never in a ScreenView. */
export interface PhoneItemExtra {
  notes: boolean;
  fontsMissing: string[];
}
/** One approved web link: https on an allowed host only (LINK-01). The screen shows a card, never a frame. */
interface LinkItem {
  kind: "link";
  id: string; // as on FileItem
  url: string;
  title: string;
  /** A same-origin path to a thumbnail picture (PREVIEW-01), never an absolute or third-party URL. */
  preview?: string;
}
export type Item = FileItem | LinkItem;

/** What the screen shows: `shown` in both views, and the body of the remote's two routes (`ShownCommand`). */
export interface Shown {
  item: string; // a file item's id; a link's only when the screen reports it
  page: number; // 1-based, within the item's pages
  present: boolean;
  // A video's play state; any other item ignores it. Absent (a sender from before them, or stored data): it plays, with
  // sound on. "blocked": the screen's browser refused sound until someone taps the screen; the screen reports it, and a
  // phone's command built on that view carries it on.
  play?: boolean | undefined;
  sound?: Sound | undefined;
  /** Live decks only: who asked for the launch. `app` runs today's launch ladder for the item (plan P1). */
  via?: "viewer" | "app" | undefined;
  /** An animated deck's builds shown on this page: 0-based, absent reads 0, -1 is END (the screen resolves it). */
  step?: number | undefined;
  /** How many builds this page has: the screen's report only, so a phone command carrying it is refused. */
  steps?: number | undefined;
}
/** A library upload in progress, as the screen shows it (wave 2 fills it). */
interface UploadView {
  bytes: number;
  total: number;
}
export type Sound = "on" | "off" | "blocked";

/**
 * The body of `POST /api/control` (phone, pid) and `POST /api/screen/shown` (screen, sid). Absolute, so a replay
 * changes nothing. `seq` grows with each command from one sender (its clock in ms, at least one above its last), and a
 * command whose `seq` is not above the last one applied from that sender changes nothing. Every view carries that last
 * one as its own `seq`, so a sender whose clock fell behind (a reload) starts above it (PAIR-13).
 */
export interface ShownCommand extends Shown {
  seq: number;
}

/** The body of `POST /api/screen/shown`: `base` is the `v` of the last view the screen applied, so a report from before a phone turn is dropped (REL-13). */
export interface ScreenReport extends ShownCommand {
  base: number;
}

/**
 * The phone's last Open on a link item and how the screen answered (LINK-02). `n` grows with each ask and with the
 * clock, so a screen acts on one ask once, in any session; `opened` is null until the screen reports whether its browser
 * let the tab open.
 */
export interface LinkOpen {
  item: string; // a link item's id
  n: number;
  opened: boolean | null;
  refused?: true; // the screen had no https link to open for this item
}

export interface ScreenView {
  state: SessionState;
  mode: Mode;
  kind: Kind | null;
  room: RoomView;
  code: CodeView | null; // only in "waiting" and "ended"
  match: string | null; // 2 digits, from "claimed" to "open"
  /** The phone picked the match (always true for a demo or a pairing stored before the pick); the ring closes on it. */
  confirmed: boolean;
  /** From "offered" (guest) or "approved"; files by name, then links by title. A link or mint names an item by its index here. */
  items: Item[];
  /** Null until the remote or the screen's own tap sets it; null outside an approved session. */
  shown: Shown | null;
  /** Absent or null until the phone asks the screen to open a link. */
  linkOpen?: LinkOpen | null | undefined;
  openMode: OpenMode | null;
  endsAt: number | null;
  /** When this session was approved: unique per session, so a screen can name the session a link request is for. */
  approvedAt: number | null;
  endReason: EndReason | null;
  /** A guest's upload in progress, while uploading only. */
  upload: UploadView | null;
  /** LARGE_FILE_CHOICE_BYTES, for the choice sheet. */
  choiceBytes: number;
  /**
   * Files a guest phone added and nobody approved yet: a count and nothing else (DROP-17), so the screen's tap can
   * approve them. Always 0 for an owner pairing, whose phone approves its own.
   */
  stagedCount: number;
  /** The last `control` seq applied from this screen (0 before any). */
  seq: number;
  /** Applied changes so far: of two views, the one with the larger `v` is the newer; equal ones are one state. */
  v: number;
  now: number;
}

/**
 * A staged file as its own phone sees it: no key, no digest, no thumbnail (DROP-18). A client's own preview stays on
 * the client; any other party sees a type tile until the server derives one.
 */
interface StagedView {
  id: string;
  name: string;
  type: FileType;
  size: number;
  /** False while the bytes are still arriving or being checked; Approve waits for every ticked row (D10). */
  ready: boolean;
}

export interface PhoneView {
  state: SessionState;
  mode: Mode;
  kind: Kind;
  room: RoomView;
  /** Null while a live pick is open: the phone never holds the real match before it is picked. */
  match: string | null;
  /** Live and unconfirmed only: the three shuffled two-digit choices. */
  choices: string[] | null;
  confirmed: boolean;
  /** Server epoch ms the first item was shown, so the elapsed time survives a reload. */
  firstShownAt: number | null;
  items: (Item & { extra?: PhoneItemExtra | undefined })[]; // as in ScreenView, plus the phone-only extras
  /** Files this phone added that finished uploading and checking, before approval; empty from approval on. */
  staged: StagedView[];
  shown: Shown | null; // as in ScreenView
  linkOpen?: LinkOpen | null | undefined; // as in ScreenView
  openMode: OpenMode | null;
  /** Epoch ms the session ends by itself; with `now`, the phone's countdown. */
  endsAt: number | null;
  endReason: EndReason | null;
  /** The largest guest file this screen takes (GUEST_MAX_BYTES, or the demo cap). */
  dropMaxBytes: number;
  /** The most bytes one session's added files may total (GUEST_SESSION_MAX_BYTES). */
  sessionMaxBytes: number;
  /** The mode's cap (SESSION_MAX_MINUTES or DEMO_MAX_MINUTES): the longest length the phone offers. */
  maxMinutes: number;
  /** Epoch ms the server will not move the end past (approval plus the cap); null before approval. */
  latestEnd: number | null;
  /** The last `control` seq applied from this phone (0 before any). */
  seq: number;
  v: number; // as in ScreenView
  now: number;
}
/** One mint fills one field: the link for the purpose asked, the others stay null. */
export interface LinkSet {
  protocol: string | null; // ms-powerpoint:ofv|u|<url>, pptx only
  download: string | null;
  pdf: string | null; // a PDF file's own view, or a deck's PDF rendition
  view: string | null; // an image, inline
  bundle?: string | null | undefined; // the bundle base, `.../b/<token>/`
}

// WebSocket frames, all {v: 1, t: ...}, at most 4 KB. The upgrade URL carries the non-secret screenRef
// (`/api/screen/ws?ref=<screenRef>`, `/api/pair/ws?ref=<screenRef>`): the first frame is the credential.
// The exact text {"v":1,"t":"ping"} is answered with {"v":1,"t":"pong"} by the runtime without waking the object.
export type ScreenMsgIn =
  | { v: 1; t: "hello"; sid: string; fo?: "file" | "main" | undefined } // fo: which origin the screen's links use (FO-01)
  | { v: 1; t: "code.next" }
  | { v: 1; t: "open.click" } // the Open button on a guest offer
  | { v: 1; t: "launched"; mode: OpenMode }
  | { v: 1; t: "ping" };
export type PhoneMsgIn = { v: 1; t: "hello"; pid: string } | { v: 1; t: "ping" };
export interface ClaimResponse {
  pid: string;
  room: RoomView;
  /** A demo's match; null live, where the phone picks from `choices`. */
  match: string | null;
  mode: Mode;
  kind: Kind;
  /** Always false: a signed-out owner is refused before the claim (PAIR-15); kept one deploy for old phones. */
  needsAuth: boolean;
  dropMaxBytes: number;
  choices: string[] | null;
}
/** A row of the phone's list (`FilesResponse`); approve names entries by id. */
export interface FileEntry extends Omit<FileItem, "id"> {
  id: string; // the source's id (an entry id, not an item id); opaque to the phone; never a Graph URL
  modifiedAt: number;
  /** The `ListFolder` it sits in; null at the top; absent from a flat source (Graph). */
  folderId?: string | null | undefined;
}
export interface LinkEntry extends Omit<LinkItem, "id"> {
  id: string;
  folderId?: string | null | undefined; // as on FileEntry
}
export type Entry = FileEntry | LinkEntry;
/** A folder of the phone's list, for display only: approve never takes a folder id. */
export interface ListFolder {
  id: string;
  parentId: string | null; // null at the top
  name: string;
}
/** `GET /api/files`: the rows, and the folders they sit in when the source has any (Graph has none). */
export interface FilesResponse {
  items: Entry[];
  folders?: ListFolder[] | undefined;
}
export interface MatchResponse {
  view: PhoneView;
}
/** What a screen may ask a link for: an open mode, or a viewer item's bundle. */
export const LINK_PURPOSES = [...OPEN_MODES, "bundle"] as const;
export type LinkPurpose = (typeof LINK_PURPOSES)[number];
export interface LinkResponse {
  item: number;
  links: LinkSet;
}
