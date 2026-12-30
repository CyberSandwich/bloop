// Add Link's question, apart from dialogs.js: the phone's chooser asks it too, and what dialogs.js imports registers the
// Library's keys, which would act on the chooser's ticks.
import { choose } from "../core/choose.js";
import { C } from "../core/copy-library-chrome.js";
import { W } from "../core/copy-library-writes.js";
import { cleanLink } from "../shared/links.js";

/**
 * Add Link's question: the address, a refusal worded where it is no link, or where `also` says why this page cannot take
 * the cleaned one.
 * @param {(url: string) => string | null} [also] @returns {Promise<string | null>} null when canceled
 */
export async function askLink(also = () => null) {
  const check = (/** @type {string} */ typed) => {
    const url = cleanLink(typed);
    return url ? also(url) : W.notALink;
  };
  const answer = await choose({
    title: C.act.addLink,
    field: { value: "", label: C.act.addLink, check },
    buttons: [
      { value: "cancel", label: C.act.cancel },
      { value: "add", label: C.act.addLink, primary: true },
    ],
  });
  return answer.value === "add" ? (answer.text?.trim() ?? null) : null;
}
