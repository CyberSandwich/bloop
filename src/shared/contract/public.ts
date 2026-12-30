// Contract, public pages: a member's page of links and files, what visitors open, reports about it and an admin's look.
// While the switch `public` is off, every route of a member or visitor here answers `not_found` and no page shows a trace;
// an admin's go on, for reports.
//
// A worked sequence: GET /api/page/name?try=ada says `free`; PUT /api/page/name {name} answers `yours`. PATCH /api/page
// {title, on: true}. The library's Share sends POST /api/page/items {files: [<library id>], visibility: "page",
// section: null, violence: false, pdf: false}: the item comes back `checking`, then `looking` while a person looks at the account's first
// publication, then `live`. Its `address` works from `live` on, and is the same after a link's change (`updating`, then
// `live`). A file replaced by another is `private` with `again` and `replaced` set, until its owner answers for the new
// one: PATCH {visibility: again, violence: false} brings it back at the same address, once it is looked at. PATCH it to `me` and visitors get "not found" within a minute; shared again it has a new address. A file put
// in the trash goes to `private` with `again` set: PATCH to that brings it back at the same address.
//
// Every write answers with what it changed, as it now is: draw that, never what the write should have done. A state
// changes without the page asking, so read GET /api/page again while an item is `checking`, `updating` or `trying`.
import { z } from "zod";
import {
  ABOUT_MAX,
  ITEM_ABOUT_MAX,
  ITEMS_MAX,
  ownerMark,
  PUBLIC_KINDS,
  RANDOM_ID,
  SECTIONS_MAX,
  slideText,
  TITLE_MAX,
} from "../public/manifest.ts";
import { NAMES_MAX } from "../public/names.ts";
import { ALWAYS, type RouteEntry, WRITE } from "./route.ts";

// ---- States ---------------------------------------------------------------------------------------------------------
export const VISIBILITIES = ["me", "link", "page"] as const;

export const ITEM_STATES = {
  private: {
    meaning: "Only the owner sees it: set so, in the trash (`again`), or on a page that is off.",
    visitor: "Not found.",
  },
  checking: { meaning: "Shown, and being prepared or checked for the first time.", visitor: "Not found." },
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
    visitor: "What `meanwhile` says.",
  },
} as const;
export type ItemState = keyof typeof ITEM_STATES;

/**
 * Why, where the owner can be told: `neutral` with refused and hidden ("This can't be shown.", nothing more);
 * `unprepared` and `held` with checking and updating, for a file that cannot be converted, or not today;
 * `uncheckable` with the same two, for a file too large, too slow or too unreadable for every part of it to be checked.
 * It stays closed: say that it cannot be shown, and that a PDF of the slides may be.
 */
export const ITEM_REASONS = ["neutral", "unprepared", "held", "uncheckable"] as const;

/**
 * What visitors get while an item is `trying`. `open`: they can still open what was taken off, so say that it is still
 * public. `before`: the item as it was before the last change. `nothing`: it is not public yet.
 */
export const MEANWHILE = ["open", "before", "nothing"] as const;

/**
 * Where the words of a file's pages stand, where the owner wants them out. `making`; `read`: made, and the owner has to read
 * them first, since they can hold what the pictures hide; `waiting`: the owner has let them out and no person here has
 * looked at them yet; `refused`: that look left them out, and these very words are not offered again; `on`: visitors get
 * them with the file; `none`: the file has no words; `failed`: they could not be made. The pictures wait for none of it.
 */
export const TEXT_STATES = ["making", "read", "waiting", "refused", "on", "none", "failed"] as const;
/** The same of a PDF the owner said Yes to: nobody here has let it through yet, or it was left out. */
export const PDF_STATES = ["waiting", "refused"] as const;

/**
 * What a name is to the one who asks. `wait`: a change is too soon, see the page's `renameAt`. `looking`: it is theirs
 * once a person has looked at it (the page's `newName`). `full`: they have had as many names as an account can; one of
 * those is still `free` to them.
 */
export const NAME_ANSWERS = ["free", "yours", "taken", "reserved", "form", "wait", "looking", "full"] as const;

