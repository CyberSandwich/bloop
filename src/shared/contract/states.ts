// Contract, session states: what each state means, what the screen shows in it and which commands it takes.
// The state is `view.state` (pairing.ts). test/contract.test.ts runs every command in every state against this table.
// A view is the whole truth: draw what the newest one says (the larger `v`), never what the last action should have done.
import type { Code } from "./errors.ts";

export const SESSION_STATES = [
  "waiting",
  "claimed",
  "choosing",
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
    meaning: "A phone claimed the code. It has not listed anything yet.",
    screen:
      "That a phone is connected, and how many files it added (`stagedCount`); the two digits where `view.match` has them. There is nothing to press but Start Over.",
    phone:
      "The way to the file list. Unconfirmed (a claim made before claims came confirmed): the numbers in `choices`.",
  },
  choosing: {
    meaning: "The phone has the file list.",
    screen: "As claimed.",
    phone: "The list, and Approve.",
  },
  approved: {
    meaning:
      "The files are approved and the screen has shown or fetched nothing yet. `view.shown` already presents the first item, if it can stand in the screen's page (a PDF or a link cannot).",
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
  "add",
  "remove",
  "stage.add",
  "control",
  "module",
  "link.open",
  "length",
  "cancel",
  "end.phone",
  "code.next",
  "launched",
  "window.closed",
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

const PRE = ["claimed", "choosing"] as const;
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
    when: "An owner's phone, confirmed (`match_required`); a guest's is answered an empty list and changes nothing. In a session the library's or the demo's list is answered too, and nothing is kept of it: `add` asks the library again.",
  },
  approve: {
    by: "phone",
    send: "POST /api/approve",
    in: ["choosing", ...LIVE],
    refused: "wrong_state",
    refusedIn: { claimed: "file_not_found", ...OVER },
    when: "A confirmed phone: an owner's naming listed files, and any phone its own added files (`staged`), which need no list and are taken in `claimed` too. Once approved, only the same set again is taken, and it changes nothing.",
  },
  add: {
    by: "phone",
    send: "POST /api/session/items",
    in: LIVE,
    refused: "wrong_state",
    refusedIn: OVER,
    when: "The confirmed phone, naming what the session does not have: a member's library entries, or files and links that a guest's or a demo's phone sent.",
  },
  remove: {
    by: "phone",
    send: "POST /api/session/remove",
    in: LIVE,
    refused: "wrong_state",
    refusedIn: OVER,
    when: "Live: the confirmed phone, naming items of the session, but never all of them, or with `undo` some it took out.",
  },
  "stage.add": {
    by: "phone",
    send: "POST /api/stage",
    in: ["claimed", "choosing", ...LIVE],
    refused: "wrong_state",
    refusedIn: OVER,
    when: "Confirmed. In a session a guest's or a demo's phone alone: a member's is `wrong_state` there, and adds from the library. A guest also needs adding files to be on (`drop_disabled`).",
  },
  control: {
    by: "phone",
    send: "POST /api/control",
    in: LIVE,
    refused: "wrong_state",
    refusedIn: GONE,
    when: "Live: the confirmed phone, on a deck, PDF, document, photo, video or module.",
  },
  module: {
    by: "phone",
    send: "POST /api/control/module",
    in: LIVE,
    refused: "wrong_state",
    refusedIn: GONE,
    when: "An owner's confirmed phone. A module item only (`file_not_found`), while modules are on for this person (`wrong_state`).",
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
  launched: {
    by: "screen",
    send: "frame launched",
    in: LIVE,
    refused: "wrong_state",
    refusedIn: GONE,
    when: "It may arrive after the app's fetch: in `opening` and `open` it sets the open mode and the state stays.",
  },
  "window.closed": {
    by: "screen",
    send: "frame closed",
    in: LIVE,
    refused: "wrong_state",
    refusedIn: GONE,
    when: "Once, when the PDF's own window is seen closed. With none open it changes nothing.",
  },
  "shown.report": {
    by: "screen",
    send: "POST /api/screen/shown",
    in: LIVE,
    refused: "wrong_state",
    refusedIn: GONE,
    when: "Live: a deck, PDF, document, photo, video or module.",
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
