// Pairing seam: what the Screen and Directory objects offer the Worker.
import type {
  ClaimResponse,
  ErrorCode,
  FileType,
  Kind,
  LinkPurpose,
  LinkResponse,
  ListFolder,
  MatchResponse,
  Mode,
  ModuleCommand,
  PairingAccountError,
  PhoneItemExtra,
  PhoneView,
  RoomView,
  ScreenReport,
  ScreenView,
  ShownCommand,
} from "../../shared/protocol.ts";
import type { ModuleStart } from "../do/modules.ts";
import type { ItemDraft, SentLink } from "../items.ts";
import type { FileRef, StagedRow } from "../machine.ts";
import type { GuestPolicy } from "./guest-drop/index.ts";
import type { ClientClass } from "./open-path/links.ts";
import type { Pinned } from "./pairing/lookups.ts";

/** What a route hands a creating call for its Idempotency-Key: idem.ts's `fresh` hashes, plus the key's owner. */
export interface IdemKey {
  owner: string;
  keyHash: string;
  bodyHash: string;
}

/**
 * Errors are the PairError codes, plus `file_not_found` (approve), `unauthorized` (a bad sid) and
 * `internal`, and a live pick's `match_required` or `match_wrong` (phone-only AppErrors). A screen that never
 * existed or has closed answers `screen_gone`.
 */
export type Result<T, E = ErrorCode | PairingAccountError> = { ok: true; value: T } | { ok: false; error: E };

/** The switches a new upload meets: the guest policy in force on a live screen, and `demo_drop` on a demo one. */
export interface DropSwitches {
  guestDrop: GuestPolicy;
  demoDrop: string;
}

/** What each approved module's game starts from, by the item's ref. */
export type ModuleStarts = Record<string, ModuleStart>;

/** What Add a File learns of a pairing before it stores a byte. */
export interface StageSession {
  sessionId: string;
  maxBytes: number;
  /** `isAccountOwner` of the pairing. */
  byOwner: boolean;
  /** `accountOf` the pairing: the signed-in owner an added file is also saved for; null for a guest or a demo owner. */
  accountId: string | null;
  /** A demo screen's pairing. */
  demo: boolean;
}

/** The account `account_only` counts and a staged file is metered on: a signed-in owner's. A demo screen lets anyone claim as owner, signed out. */
export const accountOf = (p: { kind: "owner" | "guest"; userId: string | null }): string | null =>
  p.kind === "owner" ? p.userId : null;
export const isAccountOwner = (p: { kind: "owner" | "guest"; userId: string | null }): boolean => accountOf(p) !== null;

export interface ScreenCreated {
  sid: string;
  room: RoomView;
  view: ScreenView;
}
/** What an accepted /f/ request needs to answer: the file, the purpose of the link, and whose account reads it. */
export interface UsedLink {
  file: FileRef;
  purpose: LinkPurpose;
  mode: Mode;
  userId: string | null;
  /** The pinned phone session's public id: the library source serves only while that session lives. */
  phoneSession: string | null;
  /** The phone's own download: saved under the file's own name. */
  phone?: true;
}
export interface PhoneInfo {
  kind: Kind;
  userId: string | null;
  /** The sign-in's `phone_session.public_id`, pinned with `userId` (ADR 0015). */
  phoneSession?: string | null;
  passHash: string | null;
}

/**
 * One per screen. sid = screenRef + "." + screenSecret; pid = screenRef + "." + pairingSecret.
 * Methods take the full credential string; the object checks its secret half against a stored hash.
 */
