// Every user-facing string of the steps before public pages in the Settings tab (rules: internal/design-copy.md).

/**
 * @typedef {object} Gate the steps before one switch, and the switch's own words
 * @property {"public" | "public_files"} setting @property {string} title @property {string} line
 * @property {string} held why no step has Undo while the switch is on
 * @property {string} onLine @property {string} onAsk @property {string} offLine @property {string} offAsk
 * @property {Record<string, [string, string]>} steps by the keys of src/worker/public/gate.ts: its name, and what counts as done
 */

/** @type {[Gate, Gate]} */
export const GATES = [
  {
    setting: "public",
    title: "Public Pages",
    line: "Each step needs the day it was done, then public pages can be turned on",
    held: "Public pages are on, turn them off to take a step back",
    onLine: "Members can make a page that anyone can open",
    onAsk: "Turn Public Pages On?",
    offLine: "Visitors can't open any page or file",
    offAsk: "Turn Public Pages Off?",
    steps: {
      "gate.links.illegal": ["Illegal Content Assessment", "Signed"],
      "gate.links.access": ["Children's Access Assessment", "Signed"],
      "gate.links.children": ["Children's Risk Assessment", "Signed"],
      "gate.links.data": ["Data Protection Assessment", "Signed"],
      "gate.links.measures": ["Measures of the Code", "A line for each one in force"],
      "gate.links.terms": ["Terms and Privacy", "The parts on public pages are live"],
      "gate.links.notice": [
        "Notice to Members",
        "The day it was over: 30 days after the mail, or the day a check found nobody to tell",
      ],
      "gate.links.reports": ["Test Report", "A report from the form reached an admin's mail"],
      "gate.links.check": ["Test of the Link Check", "It answered, and hid a listed test address"],
    },
  },
  {
    setting: "public_files",
    title: "Files on Public Pages",
    line: "Each step needs the day it was done, then files can be turned on",
    held: "Files are on, turn them off to take a step back",
    onLine: "Members can show files, each is looked at before it's public",
    onAsk: "Turn Files On?",
    offLine: "Visitors can't open any file, links stay",
    offAsk: "Turn Files Off?",
    steps: {
      "gate.files.illegal": ["Illegal Content Assessment", "Signed again, with files in it"],
      "gate.files.access": ["Children's Access Assessment", "Signed again, with files in it"],
      "gate.files.children": ["Children's Risk Assessment", "Signed again, with files in it"],
      "gate.files.data": ["Data Protection Assessment", "Signed again, with files in it"],
      "gate.files.measures": ["Measures of the Code", "A line for each one in force"],
      "gate.files.terms": ["Terms and Privacy", "The parts on files and hashes are live"],
      "gate.files.notice": ["Notice to Members", "The mail about files went out"],
      "gate.files.c9": ["Provider for Measure C9", "It answered a real test"],
      "gate.files.c14": ["Provider for Measure C14", "It answered a real test"],
      "gate.files.help": ["Help Page", "The page for children and parents is live"],
    },
  },
];

export const STEP_GATES = {
  why: "Say why, the log keeps it",
  add: "Add Day",
  undo: "Undo",
  missing: "Missing",
  waiting: "Waiting",
  done: (/** @type {string} */ day) => `Done ${day}`,
  counts: (/** @type {string} */ sent, /** @type {string} */ from) => `Sent ${sent}, counts from ${from}`,
  day: "Day It Was Done",
  daySent: "Day It Was Sent",
  dayOver: "Day It Was Over",
  save: "Save Day",
  noticeLine: (/** @type {number} */ days) => `It counts ${days} days after that day`,
  undoAsk: (/** @type {string} */ name) => `Take Back ${name}?`,
  on: "Turn On",
  off: "Turn Off",
  both: "This turns files off too",
  bothRow: "Turning this off turns files off too",
  leavesRow: "Turning pages on leaves files off",
  // Where visitors get something else than the switch says.
  toldOff: "Off for visitors, press Turn Off to settle it",
  toldBusy: "Visitors read Back Soon, the Spend tab says why, it ends by itself",
  toldOn: "Still on for visitors, Bloop keeps trying to turn it off",
  ready: "Every step is done, it can be turned on",
  stops: "It can't be turned on yet",
  missingSteps: (/** @type {number} */ n) => (n === 1 ? "1 step has no day" : `${n} steps have no day`),
  counting: (/** @type {string} */ from) => `The notice to members counts from ${from}`,
  /** What can hold a switch beside its steps, by the server's name: what is wrong, and what to set. @type {Record<string, string>} */
  needs: {
    public: "Public pages are off",
    PUBLIC_PAGES: "The storage for pages isn't connected: PUBLIC_PAGES",
    PUBLIC_PAGES_ORIGIN: "The address of the pages isn't set: PUBLIC_PAGES_ORIGIN",
    CF_ANALYTICS_TOKEN: "What visitors cost can't be measured: CF_ANALYTICS_TOKEN",
    SWITCH_PUBLIC: "The server's own setting holds it off: SWITCH_PUBLIC",
    SWITCH_PUBLIC_FILES: "The server's own setting holds it off: SWITCH_PUBLIC_FILES",
  },
  /** @type {[string, string]} */
  refused: ["Can't Be Turned On Yet", "Something is missing again, see the list"],
  /** @type {[string, string]} */
  held: ["Couldn't Take It Back", "It was turned on meanwhile, turn it off first"],
  /** @type {[string, string]} */
  dayHeld: ["Day Not Saved", "Only a day that counts by now can be added"],
  /** @type {[string, string]} */
  late: ["Not Off for Visitors Yet", "Visitors may still open pages for some minutes, try again"],
};
