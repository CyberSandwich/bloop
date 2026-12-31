// The steps of /signin after its form, on the same card: the head that says what is asked, the code and the passkey offer after
// it, and Back, which goes one step back here and leaves the page from the form.
import { COPY } from "../core/copy-auth.js";
import { headOf } from "../core/head.js";
import { byId, focusTitle, icon, setText } from "../core/ui.js";
import { change, loadCard, show, soldOut, stepTo, view } from "../signin.js";
import { loaded } from "./loaded.js";
import { landing } from "./rules.js";
import { termsLine } from "./terms.js";
import { FINGERPRINT, MAIL } from "./way.js";

/** @typedef {import("../types.js").IconPart[]} Icon */
const step = byId("step");
const title = byId("title");
const line = byId("line");

/** One step back, to the form; null on the form itself, where Back leaves the page. @type {(() => void) | null} */
let leave = null;
byId("back").addEventListener("click", (e) => {
  if (!leave) return;
  e.preventDefault();
  leave();
});
/** @param {() => void} run what Back does on the step now shown */
export const backTo = (run) => {
  leave = run;
};

/** A step's head: its icon, its title and a line. @param {string} heading @param {string} text @param {Icon} mark */
export function say(heading, text, mark) {
  headOf({ mark, title: heading, line: text }, byId("head"));
  focusTitle(title);
}

/** The form again, as part of a change. @param {string} [text] the line over it */
export function toForm(text = "") {
  leave = null;
  stepTo("form");
  line.textContent = text;
}

/** What the code step is made of. */
const codeParts = () => Promise.all([import("./code-entry.js"), import("./offer.js")]);
/** The step's parts and the card's motion, asked for while the code is; the parts are null where they do not come. */
export const stepParts = () => Promise.all([codeParts().catch(() => null), loadCard()]).then(([parts]) => parts);

/**
 * `terms`: the Terms line stands under the code, as the way here did not show it.
 * `heading`, `label` and `mark`: the step's title, its field's name and its icon, where the code is not a mailed one.
 * `resend`: its answer brings the step's new `line`.
 * @param {{submit: (digits: string) => Promise<any>, resend?: () => Promise<any>, line: string, terms: boolean, heading?: string, label?: string, mark?: Icon}} how
 */
export async function showCode({ submit, resend, line: text, terms, heading = COPY.codeTitle, label, mark = MAIL }) {
  const from = view;
  // Its parts first, then the card changes once: from the form's height to the step's.
  const parts = await stepParts();
  /** @type {ReturnType<typeof import("./code-entry.js").codeStep> | undefined} */
  let code;
  backTo(() => {
    change(() => {
      code?.destroy();
      toForm();
      show(view);
    });
    byId("email").focus();
  });
  /** @param {Awaited<ReturnType<typeof codeParts>>} parts */
  const place = ([{ codeStep }, { offerPasskey }]) => {
    const entry = codeStep({
      go: byId(from === "up" ? "tab-up" : "tab-in").textContent || COPY.signInTitle,
      submit: async (digits) => {
        const res = await submit(digits);
        // The places went while the code was on its way: back on Sign Up, which now says so.
        if (!res.ok && res.error === "signup_full") {
          change(() => {
            entry.destroy();
            toForm();
            soldOut();
          });
          focusTitle(title);
        }
        return res;
      },
      resend:
        resend &&
        (async () => {
          const res = await resend();
          // After Back the line is the form's, or the next code's.
          if (res.ok && entry.node.isConnected) setText(line, res.line);
          return res;
        }),
      label,
      done: (res) => {
        leave = null;
        // It stands, out of use, until the offer takes its place.
        entry.node.inert = true;
        const on = () => location.assign(landing(res.value.next));
        // Someone with an authenticator has chosen how to log in: no passkey is offered.
        if (!resend) return on();
        offerPasskey(step, on, (make) =>
          change(() => {
            // Back may have brought the form back while the code was being checked.
            stepTo("offer");
            byId("mark").replaceChildren(icon(FINGERPRINT));
            make();
          }),
        );
      },
      // A code from Log In, or after a provider, can make an account too. Sign Up said it a step earlier. For everyone alike:
      // who is new is never told.
      before: terms ? termsLine() : undefined,
      move: change,
    });
    code = entry;
    step.replaceChildren(entry.node);
  };
  change(() => {
    stepTo("code");
    if (parts) place(parts);
    say(heading, text, mark);
  });
  if (!parts) {
    const late = await loaded(codeParts, step, line);
    // Back was pressed while the step was loading.
    if (!late) return;
    change(() => place(late));
  }
  code?.focus();
}
