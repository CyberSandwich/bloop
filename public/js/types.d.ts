// Type-only shapes of the browser modules, imported by JSDoc `@import ... from "./types.js"`. Never served
// (`public/.assetsignore`): the pages ship unminified, so types kept here cost none of the browser JS budget.
import type {
  Entry,
  ErrorCode,
  LinkSet,
  OpenMode,
  PhoneStateKey,
  PhoneView,
  ScreenView,
} from "../../src/shared/protocol.ts";
import type { Api, Reply } from "./core/api.js";
import type { openChannel } from "./core/channel.js";
import type { keptStore } from "./core/store.js";

type Channel = ReturnType<typeof openChannel>;

/** The screen page's own state (screen.js). */
export interface ScreenPage {
  view: ScreenView | null;
  /** Server clock minus this clock. */
  skew: number;
  link: "ok" | "offline" | "down" | "blocked";
  errored: false | FailedAct;
  limited: boolean;
  sid: string | null;
  channel: Channel | null;
  /** The code the QR shows. */
  shown: string | null;
  /** The scene the shared enter motion last ran for. */
  scene: string | null;
  timers: Record<string, ReturnType<typeof setTimeout> | undefined>;
}

/** A resumed or created screen, or why there is none. */
export type Booted = { ok: true; sid: string; view: ScreenView; fo?: string | null } | { ok: false; error: string };

/** What the page asks of the session's list. Written out: read from the module, it would pull the library into every page's types. */
interface SessionList {
  open(keyed?: boolean): void;
  close(focus?: boolean): void;
  isOpen(): boolean;
  /** Escape: what is ticked first, then the list. */
  back(): void;
  /** `at`: the item on show here; `presented`: the one the big screen shows. */
  mark(at: string | null, presented?: string | null): void;
  /** What was added is what gets shown next. */
  added(id: string | undefined): void;
}

/** What the page asks of the library it keeps itself, for a phone that has none (phone/session-library.js); written out as above. */
interface SessionLibrary {
  /** Of these ids the links, as POST /api/approve takes them. */
  links(ids: readonly string[]): { url: string; name: string }[];
  /** By a link's id or its address: one added on this phone. */
  isLink(it: string): boolean;
  takes(url: string): boolean;
  knows(file: string): boolean;
  folders(): { id: string; name: string; parentId: string | null }[];
  /** By a file's id or a link's address. */
  folderOf(it: string): string | null;
  end(): void;
}

/** The phone page's own state (phone.js): the PhoneCtx it maps to a key, and what only the page needs. */
export interface PhonePage extends PhoneCtx {
  canceling: boolean;
  pid: string | null;
  channel: Channel | null;
  retry: (() => void) | null;
  key: PhoneStateKey | null;
  /** The session's list, once it is in (phone/session-list.js). */
  list?: SessionList;
  /** The session's files whose first page this phone could not read, by item id, until it is tried again (core/remote-ui.js). */
  lost: Set<string>;
  /** The name was pressed before that: it opens as it comes. */
  listAsked?: boolean;
  /** What that list asks of the remote (core/remote-ui.js). */
  drive?: {
    show: (item: string) => void;
    /** An item's first page, small, once it is read. */
    small: (item: string) => HTMLElement | null;
    /** The list opened or closed; `focus`: the focus goes back to the name. */
    turned: (open: boolean, focus?: boolean) => void;
  };
  /** Asks the screen for a link, or opens it here (phone/items.js). */
  follow?: (item: { id: string; url: string }) => void;
  actionIds: string;
  account: boolean;
  /** The list was refused signed out, and its source is OneDrive: a drive to connect, not an account to log in to. */
  graph?: boolean;
  /** Scan Code (phone/ends.js): none without a camera; `on` while it looks; or why it is off for good. */
  camera?: "there" | "on" | "refused" | "failed" | undefined;
  skew: number;
  /** What is typed in the module on show and not sent yet goes; false: not all of it was taken (core/remote-module.js). */
  settle?: (() => boolean | Promise<boolean>) | undefined;
  /** The room screen has not followed this phone's last tap (core/remote-ui.js): End then says that the slide may stay. */
  late?: boolean;
  maxBytes: number;
  /** The files this phone is adding, in the order picked (core/add.js). */
  adds: AddRec[];
  /** The list says this member may make a module (GET /api/files). */
  modules?: boolean;
  /** What the member's Library uses of its room (GET /api/me); null: not said. */
  quota?: { used: number; total: number } | null;
  /** The account keeps its files in Bloop's own library (GET /api/me): the chooser is that library. */
  library?: boolean;
  /** Ticked files the member's own library is still sending: how many, and how far they are (phone/choose.js). */
  coming?: { n: number; share: number };
  /** When the pairing's list was last asked for: its reads keep apart (phone/pairing-list.js). */
  listedAt?: number;
  /** Reads that library again, once it is in (phone/own-library.js); `beside`: the pairing's list is asked for in the same go. */
  reload?: (beside?: boolean) => Promise<void>;
  /** Once what that library is still writing (a rename) has its answer, or has kept Present waiting long enough (phone/choose.js). */
  settled?: () => Promise<unknown>;
  /** A guest's folders and links, once the first was asked for (phone/choose.js). The page's, not the pairing's: the next one starts the page over (phone/claim.js). */
  sessionLibrary?: SessionLibrary;
  /** The folder there that a file picked now goes into; null: the top. */
  into?: () => string | null;
  /** What is ticked is on its way into the running session (phone/add.js). */
  sending?: boolean;
  /** The rows the member had come ticked (GET /api/files). */
  preselected?: string[];
  /** The list to add to a running session is open (phone/add.js). */
  addOpen?: boolean;
  /** A new module's file is on its way (phone/new-module.js): Approve and Add wait for it. */
  making?: boolean;
  /** Back or Done is on its way out: a second tap does nothing. */
  leaving: boolean;
  /** The last failure's code, for the support mail. */
  fault: ErrorCode | null;
  /** A lazy module's words, over the shared table for the keys it owns (core/early.js). */
  words: Words | null;
  /** What the room PC was handed this session: PowerPoint launched, a download minted (what Session Ended names). */
  left: { ppt: boolean; download: boolean };
}

