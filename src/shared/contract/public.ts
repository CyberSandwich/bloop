// Contract, public pages for everybody but their owner (page.ts): an admin's look and decisions, and what visitors open.
// The admin's routes go on while pages are off, for reports.
import { z } from "zod";
import { PUBLIC_KINDS, RANDOM_ID, slideText } from "../public/manifest.ts";
import { itemState, PUBLISHING } from "./page.ts";
import { ALWAYS, type RouteEntry, WRITE } from "./route.ts";

const id = z.string().regex(RANDOM_ID);
/** The words of a file's pages, with the hash a look at them is about. */
export const textView = z.strictObject({ hash: z.string(), pages: slideText.shape.pages });

// ---- Reports and an admin's look --------------------------------------------------------------------------------------
/**
 * The reason an admin is offered for a Hide, as the owner reads it in the mail.
 * @public the admin's screen
 */
export const HIDE_REASONS = {
  harmful_to_children: "It shows or links to something that isn't safe for children. The Terms list what.",
} as const;

/**
 * `child_abuse` is the confirmed finding: publishing is off, the account suspended and its address blocked for good. It is
 * an action of its own, so that a block never follows from a Hide. `check_again` is for a link in `stopped`: it asks the
 * list of unsafe addresses once more, and only a clear answer brings the link back. It answers no report.
 *
 * `approve`, of an item or a page, lets out all that waits: the pictures, the words, the PDF. Where nothing of an item
 * waits, its `approve` lets out the words and the PDF that were left out, so it is the way back from `refuse_words`; a
 * page's never does. They reach visitors within minutes. `refuse_words` leaves out what `leave` names, waiting or out:
 * the words, the PDF, or both. The PDF has the words in it, so it is never out while the words are left out. The pictures
 * stay, and the owner reads the reason. Sent again it changes nothing.
 *
 * A name is its page's for good, and only these change it. `take_name`: nobody has it again, and the page lives on at a
 * neutral one. `set_name` puts a typo right, with the right one in `name`: the old one stays the account's and forwards for
 * a year. A name of the wrong form or a reserved one is `bad_request`, one that is or was anybody else's `wrong_state`. It
 * answers no report.
 */
export const ITEM_ACTIONS = ["approve", "hide", "put_back", "refuse_words", "check_again", "child_abuse"] as const;
export const PAGE_ACTIONS = ["approve", "on", "pause", "off", "take_name", "set_name", "child_abuse"] as const;
const because = {
  reason: z.string().trim().min(1).max(500),
  report: id.optional(),
  /**
   * The `rev` of the row in the list the admin looked from. Send it with approve, put_back, `on` and set_name: they
   * are about what was seen, so without it, or once the page has changed since, they are `wrong_state`. Read the list
   * again then, and look again. What closes never needs it.
   */
  rev: z.number().int().optional(),
  /**
   * With put_back of an item, or `on` for a page: the report whose confirmed child abuse finding this undoes, as a
   * mistake; `reason` says why. Without it either is `wrong_state` while a finding stands. Offer it from that report
   * alone. The account stays suspended and its address blocked: each is lifted by itself.
   */
  reverses: id.optional(),
};
export const LEAVE = ["words", "pdf", "both"] as const;
export const itemActionBody = z.strictObject({
  action: z.enum(ITEM_ACTIONS),
  ...because,
  /** With refuse_words, which is `wrong_state` without it. */
  leave: z.enum(LEAVE).optional(),
});
export const pageActionBody = z.strictObject({
  action: z.enum(PAGE_ACTIONS),
  ...because,
  /** With set_name, which is `bad_request` without it. */
  name: z.string().max(64).optional(),
});

