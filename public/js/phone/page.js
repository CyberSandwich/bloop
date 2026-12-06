// The phone page's one state and the handles its modules share (phone.js, list.js, actions.js, claim.js, drop.js).
// Functions that need the page's render, fail or setView take them as arguments to their `create` call instead.
import { createApi } from "../core/api.js";
import { dropPid, pidStore, SID_KEY, sameScreen, sessionStore } from "../core/store.js";

export const api = createApi();
export const store = sessionStore();
export const pids = pidStore();
export const drop = (/** @type {string | null} */ pid) => dropPid(pids, pid);

/** @type {import("../types.js").PhonePage} */
export const c = {
  error: null,
  info: null,
  view: null,
  files: null,
  selected: [],
  approving: false,
  canceling: false,
  canceled: false,
  pid: null,
  channel: null,
  retry: null,
  key: null,
  rows: "",
  source: null,
  actionIds: "",
  account: false,
  skew: 0,
  maxBytes: 0,
  adds: [],
  leaving: false,
  fault: null,
  words: null,
};

export const look = () => ({
  mode: c.info?.mode ?? "live",
  kind: c.info?.kind ?? "owner",
});

/** This tab is also the demo screen it claimed (the one-device round trip): its way back is that screen. */
export const home = () => c.info?.mode === "demo" && sameScreen(store.get(SID_KEY), c.pid);

/** The toast for a lazy part that did not load and needs a reload: its title, "Reload to try again." and Reload. */
export const reloadToast = (/** @type {string} */ title) => ({
  title,
  body: "Reload to try again.",
  error: true,
  action: { label: "Reload", run: () => location.reload() },
});
