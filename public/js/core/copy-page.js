// Every string of a member's public page as its owner works on it (Your Page in the Library, its card in Settings, an
// admin's look): rules in internal/design-copy.md. Headings, buttons and states are Title Case with no period, lines are
// sentences.

export const PAGE = {
  page: "Your Page",
  // The link.
  claimTitle: "Claim Your Link",
  claimLine: "Nothing is public until you choose it",
  claim: "Claim",
  claimFinal: "You can't change it later",
  claimed: "Link Claimed",
  dismiss: "Dismiss",
  introPublic: "Your Page is public, at bloop.here/",
  introFiles: "Its files are separate from All Files, copy them in or add new ones",
  nameLabel: "Name",
  namePlaceholder: "your-name",
  /** What the server says of a name, by its answer. @type {Record<string, (name: string) => string>} */
  name: {
    free: (name) => `bloop.here/${name} is free`,
    yours: () => "This is your name",
    taken: () => "Link Taken",
    reserved: () => "Link Not Available",
    form: () => "Use 5 to 30 Letters or Numbers",
  },
  // The card over the list.
  shownName: "Your Name",
  aboutLabel: "Description",
  changePicture: "Change Picture",
  picture: "Picture",
  change: "Change",
  remove: "Remove",
  // The bar over it.
  private: "Private",
  public: "Public",
  whoSees: "Who Can See It",
  nowPublic: "Your Page Is Public",
  nowPrivate: "Your Page Is Private",
  /** What visitors get while the switch says Public and they have no page, or an older one, by the server's word. @type {Record<string, string>} */
  visitors: {
    looking: "Opens Once a Person Has Looked",
    empty: "Nothing for Visitors to See Yet",
    trying: "Visitors See It as Before",
    shut: "No Page Opens Right Now",
  },
  downloadQr: "Download QR",
  qrSaved: "QR Downloaded",
  copy: "Copy",
  copyLink: "Copy Link",
  copied: "Link Copied",
  copyFailed: "Couldn't Copy",
  // What waits to be confirmed.
  waits: "Changes",
  waiting: "Changes Not Confirmed",
  /** On the row of a file whose kind is not open to visitors. */
  unseen: "Visitors Don't See This Yet",
  /** On the row of a confirmed file or link that visitors do not have as it is, by its state; then why, where waiting alone will not do. @type {Record<string, string>} */
  row: {
    checking: "Being Checked",
    looking: "A Person Looks First",
    updating: "Being Updated for Visitors",
    trying: "Visitors See It as Before",
    refused: "Can't Be Shown to Visitors",
    hidden: "Can't Be Shown to Visitors",
    unprepared: "Couldn't Be Prepared for Visitors",
    held: "Not Prepared for Visitors Today",
    uncheckable: "Can't Be Shown, a PDF of It May Be",
  },
  leave: "Leave",
  stay: "Stay",
  undoAll: "Undo All",
  confirm: "Confirm",
  confirmed: "Changes Confirmed",
  lookingLine: "A person looks at new files first, usually within a day",
  undone: "Changes Undone",
  // Asked at Undo All while it gives visitors back what was taken off since.
  /** @param {number} n @param {boolean} on the page is public */
  backTitle: (n, on) => {
    const what = `${n} ${n === 1 ? "Item" : "Items"}`;
    return on ? `Make ${what} Public Again?` : `Put ${what} Back?`;
  },
  backLine: (/** @type {number} */ n) =>
    n === 1 ? "You took it off, Undo All puts it back" : "You took them off, Undo All puts them back",
  // Asked at Confirm while a new file needs the owner's answer.
  harmTitle: "Before You Confirm",
  harmAsk: "Does any new file show serious violence or a serious injury in detail?",
  no: "No",
  yes: "Yes",
  harmKept: "Nothing Confirmed",
  harmKeptLine: "Take off the ones that do, you can still show them in a room",
  // The picture.
  pictureWaits: "A person looks at your picture first",
  pictureRefused: "This picture can't be shown",
  pictureUnread: "Couldn't Read This Picture",
  pictureUnreadLine: "Try another one",
  // Settings.
  search: "Show in Search",
  downloads: "Allow Downloads",
  opens: (/** @type {number} */ n) => `Opened ${n} ${n === 1 ? "Time" : "Times"}`,
  opensLine: (/** @type {number} */ days) => `Last ${days} Days`,
  opensNone: "Not Counted Yet",
  opensNoneLine: "The first number comes tomorrow",
  paused: "Your Page Is Paused",
  stopped: "Your Page Was Turned Off",
  adminLine: "Bloop sent you a mail that says why, reply to it to appeal",
  // What went wrong.
  full: "Your Page Is Full",
  fullLine: "Take something off to add more",
  notSaved: "Couldn't Save",
  tooMany: "Too Many Tries",
  tooManyLine: "Wait a minute, then try again",
  tooManyHours: (/** @type {number} */ n) =>
    `Try again in ${n === 1 ? "1 hour" : `${n} hours`}, taking things off still works`,
  changed: "This Changed Meanwhile",
  changedLine: "Here is how it is now",
  kindRefused: "That Kind Can't Be Public Yet",
  gone: "Not in Your Library",
  tryAgain: "Try Again",
  done: "Done",
  cancel: "Cancel",
  // The words of a file, as an admin reads them (page/text.js).
  textTitle: "Read the Text First",
  textShow: "Show Text",
  textNone: (/** @type {string} */ unit) => `No text on this ${unit}`,
  textCut: "The text goes on, it is cut here",
  textFail: "The Text Didn't Load",
  /** @type {Record<string, string>} */
  kind: {
    link: "Link",
    image: "Picture",
    deck: "Slides",
    doc: "Document",
    sheet: "Spreadsheet",
    text: "Document",
    pdf: "PDF",
  },
};
