// The typed-code page's strings.
/** @import {PhoneStateKey} from "../../../src/shared/protocol.ts" */
import { down, OFFLINE_LINE, TYPED_WRONG } from "../shared/errors.js";

export const TYPED_LETTERS = "Codes don't use 0, 1, I, L, O or U.";
export const TYPED_PASTE = "Can't paste. Type the code.";
/** The typed-code page's one sentence beside the field, per failure a claim can return. */
const TYPED = /** @type {Partial<Record<PhoneStateKey, string>>} */ ({
  typed_wrong: TYPED_WRONG,
  expired: "That code changed. Enter the new one.",
  taken: "That code was used. Enter the new one.",
  offline: OFFLINE_LINE,
  rate_limited: "Too many tries. Wait a minute.",
  framed: "Open this page directly.",
  service_down: down("Try again"),
});
export const typedError = (/** @type {PhoneStateKey} */ key) => TYPED[key] ?? "Unable to check the code. Try again.";
