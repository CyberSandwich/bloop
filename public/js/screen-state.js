// The room screen's page state and the parts of its DOM the modules of screen.js share (screen-qr, screen-code,
// screen-paint, screen-boot). One page, one screen: module state is the page's state.
import { createApi } from "./core/api.js";
import { REPORT } from "./core/copy-screen.js";
import { opensApart } from "./core/states.js";
import { pidStore, sessionStore } from "./core/store.js";
import { byId, el, icon } from "./core/ui.js";
import { stands } from "./shared/stage.js";

export const api = createApi();
export const store = sessionStore();
export const pids = pidStore();
export const DEMO = new URLSearchParams(location.search).get("mode") === "demo";

export const dom = {
  main: byId("main"),
  pane: byId("pane"),
  stage: byId("stage"),
  heading: byId("heading"),
  line: byId("line"),
  wayTitle: byId("way-title"),
  qrPanel: byId("qr-panel"),
  qrSvg: byId("qr"),
  matchEl: byId("match"),
  typedSite: byId("typed-site"),
  typedCode: byId("typed-code"),
  polite: byId("polite"),
  dlNote: byId("dl-note"),
  controls: byId("controls"),
  bar: /** @type {HTMLElement} */ (byId("b-back").parentElement),
};

export const buttons = {
  back: byId("b-back"),
  start_over: byId("b-start-over"),
  home: byId("b-home"),
  here: byId("b-here"),
  get_started: byId("b-get-started"),
  site: byId("b-site"),
  copy: byId("b-copy"),
  end: byId("b-end"),
  leave: byId("b-leave"),
  stop: byId("b-stop"),
  open: byId("b-open"),
  download: byId("b-download"),
  pdf: byId("b-pdf"),
};

/** Lucide's flag. */
const FLAG =
  "M4 22V4a1 1 0 0 1 .4-.8A6 6 0 0 1 8 2c3 0 5 2 7.333 2q2 0 3.067-.8A1 1 0 0 1 20 4v10a1 1 0 0 1-.4.8A6 6 0 0 1 16 16c-3 0-5-2-8-2a6 6 0 0 0-4 1.528";
/** Where a live file on stage can be reported: the screen's non-secret ref names the session (the page never sees a file). */
export const reportLink = el(
  "a",
  {
    class: "btn secondary",
    target: "_blank",
    rel: "noopener",
    "data-feature": "report-link",
    title: REPORT,
  },
  [icon([FLAG]), el("span", {}, [REPORT])],
);
reportLink.hidden = true;
dom.bar.append(reportLink);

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

/** A live session's file is shown in this page, not launched in an app or a window. @param {number} [i] its place, else the first file */
export const shownHere = (i = -1) => {
  const item = s.view?.items[i];
  return s.view?.mode === "live" && (item ? stands(item) : !opensApart(s.view));
};

export const serverNow = () => Date.now() + s.skew;

/** One named timer: setting it again replaces the old one. */
export function after(/** @type {string} */ name, /** @type {number} */ ms, /** @type {() => void} */ fn) {
  clearTimeout(s.timers[name]);
  s.timers[name] = setTimeout(fn, ms);
}
export const cancel = (/** @type {string} */ name) => clearTimeout(s.timers[name]);
