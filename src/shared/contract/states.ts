// Contract, session states: what each state means, what the screen shows in it and which commands it takes.
// The state is `view.state` (pairing.ts). test/contract.test.ts runs every command in every state against this table.
// A view is the whole truth: draw what the newest one says (the larger `v`), never what the last action should have done.
import type { Code } from "./errors.ts";

export const SESSION_STATES = [
  "waiting",
  "claimed",
  "choosing",
  "uploading",
  "offered",
  "approved",
  "opening",
  "open",
  "ended",
  "closed",
] as const;
export type SessionState = (typeof SESSION_STATES)[number];

export const STATES: Readonly<Record<SessionState, { meaning: string; screen: string; phone: string }>> = {
  waiting: {
    meaning: "No phone is paired.",
    screen: "The code and its QR (`view.code`); ask for the next before `expiresAt` with the `code.next` frame.",
    phone: "Nothing: the pairing is gone. `view.endReason` on the screen says why the last one left.",
  },
  claimed: {
    meaning: "A phone claimed the code. It has not listed anything yet, and may not have picked the number.",
    screen: "The two digits in `view.match`. A guest's ready files: `stagedCount` and an Open button (`open.click`).",
    phone: "Unconfirmed: the three numbers in `choices`. Confirmed: the way to the file list.",
  },
  choosing: {
    meaning: "The phone has the file list.",
    screen: "As claimed.",
    phone: "The list, and Approve.",
  },
  uploading: {
    meaning: "Not entered by the present flow.",
    screen: "As claimed, with `view.upload`.",
    phone: "As claimed.",
  },
  offered: {
    meaning: "Not entered by the present flow.",
    screen: "An Open button (`open.click`).",
    phone: "As claimed.",
  },
  approved: {
    meaning: "The files are approved and the screen has shown or fetched nothing yet.",
    screen: "The items. An app launch: open the `protocol` link and send `launched`. A viewer: draw the item.",
    phone: "The items and the remote.",
  },
  opening: {
    meaning: "The screen handed the file to an app, which has not fetched it yet.",
    screen: "Opening, and the fallbacks (download, PDF).",
    phone: "Opening.",
  },
  open: {
    meaning: "The screen fetched or showed the file.",
    screen: "The item `view.shown` names, or the first file.",
    phone: "The remote.",
  },
  ended: {
    meaning: "The session is over; `endReason` says who or what ended it.",
    screen: "Session Ended, then a new code with `code.next`.",
    phone: "Session Ended. The pid still reads this view; it commands nothing.",
  },
  closed: {
    meaning: "The screen's object is gone. No view carries it: requests answer `screen_gone`.",
    screen: "Start again with POST /api/screens.",
    phone: "Scan again.",
  },
};

export const COMMAND_NAMES = [
  "claim",
  "match",
  "list",
  "approve",
  "stage.add",
  "control",
  "link.open",
  "length",
  "cancel",
  "end.phone",
  "code.next",
  "open.click",
  "launched",
  "shown.report",
  "seen",
  "link.opened",
  "link.relaunch",
  "link.fallback",
  "restart",
  "end.screen",
] as const;
export type CommandName = (typeof COMMAND_NAMES)[number];

export interface Command {
  by: "phone" | "screen";
  /** The route or frame that sends it. */
  send: string;
  /** The states that take it. */
  in: readonly SessionState[];
  /** The refusal in every other state, unless `refusedIn` names one for that state. */
  refused: Code;
  refusedIn?: Readonly<Partial<Record<SessionState, Code>>>;
  when?: string;
}

/** States no flow reaches any more: a frozen version 1 lets them go. */
export const LEAVING_STATES: readonly string[] = ["uploading", "offered"];

const PRE = ["claimed", "choosing", "uploading", "offered"] as const;
const LIVE = ["approved", "opening", "open"] as const;
const OVER = { ended: "session_ended", closed: "screen_gone" } as const;
const GONE = { closed: "screen_gone" } as const;

/**
 * Every phone command in `waiting` answers `pairing_invalid`: there is no pairing to check it against. `refused` there is
 * what the session itself would say, which only the claim reaches.
 */
