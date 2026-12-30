// How the phone page gets its pairing: it claims the QR's code (it leaves the address bar first, core/boot-code.js) or
// resumes the tab's pid, then follows the pairing live until it ends.
/** @import {ClaimResponse, ErrorCode, PhoneView} from "../../../src/shared/protocol.ts" */
import { bootCode, KEPT, takeClaim } from "../core/boot-code.js";
import { openChannel, refusal } from "../core/channel.js";
import { CLAIM_KEY, PID_KEY, refOf, SID_KEY } from "../core/store.js";
import { wsUrl } from "../core/ui.js";
import { LIVE_CLAIM } from "../shared/session.js";
import { api, c, drop, home, pids, store } from "./page.js";
import { onRefusal } from "./states.js";

/**
 * @param {{render: () => void, fail: (code: ErrorCode, retry?: (() => void) | null) => void, setView: (view: PhoneView, pid?: string | null) => void}} page
 * @param {{list: {listOwn: (kind: PhoneView["kind"]) => void}, link: (state: string) => void}} parts
 */
export function createClaim({ render, fail, setView }, { list, link }) {
  /** The page opened with no code and no pairing: someone typed /a. */
  let nocode = false;
  /** The key of a claim that got no answer: it may have landed. @type {string | null} */
  let unanswered = null;

  /** Follows the pairing live; a pushed error ends it (cancel elsewhere, Start Over, timeout). */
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
    addEventListener("online", () => c.channel?.nudge());
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) c.channel?.wake();
    });
  }

  /** What a claim or a resumed view says about the room; a guest's list is just its Add a File row. */
  function learn(/** @type {ClaimResponse | PhoneView} */ x) {
    c.info = {
      registered: x.room.registered,
      match: x.match,
      choices: x.choices,
      mode: x.mode,
      kind: x.kind,
    };
    c.maxBytes = x.dropMaxBytes;
    if (x.kind === "guest") c.files = [];
  }

  /**
   * The list, once the number is picked. This tab's own demo screen shows it to nobody (`home`): the tab reads it there
   * with the screen's credential and picks it, so the server asks one pick of every claim.
   * @param {ClaimResponse | PhoneView} x
   */
  async function proceed(x) {
    if (!x.choices) return list.listOwn(x.kind);
    if (!home()) return;
    const screen = await api.get("/api/screen/state", store.get(SID_KEY));
    const res = screen.ok ? await api.post("/api/match", { choice: screen.value.match ?? "" }, c.pid) : screen;
    if (!res.ok) return fail(res.error, () => proceed(x));
    setView(res.value.view);
    list.listOwn(x.kind);
  }

  /** @param {ClaimResponse} claimed */
  function paired(claimed) {
    pids.set(PID_KEY, claimed.pid);
    store.set(CLAIM_KEY, claimed.pid);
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
    const headers = { "Idempotency-Key": key, "X-Bloop-Nonce": nonce() };
    // Before it is sent: left before the answer, only this tells the tab's screen whose claim it is (screen-boot.js).
    const sid = store.get(SID_KEY);
    if (sid) store.set(CLAIM_KEY, refOf(sid));
    const res = late
      ? /** @type {const} */ ({ ok: false, error: "code_expired" })
      : await api.call("POST", "/api/claim", { body: { code, kind }, headers });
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
    setView(view, pid);
    attach(pid);
    if (LIVE_CLAIM.includes(view.state)) void proceed(view);
  }

  return {
    /** Whether /a was typed, not scanned: no code and no pairing. */
    typed: () => nocode,
    /** The first move: a scanned code, a code kept across sign-in, or the tab's own pairing. */
    begin() {
      const pid = pids.get(PID_KEY);
      // A code kept across sign-in is fresher than a kept pid: this tab left for sign-in a moment ago. A scan drops it.
      if (bootCode) {
        store.remove(KEPT);
        return claim(bootCode);
      }
      const kept = takeClaim(store);
      // The owner claim again with its key, so a lost answer still replays.
      if (kept) return claim(kept.code, "owner", kept.key, true, kept.late);
      if (pid) return resume(pid);
      nocode = true;
      fail("pairing_invalid");
    },
  };
}
