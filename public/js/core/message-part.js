// Asks for the message part (core/message.js) with its glyphs and its sheet by name, so all come in one round trip.
import { styled } from "./sheet.js";
import { within } from "./ui.js";

const WAIT_MS = 2000;

/** The part; null where it does not come in time, and the page then says its end in plain words.
 * @param {(m: typeof import("./message.js")) => void} [came] once it is there, late too, so that an end already shown is drawn */
export const messagePart = (came) => {
  const part = Promise.all([
    import("./message.js"),
    styled("/css/head.css"),
    styled("/css/message.css"),
    import("./message-icons.js"),
  ]).then(([m]) => m);
  if (came) part.then(came, () => {});
  return within(part, WAIT_MS);
};
