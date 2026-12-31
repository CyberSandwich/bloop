// Accept an invite (/invite): the token is in the address fragment; it is read once and cleared. Peek writes nothing,
// and an unknown, used or expired invite reads the same. Accept leads to the code step, then the passkey offer.

import { acceptInvite, lazyTurnstile, me, peekInvite, signOut, verifyInvite } from "./auth/net.js";
import { landing, mailed } from "./auth/rules.js";
import { termsLine } from "./auth/terms.js";
import { COPY } from "./core/copy-auth.js";
import { INVITE } from "./core/copy-invite.js";
import { messagePart } from "./core/message-part.js";
import { styled } from "./core/sheet.js";
import { byId, el, focusTitle, icon, setText } from "./core/ui.js";

/** @import {Face} from "./types.js" */
/** @import {InviteEnd} from "./core/copy-invite-ends.js" */

const title = byId("title");
const line = byId("line");
const step = byId("step");
const words = byId("words");
/** Under the card, on the page's ground: what Accept agrees to. */
const ground = byId("ground");
const challenge = lazyTurnstile(byId("captcha"), "invite");
const token = location.hash.replace(/^#(t=)?/, "");
history.replaceState(null, "", location.pathname);
byId("no-script").remove();

import("./core/toast-place.js").then((m) => m.keepClear(byId("main"))).catch(() => {});
import("./core/back.js").then((m) => m.stepBack(byId("back"))).catch(() => {});

// How the card stands in a low window, the sheet of what may follow it, and the mark are not in the first load.
let arrange = () => {};
Promise.all([import("./core/card-fit.js"), ...["column", "cards-fit"].map((name) => styled(`/css/${name}.css`))])
  .then(([m]) => {
    arrange = m.cardFit(byId("card"), 120);
    arrange();
  })
  .catch(() => {});
import("./core/mark.js").then((m) => m.floatMark(byId("mascot"))).catch(() => {});

/** What draws a dead end, asked for beside the invite; without it one shows in plain words. @type {typeof import("./core/message.js") | null} */
let part = null;
/** The dead end on show. @type {Face | undefined} */
let face;
const partIn = messagePart((m) => {
  part = m;
  if (face) m.message(byId("card"), face, words);
});
/** What the dead ends say, asked for with what draws them. */
const said = () => import("./core/copy-invite-ends.js").catch(() => null);
said();

/** @param {string} heading @param {string} text @param {Node[]} [actions] @param {Face} [end] a dead end's face */
function show(heading, text, actions = [], end) {
  // A card's head, or a dead end's words: the same heading and line in both.
  words.className = end ? "head msg-face" : "head";
  face = end;
  setText(title, heading);
  setText(line, text);
  part?.message(byId("card"), end, words);
  step.replaceChildren(...(actions.length ? [el("div", { class: "actions" }, actions)] : []));
  ground.replaceChildren();
  arrange();
  focusTitle(title);
}
/** @param {string} label @param {string} feature @param {() => void} run */
function button(label, feature, run) {
  const b = el("button", { class: "btn primary", type: "button", "data-feature": feature }, [label]);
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
    // The network, the rate limit and the service each say so, and the invite stays open.
    if (await ended(res.error, address)) return;
    go.disabled = false;
    setText(go, INVITE.accept);
    (await import("./auth/notify.js")).failed(res, COPY.failBlocked);
  });
  show(INVITE.title, INVITE.for(address), [go]);
  const terms = termsLine();
  go.setAttribute("aria-describedby", terms.id);
  ground.replaceChildren(terms);
  arrange();
  challenge.warm();
}

/** @param {string} challengeId @param {string} address */
async function enter(challengeId, address) {
  // A new code is a new accept: the token is spent only when the code verifies.
  const sent = mailed(challengeId, accept, verifyInvite);
  show(COPY.codeTitle, address);
  // The envelope comes with the step it stands over.
  void import("./auth/way.js")
    .then((m) => words.querySelector(".thumb")?.replaceChildren(icon(m.MAIL)))
    .catch(() => {});
  const parts = () => Promise.all([import("./auth/code-entry.js"), import("./auth/offer.js")]);
  const [{ codeStep }, { offerPasskey }] = (await (await steps)?.loaded(parts, step, line)) ?? (await parts());
  /** Not about the code, so never the code step's "didn't match". @template {{ok: boolean, error?: string}} T @param {T} res */
  const admitted = async (res) => {
    if (await ended(res.error, address)) code.destroy();
    return res;
  };
  /** Whatever comes or goes on the card, it stands anew. @param {() => void} make */
  const move = (make) => {
    make();
    arrange();
  };
  const code = codeStep({
    move,
    submit: async (digits) => {
      const res = await sent.submit(digits);
      // The server says "dead" for a wrong code too, so here that is the code step's own to say.
      return !res.ok && /** @type {string} */ (res.error) === "invite_dead" ? res : admitted(res);
    },
    resend: async () => admitted(await sent.resend()),
    done: (res) => {
      code.node.hidden = true;
      offerPasskey(step, () => location.assign(landing(res.value.next)), move);
    },
  });
  // What is typed stands on a card of its own under the head's, as on Log In.
  code.node.classList.add("plate");
  step.replaceChildren();
  byId("card").after(code.node);
  arrange();
  code.focus();
}

/** Shows an end; without its words, that the invite could not be read. @param {InviteEnd | undefined} end @param {string} [address] whose invite it is */
async function close(end, address = "") {
  await partIn;
  if (!end) return show(INVITE.trouble, "", [button(COPY.tryAgain, "invite-retry", start)]);
  const { label, link, run } = end;
  const way = link
    ? el("a", { class: "btn primary", ...link }, [label])
    : run === "leave"
      ? button(label, "invite-signout", () => leave(/** @type {HTMLButtonElement} */ (way), address))
      : button(label, "invite-retry", start);
  show(end.title, end.line, [way], end.face);
}

/** Shows the end a refusal names; false where it names none. @param {string | undefined} error @param {string} address */
async function ended(error, address) {
  const end = error && (await said())?.refused(error);
  if (end) await close(end, address);
  return Boolean(end);
}

/** Logs the other account out, then opens the invite. @param {HTMLButtonElement} out @param {string} address */
async function leave(out, address) {
  const done = await signOut();
  // Never on to Accept while the other account is still signed in.
  if (!done.ok && done.error !== "auth_required") {
    out.disabled = false;
    return (await import("./auth/notify.js")).failed(done);
  }
  import("./join/old-seat.js").then((m) => [m.dropOwn(), m.dropGames()]).catch(() => {});
  open(address);
}

async function start() {
  // Read once and cleared (above), so a reload has none.
  if (!token) return close((await said())?.NO_TOKEN);
  const res = await peekInvite(token);
  const ends = res.ok ? null : await said();
  if (!res.ok) return close(ends?.refused(res.error) ?? ends?.unread(res.error));
  // The peek names only a masked address, so a signed-in visitor is treated as another account: signing out is one tap.
  const member = await me();
  if (member.ok && member.value.signedIn && (await ended("invite_refused", res.value.hint))) return;
  open(res.value.hint);
}
start();
