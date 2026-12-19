// Accept an invite (/invite): the token is in the address fragment; it is read once and cleared. Peek writes nothing,
// and an unknown, used or expired invite reads the same. Accept leads to the code step, then the passkey offer.

import { acceptInvite, lazyTurnstile, me, peekInvite, signOut, verifyInvite } from "./auth/net.js";
import { landing, refusalLine } from "./auth/rules.js";
import { COPY } from "./core/copy-auth.js";
import { byId, el, focusTitle, setText } from "./core/ui.js";

const title = byId("title");
const line = byId("line");
const step = byId("step");
const challenge = lazyTurnstile(byId("captcha"), "invite");
const token = location.hash.replace(/^#(t=)?/, "");
history.replaceState(null, "", location.pathname);

/** @param {string} heading @param {string} text @param {Node[]} [actions] @param {boolean} [ended] a message with nothing to fill in: centered */
function show(heading, text, actions = [], ended = false) {
  document.body.classList.toggle("is-ended", ended);
  byId("skel").hidden = true;
  title.hidden = false;
  setText(title, heading);
  setText(line, text);
  step.replaceChildren(...(actions.length ? [el("div", { class: "actions" }, actions)] : []));
  focusTitle(title);
}
/** @param {string} label @param {string} feature @param {() => void} run @param {boolean} [primary] */
function button(label, feature, run, primary = true) {
  const b = el(
    "button",
    { class: `btn ${primary ? "primary" : "secondary"}`, type: "button", "data-feature": feature },
    [label],
  );
  b.addEventListener("click", () => {
    b.disabled = true;
    run();
  });
  return b;
}

/** An accept for this invite; a widget that could not run reads as the network blocking it. @returns {Promise<{ok: boolean, value?: any, error?: string}>} */
async function accept() {
  const proof = await challenge.token();
  return proof ? acceptInvite(token, proof) : { ok: false, error: "network_blocked" };
}

/** @param {string} address */
function open(address) {
  const go = button(COPY.accept, "invite-accept", async () => {
    setText(go, COPY.checking);
    const res = await accept();
    if (res.ok) return enter(res.value.challengeId);
    // Only a dead invite is dead; the network, the rate limit and the service each say so, and the invite stays open.
    if (res.error === "invite_dead") return dead();
    // Another member's session came with the request: sign them out first.
    if (/** @type {string} */ (res.error) === "invite_refused") return other(address);
    go.disabled = false;
    setText(go, COPY.accept);
    setText(line, refusalLine(res.error ?? ""));
  });
  show(COPY.inviteTitle, COPY.inviteFor(address), [go]);
  // The terms sentence sits under the heading and line, above the button.
  step.prepend(
    el("p", { class: "small" }, [
      COPY.inviteConfirm,
      el("a", { href: "/terms", "data-feature": "invite-terms" }, [COPY.terms]),
      ".",
    ]),
  );
  challenge.warm();
}

/** @param {string} challengeId */
async function enter(challengeId) {
  let id = challengeId;
  show(COPY.codeTitle, COPY.sent);
  const [{ codeStep }, { offerPasskey }] = await Promise.all([
    import("./auth/code-entry.js"),
    import("./auth/offer.js"),
  ]);
  const code = codeStep({
    submit: (digits) => verifyInvite(id, digits),
    // A new code is a new accept: the token is spent only when the code verifies.
    resend: async () => {
      const res = await accept();
      if (res.ok) id = res.value.challengeId;
      return res;
    },
    done: (res) => {
      code.node.hidden = true;
      offerPasskey(step, () => location.assign(landing(res.value.next)));
    },
  });
  step.replaceChildren(code.node);
  code.focus();
}

const dead = () => show(COPY.inviteDead, COPY.inviteDeadLine, [], true);

async function start() {
  // An empty token is asked too: the server answers it as dead, like any unknown one.
  const res = await peekInvite(token);
  if (!res.ok) {
    if (/** @type {string} */ (res.error) === "invite_dead") return dead();
    return show(COPY.inviteTrouble, refusalLine(res.error), [button(COPY.tryAgain, "invite-retry", start)], true);
  }
  // The peek names only a masked address, so a signed-in visitor is treated as another account: signing out is one tap.
  const member = await me();
  if (member.ok && member.value.signedIn) return other(res.value.hint);
  open(res.value.hint);
}

/** @param {string} address */
function other(address) {
  const out = button(COPY.inviteSignOut, "invite-signout", async () => {
    const done = await signOut();
    // Never on to Accept while the other account is still signed in.
    if (!done.ok) {
      out.disabled = false;
      return setText(line, `${COPY.inviteOtherLine} ${refusalLine(done.error)}`);
    }
    open(address);
  });
  show(COPY.inviteOther, COPY.inviteOtherLine, [out]);
}
start();