export interface PairingStore {
  create(input: { screenRef: string; mode: Mode; roomId: string | null }): Promise<Result<ScreenCreated>>;
  /** The pairing is whole at once: `match` and `choices` are null (PAIR-14). `idem` keeps the answer for the route's replay. */
  claim(code: string, phone: PhoneInfo, idem?: IdemKey): Promise<Result<ClaimResponse>>;
  /** The first claim answer stored for an Idempotency-Key hash (idem.ts `IdemStore.find`), its pid derived again. */
  idemFind(owner: string, keyHash: string, since: number): Promise<{ bodyHash: string; stored: ClaimResponse } | null>;
  /**
   * The phone's pick on a claim an older build left open; a wrong one cancels the claim and answers `match_wrong`; a repeat after a right one is a no-op.
   * With `idem`, the answer is kept for the key, scoped to the pairing.
   */
  match(pid: string, choice: string, idem?: Omit<IdemKey, "owner">): Promise<Result<MatchResponse>>;
  /** The first match answer kept for a key of this pid's pairing (idem.ts `IdemStore.find`), or null. */
  matchIdemFind(
    pid: string,
    keyHash: string,
    since: number,
  ): Promise<{ bodyHash: string; stored: MatchResponse } | null>;
  listed(pid: string, ids: string[]): Promise<Result<PhoneView>>;
  /**
   * The Worker resolves `items` from the source's list; the object refuses an empty list, a repeat or more than
   * MAX_ITEMS (`bad_request`), a live pick not yet made (`match_required`), and a `cookieUser` other than the
   * claim's pinned user (`pairing_invalid`, signed out included). `links`: a guest's or a demo phone's alone.
   */
  approve(
    pid: string,
    items: ItemDraft[],
    cookieUser: string | null,
    extra?: Record<string, PhoneItemExtra>,
    staged?: string[],
    starts?: ModuleStarts,
    folders?: ListFolder[],
    links?: SentLink[],
  ): Promise<Result<PhoneView>>;
  /** Items taken out of a live session that runs, never its last, or with `undo` put back where they were: all or none. */
  removeItems(pid: string, items: string[], undo: boolean, cookieUser: string | null): Promise<Result<PhoneView>>;
  /**
   * More behind the items of a session that runs, all or none, with `approve`'s checks: a member's library entries, or a
   * guest's or a demo phone's own `staged` files and `links`. One it has already is `wrong_state`, more than MAX_ITEMS in
   * all `session_full`. Nothing launches.
   */
  addItems(
    pid: string,
    items: ItemDraft[],
    cookieUser: string | null,
    extra: Record<string, PhoneItemExtra>,
    starts: ModuleStarts,
    folders?: ListFolder[],
    staged?: string[],
    links?: SentLink[],
  ): Promise<Result<PhoneView>>;
  /**
   * One act in a module of the session. `on`: the switches as the Worker read them. `open`: modules; shut, nothing is
   * taken. `text`: the audience may be asked for words of its own, and they may be shown.
   */
  moduleAct(pid: string, command: ModuleCommand, on: { open: boolean; text: boolean }): Promise<Result<PhoneView>>;
  /**
   * What Add a File needs before it stores a byte: the session the phone's files belong to and the largest one this
   * screen takes. Refused once a member's session runs, and for a guest the policy refuses. The call that starts an
   * upload brings the switches; the later calls of one under way do not, so it finishes or is cancelled.
   */
  stageSession(pid: string, starting?: DropSwitches): Promise<Result<StageSession>>;
  /** A file the phone started adding, ready or not; the object refuses more than MAX_ITEMS (`session_full`). */
  stageAdd(pid: string, row: StagedRow): Promise<Result<PhoneView>>;
  /** The bytes are whole and checked: the row takes the server's type and size and may be approved. */
  stageReady(pid: string, id: string, type: FileType, size: number): Promise<Result<PhoneView>>;
  /** The phone cancels a file it added; its object is deleted. An unknown id changes nothing. */
  stageRemove(pid: string, id: string): Promise<Result<PhoneView>>;
  /** The pinned user and sign-in, for the routes' cookie check. */
  pinnedUser(pid: string): Promise<Result<Pinned>>;
  /**
   * The phone's remote: what the screen should show. Absolute, so a repeat is a no-op, and a `seq` not above the
   * phone's last applied one changes nothing. The item must be a file in the approved list and the page within its
   * pages; live, the phone a confirmed owner's, or a guest's that sent the item itself.
   */
  control(pid: string, command: ShownCommand): Promise<Result<PhoneView>>;
  /** The screen reports its own tap, so the phone's highlight stays true. Same rules as `control`, with its own `seq`. */
  reportShown(sid: string, command: ScreenReport): Promise<Result<ScreenView>>;
  /**
   * The phone asks the screen to open a link item in a new tab (LINK-02): the item's id only, never a URL. Live, only
   * a confirmed owner's phone; an id that is not an approved link is `file_not_found`. Each ask counts in `linkOpen.n`.
   */
  openLink(pid: string, item: string): Promise<Result<PhoneView>>;
  /** The screen's answer to ask `n`: whether its browser opened the tab. A stale `n` or a second answer changes nothing. */
  linkOpened(sid: string, n: number, opened: boolean, refused?: true): Promise<Result<ScreenView>>;
  /**
   * The session ends `seconds` from now if nothing more is done in it, a demo never past its cap. Absolute, so a repeat
   * sets about the same end again. Approved, opening and open only (`wrong_state` otherwise), in both modes; one that
   * arrives at or after the end ends the session and answers `session_ended`.
   */
  setLength(pid: string, seconds: number): Promise<Result<PhoneView>>;
  cancel(pid: string): Promise<Result<PhoneView>>;
  restart(sid: string): Promise<Result<ScreenView>>;
  /** From waiting, there is no session: the object closes (codes removed, storage deleted, demo slot released). */
  endFromScreen(sid: string): Promise<Result<ScreenView>>;
  endFromPhone(pid: string): Promise<Result<PhoneView>>;
  /** Polling fallback. A screen poll also rotates the code when it is due, and binds links to its address `ip`; `modules`: its page can draw them. */
  screenView(sid: string, ip: string, modules?: boolean): Promise<Result<ScreenView>>;
  phoneView(pid: string): Promise<Result<PhoneView>>;
  /**
   * Mints one more link for an approved file (a download, the PDF or image view, or a relaunch) and pushes it to the
   * screen; a bundle link (a viewer item's converted pages, served on `/b/`) is answered, never pushed. `item` null
   * is the launched item; a link item or an index out of range is `file_not_found`; a bundle for an item not
   * converted yet is `wrong_state`. `approvedAt` is the session the screen asks for; any other is
   * `link_revoked`.
   */
  mintFallback(
    sid: string,
    mode: LinkPurpose,
    item: number | null,
    approvedAt: number,
    id?: string,
  ): Promise<Result<LinkResponse>>;
  /**
   * An /f/ request arrived. Applies the link rules without counting a fetch and answers the link's purpose, so the
   * route can rate-limit before `useLink`: a refused request never spends a fetch (VID-02). Audits a refusal.
   */
  checkLink(
    tokenHash: string,
    ipHash: string,
    via: { method: string; client: ClientClass },
  ): Promise<Result<{ purpose: LinkPurpose }>>;
  /**
   * Applies the link rules again, counts the fetch, audits it, and moves the session to open on the first accepted
   * one. Unknown hashes answer link_unknown whatever the reason (OPEN-01).
   */
  useLink(tokenHash: string, ipHash: string, via: { method: string; client: ClientClass }): Promise<Result<UsedLink>>;
}