/** How long opens a day are kept. */
export const OPENS_DAYS = 90;

// ---- What the owner reads ---------------------------------------------------------------------------------------------
const id = z.string().regex(RANDOM_ID);
const visibility = z.enum(VISIBILITIES);
const title = z.string().trim().min(1).max(TITLE_MAX);

/** On a library item's view, absent when it was never shown. */
export const shownField = z.strictObject({
  visibility,
  state: z.enum(Object.keys(ITEM_STATES) as [ItemState, ...ItemState[]]),
});
export const itemView = shownField.extend({
  id,
  /** The library's id of the file or link. */
  source: z.string(),
  kind: z.enum(PUBLIC_KINDS),
  title: z.string(),
  reason: z.enum(ITEM_REASONS).nullable(),
  /** Set with `trying` and null with every other state. */
  meanwhile: z.enum(MEANWHILE).nullable(),
  /** The full public address; null while visibility is `me`. */
  address: z.url().nullable(),
  /** Whether visitors may read the text and save a PDF; null until the owner has said, and for links and images. */
  pdf: z.boolean().nullable(),
  /** Why visitors do not get it although `pdf` is true; else null. */
  pdfState: z.enum(PDF_STATES).nullable(),
  /** Whether visitors get the pages' words; as `pdf`, and always true beside a true one. */
  text: z.boolean().nullable(),
  /** Null where no text is wanted. */
  textState: z.enum(TEXT_STATES).nullable(),
  /** What the owner says is in it. Visitors get it with an image, and with pages while there is no PDF; none for a link. */
  about: z.string().nullable(),
  /** What it was before the trash or a replace took it off. */
  again: visibility.exclude(["me"]).nullable(),
  /** Another file took its place, and its owner has not said yet that this one shows no serious violence: ask it. */
  replaced: z.boolean(),
});
export type ItemView = z.infer<typeof itemView>;

export const pageView = z.strictObject({
  /** The kinds that can be shown now; offer no other. */
  kinds: z.array(z.enum(PUBLIC_KINDS)),
  name: z.string().nullable(),
  address: z.url().nullable(),
  /** The name that waits for a look; the page stays at `name` meanwhile. Null when none does. */
  newName: z.string().nullable(),
  /** When the name can be changed next; null for now. */
  renameAt: z.number().int().nullable(),
  title: z.string(),
  about: z.string(),
  /** Off: nobody opens the page or what stands on it. */
  on: z.boolean(),
  /**
   * How many items visitors can open by a link the owner shared, whatever `on` says. With the page off and this above 0,
   * say it in plain words: links you shared still work.
   */
  openByLink: z.number().int().min(0),
  searchable: z.boolean(),
  /** An admin's word over the whole page: anything but `on` shows nothing to anyone. */
  publishing: z.enum(["on", "paused", "off"]),
  /** What visitors see in place of a picture; `color` counts the style's colors from 0. */
  ...ownerMark,
  picture: itemView.nullable(),
  /** In order. The first has a null id and title: the items under no heading. */
  sections: z.array(z.strictObject({ id: id.nullable(), title: z.string().nullable(), items: z.array(itemView) })),
  /** How many more items fit. */
  room: z.number().int().min(0),
});
export type PageView = z.infer<typeof pageView>;

/** The words as they would go out. Send `hash` back to let exactly these out. */
export const textView = z.strictObject({ hash: z.string(), pages: slideText.shape.pages });

export const nameAnswer = z.strictObject({ answer: z.enum(NAME_ANSWERS) });
export const nameSet = nameAnswer.extend({ page: pageView });
export const itemsShown = z.strictObject({ items: z.array(itemView) });

/** Opens for each of `days`; null is a day that was not counted: draw a gap there, never a zero. */
const opens = z.array(z.number().int().min(0).nullable()).max(OPENS_DAYS);
export const opensView = z.strictObject({
  /** UTC days, oldest first, the last one yesterday. Every list below has one number for each. */
  days: z.array(z.iso.date()).max(OPENS_DAYS),
  page: opens,
  items: z.array(z.strictObject({ id, opens })),
});

