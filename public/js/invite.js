// Accept an invite (/invite): the token is in the address fragment; it is read once and cleared. Peek writes nothing,
// and an unknown, used or expired invite reads the same. Accept leads to the code step, then the passkey offer.

import { acceptInvite, lazyTurnstile, me, peekInvite, signOut, verifyInvite } from "./auth/net.js";
import { landing, refusalLine } from "./auth/rules.js";
import { termsLine } from "./auth/terms.js";
import { COPY } from "./core/copy-auth.js";
import { INVITE } from "./core/copy-invite.js";
import { styled } from "./core/sheet.js";
import { byId, el, focusTitle, setText, within } from "./core/ui.js";

/** @import {Face} from "./types.js" */

const title = byId("title");
const line = byId("line");
const step = byId("step");
const challenge = lazyTurnstile(byId("captcha"), "invite");
const token = location.hash.replace(/^#(t=)?/, "");
history.replaceState(null, "", location.pathname);

/** What draws a dead end, asked for beside the invite; without it one shows in plain words. @type {typeof import("./core/message.js") | null} */
let part = null;
const PART_WAIT_MS = 2000;
// The glyphs and the sheet by name, so all come in one round trip, the invite's own.
const partIn = within(
  Promise.all([import("./core/message.js"), styled("/css/message.css"), import("./core/message-icons.js")]).then(
    ([m]) => {
      part = m;
    },
  ),
  PART_WAIT_MS,
);

/** @param {string} heading @param {string} text @param {Node[]} [actions] @param {Face} [face] a dead end's */
function show(heading, text, actions = [], face) {
  part?.message(byId("main"), face);
  // Where the card stands (auth-card.css): a dead end in the middle, what is acted on at a phone's foot.
  document.body.classList.toggle("is-ended", !!face);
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

/** What offers Try Again where the code step does not load; it comes while the invite is read. @type {Promise<typeof import("./auth/loaded.js") | null> | undefined} */
let steps;

/** @param {string} address */
function open(address) {
  steps ??= import("./auth/loaded.js").catch(() => null);
  const go = button(INVITE.accept, "invite-accept", async () => {
    setText(go, COPY.checking);
    const res = await accept();
    if (res.ok) return enter(res.value.challengeId, address);
    await partIn;
    // The network, the rate limit and the service each say so, and the invite stays open.
    if (ended(res.error, address)) return;
    go.disabled = false;
    setText(go, INVITE.accept);
    setText(line, refusalLine(res.error ?? ""));
  });
  show(INVITE.title, INVITE.for(address), [go]);
  const terms = termsLine();
  go.setAttribute("aria-describedby", terms.id);
  step.prepend(terms);
  challenge.warm();
}

/** @param {string} challengeId @param {string} address */
async function enter(challengeId, address) {
  let id = challengeId;
  show(COPY.codeTitle, COPY.sent);
  const parts = () =>
    Promise.all([import("./auth/code-entry.js"), import("./auth/offer.js"), import("./auth/toast-room.js")]);
  const [{ codeStep }, { offerPasskey }, { keepClear }] = await ((await steps)?.loaded(parts, step, line) ?? parts());
  keepClear(byId("main"));
  /** Not about the code, so never the code step's "didn't match". @template {{ok: boolean, error?: string}} T @param {T} res */
  const admitted = (res) => {
    if (ended(res.error, address)) code.destroy();
    return res;
  };
  const code = codeStep({
    submit: async (digits) => {
      const res = await verifyInvite(id, digits);
      // The server says "dead" for a wrong code too, so here that is the code step's own to say.
      return !res.ok && /** @type {string} */ (res.error) === "invite_dead" ? res : admitted(res);
    },
    // A new code is a new accept: the token is spent only when the code verifies.
    resend: async () => {
      const res = await accept();
      if (res.ok) id = res.value.challengeId;
      return admitted(res);
    },
    done: (res) => {
      code.node.hidden = true;
      offerPasskey(step, () => location.assign(landing(res.value.next)));
    },
  });
  step.replaceChildren(code.node);
  code.focus();
}

/** A used invite's owner has an account, so Log In is the way on; used, expired and unknown read alike. */
const dead = () =>
  show(
    INVITE.dead,
    INVITE.deadLine,
    [el("a", { class: "btn primary", href: "/signin", "data-feature": "invite-login" }, [COPY.signInTitle])],
    ["ticket-x", "error"],
  );
/** The server's refusal of an address it does not admit now; it may be for a while only, so it names no cause. */
const NOT_ADMITTED = "invite_not_admitted";
const later = () =>
  show(INVITE.later, INVITE.laterLine, [button(COPY.tryAgain, "invite-retry", start)], ["ticket", "warning"]);

/**
 * Shows the end a refusal names; false where it names none. An invite whose owner has joined since reads as a used one,
 * and another member's session with the request is logged out first.
 * @param {string | undefined} error @param {string} address
 */
function ended(error, address) {
  if (error === "invite_dead" || error === "already_member") dead();
  else if (error === NOT_ADMITTED) later();
  else if (error === "invite_refused") other(address);
  else return false;
  return true;
}

async function start() {
  // Read once and cleared (above), so a reload has none: the invite may be good, only the email still has its link.
  if (!token) {
    await partIn;
    return show(INVITE.trouble, INVITE.again, [], ["ticket", "warning"]);
  }
  const res = await peekInvite(token);
  if (!res.ok) {
    await partIn;
    if (/** @type {string} */ (res.error) === "invite_dead") return dead();
    return show(
      INVITE.trouble,
      refusalLine(res.error),
      [button(COPY.tryAgain, "invite-retry", start)],
      ["ticket", "warning"],
    );
  }
  // The peek names only a masked address, so a signed-in visitor is treated as another account: signing out is one tap.
  const member = await me();
  if (member.ok && member.value.signedIn) {
    await partIn;
    return other(res.value.hint);
  }
  open(res.value.hint);
}

/** @param {string} address */
function other(address) {
  const out = button(INVITE.signOut, "invite-signout", async () => {
    const done = await signOut();
    // Never on to Accept while the other account is still signed in.
    if (!done.ok) {
      out.disabled = false;
      return setText(line, refusalLine(done.error, COPY.actionFailed));
    }
    open(address);
  });
  show(INVITE.other, INVITE.otherLine, [out], ["users-round", "warning"]);
}
start();
