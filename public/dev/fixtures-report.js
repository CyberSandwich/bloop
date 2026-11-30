// The gallery's states for /report (src/worker/pages.ts DEV_LOCAL; fixtures.js registers them).
import { ok } from "./stubs.js";

const KEY = "1x00000000000000000000AA";
const typed = (/** @type {string} */ selector, /** @type {string} */ text) => ({ type: [selector, text] });
const WRITE = [typed("#detail", "A slide shows something it should not.")];

/** @param {string} id @param {string} title @param {object[]} [steps] */
const report = (id, title, steps = []) => ({
  id,
  group: "Report",
  title,
  surface: "report",
  search: "",
  api: {
    "GET /api/auth/config": () => ok({ turnstileSiteKey: KEY }),
    "POST /api/reports": () => ok({ received: true }),
  },
  frames: () => [],
  steps,
});

export const REPORT_STATES = [
  report("report-form", "Report: the form"),
  report("report-child-safety", "Report: child safety", [typed("#category", "child_safety"), ...WRITE]),
  report("report-sent", "Report: received", [...WRITE, { click: "#send" }]),
];
