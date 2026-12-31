// Contract, Your Page: what a member reads and writes of their own public page. What an admin sees of pages and what
// visitors open is public.ts.
//
// The page has two states. The draft is what lies in the library's space `page` (library.ts), with the draft words and
// picture here; what was confirmed is what visitors have. A worked sequence: GET /api/page/name?try=ada says `free`; PUT
// /api/page/name {name} answers `yours`, once and for good. Files, links and folders come onto the page by the library's own
// writes, with `space: "page"`. GET /api/page then says `waits: true`: POST /api/page/confirm {seen} puts the draft in the
// place of what was confirmed, and each new file is `checking`, then `looking` while a person looks, then `live`. POST
// /api/page/undo {seen} makes the draft what was confirmed again.
//
// A draft waits for /api/page/confirm, but nobody needs to press for it: the Library sends it as soon as it has read a
// change, with its own Undo, and offers Confirm only where that failed or the page has no name.
// Taking away works at once and needs no Confirm: the trash, a move off the page, and `on`, `searchable` and `downloads`.
// While pages are off for the person who asks, every route here answers `not_found` and no page shows a trace.
//
// Every write answers with the page as it now is: draw that, never what the write should have done. A state changes
// without the page asking, so read GET /api/page again while an item is `checking`, `updating` or `trying`, or `visitors`
// is `trying`.
import { z } from "zod";
import { ownerMark, PUBLIC_KINDS } from "../public/manifest.ts";
import { confirmBody, nameBody, nameQuery, pageBody, pictureBody, undoBody } from "./requests-public.ts";
import { ALWAYS, type RouteEntry, WRITE } from "./route.ts";

// ---- States ---------------------------------------------------------------------------------------------------------
export const ITEM_STATES = {
  private: {
    meaning:
      "Only the owner sees it: in the trash, moved off the page, on a page that is off, not confirmed yet, or while no page of anybody opens.",
    visitor: "Not found.",
  },
  checking: { meaning: "Confirmed, and being prepared or checked for the first time.", visitor: "Not found." },
  looking: {
    meaning:
      "Checked; a person looks before it goes public. Usually within a day. The first time, every new file, and a link too for a year after a takedown.",
    visitor: "Not found.",
  },
  live: { meaning: "Visitors see it.", visitor: "The item." },
  updating: { meaning: "The file was replaced; the new one is being prepared.", visitor: "Being Updated, no pages." },
  refused: { meaning: "The check refused it. Only the neutral line.", visitor: "Not found." },
  hidden: { meaning: "Taken down. Only the neutral line; a mail says more where it may.", visitor: "Not found." },
  trying: {
    meaning:
      "The last change has not reached the public address. Say that it is still as it was, never that it is done.",
    visitor: "What they had before.",
  },
} as const;
export type ItemState = keyof typeof ITEM_STATES;
export const itemState = z.enum(Object.keys(ITEM_STATES) as [ItemState, ...ItemState[]]);

/**
 * Why, where the owner can be told: `neutral` with refused and hidden ("This can't be shown.", nothing more);
 * `unprepared` and `held` with checking and updating, for a file that cannot be converted, or not today;
 * `uncheckable` with the same two, for a file too large, too slow or too unreadable for every part of it to be checked.
 * It stays closed: say that it cannot be shown, and that a PDF of the slides may be.
 */
export const ITEM_REASONS = ["neutral", "unprepared", "held", "uncheckable"] as const;

/** What a name is to the one who asks. An account has one name for good: with one, every other is `taken`. */
export const NAME_ANSWERS = ["free", "yours", "taken", "reserved", "form"] as const;

/** An admin's word over the whole page: anything but `on` shows nothing to anyone. */
export const PUBLISHING = ["on", "paused", "off"] as const;

/**
 * What visitors get at the page's address, which `on` alone does not say. Draw this beside the switch; it is worked out
 * from the rows that decide it and from what the public Worker is told, so a page works out nothing of it again.
 */