// ---- What the owner sends ---------------------------------------------------------------------------------------------
export const nameQuery = z.strictObject({ try: z.string().max(64) });
export const nameBody = z.strictObject({ name: z.string().max(64) });
export const pageBody = z.strictObject({
  title: title.optional(),
  about: z.string().trim().max(ABOUT_MAX).optional(),
  on: z.boolean().optional(),
  searchable: z.boolean().optional(),
});
/**
 * The three answers about a file's words: Yes is `pdf: true`, Text Without a PDF is `pdf: false, text: true`, No is
 * `pdf: false`. A PDF has the words in it, so it is never sent with `text: false`.
 */
const answers = { pdf: z.boolean().optional(), text: z.boolean().optional() };
const agree = (a: { pdf?: boolean | undefined; text?: boolean | undefined }) => !(a.pdf && a.text === false);
const about = z.string().trim().max(ITEM_ABOUT_MAX).nullable().optional();
/**
 * The owner's No to "does it show serious violence or a serious injury in detail?", asked with neither answer
 * chosen. Send it with every write that makes a file public which is not: without it, or with a Yes, that is
 * `bad_request` and the file stays private. A link needs none.
 */
const violence = z.literal(false).optional();
const UNANSWERED = "a file needs the answer about serious violence";
const sources = z.array(z.string().min(1).max(64)).max(50).optional();
export const showBody = z
  .strictObject({
    files: sources,
    links: sources,
    visibility: visibility.exclude(["me"]),
    section: id.nullable(),
    /** Asked in the sheet with no answer chosen; `pdf` is required when a file with pages is among them. */
    ...answers,
    /** Of every file here; required when there is one. */
    violence,
    /** Of every file here, so send it with one alone. Left out, it stays as it is. */
    about,
  })
  .refine(agree, "a PDF has the text in it")
  .refine((a) => !a.files?.length || a.violence === false, UNANSWERED);
export const itemBody = z
  .strictObject({
    title: title.optional(),
    visibility: visibility.optional(),
    ...answers,
    /** Required when a file that is `me` becomes anything else. */
    violence,
    about,
  })
  .refine(agree, "a PDF has the text in it");
/** The `hash` of the text the owner has read. */
export const textBody = z.strictObject({ hash: z.string().max(64) });
export const sectionBody = z.strictObject({ title });
/** Every section and item of the page, in the order wanted; one left out keeps its place after these. */
export const orderBody = z.strictObject({
  sections: z.array(z.strictObject({ id: id.nullable(), items: z.array(id).max(ITEMS_MAX) })).max(SECTIONS_MAX + 1),
});
export const pictureBody = z
  .strictObject({ file: z.string().min(1).max(64).nullable(), violence })
  .refine((a) => a.file === null || a.violence === false, UNANSWERED);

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
 * A page's `approve` also lets in the `newName` that waits, and the old name forwards for a year. `refuse_name` leaves
 * that name out, for everybody; the page stays at the one it has, and the owner reads the reason. It answers no report.
 */
