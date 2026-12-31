// How the phone page gets its pairing: it claims the QR's code (it leaves the address bar first, core/boot-code.js) or
// resumes the tab's pid, then follows the pairing live until it ends.
/** @import {ClaimResponse, ErrorCode, PhoneView} from "../../../src/shared/protocol.ts" */
import { bootCode, KEPT, takeClaim } from "../core/boot-code.js";
import { openChannel, refusal } from "../core/channel.js";
import { CLAIM_KEY, LIBRARY_KEY, PID_KEY, refOf, SID_KEY } from "../core/store.js";
import { wsUrl } from "../core/ui.js";
import { IN_SESSION, LIVE_CLAIM, SCREEN_STATE } from "../shared/session.js";
import { api, blank, c, drop, home, pids, store } from "./page.js";
import { onRefusal } from "./states.js";

/**
 * @param {{render: () => void, fail: (code: ErrorCode, retry?: (() => void) | null) => void, setView: (view: PhoneView, pid?: string | null) => void}} page
 * @param {{list: {listOwn: () => void}, files: {stop: () => void}, link: (state: string) => void, dress?: () => void}} parts
 */
export function createClaim({ render, fail, setView }, { list, files, link, dress }) {
  /** The page opened with no code and no pairing: someone typed /a. */
  let nocode = false;
  let claims = false;
  /** The key of a claim that got no answer: it may have landed. @type {string | null} */
  let unanswered = null;

  /** Follows the pairing live; a pushed error ends it (cancel elsewhere, Disconnect, timeout). */
  function attach(/** @type {string} */ pid) {
    c.pid = pid;
    c.channel = openChannel({
      url: `${wsUrl("/api/pair/ws")}?ref=${refOf(pid)}`,
      statePath: "/api/pair/state",
      credential: pid,
      helloKey: "pid",
      api,
      connect: (url) => new WebSocket(url),
      onView: (view) => setView(view),
      onError: (code) =>
        onRefusal(c, code, {
          drop: () => drop(pid),
          stop: () => c.channel?.stop(),
          fail,
        }),
      onLink: link,
    });
  }
  // Back, or on another network: an open socket is asked whether it still lives.
  const wake = () => c.channel?.wake();
  addEventListener("online", wake);
  /** @type {{ connection?: EventTarget }} */ (navigator).connection?.addEventListener("change", wake);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) wake();
  });

  /** What a claim or a resumed view says about the room. */
  function learn(/** @type {ClaimResponse | PhoneView} */ x) {
    c.info = {
      choices: x.choices,
      mode: x.mode,
      kind: x.kind,
    };
    c.maxBytes = x.dropMaxBytes;
  }

  /**
   * The list; on a claim of the build before this one, once its number is picked. This tab's own demo screen shows it to
   * nobody (`home`): the tab reads it there with the screen's credential and picks it.
   * @param {ClaimResponse | PhoneView} x
   */
  async function proceed(x) {
    if (!x.choices) return list.listOwn();
    if (!home()) return;
    const screen = await api.get(SCREEN_STATE, store.get(SID_KEY));
    const res = screen.ok ? await api.post("/api/match", { choice: screen.value.match ?? "" }, c.pid) : screen;
    if (!res.ok) return fail(res.error, () => proceed(x));
    setView(res.value.view);
    list.listOwn();
  }

  /** @param {ClaimResponse} claimed */
  function paired(claimed) {
    pids.set(PID_KEY, claimed.pid);
    store.set(CLAIM_KEY, claimed.pid);
    store.remove(LIBRARY_KEY);
    // A library stands on this page that is not this pairing's to show, a member's or the one kept for the session before:
    // the page starts over and resumes the pid kept above. It may be kept from leaving (an upload asks first), so the claim
    // goes on here too.
    if (c.sessionLibrary || (c.reload && (claimed.mode === "demo" || claimed.kind === "guest"))) location.reload();
    learn(claimed);
    attach(claimed.pid);
    render();
    void proceed(claimed);
  }

  /** The tab's X-Bloop-Nonce: 32 random bytes as unpadded base64url, the owner of a signed-out claim's key (REL-14). */
  function nonce() {
    let n = store.get("bloop.nonce");
    if (!n) {
      const b64 = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
      n = b64.replace(/\+/g, "-").replace(/\//g, "_").slice(0, 43);
      store.set("bloop.nonce", n);
    }
    return n;
  }

  /**
   * One claim attempt is one Idempotency-Key, sent again by Try Again, so a lost answer replays (REL-14). A live code refused signed out, or a code gone (unknown or expired) after sign-in, is
   * core/early.js's, with `/api/me` asked beside its load; if it cannot load, a dead code reads as its error and a live
   * one goes the guest way, which asks for no account.
   * @param {string} code
   * @param {string} [key]
   * @param {boolean} [late] signing in outlasted the kept code: nothing is sent, it reads as a code gone meanwhile
   * @returns {Promise<void>}
   */
  async function claim(code, kind = "owner", key = crypto.randomUUID(), resumed = false, late = false) {
    claims = true;
    const headers = { "Idempotency-Key": key, "X-Bloop-Nonce": nonce() };
    // Before it is sent: left before the answer, only this tells the tab's screen whose claim it is (screen-boot.js).
    const sid = store.get(SID_KEY);
    if (sid) store.set(CLAIM_KEY, refOf(sid));
    const res = late
      ? /** @type {const} */ ({ ok: false, error: "code_expired" })
      : // Limited, unlike other writes: a network that never answers would leave "Checking the Code" for good. A claim
        // that did land is safe to ask again: Try Again sends the same key, and the server replays its answer (REL-14).
        await api.call("POST", "/api/claim", { body: { code, kind }, headers, timeout: true });
    if (res.ok) return paired(res.value);
    // Refused, nothing of this tab's is claimed; unanswered, it may be, whatever its next try is told.
    if (refusal(res.error) === "offline") unanswered = key;
    else if (key !== unanswered) store.remove(CLAIM_KEY);
    const auth = res.error === "auth_required";
    if (auth || (resumed && (res.error === "code_unknown" || res.error === "code_expired"))) {
      const who = api.get("/api/me");
      return import("../core/early.js").then(
        (m) => m.refused(res.error, { c, render, code, key, who, store, claim }),
        () => (auth ? claim(code, "guest") : fail(res.error)),
      );
    }
    fail(res.error, () => claim(code, kind, key, resumed));
  }

  async function resume(/** @type {string} */ pid) {
    const res = await api.get("/api/pair/state", pid);
    if (!res.ok) {
      const kind = refusal(res.error);
      if (kind !== "dead") return fail(kind === "offline" ? "offline" : res.error, () => resume(pid));
      // A tab the phone threw away comes back here once its session is over: the code it scanned has expired. The pid is
      // gone, so the next opening reads as no code ("Scan the Code").
      drop(pid);
      return fail("pairing_invalid");
    }
    const view = /** @type {PhoneView} */ (res.value);
    learn(view);
    c.pid = pid;
    // Back from this tab's own screen (screen-boot.js): the files stand open again.
    c.listAsked = home() && IN_SESSION.includes(view.state) && !view.shown?.present;
    setView(view, pid);
    attach(pid);
    if (LIVE_CLAIM.includes(view.state)) void proceed(view);
  }

  return {
    /** Whether /a was typed, not scanned: no code and no pairing. */
    typed: () => nocode,
    /** Whether this page claims a code, not a pairing of before. */
    claiming: () => claims,
    /** A code the page's own camera read (phone/scan.js): claimed as one it was opened with. @param {string} code */
    scanned(code) {
      nocode = false;
      claims = true;
      // The pairing before it goes whole: its channel, its uploads, and all the page knew of it.
      c.channel?.stop();
      files.stop();
      Object.assign(c, blank());
      render();
      void claim(code);
    },
    /** The first move: a scanned code, a code kept across sign-in, or the tab's own pairing. */
    begin() {
      // Opened ahead of the tap, as a browser does with an address it expects: a code is taken once, by whoever really comes.
      if (/** @type {any} */ (globalThis).document?.prerendering)
        return document.addEventListener("prerenderingchange", () => void this.begin(), { once: true });
      const pid = pids.get(PID_KEY);
      // A code kept across sign-in is fresher than a kept pid: this tab left for sign-in a moment ago. A scan drops it.
      if (bootCode) {
        store.remove(KEPT);
        return claim(bootCode);
      }
      const kept = takeClaim(store);
      // The owner claim again with its key, so a lost answer still replays.
      if (kept) return claim(kept.code, "owner", kept.key, true, kept.late);
      if (pid) {
        const resumed = resume(pid);
        // A kept pairing is most likely a running session: its sheet comes beside the read, not after it.
        dress?.();
        return resumed;
      }
      nocode = true;
      fail("pairing_invalid");
    },
  };
}
