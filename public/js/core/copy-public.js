// Every string of the admin's side of public pages: the Public tab, and a finding undone in the Reports tab (rules:
// internal/design-copy.md). Headings and buttons are Title Case with no period, lines are sentences.

/**
 * One decision: `label` its button, `ask` the question, which names what it is about, `done` what the toast says after.
 * `told`: it takes something from the owner, who reads the reason in a mail; of the others only the log keeps it.
 * `after`: what the toast adds, where visitors see it later.
 * @typedef {{label: string, ask: (name: string) => string, done: string, told?: true, line?: string, after?: string}} Decision
 */

const why = "Say why, the log keeps it";

export const PUBLIC = {
  title: "Public Pages",
  /** Before "Didn't Load", on one row of the narrowest phone. */
  short: "Pages",
  off: "No Public Pages Yet",
  offLine: "Settings says what keeps them off",
  waiting: "Waiting for a Look",
  waitingNone: "Nobody is waiting",
  paused: "Paused for More than 30 Days",
  pausedLine: "Turn the page on again, or off for good",
  pausedAt: (/** @type {string} */ since) => `Paused ${since}`,
  stopped: "Stopped by a Check",
  stoppedAt: (/** @type {string} */ why_, /** @type {string} */ since) => `${why_}, stopped ${since}`,
  by: {
    match: "A picture in it is like a known one, too weakly to say so",
    link: "Its address is on a list of unsafe ones",
    enabled: "Its file was turned off on a child abuse report and is on again",
  },
  enabledLine: "Turned on again after a report, it stays closed until you approve it",
  /** What is still closed, and only hidden from here. */
  kept: {
    waits: () => "Put back, it stays closed until every check has answered",
    slow: (/** @type {string} */ since) => `The checks take too long, last tried ${since}, they try again every day`,
  },
  // A complaint that came outside the form names an address.
  find: "Find a Page",
  findLabel: "Page Name or Link",
  findGo: "Find",
  foundNone: "No Public Page There",
  foundNoneLine: "Check the address, a part of one finds nothing",
  found: "Found by its address, nothing on it waits for a look",
  foundPaused: "Found by its address, the page is paused",
  foundOff: "Found by its address, the page is off, Taken Down has the way back",
  onIt: "On This Page",
  reports: "Reports on Public Pages",
  reportsNone: "No open reports",
  taken: "Taken Down",
  on: (/** @type {string} */ what, /** @type {string} */ page) => `${what}, on ${page}`,
  byLink: "shared by link",
  shared: "Shared by Link",
  nameless: "a page with no name",
  wholePage: "The whole page",
  pageOff: "Page Off",
  byCheck: "Turned off by the check",
  closed: "A child abuse case, only its own report can undo it",
  earlier: (/** @type {number} */ n) => `${n} taken down in 12 months`,
  due: (/** @type {number} */ hours) =>
    hours < 1 ? "Due Now" : hours === 1 ? "Due in 1 Hour" : `Due in ${hours} Hours`,
  items: (/** @type {number} */ n) => `${n} ${n === 1 ? "item" : "items"}`,
  unanswered: "Link Check Unanswered",
  unansweredAll: (/** @type {number} */ n) => (n === 1 ? "1 Link Unanswered" : `${n} Links Unanswered`),
  hidden: "Hidden",
  /** @type {Record<string, string>} */
  words: { waiting: "Words to Look At", refused: "Words Left Out" },
  /** @type {Record<string, string>} */
  pdf: { waiting: "PDF to Look At", refused: "PDF Left Out" },
  child: "Don't open it, follow the procedure",
  more: "Show More",
  // The look.
  look: "Look",
  lookAt: (/** @type {string} */ what) => `Look at ${what}`,
  back: "Back",
  page: "The page as visitors see it",
  limits:
    "Look only for illegal content, tricks, people who pretend to be someone else, and what isn't safe for children",
  reported: "Someone reported this, its pictures open without color",
  matched: "A picture in it is like a known one, its pictures open without color",
  isHidden: "Hidden, visitors can't open it, its pictures open without color",
  wordsLine: "Its pictures are public, look at its words: they can hold what the pictures hide",
  pdfLine: "Its pictures are public, open its PDF: it can hold what the pictures hide",
  nameLabel: "Right Name",
  badName: "Not a Name",
  badNameLine: "5 to 30 letters, digits or hyphens, and no reserved word",
  nameKept: "Name Not Set",
  nameKeptLine: "Somebody has or had it, or the page changed meanwhile",
  notDrawn: "The page here leaves it out",
  nothing: "Nothing to Show",
  nothingLine: "The file is gone, its case is closed, or 10 minutes passed",
  wouldBe: "What Would Be Public",
  isPublic: "What Is Public",
  wasStopped: "What Was Stopped",
  isTaken: "What Is Hidden",
  inColor: "Show in Color",
  inGray: "Show in Gray",
  pictures: "Pictures",
  picturesOf: (/** @type {string} */ title) => `Pictures of ${title}`,
  toPage: "Show the Page",
  text: "Text",
  textOf: (/** @type {string} */ title) => `Read the Text, ${title}`,
  textLine: "The words of its pages, as visitors get them",
  openPdf: "PDF",
  others: "More",
  // The decisions.
  told: "Say why, the owner reads it in a mail and the log keeps it",
  why,
  late: "A link's check has not answered, say why you approve it, the log keeps both",
  /** @type {Record<"approve" | "hide" | "put_back" | "refuse_words" | "refuse_pdf" | "refuse_both" | "check_again" | "keep" | "pause" | "on" | "off" | "take_name" | "set_name" | "child_abuse", Decision>} */
  decisions: {
    approve: { label: "Approve", ask: (n) => `Approve ${n}?`, done: "Approved" },
    hide: { label: "Hide", ask: (n) => `Hide ${n}?`, done: "Hidden", told: true },
    put_back: {
      label: "Put Back",
      ask: (n) => `Put ${n} Back?`,
      done: "Put Back",
      after: "Visitors see it within five minutes",
    },
    refuse_words: {
      label: "Leave Words Out",
      ask: (n) => `Leave the Words of ${n} Out?`,
      done: "Words Left Out",
      told: true,
    },
    refuse_pdf: { label: "Leave PDF Out", ask: (n) => `Leave the PDF of ${n} Out?`, done: "PDF Left Out", told: true },
    // The PDF has the words in it, so where both wait the words never go alone.
    refuse_both: {
      label: "Leave Both Out",
      ask: (n) => `Leave the Words and PDF of ${n} Out?`,
      done: "Words and PDF Left Out",
      told: true,
    },
    check_again: { label: "Check Again", ask: (n) => `Check ${n} Again?`, done: "Being Checked" },
    keep: { label: "Leave It Up", ask: (n) => `Leave ${n} Up?`, done: "Left Up" },
    pause: { label: "Pause Page", ask: (n) => `Pause ${n}?`, done: "Page Paused", told: true },
    on: { label: "Turn Page On", ask: (n) => `Turn ${n} On?`, done: "Page Is On" },
    off: { label: "Turn Page Off", ask: (n) => `Turn ${n} Off?`, done: "Page Is Off", told: true },
    take_name: { label: "Take the Name", ask: (n) => `Take the Name ${n}?`, done: "Name Taken", told: true },
    set_name: {
      label: "Set Name",
      ask: (n) => `Set the Name of ${n}?`,
      done: "Name Set",
      line: "The old name forwards here for a year, say why, the log keeps it",
    },
    child_abuse: {
      label: "Confirm Child Abuse",
      ask: (n) => `Confirm Child Abuse, ${n}?`,
      done: "Account Suspended",
      line: "The account is suspended, its public page is off and its address is blocked for good, say why",
    },
  },
  /** Where Hide starts from, by what was reported: the contract's HIDE_REASONS. @type {Record<string, string>} */
  hideReasons: {
    harmful_to_children: "It shows or links to something that isn't safe for children. The Terms list what.",
  },
  changed: "This Changed Meanwhile",
  changedLine: "Look again before you decide",
  isAdmin: "That Is an Admin's Account",
  isAdminLine: "An admin's account can't be ended here",
  // The public address has not taken the change yet.
  notHidden: "Not Hidden Yet",
  notHiddenLine: "It's still public, Bloop keeps trying",
  copying: "The evidence copy is still being made",
  notShown: "Not Public Yet",
  notShownLine: "It's decided, Bloop keeps trying",
  // A confirmed finding, on its own report in the Reports tab.
  undo: "Undo Finding",
  undoAsk: "Undo This Finding?",
  undoLine:
    "It goes back to how it was before the finding, nobody gets a mail, say why, the log alone keeps it. The account stays suspended, its address blocked and the file turned off, until each is lifted by itself",
  undone: "Finding Undone",
  decide: "Decide in Public",
  // What visitors cost, in the Spend tab.
  visitors: "Visitors of Public Pages",
  today: (/** @type {string} */ used, /** @type {string} */ line) => `${used} of ${line} today`,
  thisMonth: (/** @type {string} */ used, /** @type {string} */ line) => `${used} of ${line} this month`,
  /** @type {Record<string, string>} */
  brake: {
    on: "Visitors get every page",
    busy: "Visitors are told to come back later, the budget is used up or can't be read",
    off: "No page opens, public pages are off",
  },
};
