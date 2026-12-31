// Pure: /a, /invite and the Worker's error page.
import { SUPPORT } from "./errors.js";

/** The line of a dead end over a Try Again: Help then opens the mail, already written (core/message.js). */
export const LASTS = "If it lasts, press Help";

/**
 * The support mail, here and on the error page (design.md section 3): what happened, a prompt, then facts. Only these keys, so no
 * credential or file name gets in; Page is the path, never the URL. A fact with no value is left out; the Worker has no browser to name.
 * Room is the screen's public reference (`refOf`), never the credential it is cut from: tools/timeline.mjs finds the day by it.
 * @param {string} subject what the page said: the mail's subject and its first line
 * @param {{Page: string, Room?: string, State: string, Error: string | null, Time: string, Browser?: string}} facts
 */
export const supportMail = (subject, facts) =>
  `mailto:${SUPPORT}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(
    `What happened: ${subject}\n\nWhat I was doing:\n\n\n${Object.entries(facts)
      .filter(([, value]) => value)
      .map((f) => f.join(": "))
      .join("\n")}`,
  )}`;