/** One file this phone is adding: its own progress, thumbnail and reason, beside the server's staged row of it. */
export interface AddRec {
  /** Made here, stable while the file has no server id yet. */
  key: string;
  name: string;
  size: number;
  type: import("../../src/shared/protocol.ts").FileItem["type"];
  /** An object URL of the file's own preview, made on this phone and never sent (DROP-18). */
  thumb: string | null;
  /** `paused`: staged on the server, but this page holds no bytes for it (after a reload). */
  state: "preparing" | "uploading" | "waiting" | "checking" | "ready" | "paused" | "failed";
  /** 0 to 1; null while the file is prepared. */
  fraction: number | null;
  /** The line a failed row shows, and whether Try Again can save it. */
  reason: string;
  retry: boolean;
  /** The upload engine's id for it, and the server's staged id from the create's answer on. */
  uid: number | null;
  fileId: string | null;
  /** The folder it was picked in, where the phone keeps folders itself. */
  folderId?: string;
  kind: "photo" | "video" | "file";
}

/** The slice of WebSocket core/channel.js uses, so tests can fake it. */
export interface SocketLike {
  send: (data: string) => void;
  close: () => void;
  // biome-ignore lint/suspicious/noExplicitAny: browser event shapes differ per socket implementation
  onopen: ((e: any) => void) | null;
  // biome-ignore lint/suspicious/noExplicitAny: as above
  onmessage: ((e: any) => void) | null;
  // biome-ignore lint/suspicious/noExplicitAny: as above
  onclose: ((e: any) => void) | null;
  // biome-ignore lint/suspicious/noExplicitAny: as above
  onerror: ((e: any) => void) | null;
}

export interface ChannelOptions {
  /** Full ws(s) URL, carrying only the non-secret ref. */
  url: string;
  /** Polling route. */
  statePath: string;
  /** Sid, pid, or an audience phone's pass or seat key. */
  credential: string;
  helloKey: "sid" | "pid" | "key";
  /** Ms: the first retry comes anywhere within it, for a hall whose phones all lose their socket at once. */
  spread?: number;
  /** Ms between two polls while the tab is seen; without it, poll.js `POLL_MS`. */
  pollMs?: number;
  api: Api;
  connect: (url: string) => SocketLike;
  // biome-ignore lint/suspicious/noExplicitAny: a ScreenView or a PhoneView, by the page
  onView: (view: any) => void;
  /** A pushed error frame, or a fatal poll error. */
  // biome-ignore lint/suspicious/noExplicitAny: as above
  onError: (code: ErrorCode, view?: any) => void;
  /** `open` and any other frame the page handles. */
  // biome-ignore lint/suspicious/noExplicitAny: frames are checked by the page that takes them
  onFrame?: (frame: any) => void;
  onLink: (link: "ok" | "offline" | "down" | "blocked") => void;
}