export const COMMANDS: Readonly<Record<CommandName, Command>> = {
  claim: {
    by: "phone",
    send: "POST /api/claim",
    in: ["waiting"],
    refused: "code_taken",
    refusedIn: { ended: "code_expired", ...GONE },
  },
  match: {
    by: "phone",
    send: "POST /api/match",
    in: ["claimed", "choosing", ...LIVE],
    refused: "wrong_state",
    refusedIn: GONE,
    when: "A pick after a right one changes nothing. A wrong pick ends the claim (`match_wrong`).",
  },
  list: {
    by: "phone",
    send: "GET /api/files",
    in: ["claimed", "choosing"],
    refused: "wrong_state",
    refusedIn: GONE,
    when: "An owner's phone, confirmed (`match_required`).",
  },
  approve: {
    by: "phone",
    send: "POST /api/approve",
    in: ["choosing", ...LIVE],
    refused: "wrong_state",
    refusedIn: { claimed: "file_not_found", ...OVER },
    when: "An owner's phone, confirmed, naming listed files; only the phone's own added files (`staged`) need no list and are taken in `claimed` too. Once approved, only the same set again is taken, and it changes nothing.",
  },
  "stage.add": {
    by: "phone",
    send: "POST /api/stage",
    in: ["claimed", "choosing"],
    refused: "wrong_state",
    refusedIn: OVER,
    when: "Confirmed. A guest also needs adding files to be on (`drop_disabled`).",
  },
  control: {
    by: "phone",
    send: "POST /api/control",
    in: LIVE,
    refused: "wrong_state",
    refusedIn: GONE,
    when: "Live: an owner's confirmed phone, on a deck, PDF, document, photo or video.",
  },
  "link.open": {
    by: "phone",
    send: "POST /api/control/link",
    in: LIVE,
    refused: "wrong_state",
    refusedIn: GONE,
    when: "Live: an owner's confirmed phone. A link item only.",
  },
  length: {
    by: "phone",
    send: "POST /api/session/length",
    in: LIVE,
    refused: "wrong_state",
    refusedIn: GONE,
    when: "A session past its end ends instead and answers `session_ended`.",
  },
  cancel: { by: "phone", send: "POST /api/cancel", in: PRE, refused: "wrong_state", refusedIn: GONE },
  "end.phone": {
    by: "phone",
    send: "POST /api/end",
    in: [...PRE, ...LIVE, "ended"],
    refused: "wrong_state",
    refusedIn: GONE,
    when: "In `ended` it changes nothing.",
  },
  "code.next": {
    by: "screen",
    send: "frame code.next",
    in: ["waiting", "ended"],
    refused: "wrong_state",
    refusedIn: GONE,
    when: "`rate_limited` when asked too often, or just after an end.",
  },
  "open.click": {
    by: "screen",
    send: "frame open.click",
    in: ["claimed", "offered", ...LIVE],
    refused: "wrong_state",
    refusedIn: OVER,
    when: "In `claimed`: a guest's confirmed pairing with a ready file. Once approved it changes nothing.",
  },
  launched: {
    by: "screen",
    send: "frame launched",
    in: LIVE,
    refused: "wrong_state",
    refusedIn: GONE,
    when: "It may arrive after the app's fetch: in `opening` and `open` it sets the open mode and the state stays.",
  },
  "shown.report": {
    by: "screen",
    send: "POST /api/screen/shown",
    in: LIVE,
    refused: "wrong_state",
    refusedIn: GONE,
    when: "Live: a deck, PDF, document, photo or video.",
  },
  seen: {
    by: "screen",
    send: "frame seen",
    in: LIVE,
    refused: "wrong_state",
    refusedIn: GONE,
    when: "While `view.awaits` is true, once the phone's turn is drawn; with no socket a `shown.report` says the same. A view from before that turn changes nothing.",
  },
  "link.opened": {
    by: "screen",
    send: "POST /api/screen/opened",
    in: LIVE,
    refused: "wrong_state",
    refusedIn: GONE,
    when: "After the phone asked (`view.linkOpen`). A second or stale answer changes nothing.",
  },
  "link.relaunch": {
    by: "screen",
    send: "POST /api/screen/link with purpose protocol",
    in: LIVE,
    refused: "wrong_state",
    refusedIn: GONE,
    when: "A stale `approvedAt` answers `link_revoked`.",
  },
  "link.fallback": {
    by: "screen",
    send: "POST /api/screen/link with purpose download, pdf or view",
    in: ["opening", "open"],
    refused: "wrong_state",
    refusedIn: GONE,
    when: "`mint_limit` after the links a file may have. A stale `approvedAt` answers `link_revoked`.",
  },
  restart: { by: "screen", send: "POST /api/screen/restart", in: PRE, refused: "wrong_state", refusedIn: GONE },
  "end.screen": {
    by: "screen",
    send: "POST /api/screen/end",
    in: ["waiting", ...PRE, ...LIVE, "ended"],
    refused: "wrong_state",
    refusedIn: GONE,
    when: "In `waiting` the screen closes. In `ended` it changes nothing.",
  },
};
