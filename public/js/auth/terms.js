// What becoming a member confirms and accepts, as one line with its two links: over an invite's Accept and over the code a
// log-in may make an account with. Each link opens beside the page, which would lose the invite or the code.
import { COPY } from "../core/copy-auth.js";
import { el } from "../core/ui.js";

/** @param {string} href @param {string} words */
const link = (href, words) => el("a", { href, target: "_blank", rel: "noopener" }, [words]);

export const termsLine = () =>
  el("p", { class: "small terms-line", id: "terms-line" }, [
    COPY.confirm,
    link("/terms", COPY.terms),
    COPY.and,
    link("/privacy", COPY.privacy),
  ]);
