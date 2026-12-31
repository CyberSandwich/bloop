// Every user-facing string of /report (rules: internal/design-copy.md): headings and buttons in Title Case with no
// period, lines as sentences.

/** Days within which a report is usually decided: said here, in the Terms and in the article (`{{report.days}}`). */
export const REPORT_DAYS = 7;

export const COPY = {
  line: "You don't need an account",
  lineScreen: "About what is on the screen",
  linePublic: "About a public page",
  lineNamed: (/** @type {string} */ title) => `About “${title}”`,
  /** Each menu before a choice, which is its label too, as every field here holds its own words. */
  category: "What Is Wrong",
  standing: "Who Is in It",
  categories: /** @type {[string, string][]} */ ([
    ["illegal_content", "Illegal Content"],
    ["scam", "Scam or Trick"],
    ["child_safety", "Child Safety"],
    ["intimate_image", "Intimate Image"],
    ["impersonation", "Pretends to Be Someone"],
    ["private_information", "Private Information"],
    ["harmful_to_children", "Not Safe for Children"],
    ["copyright", "Copyright"],
    ["other", "Something Else"],
  ]),
  /** What a reason means, as the head's line, where its name alone could be read two ways. @type {Record<string, string>} */
  help: {
    intimate_image: "Shared without their consent",
    harmful_to_children: "Child harmed? Pick Child Safety",
  },
  /** What to do first; the number is a link that calls it. */
  childSafety: { title: "Child in Danger?", call: "Call 999", line: "Don't open, save or forward it" },
  /** The ages stand in the first two, so that nobody under 18 picks the second one for a picture of their own. */
  standings: /** @type {[string, string][]} */ ([
    ["under18", "Anyone Under 18"],
    ["self", "Me, 18 or Over"],
    ["acting", "Someone I Act For"],
    ["neither", "Neither"],
  ]),
  detailKnown: "What Happened",
  reasonNeeded: "Choose a Reason",
  detailNeeded: "Say What Happened",
  whoNeeded: "Say Who Is in It",
  addressNeeded: "Email Needed",
  tickNeeded: "Tick the Box",
  emailInvalid: "Invalid Email",
  email: "Email (Optional)",
  emailNeeded: "Email Address",
  send: "Send Report",
  sending: "Sending…",
  slow: "Still sending, keep this page open",
  /** @type {[string, string]} */
  failed: ["Report Not Sent", "Try again"],
  sentTitle: "Report Received",
  /** One line each, so the words stay level with the tile; the Terms (7) say how each is handled. */
  sent: `Usually reviewed within ${REPORT_DAYS} days`,
  sentChild: `Reviewed first, usually within ${REPORT_DAYS} days`,
  sentIntimate: "Removed within 48 hours",
};
