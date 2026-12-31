// Contract, requests: every schema a described route parses, and the frames a client sends. A route and its entry import
// the same one. No prose here: the Worker takes these at run time, so this file ships whole.
import { z } from "zod";
import { MAX_SECONDS } from "../../../public/js/shared/film.js";
import { FRAME_VERSION } from "../../../public/js/shared/frame.js";
import { MIN_LENGTH_SECONDS } from "../../../public/js/shared/length.js";
import { MAX_ITEMS, ZOOM } from "../../../public/js/shared/session.js";
import { OPEN_MODES } from "../protocol/core.ts";
import { LINK_PURPOSES } from "./values.ts";

export const mode = z.enum(["live", "demo"]);
export const kind = z.enum(["owner", "guest"]);
export const openMode = z.enum(OPEN_MODES);
export const match = z.string().regex(/^\d{2}$/);
export const itemId = z.string().min(1).max(32);
export const seq = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

/** A sign-in or reauth challenge's public id, and the six digits mailed for it. */
export const challengeId = z.string().regex(/^[A-Za-z0-9_-]{22}$/);
export const mailedCode = z.string().regex(/^\d{6}$/);
/** The body of a write that takes no input: `{}`, and no other key. */
export const emptyBody = z.strictObject({});

const sound = z.enum(["on", "off", "blocked"]);
export type Sound = z.infer<typeof sound>;

/** What the screen shows: `shown` in both views, and the body of the remote's two routes. */
export const shown = z.strictObject({
  /** A file item's or a module's id, or a link's that has a player (shared/links.js `playerOf`); any other link's only when a demo's screen reports it. */
  item: itemId,
  /** 1-based, within the item's pages. */
  page: z.number().int().min(1).max(1000),
  present: z.boolean(),
  /** A video's play state; any other item, TED's player too, ignores it. Absent: it waits for Play, with sound on. */
  play: z.boolean().optional(),
  /** "blocked": the screen's browser refused sound until someone taps the screen; the screen reports it. */
  sound: sound.optional(),
  /** Live decks only: who asked for the launch. `app` runs the app launch for the item. */
  via: z.enum(["viewer", "app"]).optional(),
  /** An animated deck's builds shown on this page: 0-based, absent reads 0, -1 is END. */
  step: z.number().int().min(-1).max(99).optional(),
  /** How many builds this page has: the screen's report only. */
  steps: z.number().int().min(0).max(99).optional(),
  /** The picture is hidden behind black while presenting; absent: it shows. Not presenting, a screen ignores it. */
  black: z.boolean().optional(),
  /**
   * A text file's place at the top of the view: its block, 0-based, and how far into it (12.4: 40 percent into the
   * thirteenth); the number of blocks is its end. Absent reads 0; any other item ignores it.
   */
  at: z.number().min(0).max(1_000_000).optional(),
  /** How large a text file's letters are, in steps from the size it opens at. Absent reads 0; any other item ignores it. */
  zoom: z.number().int().min(ZOOM.min).max(ZOOM.max).optional(),
  /**
   * Where a film is, in seconds, as of `since`; while it plays and is not black it has gone on from there. In a command or
   * a report: go there; absent, it goes on. In a view absent reads 0; any other item, TED's player too, ignores it.
   */
  time: z.number().min(0).max(MAX_SECONDS).optional(),
  /** The server's clock (ms) when `time` was set: the server's alone. A sender that has one repeats its view, `time` too. */
  since: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  /** How long the film is, in seconds: the screen's report only. */
  length: z.number().min(0).max(MAX_SECONDS).optional(),
});
export type Shown = z.infer<typeof shown>;

/** The body of `POST /api/control`. */
export const shownCommand = shown.extend({ seq });
export type ShownCommand = z.infer<typeof shownCommand>;
/**
 * The body of `POST /api/screen/shown`: `base` is the `v` of the last view the screen applied (REL-13). Always send it.
 */
export const screenReport = shownCommand.extend({
  base: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
});
export type ScreenReport = z.infer<typeof shownCommand> & { base: number };

/** The body of `POST /api/control/module`: one act of the module's own (at most 1 KB), or a step back, or a new start. */
export const moduleCommand = z.strictObject({
  item: itemId,
  seq,
  do: z.enum(["act", "undo", "reset"]),
  /** With `do: "act"`: what the module's own `act` reads; it judges it, and one it does not take changes nothing. */
  act: z.unknown().optional(),
});
export type ModuleCommand = z.infer<typeof moduleCommand>;