/** The slice of XMLHttpRequest core/upload.js uses, so tests can fake it (the Node config has no DOM types). */
export interface Xhr {
  open: (method: string, url: string) => void;
  setRequestHeader: (name: string, value: string) => void;
  send: (body: unknown) => void;
  abort: () => void;
  getResponseHeader: (name: string) => string | null;
  upload: {
    onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null;
  };
  onload: (() => void) | null;
  onerror: (() => void) | null;
  onabort: (() => void) | null;
  status: number;
  responseText: string;
}

/** `spent`: the mint limit, which the page shows by hiding the controls. */
export type Minted = "ok" | "spent" | "failed";

type PdfWindow = Pick<Window, "closed" | "close">;

/** Every browser effect of the launch ladder (launcher.js), injected so it runs under test without a browser. */
export interface LauncherDeps {
  api: Api;
  /** The screen credential. */
  sid: () => string | null;
  /** Navigate to a protocol URI. */
  assign: (url: string) => void;
  /** Open the PDF or image (`view`) view of item `item`: its window, or whether the page shows it itself; null when a popup blocker refused. */
  openWindow: (url: string, item: number, mode: OpenMode) => PdfWindow | boolean | null;
  startDownload: (url: string) => void;
  /** The page has transient user activation right now. */
  hasGesture: () => boolean;
  /** Tell the server which launch this was; false when it could not be sent. */
  report: (mode: OpenMode) => boolean;
  /** State the page renders from changed. */
  onChange: () => void;
}

export interface ScreenLauncher {
  /** Act on a pushed or fetched link set for item `item` (-1 or none: the first file). */
  launch: (links: LinkSet, item?: number, id?: string) => void;
  /** The Open control: relaunch, or open a blocked PDF, under a user gesture. */
  click: () => void;
  /** Start the recent download link of that item again, or mint one and start it; no item means the first file. */
  download: (item?: number) => Promise<Minted>;
  /** Mint that item's PDF link and open it; no item means the first file. */
  showPdf: (item?: number) => Promise<Minted>;
  /** Mint a converted item's bundle link (its pages); null when it cannot be had. */
  bundle: (item: number) => Promise<string | null>;
  /** Mint the launch link of another item (an image's view link). */
  relink: (item: number) => Promise<Minted>;
  /** That item's mint budget ran out (`mint_limit`), so no fallback for it can be minted; no item means the first file. */
  spent: (item?: number) => boolean;
  /** Follow the session: recover a lost link, time the launch, reset at the end. */
  onView: (view: ScreenView) => void;
  /** A click is needed to open (no gesture at launch, or a blocked popup). */
  needsClick: () => boolean;
  /** What this PC may still hold: PowerPoint was launched, the names of the downloads it started. Read before an end resets it. */
  left: () => { ppt: boolean; downloads: string[] };
  /** The PDF window this page opened, until the page itself closes it. */
  pdfWindow: () => PdfWindow | null;
  closePdf: () => void;
  /** Drop every link and timer (the residue step). */
  reset: () => void;
}

/**
 * `start_over` is Back, which lets the device go, `end` the End pill beside the bloop mark, `here` the demo's "Present Here" pill.
 */
export type ScreenControl = "start_over" | "end" | "open" | "download" | "pdf" | "here" | "get_started";

export interface ScreenCopy {
  heading: string;
  line: string;
  /** The file's name the line starts with: it gives way in its middle, so the line stays one (core/net-states.js). */
  named?: string;
  controls: ScreenControl[];
  /** Announce assertively. */
  alert: boolean;
  /** A dead end's: the message part draws it. */
  face?: Face;
}

export interface ScreenFacts {
  /** The 2 digits a claim of an older build still waits on. */
  match?: string | null;
  /** The item on the stage, or the first file. */
  file: string | null;
  /** Local time, "11:35". */
  endsAt: string | null;
  /** Files the other device added: a count only. */
  waiting?: number;
  /** A demo screen (`/s?mode=demo`). */
  demo?: boolean;
  /** How the screen opened the file; only `protocol` is a PowerPoint launch. */
  openMode?: OpenMode | null;
  /** The launch needs a click (no user gesture). */
  click?: boolean;
  /** The line under Session Ended (endLine in copy-screen.js). */
  endLine?: string;
  /** The room PC may still hold something of the ended session. */
  left?: boolean;
  /** A session is running (approved to open). */
  inSession?: boolean;
  /** The act behind the `error` state. */
  errored?: false | FailedAct;
  /** The address to ask IT to allow (`location.host`). */
  host?: string;
}