/** `waiting`: for this look. `out`: a look let it through. `refused`: a look left it out. */
const EXTRA_STATES = ["waiting", "out", "refused"] as const;
const looked = z.strictObject({
  id,
  title: z.string(),
  kind: z.enum(PUBLIC_KINDS),
  state: itemState,
  /** A link's address. Draw it as text: never something to press, and never fetch it. */
  url: z.string().nullable(),
  /** Its check has not answered: say so beside it. Only a link can be approved like that, and the log then says so. */
  unanswered: z.boolean(),
  /**
   * The words of its pages, and its PDF, which can hold what the pictures hide: open both (`/words`, `/pdf`) in the look.
   * They wait alone while the pictures are public. Null where the owner lets out none, or they are not made yet.
   */
  words: z.enum(EXTRA_STATES).nullable(),
  pdf: z.enum(EXTRA_STATES).nullable(),
  /** How many pictures `/p/:n` has, from 1; null for a link, and while none are made. It says nothing of whether they open. */
  pages: z.number().int().nullable(),
});
const onPage = {
  page: id,
  name: z.string().nullable(),
  /** Which state of the page this row is about: it rises with every change. */
  rev: z.number().int(),
};
/** Each list by what is due first. */
export const publicQueue = z.strictObject({
  /**
   * What a person has to look at before it is public. `items` are all the page shows, those that are public too; none for
   * a page with only its name and words, whose approval opens those alone.
   */
  waiting: z.array(z.strictObject({ ...onPage, since: z.number().int(), items: z.array(looked) })),
  /** Paused for more than 30 days. A pause has no end of its own: an admin allows the page again or ends publishing. */
  paused: z.array(z.strictObject({ ...onPage, since: z.number().int() })),
  /**
   * What a check stopped or still keeps closed. `match`: a picture in the file is like a known one, too weakly to say
   * so; look at its pages, then put it back or hide it. `link`: a listed address; it can be checked again. `enabled`: its
   * file was disabled on a child abuse report and is enabled again, which opens nothing here; look at its pages, then
   * approve it or hide it. The other two are to be read, and can only be hidden. `waits`: a file that was put back, closed until every hash provider has
   * answered. `slow`: the providers did not get through the file in time; it is tried daily, `since` is the last try.
   */
  stopped: z.array(
    z.strictObject({
      ...onPage,
      since: z.number().int(),
      by: z.enum(["match", "link", "enabled", "waits", "slow"]),
      item: looked,
    }),
  ),
  reports: z.array(
    z.strictObject({
      ...onPage,
      report: id,
      category: z.string(),
      /** What it named when it came, then the reporter's own words. */
      detail: z.string(),
      at: z.number().int(),
      dueAt: z.number().int(),
      item: looked.nullable(),
      /** What was taken down of this account in the last 12 months. */
      earlier: z.number().int(),
    }),
  ),
});
/** A name or the whole link of a page or an item, as somebody wrote it; also one it had before. */
export const findQuery = z.strictObject({ address: z.string().trim().min(1).max(300) });
/**
 * The page at that address, for the look and the decisions of a row in `waiting`. `items`: all it shows, or the one item the
 * address is of. No wait is meant by it: read `waiting` for what an Approve would let out.
 */
export const foundPage = z.strictObject({
  ...onPage,
  publishing: z.enum(PUBLISHING),
  items: z.array(looked),
});
/** `after` is `next` of the part before. */
export const takenQuery = z.strictObject({ after: z.string().max(40).optional() });
/** What a person took down and has not put back, newest first: where an appeal finds it. */
export const takenList = z.strictObject({
  taken: z.array(
    z.strictObject({
      ...onPage,
      /**
       * `page`: publishing was ended; `on` allows it again. `words`: the item's words, or its PDF, were left out and its
       * pictures were not: `words` and `pdf` of the item say which; `approve` lets them out.
       */
      what: z.enum(["item", "page", "words"]),
      at: z.number().int(),
      /** The admin's own; null for a page the check turned off, which is then the reason to show. */
      reason: z.string().nullable(),
      /** A child abuse case: offer no look at it and no way back. */
      closed: z.boolean(),
      /** Null for a page. */
      item: looked.nullable(),
    }),
  ),
  /** Null at the end. */
  next: z.string().nullable(),
});
export const acted = z.strictObject({
  /** False while the public address has not taken the change: say "Hidden" only when it is true. */
  projected: z.boolean(),
  /** Closed, and the copy of its file for the report is still to be made. */
  copying: z.literal(true).optional(),
});

