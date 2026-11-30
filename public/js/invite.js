// Accept an invite (/invite): the token is in the address fragment; it is read once and cleared. Peek writes nothing,
// and an unknown, used or expired invite reads the same. Accept leads to the code step, then the passkey offer.

import { captcha } from "./auth/captcha.js";
import { codeStep } from "./auth/code-entry.js";
import { COPY } from "./auth/copy.js";
import { acceptInvite, peekInvite, signOut, verifyInvite } from "./auth/net.js";
import { offerPasskey } from "./auth/offer.js";
import { landing } from "./auth/rules.js";
import { byId, el, focusTitle, setText } from "./core/ui.js";

const title = byId("title");
const line = byId("line");
const step = byId("step");
const challenge = captcha(byId("captcha"), "invite");
const token = location.hash.replace(/^#(t=)?/, "");
history.replaceState(null, "", location.pathname);

/** @param {string} heading @param {string} text @param {Node[]} [actions] */
function show(heading, text, actions = []) {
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

/** @param {string} address */
function open(address) {
  const accept = button(COPY.accept, "invite-accept", async () => {
    setText(accept, COPY.checking);
    const proof = await challenge.token();
    const res = proof ? await acceptInvite(token, proof) : null;
    if (res?.ok) return enter(res.value.challengeId);
    accept.disabled = false;
    setText(accept, COPY.accept);
    setText(
      line,
      proof === null || res === null ? COPY.blocked : res.error === "offline" ? COPY.offline : COPY.inviteDeadLine,
    );
  });
  show(COPY.inviteTitle, COPY.inviteFor(address), [accept]);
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
function enter(challengeId) {
  let id = challengeId;
  show("Check Your Email", COPY.sent);
  const code = codeStep({
    submit: (digits) => verifyInvite(id, digits),
    // A new code is a new accept: the token is spent only when the code verifies.
    resend: async () => {
      const proof = await challenge.token();
      const res = proof ? await acceptInvite(token, proof) : null;
      if (res?.ok) id = res.value.challengeId;
      return res?.ok === true;
    },
    done: (res) => {
      code.node.hidden = true;
      offerPasskey(step, () => location.assign(landing(res.value.next)));
    },
  });
  step.replaceChildren(code.node);
  code.focus();
}

const dead = () => show(COPY.inviteDead, COPY.inviteDeadLine);

async function start() {
  // An empty token is asked too: the server answers it as dead, like any unknown one.
  const res = await peekInvite(token);
  if (!res.ok) return res.error === "offline" ? show(COPY.inviteDead, COPY.offline) : dead();
  const { email, session } = res.value;
  if (session === "invitee") return location.replace("/library");
  if (session === "other")
    return show(COPY.inviteOther, COPY.inviteOtherLine, [
      button(COPY.inviteSignOut, "invite-signout", async () => {
        await signOut();
        open(email);
      }),
    ]);
  open(email);
}
start();
