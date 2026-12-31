// /signin opened by a link that carries a hash (signin.js loads this then): the way back from a provider, or from the mail that
// says the account's email changed.
import { CODE } from "../core/copy-code-step.js";
import { SIGNIN } from "../core/copy-signin.js";
import { styled } from "../core/sheet.js";
import { byId, el } from "../core/ui.js";
import { change, loadCard, show, stepTo } from "../signin.js";
import { revertEmail, verifyOidc } from "./net.js";
import { isTransport } from "./rules.js";
import { refused, sentLine, tell } from "./said.js";
import { backTo, say, showCode, toForm } from "./step.js";
import { MAIL, way } from "./way.js";

/** A revert link's page: ask first, then clear the change from the address. @param {string} token */
async function askRevert(token) {
  const yes = way(SIGNIN.revertGo, null, "email-revert", true);
  const keep = way(CODE.notNow, null, "email-revert-skip");
  const back = (text = "") => {
    change(() => {
      toForm(text);
      show("in");
    });
    byId("email").focus();
  };
  backTo(back);
  keep.addEventListener("click", () => back());
  yes.addEventListener("click", async () => {
    yes.disabled = true;
    const res = await revertEmail(token);
    // The network, the limit or the service: the link still stands, so the question does too.
    if (!res.ok && isTransport(res.error)) {
      yes.disabled = false;
      return refused(res);
    }
    if (!res.ok) tell(SIGNIN.revertDead);
    back(res.ok ? SIGNIN.revertDone : "");
  });
  const ask = () => {
    stepTo("ask");
    document
      .getElementById("step")
      ?.replaceChildren(el("div", { class: "code-step" }, [el("div", { class: "ways" }, [yes, keep])]));
    say(SIGNIN.revertTitle, SIGNIN.revertLine, MAIL);
  };
  change(ask);
  await Promise.all([styled("/css/code-step.css"), loadCard()]);
  // Its sheet is in: it stands once more where it fits.
  change(() => {});
}

/** @param {string} hash read once, cleared here @param {string | null} next */
export function arrive(hash, next) {
  history.replaceState(null, "", location.pathname + location.search);
  const token = /^#revert=(.+)$/.exec(hash)?.[1];
  if (token) return askRevert(token);
  const [, provider, codes] = /^#oidc=(google|microsoft)(?:&codes=(wait|known|none))?$/.exec(hash) ?? [];
  if (!provider) return;
  return showCode({
    submit: verifyOidc,
    // A new code is a new sign-in with the same provider.
    resend: () =>
      new Promise(() => location.assign(`/auth/${provider}/start${next ? `?next=${encodeURIComponent(next)}` : ""}`)),
    line: sentLine(codes, "your email", SIGNIN.oidcSent),
    terms: true,
  });
}