// ---- Routes ---------------------------------------------------------------------------------------------------------
const COOKIE = "The sign-in cookie, which the browser sends.";
const ADMIN = {
  access: "admin",
  credential: `${COOKIE} An admin's, proved again just now (\`reauth_required\`); anyone else gets \`not_found\`.`,
  limits: "Per address, then per person.",
  rates: { RL_MEMBER_IP: 300, RL_ADMIN: 60 },
  status: "offered",
} as const;
const DENIED = ["rate_limited", "reauth_required", "not_found"] as const;
const LOOK = [...ALWAYS, ...DENIED] as const;
const ACT = [...WRITE, ...DENIED] as const;
const CLEAR =
  "Shows only what has a clear check, else `not_found`: a link without one is in the list, as text. One log row a look.";
/** How long a look lasts: its pictures open for this admin without a log row of their own. */
export const LOOK_MINUTES = 10;

export const adminPublicEntries: readonly RouteEntry[] = [
  {
    ...ADMIN,
    methods: ["GET"],
    path: "/api/admin/public",
    summary: "Looks waiting, open reports about public pages, and pauses that are over.",
    before: "None.",
    answers: { 200: publicQueue },
    errors: LOOK,
    duplicate: "safe",
  },
  {
    ...ADMIN,
    methods: ["GET"],
    path: "/api/admin/public/taken",
    summary: "What was hidden and which pages were ended, newest first, 50 at a time.",
    before: "None.",
    query: takenQuery,
    answers: { 200: takenList },
    errors: [...LOOK, "bad_request"],
    duplicate: "safe",
  },
  {
    ...ADMIN,
    methods: ["GET"],
    path: "/api/admin/public/find",
    summary: "The page at an address somebody complained about outside the report form.",
    before:
      "The whole name or link: never a part of one. `not_found`: no page is or was there, the item is shown to nobody now, or the link is of another site.",
    query: findQuery,
    answers: { 200: foundPage },
    errors: [...LOOK, "bad_request"],
    duplicate: "safe",
  },
  {
    ...ADMIN,
    methods: ["GET"],
    path: "/api/admin/public/pages/:id/view",
    summary: "The page as visitors will see it.",
    before: CLEAR,
    answers: { 200: { kind: "file", note: "text/html, to be framed; it runs no script." } },
    errors: LOOK,
    duplicate: "safe",
  },
  {
    ...ADMIN,
    methods: ["GET"],
    path: "/api/admin/public/items/:id/p/:n",
    summary: "One page of an item as visitors will see it; 1 for an image.",
    before: `The same admin opened the view of its page in the last ${LOOK_MINUTES} minutes, and the item's check is clear, else \`not_found\`. An item in \`stopped\` by a match or \`enabled\`, one that was taken down, and any of a suspended account need no view: the first picture is the look, and is logged. After a confirmed child abuse finding it is \`not_found\` for as long as the item or its account is closed, also once the finding is undone.`,
    limits: "Per address, then per person, enough for a long deck at once.",
    rates: { RL_MEMBER_IP: 300, RL_PREVIEW: 600 },
    answers: { 200: { kind: "image", note: "image/webp or image/jpeg, as visitors get it or got it." } },
    errors: LOOK,
    duplicate: "safe",
  },
  {
    ...ADMIN,
    methods: ["GET"],
    path: "/api/admin/public/items/:id/words",
    summary: "The words of an item's pages as visitors would get them. Draw them as text. One log row a call.",
    before: "The item's `words` is not null and its check is clear, else `not_found`. No view of its page is needed.",
    answers: { 200: textView },
    errors: LOOK,
    duplicate: "safe",
  },
  {
    ...ADMIN,
    methods: ["GET"],
    path: "/api/admin/public/items/:id/pdf",
    summary: "The PDF of an item as visitors would get it. One log row a call.",
    before: "The item's `pdf` is not null and its check is clear, else `not_found`. No view of its page is needed.",
    answers: { 200: { kind: "file", note: "application/pdf, for a tab of its own." } },
    errors: LOOK,
    duplicate: "safe",
  },
  {
    ...ADMIN,
    methods: ["POST"],
    path: "/api/admin/public/items/:id",
    summary:
      "Approve, hide, put back, leave out the words of, or check again one item, with the reason. Logged with its change.",
    before: "None.",
    body: itemActionBody,
    answers: { 200: acted },
    errors: [...ACT, "wrong_state"],
    duplicate: "safe",
  },
  {
    ...ADMIN,
    methods: ["POST"],
    path: "/api/admin/public/pages/:id",
    summary:
      "Approve what waits for a look, stop or allow the page, take its name or put it right. Logged with its change.",
    before: "None.",
    body: pageActionBody,
    answers: { 200: acted },
    errors: [...ACT, "wrong_state"],
    duplicate: "safe",
  },
];

