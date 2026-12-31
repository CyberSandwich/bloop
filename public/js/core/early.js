// A live code a signed-out owner claimed (`auth_required`, nothing spent; design.md "Phone"): one state, whose Log In
// keeps the code in this tab, since sign-in lands on /a with none (boot-code.js takes it back), and whose Send Files
// claims it as a guest: nobody becomes a guest unasked. Also a kept code gone by then. Lazy: loaded on those answers; phone.js keeps a working fallback if this cannot load.
/** @import {ErrorCode} from "../../../src/shared/protocol.ts" */
/** @import {EarlyIo, Words} from "../types.js" */
/** @import {keptStore} from "./store.js" */
/** @import {Kept} from "./boot-code.js" */
import { KEPT } from "./boot-code.js";
import { endCopy } from "./copy-ends.js";
import { notLoggedIn } from "./copy-phone.js";

/** What /api/me said when a kept code turned out gone: a sign-in that failed must not read as done. */
let signedIn = false;
/** The page the words are on. @type {EarlyIo["c"] | null} */
let page = null;

/** The words for the keys this module owns; null for the rest. A rescan is the expired code's dead end, face and all. @type {Words} */
function words(key) {
  if (key === "early") return notLoggedIn("guest", "signin");
  if (key === "rescan") {
    const camera = page?.camera;
    const card = endCopy("expired", { file: null, camera });
    // While its camera is on, or did not start, the card says that.
    if (camera && camera !== "there") return card;
    return {
      ...card,
      title: "Scan the Screen Again",
      body: signedIn ? "It changed while you logged in" : "It changed while you were away",
    };
  }
  return null;
}

/** Where this file source signs in. */
let door = "/signin?next=/a";

/** Before sign-in. */
const keepClaim = (/** @type {ReturnType<typeof keptStore>} */ store, /** @type {Kept} */ kept) =>
  store.set(KEPT, JSON.stringify(kept));

/** The refused claim the actions act on, while its state shows. @type {EarlyIo | null} */
let shown = null;
let listening = false;

/** This module's key and words over the page; null and null hand it back to the shared table. */
const show = (/** @type {EarlyIo} */ io, /** @type {"early" | "rescan" | null} */ key) => {
  page = io.c;
  io.c.error = key;
  io.c.words = key && words;
  io.render();
};

/**
 * `auth_required`, or `code_unknown` / `code_expired` for a kept code (it went while the person signed in).
 * @param {ErrorCode} error
 * @param {EarlyIo} io
 */
export async function refused(error, io) {
  const me = await io.who;
  if (error !== "auth_required") {
    signedIn = !!(me.ok && me.value?.signedIn);
    return show(io, "rescan");
  }
  if (me.ok && me.value?.source === "graph") door = "/auth/start";
  if (!listening) document.getElementById("actions")?.addEventListener("click", act);
  listening = true;
  shown = io;
  show(io, "early");
}

function act(/** @type {Event} */ e) {
  const id = e.target instanceof Element ? e.target.closest("[data-action]")?.getAttribute("data-action") : null;
  const io = shown;
  if (!io || (id !== "signin" && id !== "guest")) return;
  if (id === "signin") {
    // The 5 minutes run from the tap: lingering on this state spends none of them.
    keepClaim(io.store, { code: io.code, key: io.key, at: Date.now() });
    location.assign(door);
    return;
  }
  shown = null;
  show(io, null);
  io.claim(io.code, "guest");
}