export const createBody = z.strictObject({ mode });
export const claimBody = z.strictObject({ code: z.string().max(32), kind: kind.optional() });
export const matchBody = z.strictObject({ choice: match });
export const linkAskBody = z.strictObject({ item: itemId });
export const linkAnswerBody = z.strictObject({ n: seq, opened: z.boolean(), refused: z.literal(true).optional() });
/** `seconds` from now, up to the mode's cap (`view.maxMinutes`). */
export const lengthBody = z.strictObject({ seconds: z.number().int().min(MIN_LENGTH_SECONDS) });

const distinct = (ids: readonly string[]) => new Set(ids).size === ids.length;
/** The stored address stays within what a URL bar and a D1 row keep comfortably. */
export const LINK_URL_MAX = 2048;
/** `name`: instead of the address's host. */
const sentLink = z.strictObject({ url: z.string().min(1).max(LINK_URL_MAX), name: z.string().max(400).optional() });
/** 1 to 30 together, each distinct. `ids` are list rows; `staged` the phone's own added files; `links` a guest's or a demo phone's own. */
const named = <T extends z.ZodType>(link: T) =>
  z
    .strictObject({
      ids: z.array(z.string().min(1).max(256)).max(MAX_ITEMS).refine(distinct).default([]),
      staged: z.array(z.string().min(1).max(64)).max(MAX_ITEMS).refine(distinct).default([]),
      links: z.array(link).max(MAX_ITEMS).default([]),
    })
    .refine(({ ids, staged, links }) => {
      const count = ids.length + staged.length + links.length;
      return count >= 1 && count <= MAX_ITEMS;
    });
export const approveBody = named(sentLink);
/** More for the session that runs. A link with no `url` is `bad_request` by the route: version 1 may not come to require one here. */
export const addBody = named(sentLink.partial());
/** Distinct `items`, all or none; `undo` puts back what was taken out. */
export const removeBody = z.strictObject({
  items: z.array(itemId).min(1).max(MAX_ITEMS).refine(distinct),
  undo: z.boolean(),
});
/** `item` is an index into `view.items`, absent for the launched one; `approvedAt` the view's. */
export const linkBody = z.strictObject({
  purpose: z.enum(LINK_PURPOSES),
  item: z
    .number()
    .int()
    .min(0)
    .max(MAX_ITEMS - 1)
    .optional(),
  /** The item's own id, which counts before its place: places change as the phone takes items out. */
  id: itemId.optional(),
  approvedAt: z.number().int(),
});

export const notesQuery = z.object({ item: itemId });
/** `small`: the file's small picture, which one with no pages has too (a photo, a film). */
export const slideQuery = z.object({
  item: itemId,
  page: z.coerce.number().int().min(1).max(1000),
  small: z.literal("1").optional(),
});
export const exportKey = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

const b64 = z.string().min(1).max(2048);
/** What the browser posts (`credential.toJSON()`): shape-checked here, verified by the library. */
export const credential = z.object({
  id: z.string().min(1).max(1400),
  rawId: z.string().min(1).max(1400),
  type: z.literal("public-key"),
  authenticatorAttachment: z.string().max(40).optional(),
  clientExtensionResults: z.record(z.string(), z.unknown()).default({}),
  response: z
    .object({
      clientDataJSON: b64,
      attestationObject: b64.optional(),
      authenticatorData: b64.optional(),
      signature: b64.optional(),
      userHandle: z.string().max(2048).nullish(),
      transports: z.array(z.string().max(30)).max(10).optional(),
    })
    .passthrough(),
});
export type Credential = z.infer<typeof credential>;
export const passkeyOptionsBody = z.strictObject({ purpose: z.enum(["signin", "reauth"]).default("signin") });
export const reauthCodeBody = z.strictObject({ challengeId, code: mailedCode });
export const reauthPasskeyBody = z.strictObject({ challengeId, credential });

const frame = <T extends string>(t: T) => z.strictObject({ v: z.literal(FRAME_VERSION as 1), t: z.literal(t) });
export const screenFrameIn = z.discriminatedUnion("t", [
  /** `fo`: which origin the screen's links use, after asking GET /fo/ping on the file host. */
  frame("hello").extend({ sid: z.string().max(128), fo: z.enum(["file", "main"]).optional() }),
  frame("code.next"),
  /** The screen handed the file to an app. */
  frame("launched").extend({ mode: openMode }),
  /** The window a PDF opened in is closed: the session no longer waits as long as for a file read outside the page. */
  frame("closed"),
  /** The screen shows the phone's latest turn: `base` is the `v` of the view it drew. Sent while `view.awaits` is true. */
  frame("seen").extend({ base: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) }),
  frame("ping"),
]);
export const phoneFrameIn = z.discriminatedUnion("t", [
  frame("hello").extend({ pid: z.string().max(128) }),
  frame("ping"),
]);