const VISITOR = {
  methods: ["GET", "HEAD"],
  access: "public",
  credential: "None, and no cookie is set.",
  before: "The address is live: every request reads the item's manifest first.",
  limits: "Per network, tighter for addresses that do not exist.",
  errors: [],
  duplicate: "safe",
  status: "offered",
} as const;
const HTML = {
  kind: "file",
  note: "text/html that works without script. Not found, hidden and busy are pages too.",
} as const;
const MOVED = { kind: "redirect", note: "An old name, for a year after the change." } as const;

/**
 * The public pages' own Worker, which the app forwards these paths to (src/worker/public/forward.ts), with the visitor's
 * network, the range and the ETag asked for, and no cookie. A refusal is a page or an empty answer, never problem+json. The
 * last part of a copy's address is `file` in render.ts `picture`.
 */
export const visitorEntries: readonly RouteEntry[] = [
  { ...VISITOR, path: "/:name", summary: "A member's page.", answers: { 200: HTML, 302: MOVED } },
  {
    ...VISITOR,
    path: "/assets/:file*",
    summary: "The style, script and fonts of a visitor's page, under names that change with what is in them.",
    before: "None.",
    answers: { 200: { kind: "file", note: "Kept for a year." } },
  },
  { ...VISITOR, path: "/i/:slug", summary: "One item of a page.", answers: { 200: HTML } },
  {
    ...VISITOR,
    path: "/i/:slug/data.json",
    summary: "An item's published data, for the page's own script: its pages, and where each picture lies.",
    answers: { 200: { kind: "file", note: "application/json, `FileManifest` of public/manifest.ts." } },
  },
  {
    ...VISITOR,
    path: "/i/:slug/:copy/thumb.webp",
    summary: "A file's small picture, at most 480 wide: a page's row and the preview card.",
    answers: { 200: { kind: "image", note: "image/webp" } },
  },
  {
    ...VISITOR,
    path: "/i/:slug/:copy/p/:n-:width.webp",
    summary: "One page as a picture.",
    answers: { 200: { kind: "image", note: "image/webp" } },
  },
  {
    ...VISITOR,
    path: "/i/:slug/:copy/slides.json",
    summary: "What the page reader asks a file for first: where each page lies in the packs, and nothing else.",
    answers: { 200: { kind: "file", note: "application/json" } },
  },
  {
    ...VISITOR,
    path: "/i/:slug/:copy/s/:width.pack",
    summary: "One page out of a width's pack.",
    before: "The Range is exactly one page's, else not found: a pack is never served whole.",
    answers: { 206: { kind: "image", note: "image/webp, one page." } },
  },
  {
    ...VISITOR,
    path: "/i/:slug/:copy/i/:width.jpg",
    summary: "An image as the viewer shows it, 1920 or 3840 wide at most.",
    answers: { 200: { kind: "image", note: "image/jpeg" } },
  },
  {
    ...VISITOR,
    path: "/i/:slug/:copy/image-:width.jpg",
    summary: "The same image under its own name, for Download.",
    answers: { 200: { kind: "image", note: "image/jpeg" } },
  },
  {
    ...VISITOR,
    path: "/i/:slug/:copy/file.pdf",
    summary: "The PDF, where the owner allows it.",
    answers: { 200: { kind: "file", note: "application/pdf" }, 206: { kind: "file", note: "One range." } },
  },
  {
    ...VISITOR,
    path: "/robots.txt",
    summary: "What search engines may read.",
    answers: { 200: { kind: "file", note: "text/plain" } },
  },
];