/** One instance. Routes typed codes; counts misses exactly (ADR 0002). */
export interface CodeDirectory {
  put(code: string, screenRef: string, expiresAt: number, demo: boolean): Promise<"ok" | "collision">;
  /**
   * Routes a typed code (PAIR-15). A live code claimed by a signed-out owner answers `auth_required` without routing,
   * so the code is never spent, and is no miss: the phone signs in and claims it. A guest claim the drop refuses
   * answers that refusal unrouted for any code but a demo one, whether it exists or not, and is no miss.
   */
  lookup(code: string, netHash: string, now: number, who: ClaimWho): Promise<Lookup>;
  remove(code: string): Promise<void>;
}

/** Who claims. `guestRefusal`: what the guest drop answers a guest claim, null when it admits one. */
export interface ClaimWho {
  kind: Kind;
  signedIn: boolean;
  /** The signed-in member's id, which their misses count on; absent for anyone else. */
  account?: string | null;
  guestRefusal: GuestRefusal | null;
}
export type GuestRefusal = "drop_disabled" | "pass_required";
export type Lookup =
  | { ok: true; screenRef: string; demo: boolean }
  | {
      ok: false;
      error: "code_unknown" | "rate_limited" | "auth_required" | GuestRefusal;
    };

/** The limits on concurrent demo sessions, held in the same object as the codes. */
export interface DemoCap {
  /**
   * False when `cap` demo screens already hold a slot, or this network hash already holds `perIp`. A slot lapses
   * after `holdMs`, when its session ends, or on release.
   */
  demoReserve(screenRef: string, netHash: string, holdMs: number, cap: number, perIp: number): Promise<boolean>;
  demoRelease(screenRef: string): Promise<void>;
}
