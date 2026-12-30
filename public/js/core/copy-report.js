// Every user-facing string of /report (rules: internal/design-copy.md): headings and buttons in Title Case with no
// period, lines as sentences.

export const COPY = {
  line: "Say what is wrong, where you saw it and when, you don't need an account",
  lineScreen: "You're reporting the file on this screen, say what is wrong",
  linePublic: "You're reporting something on a public page, say what is wrong",
  lineNamed: (/** @type {string} */ title) => `You're reporting “${title}” on a public page, say what is wrong`,
  /** Each menu before a choice; the label over it asks the question. */
  choose: "Choose",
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
  /** What a reason means, under the menu, where its name alone could be read two ways. @type {Record<string, string>} */
  help: {
    intimate_image: "A picture or video shared without the consent of the person in it",
    harmful_to_children: "Something a child should not see, if a child is being harmed choose Child Safety",
  },
  childSafety: "If a child is in danger now, call 999, don't open, download, copy or forward the link or file",
  standings: /** @type {[string, string][]} */ ([
    ["under18", "The person in it is under 18"],
    ["self", "It's of me"],
    ["acting", "I'm acting for the person in it"],
    ["neither", "Neither"],
  ]),
  incomplete: "Say who is in it, tick the box and give your email, or send it under another reason",
  email: "Your email (optional, only to reply)",
  emailNeeded: "Your email, so that Bloop can reach you",
  send: "Send Report",
  sending: "Sending…",
  blocked: "Something on this network blocked the report",
  sentTitle: "Report Received",
  sent: "Thank you, Bloop reviews every report without undue delay",
  sentChild: "Thank you, Bloop reviews it first and reports it to the National Crime Agency where the law requires",
  sentIntimate: "Thank you, Bloop removes intimate images as soon as it can, within 48 hours at the latest",
};
