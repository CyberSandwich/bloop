// Add Link's question, apart from dialogs.js: the phone's chooser asks it too, and what dialogs.js imports registers the
// Library's keys, which would act on the chooser's ticks.
import { choose } from "../core/choose.js";
import { C } from "../core/copy-library-chrome.js";
import { W } from "../core/copy-library-writes.js";
import { cleanLink } from "../shared/links.js";

/** What this page takes of all that is a link: why not, in words, or null. The Library takes each. @type {{also: (url: string) => string | null}} */
export const limit = { also: () => null };

/**
 * Add Link's question: the address, a refusal worded where it is no link, or where `also` says why this page cannot take
 * the cleaned one; and a name, which may stay empty (the site's own title then).
 * @param {(url: string) => string | null} [also]
 * @returns {Promise<{url: string, name: string} | null>} the cleaned address; null when canceled
 */
export async function askLink(also = limit.also) {
  const check = (/** @type {string} */ typed) => {
    const url = cleanLink(typed);
    return url ? also(url) : W.notALink;
  };
  const answer = await choose({
    title: C.act.addLink,
    field: { value: "", label: C.addRow.addLink, hint: C.addRow.addLink, check },
    second: W.linkName,
    buttons: [
      { value: "cancel", label: C.act.cancel },
      { value: "add", label: C.act.addLink, primary: true },
    ],
  });
  const url = answer.value === "add" ? cleanLink(answer.text) : null;
  return url ? { url, name: answer.more } : null;
}
