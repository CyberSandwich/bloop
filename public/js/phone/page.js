// The phone page's one state and the handles its modules share (phone.js, list.js, actions.js, claim.js, drop.js).
// Functions that need the page's render, fail or setView take them as arguments to their `create` call instead.
/** @import {PhonePage} from "../types.js" */
import { createApi } from "../core/api.js";
import { dropPid, LIBRARY_KEY, pidStore, SID_KEY, sameScreen, sessionStore } from "../core/store.js";

export const api = createApi();
export const store = sessionStore();
export const pids = pidStore();
/** A pairing that is over: its pid goes, and what the phone kept for it. @param {string | null} pid */
export const drop = (pid) => {
  dropPid(pids, pid);
  c.sessionLibrary?.end();
  store.remove(LIBRARY_KEY);
};

/** All that is one pairing's: the next code scanned on this page starts from it (claim.js). What is the page's or the account's stands in `c` alone. */
export const blank = () =>
  /** @satisfies {Partial<PhonePage>} */ ({
    error: null,
    fault: null,
    retry: null,
    words: null,
    info: null,
    view: null,
    skew: 0,
    pid: null,
    channel: null,
    files: null,
    selected: [],
    preselected: undefined,
    modules: undefined,
    graph: undefined,
    maxBytes: 0,
    adds: [],
    coming: undefined,
    making: false,
    approving: false,
    canceling: false,
    leaving: false,
    addOpen: false,
    sending: false,
    left: { ppt: false, download: false },
    lost: new Set(),
    listAsked: false,
    late: false,
    settle: undefined,
  });

/** @type {PhonePage} */
export const c = { ...blank(), key: null, actionIds: "", account: false };

export const look = () => ({
  mode: c.info?.mode ?? "live",
  kind: c.info?.kind ?? "owner",
});

/** This tab is also the demo screen it claimed (the one-device round trip): its way back is that screen. */
export const home = () => c.info?.mode === "demo" && sameScreen(store.get(SID_KEY), c.pid);
export const OWN_SCREEN = "/s?mode=demo";
