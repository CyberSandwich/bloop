// The states whose look is checked at every size (`fit.html?look=<name>`, test/browser/looks.mjs), in the order a person
// meets them: gallery state ids (fixtures.js).
/** @type {Record<string, string[]>} */
export const LOOKS = {
  demo: [
    "s-waiting-demo",
    "p-pick",
    "s-scanned-demo",
    "p-approve-demo",
    "p-approving",
    "s-demo-open",
    "p-remote-deck",
    "s-view-presenting-deck",
    "p-remote-notes",
    "p-remote-home-on",
    "p-revoke-ask",
    "s-ended-demo",
    "p-ended-demo",
  ],
  waiting: ["s-waiting", "s-scanned", "s-staged-waiting", "s-ended", "s-offline"],
  session: ["p-approve", "p-choose-preparing", "p-open", "p-length", "s-open", "s-view-live-photo", "s-ends-soon"],
  account: ["acct-overview", "acct-on-screen", "acct-delete"],
  library: ["l-list", "l-deep", "l-move", "l-info-failed"],
  signin: ["auth-signin-email", "auth-signin-code", "auth-signin-code-error", "auth-signin-passkey-offer"],
};

/** The few findings that are fair: the cell (a state alone is all its sizes), the rule, how the finding begins, and why.
 * There it is a warning, anywhere else it is red. The rules stay strict; a new one is looked at before it is added.
 * @type {[cells: string[], rule: string, begins: string, why: string][]} */
export const KNOWN = [
  [
    ["l-large 1180x746", "l-large 1920x1080", "l-large 2560x1440"],
    "overlap",
    'button.fm-flip.next "Next Slide" x button.btn',
    "the bar stands over the empty foot of the half that turns the slide",
  ],
  [
    ["l-large-present"],
    "overlap",
    'button.fm-flip.next "Next Slide" x button.framed.fm-stop',
    "caught now and then while it shows, at any size: Stop stands over the half that turns the slide",
  ],
];