export const VISITOR_STATES = {
  open: { meaning: "Visitors have the page as it was confirmed.", visitor: "The page." },
  private: { meaning: "The switch is off, or the page has no name.", visitor: "Not found." },
  empty: {
    meaning:
      "On, and there is nothing to look at yet: no words, no item, and no file of a kind that can't be shown. It opens once there is, and a person has looked.",
    visitor: "Not found.",
  },
  looking: { meaning: "On, and a person looks before it opens for the first time.", visitor: "Not found." },
  trying: {
    meaning:
      "The last change has not reached the public address, an opening or a closing too; or what visitors have could not be read just now.",
    visitor: "What they had before.",
  },
  stopped: { meaning: "An admin paused the page or turned it off (`publishing`).", visitor: "Not found." },
  shut: { meaning: "On, while no page of anybody opens.", visitor: "Not found, or come back later." },
} as const;
export type VisitorState = keyof typeof VISITOR_STATES;

/** How long opens a day are kept. */
export const OPENS_DAYS = 90;

// ---- What the owner reads ---------------------------------------------------------------------------------------------
export const pageView = z.strictObject({
  /** The kinds that can be shown now. A file of another may lie on the page, and Confirm leaves it out: say so on it. */
  kinds: z.array(z.enum(PUBLIC_KINDS)),
  name: z.string().nullable(),
  address: z.url().nullable(),
  /** The draft's words. */
  title: z.string(),
  about: z.string(),
  /** What visitors see in place of a picture; `color` counts the style's colors from 0. */
  ...ownerMark,
  /** The draft's. `thumb` is on the file host, good for a few minutes; null while it is being prepared. */
  picture: z.strictObject({ thumb: z.string().nullable(), state: itemState }).nullable(),
  /** The owner's switch. Off: nobody opens the page or what stands on it. On: see `visitors`. */
  on: z.boolean(),
  visitors: z.enum(Object.keys(VISITOR_STATES) as [VisitorState, ...VisitorState[]]),
  /** False until a person has looked at the page for the first time: `on` or not, visitors get "not found". */
  reviewed: z.boolean(),
  publishing: z.enum(PUBLISHING),
  searchable: z.boolean(),
  /** Whether visitors may have the PDF and the words of decks and documents. A picture can be saved either way. */
  downloads: z.boolean(),
  /** The draft differs from what was confirmed: offer Confirm and Undo All. */
  waits: z.boolean(),
  /**
   * How many confirmed items visitors lost since, by the trash or a move off the page, and Undo All gives back to them. Above
   * 0 ask the person first, with this number: it stands for the draft that `seen` names.
   */
  undoShows: z.number().int().min(0),
  /** Which draft this is. Send it back with Confirm and Undo All; it changes with every change to the draft. */
  seen: z.string(),
  /** Each item that was confirmed, by the library's id of its file or link. One that is not here is new. */
  items: z.array(z.strictObject({ source: z.string(), state: itemState, reason: z.enum(ITEM_REASONS).nullable() })),
});
export type PageView = z.infer<typeof pageView>;

export const nameAnswer = z.strictObject({ answer: z.enum(NAME_ANSWERS) });
export const nameSet = nameAnswer.extend({ page: pageView });

/** Opens for each of `days`; null is a day that was not counted: draw a gap there, never a zero. */
const opens = z.array(z.number().int().min(0).nullable()).max(OPENS_DAYS);
export const opensView = z.strictObject({
  /** UTC days, oldest first, the last one yesterday. Every list below has one number for each. */
  days: z.array(z.iso.date()).max(OPENS_DAYS),
  page: opens,
  /** By the library's id. */
  items: z.array(z.strictObject({ source: z.string(), opens })),
});

// ---- Routes ---------------------------------------------------------------------------------------------------------
const COOKIE = "The sign-in cookie, which the browser sends.";
const MEMBER = {
  access: "member",
  credential: COOKIE,
  limits: "Per address, then per person.",
  rates: { RL_MEMBER_IP: 300, RL_LIBRARY: 120 },
  status: "offered",
} as const;
const REFUSED = ["rate_limited", "auth_required", "account_deleting", "not_found"] as const;
const READ = [...ALWAYS, ...REFUSED] as const;
const WRITES = [...WRITE, ...REFUSED] as const;
const NAMED = "The page has a name (else `wrong_state`).";
const DAILY =
  "Per address, then per person, and a day's count of what an account's changes write (`rate_limited`). Taking something off a page is never refused by it.";

