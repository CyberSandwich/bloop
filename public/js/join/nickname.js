// A nickname the server does not take: said in a toast, and beside the field for whoever comes back to it. Lazy (join.js),
// with the first refusal.
import { NAME_REFUSED } from "../core/copy-join.js";
import { fieldError } from "../core/field-error.js";
import { byId, el } from "../core/ui.js";

const field = /** @type {HTMLInputElement} */ (byId("nickname"));
const showError = fieldError(field);
const WHY = "nickname-why";
byId("named").append(el("p", { id: WHY, hidden: "" }, [NAME_REFUSED]));
import("../core/toast-place.js").then((m) => m.keepClear(byId("main"))).catch(() => {});

/** Another letter, and it is no longer the name that was refused. */
field.addEventListener("input", () => {
  showError("");
  field.removeAttribute("aria-describedby");
});

/** @param {string} tried */
export function refuse(tried) {
  // Typed on meanwhile, it is another name.
  if (field.value !== tried) return;
  // The same name sent again is refused anew, and says so anew.
  showError("");
  showError(NAME_REFUSED);
  field.setAttribute("aria-describedby", WHY);
}
