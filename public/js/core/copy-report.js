// Every user-facing string of /report (rules: internal/design-copy.md): headings and buttons in Title Case with no
// period, lines as sentences.

export const COPY = {
  title: "Report a File",
  line: "Say what is wrong, where you saw it and when. You don't need an account.",
  lineScreen: "You're reporting the file on this Screen. Say what is wrong.",
  categories: /** @type {[string, string][]} */ ([
    ["illegal_content", "Illegal Content"],
    ["child_safety", "Child Safety"],
    ["intimate_image", "Intimate Image Shared Without Consent"],
    ["copyright", "Copyright"],
    ["other", "Something Else"],
  ]),
  childSafety: "If a child is in danger now, call 999. Don't download, copy or forward the file.",
  detail: "What, where and when",
  email: "Your email (optional, only to reply)",
  send: "Send Report",
  sending: "Sending...",
  blocked: "Something on this network blocked the report.",
  sentTitle: "Report Received",
  sent: "Thank you. bloop reviews every report without undue delay.",
  sentChild: "Thank you. bloop reviews it first and reports it to the National Crime Agency where the law requires.",
};