export const ownerEntries: readonly RouteEntry[] = [
  {
    ...MEMBER,
    methods: ["GET"],
    path: "/api/page",
    summary:
      "The page's draft, its switches, and where each confirmed item stands. A person with no page gets an empty one.",
    before: "Signed in.",
    answers: { 200: pageView },
    errors: READ,
    duplicate: "safe",
  },
  {
    ...MEMBER,
    methods: ["PATCH"],
    path: "/api/page",
    summary:
      "`title` and `about` change the draft and wait for Confirm; `on`, `searchable` and `downloads` work at once. A field left out stays.",
    before: NAMED,
    limits: DAILY,
    body: pageBody,
    answers: { 200: pageView },
    errors: [...WRITES, "wrong_state"],
    duplicate: "safe",
  },
  {
    ...MEMBER,
    methods: ["PUT"],
    path: "/api/page/picture",
    summary:
      'The draft\'s picture: a file uploaded with `space: "picture"`, cut to its square already; null for none. One that waited before goes to the trash.',
    before: `${NAMED} The file is an image of the person's in that space (else \`file_not_found\` or \`file_type_refused\`).`,
    limits: DAILY,
    body: pictureBody,
    answers: { 200: pageView },
    errors: [...WRITES, "wrong_state", "file_not_found", "file_type_refused"],
    duplicate: "safe",
  },
  {
    ...MEMBER,
    methods: ["POST"],
    path: "/api/page/confirm",
    summary:
      "The draft takes the place of what visitors have: words, picture, folders and items. What stays keeps its address; a new file waits for its check and a person's look.",
    before: `${NAMED} \`seen\` is the draft's as it is now, else \`wrong_state\`: read the page again and show it. At most 100 folders and 200 items (\`page_full\`), and nothing is written. While \`violence\` is left out and a new file needs the owner's answer, \`violence_unanswered\`: ask whether it shows serious violence or a serious injury in detail, with neither answer chosen, and send \`violence: false\` for a No.`,
    limits: DAILY,
    body: confirmBody,
    answers: { 200: pageView },
    errors: [...WRITES, "wrong_state", "page_full", "violence_unanswered"],
    duplicate: "safe",
  },
  {
    ...MEMBER,
    methods: ["POST"],
    path: "/api/page/undo",
    summary:
      "Undo All: the draft is what was confirmed again. What was added since goes to the trash, what was taken off or moved comes back to its place.",
    before: `${NAMED} \`seen\` as with Confirm. With \`undoShows\` above 0 the person has been asked. What was deleted for good since does not come back.`,
    body: undoBody,
    answers: { 200: pageView },
    errors: [...WRITES, "wrong_state"],
    duplicate: "safe",
  },
  {
    ...MEMBER,
    methods: ["GET"],
    path: "/api/page/opens",
    summary: "How often the page and each item were opened, a day. Nothing about who opened them.",
    before: "Signed in. Apart from /api/page, which every write answers with: read it once, when the numbers show.",
    answers: { 200: opensView },
    errors: READ,
    duplicate: "safe",
  },
  {
    ...MEMBER,
    methods: ["GET"],
    path: "/api/page/name",
    summary:
      "Whether the person can have this name. Its form is public/js/shared/page-name.js, for the page to say first.",
    before: "Signed in.",
    query: nameQuery,
    answers: { 200: nameAnswer },
    errors: [...READ, "bad_request"],
    duplicate: "safe",
  },
  {
    ...MEMBER,
    methods: ["PUT"],
    path: "/api/page/name",
    summary:
      "Claim the name. `yours`: it is the page's now, for good: only an admin can put a typo right. Any other answer changed nothing.",
    before: "Signed in.",
    limits: DAILY,
    body: nameBody,
    answers: { 200: nameSet },
    errors: WRITES,
    duplicate: "safe",
  },
];
