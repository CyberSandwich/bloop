// The typed-code page's strings.
/** @import {PhoneStateKey} from "../../../src/shared/protocol.ts" */
/** @import {Words} from "./field-error.js" */
import { BLOCKED, OFFLINE_TITLE, TRY_LATER } from "../shared/errors.js";

/** @type {Words} */
export const TYPED_LETTERS = ["Not in Codes", "0, 1, I, L, O and U"];
/** @type {Words} */
export const TYPED_FIRST = ["Wrong First Character", "No code starts with B, G, S or Z"];
export const TYPED_PASTE = "No Code Copied";
export const TYPED_SHORT = "Enter the Whole Code";
export const TYPED_FRAMED = "Open This Page Directly";
/** The dark button, and while the code is on its way. */
export const TYPED_GO = "Continue";
export const TYPED_CHECKING = "Checking…";
/** The typed-code page's toast, per failure a claim can return. */
const TYPED = /** @type {Partial<Record<PhoneStateKey, Words>>} */ ({
  typed_wrong: ["Wrong Code", "Check the screen"],
  expired: ["Code Changed", "Type the new one"],
  // The screen shows its next code once the session on it is over.
  taken: ["Code Already Used", "Wait for a new one"],
  offline: OFFLINE_TITLE,
  // A network's wrong codes are counted over 10 minutes (src/worker/do/directory-rules.ts).
  rate_limited: ["Too Many Tries", "Wait up to 10 minutes"],
  service_down: ["Bloop Isn't Responding", TRY_LATER],
  network_blocked: [BLOCKED, "Switch to mobile data"],
});
/** The failures that are about the code itself; after any other the same code may still be right. @type {PhoneStateKey[]} */
export const JUDGED = ["typed_wrong", "expired", "taken"];
/** @returns {Words} */
export const typedError = (/** @type {PhoneStateKey} */ key) => TYPED[key] ?? ["Code Not Checked", TRY_LATER];