export interface PhoneAction {
  id: string;
  label: string;
  kind: "primary" | "secondary" | "text" | "rose";
  href?: string | undefined;
  /** Shown but not usable yet (Approve before a row is ticked). */
  disabled?: boolean;
}

export interface PhoneCopy {
  title: string;
  /** The title is for screen readers only: the list it would push down is the page. */
  quiet: boolean;
  /** A file's name in the line's place, cut to one row. */
  name: string;
  body: string;
  /** The list to tick (the added files too), or the approved items read only. */
  files: "none" | "skeleton" | "list" | "items";
  /** The "Add a File" row closes the list. */
  add: boolean;
  /** The "Ends in 59:12" countdown. */
  ends: boolean;
  actions: PhoneAction[];
  /** The primary action shows its progress label. */
  loading: boolean;
  /** A dead end's: the message part draws it. */
  face?: Face;
  /** A dead end's: the demo stands in the bar, for who has no account yet. */
  demo?: boolean;
  /** A dead end in plain words, with no part to draw it. */
  plain?: boolean;
}

/** A lazy module's words for the phone keys it owns (core/early.js); null for the shared table's. */
export type Words = (key: PhoneStateKey) => PhoneCopy | null;

/** What phone.js hands core/early.js with a claim refused signed out. */
export interface EarlyIo {
  c: PhonePage;
  render: () => void;
  code: string;
  /** The refused attempt's Idempotency-Key, kept with the code across sign-in. */
  key: string;
  /** GET /api/me, asked beside the claim; `source` says where to log in, `signedIn` how rescan reads. */
  who: Promise<Reply<{ signedIn?: boolean; source?: string } | null>>;
  store: ReturnType<typeof keptStore>;
  claim: (code: string, kind?: string, key?: string, resumed?: boolean) => Promise<void>;
}

export interface PhoneFacts {
  file: string | null;
  /** The phone is signed in to OneDrive, so it can disconnect. */
  account?: boolean;
  /** `auth_required` came from OneDrive (PhonePage). */
  graph?: boolean | undefined;
  /** A demo room, which needs no account line. */
  demo?: boolean;
  /** This tab is also the demo screen (the one-device round trip). */
  own?: boolean;
  /** And something is on that screen to go back to. */
  back?: boolean;
  /** /a opened with no code and no pairing. */
  nocode?: boolean;
  camera?: PhonePage["camera"];
  /** An approved session is up: a failure keeps End. */
  live?: boolean;
  /** What is shown opens outside the browser, where this phone drives nothing. */
  apart?: boolean;
  /** A file is ticked, so a failure may name it. */
  picked?: boolean;
  /** The page holds what failed, so Try Again can rerun it. */
  again?: boolean;
  /** The failure was End's own, so End alone retries it. */
  revoking?: boolean;
  /** Ticked files still uploading: Approve is held, saying how many (D10). */
  holding?: number;
  /** Files this phone has added, the ones still on their way or refused included. */
  added?: number;
  /** What the room PC was handed, for the Session Ended line. */
  left?: { ppt: boolean; download: boolean };
}

/** What failed on the room screen: "open" covers open, download and PDF; "other" is a pushed error, its act unknown. */
export type FailedAct = "open" | "restart" | "other";

export interface ScreenCtx {
  view: ScreenView | null;
  link: "ok" | "offline" | "down" | "blocked";
  /** An action or a pushed error failed; clears after a pause. */
  errored: false | FailedAct;
  /** Creating the screen was refused with `rate_limited` (the demo caps, DEMO-02), or `not_found` (demos are off); the page retries. */
  limited?: boolean;
}

/** What the claim or a resumed view says about the room. */
interface PhoneInfo {
  /** The live pick's three, until it is made. */
  choices: string[] | null;
  mode: "live" | "demo";
  kind: "owner" | "guest";
}

export interface PhoneCtx {
  /** A failure to show in place of the flow. */
  error: PhoneStateKey | null;
  /** Null while the claim is in flight. */
  info: PhoneInfo | null;
  /** The latest pushed or fetched view. */
  view: PhoneView | null;
  /** The list to choose from, files then links; null while loading. */
  files: Entry[] | null;
  /** The ids selected: the listed entries', then the added files' (their staged ids). */
  selected: string[];
  /** The approve call is in flight. */
  approving: boolean;
}

/** A message part's glyph and tone (core/message.js): success done, warning not yet, error stopped, plain nothing wrong. */
export type Face = readonly [
  keyof typeof import("./core/message-icons.js").MESSAGE_ICONS,
  "plain" | "success" | "warning" | "error",
];

export type { IconPart } from "./icon-part.js";
