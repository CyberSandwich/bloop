// A dead end on the phone: its words, the part that draws it and the support mail in its line. Lazy: phone.js asks for it as
// the page starts.
/** @import {PhoneCopy, PhonePage} from "../types.js" */
import { MAIL_SUBJECT } from "../core/copy-ends.js";
import { mailLink, message } from "../core/message.js";
import { refOf } from "../core/store.js";
import { solved } from "../core/toast.js";
import { byId } from "../core/ui.js";
import { supportMail } from "../shared/support.js";

export { endCopy } from "../core/copy-ends.js";

/** A dead end is up. */
let up = false;

/** Draws the state's face, or takes the last one off. @param {PhoneCopy} copy @param {PhonePage} c */
export function draw(copy, c) {
  // By id: the chooser (phone/choose.js) holds the words in its own shell, and puts them back later in the same render.
  message(byId("main"), copy.face, byId("flow"));
  const came = !!copy.face && !up;
  up = !!copy.face;
  // What a toast still asks for went with the page under it; one raised on the dead end itself stays.
  if (came) solved();
  if (!copy.face) return;
  const mail = supportMail(MAIL_SUBJECT, {
    Page: "/a",
    Room: refOf(c.pid ?? ""),
    State: String(c.error),
    Error: c.fault,
    Time: new Date().toISOString(),
    Browser: navigator.userAgent,
  });
  mailLink(byId("body"), mail);
}
