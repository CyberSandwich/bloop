// The room screen's page state and the parts of its DOM the modules of screen.js share (screen-qr, screen-code,
// screen-paint, screen-boot). One page, one screen: module state is the page's state.
import { createApi } from "./core/api.js";
import { REPORT } from "./core/copy-screen.js";
import { liveViewable } from "./core/states.js";
import { pidStore, sessionStore } from "./core/store.js";
import { byId, el } from "./core/ui.js";

export const api = createApi();
export const store = sessionStore();
export const pids = pidStore();
export const DEMO = new URLSearchParams(location.search).get("mode") === "demo";

export const dom = {
  main: byId("main"),
  pane: byId("pane"),
  count: byId("count"),
  stage: byId("stage"),
  heading: byId("heading"),
  line: byId("line"),
  qrPanel: byId("qr-panel"),
  qrSvg: byId("qr"),
  qrPathEl: byId("qr-path"),
  matchEl: byId("match"),
  steps: byId("steps"),
  typedSite: byId("typed-site"),
  typedCode: byId("typed-code"),
  polite: byId("polite"),
  dlNote: byId("dl-note"),
  controls: byId("controls"),
};

export const buttons = {
  back: byId("b-back"),
  start_over: byId("b-start-over"),
  home: byId("b-home"),
  here: byId("b-here"),
  phone: byId("b-phone"),
  waitlist: byId("b-waitlist"),
  site: byId("b-site"),
  copy: byId("b-copy"),
  renew: byId("b-new"),
  end: byId("b-end"),
  present: byId("b-present"),
  open: byId("b-open"),
  download: byId("b-download"),
  pdf: byId("b-pdf"),
};

/** Where a live file on stage can be reported: the screen's non-secret ref names the session (the page never sees a file). */
export const reportLink = el(
  "a",
  {
    class: "btn secondary",
    target: "_blank",
    rel: "noopener",
    "data-feature": "report-link",
  },
  [REPORT],
);
reportLink.hidden = true;
dom.controls.append(reportLink);

/** @type {import("./types.js").ScreenPage} */
export const s = {
  view: null,
  skew: 0,
  link: "ok",
  errored: false,
  limited: false,
  sid: null,
  channel: null,
  shown: null,
  scene: null,
  timers: {},
};

/**
 * Session Ended's words and countdown: the line, and whether the PC holds anything, fixed when the session ends (the launcher forgets at once), when this
 * page saw the end (never before the server's), the hold, and the time of its one request per floor.
 */
export const ending = { line: "", left: false, since: 0, hold: 0, asked: 0 };

/** The file on stage is shown in this page, not launched in an app. */
export const shownHere = () => liveViewable(s.view);

export const serverNow = () => Date.now() + s.skew;

/** One named timer: setting it again replaces the old one. */
export function after(/** @type {string} */ name, /** @type {number} */ ms, /** @type {() => void} */ fn) {
  clearTimeout(s.timers[name]);
  s.timers[name] = setTimeout(fn, ms);
}
export const cancel = (/** @type {string} */ name) => clearTimeout(s.timers[name]);