export const ITEM_ACTIONS = ["approve", "hide", "put_back", "refuse_words", "check_again", "child_abuse"] as const;
export const PAGE_ACTIONS = ["approve", "on", "pause", "off", "take_name", "refuse_name", "child_abuse"] as const;
const because = {
  reason: z.string().trim().min(1).max(500),
  report: id.optional(),
  /**
   * The `rev` of the row in the list the admin looked from. Send it with approve, put_back, `on` and refuse_name: they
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
export const pageActionBody = z.strictObject({ action: z.enum(PAGE_ACTIONS), ...because });

/** `waiting`: for this look. `out`: a look let it through. `refused`: a look left it out. */
const EXTRA_STATES = ["waiting", "out", "refused"] as const;
const looked = z.strictObject({
  id,
  title: z.string(),
  kind: z.enum(PUBLIC_KINDS),
  state: itemView.shape.state,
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
   * What a person has to look at before it is public. `items` are all the page shows, those that are public too.
   * `newName`: the page is at `name` and wants to be at this one; null when no name waits. It can wait alone.
   */
  waiting: z.array(
    z.strictObject({ ...onPage, newName: z.string().nullable(), since: z.number().int(), items: z.array(looked) }),
  ),
  /** Paused for more than 30 days. A pause has no end of its own: an admin allows the page again or ends publishing. */
  paused: z.array(z.strictObject({ ...onPage, since: z.number().int() })),
  /**
   * What a check stopped or still keeps closed. `match`: a picture in the file is like a known one, too weakly to say
   * so; look at its pages, then put it back or hide it. `link`: a listed address; it can be checked again. The other two
   * are to be read, and can only be hidden. `waits`: a file that was put back, closed until every hash provider has
   * answered. `slow`: the providers did not get through the file in time; it is tried daily, `since` is the last try.
   */
  stopped: z.array(
    z.strictObject({
      ...onPage,
      since: z.number().int(),
      by: z.enum(["match", "link", "waits", "slow"]),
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
  newName: z.string().nullable(),
  publishing: pageView.shape.publishing,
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
    summary: "Everything the editor draws. A member with no page yet gets an empty one.",
    before: "Signed in.",
    answers: { 200: pageView },
    errors: READ,
    duplicate: "safe",
  },
  {
    ...MEMBER,
    methods: ["GET"],
    path: "/api/page/view",
    summary: "The page as visitors will see it, for the preview: what is on it now, live or not.",
    before: NAMED,
    answers: { 200: { kind: "file", note: "text/html, to be framed; it runs no script." } },
    errors: [...READ, "wrong_state"],
    duplicate: "safe",
  },
  {
    ...MEMBER,
    methods: ["GET"],
    path: "/api/page/items/:id/picture",
    summary: "The small picture of an item in that preview.",
    before: "The item has a copy for visitors (else `not_found`).",
    answers: { 200: { kind: "file", note: "image/webp" } },
    errors: READ,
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
    summary: "Whether the person can have this name.",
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
      "Claim or change the name. `yours`: it is the name now. `looking`: the page has been looked at before, so a new name waits for a look, in place of one that waited, and the page keeps the name it has; claiming that one again takes the new one back. Any other answer changed nothing. The old name forwards for a year.",
    before: "Signed in.",
    limits: `Free within 7 days of the first claim, then once in 30 days (\`wait\`). ${NAMES_MAX} names an account (\`full\`).`,
    body: nameBody,
    answers: { 200: nameSet },
    errors: WRITES,
    duplicate: "safe",
  },
  {
    ...MEMBER,
    methods: ["PATCH"],
    path: "/api/page",
    summary: "The page's words and switches; a field left out stays.",
    before: NAMED,
    limits: DAILY,
    body: pageBody,
    answers: { 200: pageView },
    errors: [...WRITES, "wrong_state"],
    duplicate: "safe",
  },
  {
    ...MEMBER,
    methods: ["POST"],
    path: "/api/page/items",
    summary: "Show library files and links. One that is shown already changes to what is asked, at its own address.",
    before: `${NAMED} Fits in \`room\` (else \`wrong_state\`). A kind outside \`kinds\` is \`file_type_refused\`.`,
    limits: DAILY,
    body: showBody,
    answers: { 200: itemsShown },
    errors: [...WRITES, "wrong_state", "file_not_found", "file_type_refused"],
    duplicate: "safe",
  },
  {
    ...MEMBER,
    methods: ["PATCH"],
    path: "/api/page/items/:id",
    summary: "Title, visibility or PDF. To `me`, the address is dead for good; the trash alone keeps it.",
    before: "An item of the person's page.",
    body: itemBody,
    answers: { 200: itemView },
    errors: [...WRITES, "file_not_found"],
    duplicate: "safe",
  },
  {
    ...MEMBER,
    methods: ["GET"],
    path: "/api/page/items/:id/text",
    summary: "The words of the file's pages, for the owner to read before visitors do.",
    before: "The item's `textState` is `read`, `waiting` or `on` (else `wrong_state`).",
    answers: { 200: textView },
    errors: [...READ, "wrong_state"],
    duplicate: "safe",
  },
  {
    ...MEMBER,
    methods: ["PUT"],
    path: "/api/page/items/:id/text",
    summary: "Show Text: lets out the words that were read.",
    before: "`hash` is the present text's (else `wrong_state`: read it again).",
    body: textBody,
    answers: { 200: itemView },
    errors: [...WRITES, "wrong_state"],
    duplicate: "safe",
  },
  {
    ...MEMBER,
    methods: ["POST"],
    path: "/api/page/items/:id/link",
    summary: "A new address; the old one is dead.",
    before: "An item with an address (else `wrong_state`).",
    body: z.strictObject({}),
    answers: { 200: itemView },
    errors: [...WRITES, "wrong_state"],
    duplicate: "makes another",
  },
  {
    ...MEMBER,
    methods: ["DELETE"],
    path: "/api/page/items/:id",
    summary: "Off the page, its address dead. The file or link stays in the library.",
    before: "An item of the person's page.",
    answers: { 200: pageView },
    errors: WRITES,
    duplicate: "safe",
  },
  {
    ...MEMBER,
    methods: ["POST"],
    path: "/api/page/sections",
    summary: "A new heading, last.",
    before: `${NAMED} Fewer than ${SECTIONS_MAX} headings (else \`wrong_state\`).`,
    body: sectionBody,
    answers: { 201: pageView },
    errors: [...WRITES, "wrong_state"],
    duplicate: "makes another",
  },
  {
    ...MEMBER,
    methods: ["PATCH"],
    path: "/api/page/sections/:id",
    summary: "Rename a heading.",
    before: "A section of the person's page.",
    body: sectionBody,
    answers: { 200: pageView },
    errors: WRITES,
    duplicate: "safe",
  },
  {
    ...MEMBER,
    methods: ["DELETE"],
    path: "/api/page/sections/:id",
    summary: "Remove a heading. Its items stay, under no heading.",
    before: "A section of the person's page.",
    answers: { 200: pageView },
    errors: WRITES,
    duplicate: "safe",
  },
  {
    ...MEMBER,
    methods: ["PUT"],
    path: "/api/page/order",
    summary: "The whole order. The last write wins; an id that is not the person's is passed over.",
    before: NAMED,
    body: orderBody,
    answers: { 200: pageView },
    errors: [...WRITES, "wrong_state"],
    duplicate: "safe",
  },
  {
    ...MEMBER,
    methods: ["PUT"],
    path: "/api/page/picture",
    summary: "The page's own picture, an image of the library; null for none. It is checked as any item.",
    before: `${NAMED} \`image\` is among \`kinds\` (else \`file_type_refused\`).`,
    body: pictureBody,
    answers: { 200: pageView },
    errors: [...WRITES, "wrong_state", "file_not_found", "file_type_refused"],
    duplicate: "safe",
  },
];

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
    before: `The same admin opened the view of its page in the last ${LOOK_MINUTES} minutes, and the item's check is clear, else \`not_found\`. An item in \`stopped\` by a match, one that was taken down, and any of a suspended account need no view: the first picture is the look, and is logged. After a confirmed child abuse finding it is \`not_found\` for as long as the item or its account is closed, also once the finding is undone.`,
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
      "Approve what waits for a look, stop or allow the page, take its name, or refuse a new one. Logged with its change.",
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
 * The public host, another Worker at another address. A refusal is a page or an empty answer, never problem+json. The last
 * part of a copy's address is `file` in render.ts `picture`.
 */
export const visitorEntries: readonly RouteEntry[] = [
  { ...VISITOR, path: "/:name", summary: "A member's page.", answers: { 200: HTML, 302: MOVED } },
  { ...VISITOR, path: "/i/:slug", summary: "One item, on a page or shared by its link.", answers: { 200: HTML } },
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
    path: "/i/:slug/:copy/image-:width.jpg",
    summary: "An image, 1920 or 3840 wide at most.",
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
