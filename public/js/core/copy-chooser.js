// The phone chooser's strings; a lazy module's, so the phone's first load (copy-phone.js) does not carry them.

/**
 * Where an added file is until it is ready (design.md, Phone: Add a File), the head of its row's ⋯ menu: what
 * the phone does to it first, then that it sends (its ring shows how much) and finishes; a failed one says why.
 * @param {import("../types.js").AddRec} a
 */
export function addLine(a) {
  const { state, fraction, kind } = a;
  if (state === "waiting") return "Waiting for the network";
  if (state === "checking") return "Checking";
  // Staged on the server, no bytes here after a reload: choosing the same file again resumes it (D22).
  if (state === "paused") return "Upload interrupted";
  if (state === "failed") return a.reason;
  if (state === "preparing")
    return kind === "photo" ? "Compressing" : kind === "video" ? "Removing location" : "Uploading";
  // The ring on the row's tile shows the share sent: the line says only what is happening.
  return fraction && fraction >= 1 ? "Finishing" : "Uploading";
}

/** The chooser's own words (phone/choose.js, phone/picked.js): its top row, an added file's ⋯ menu, the ticked pill. */
export const CHOOSER = {
  addFile: "Add Files",
  addLink: "Add Link",
  /** The top row's switch: what a click on a file does. */
  clicks: "What a Click Does",
  view: "View",
  select: "Select",
  /** A file tapped twice while Select is on, which only ticks it. @param {boolean} phone */
  selecting: (phone) => ({
    title: "Select Is On",
    body: phone ? "Tap View at the top right to open" : "Click View at the top right to open",
  }),
  /** Why a link is not added: a screen opens https addresses alone. */
  httpsOnly: "Use an https Address",
  linkNotAdded: "Link Not Added",
  /** Saved, but its address is none a screen may open. */
  linkNotShown: "Can't Be Shown on a Screen",
  /** Made and kept, and the list read again does not have it. */
  moduleNotListed: "Saved, Not in This List",
  retry: "Try Again",
  resume: "Resume",
  cancel: "Cancel",
  remove: "Remove",
  /** A file of a kind no screen shows (.zip, .key), ticked. */
  noShow: "Can't Be Presented",
  /** What the list has no more room to name (phone/pairing-list.js LIST_MAX). */
  newest: "Only the newest 2,000 can",
  /** A ticked file no screen can show before it is converted: its tick comes back then. */
  later: "Selected Once Ready",
  none: "No Files Selected",
  /** A signed-in owner's added file, kept in their Library past the session (once, on the first saved). */
  saved: "Saved to Your Library",
  /** The pill's name with some ticked. @param {number} n */
  picked: (n) => `${n} Selected`,
  /** The ticked files past what the pill shows. @param {number} n */
  over: (n) => `+${n}`,
};
