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
    "GET /api/auth/config": () =>
      ok({ turnstileSiteKey: KEY, providers: { google: false, microsoft: false }, signup: "off" }),
    "POST /api/reports": () => ok({ received: true }),
  },
  frames: () => [],
  steps,
});

export const REPORT_STATES = [
  report("report-form", "Report: the form"),
  report("report-child-safety", "Report: child safety", [typed("#category", "child_safety"), ...WRITE]),
  report("report-intimate-image", "Report: a reason with its line of help", [
    typed("#category", "intimate_image"),
    ...WRITE,
  ]),
  report("report-not-for-children", "Report: the longest line of help", [
    typed("#category", "harmful_to_children"),
    ...WRITE,
  ]),
  {
    ...report("report-public", "Report: opened from a public page"),
    search: `page=${"A".repeat(22)}&from=ada-smith`,
    api: {
      "GET /api/auth/config": () =>
        ok({
          turnstileSiteKey: KEY,
          providers: { google: false, microsoft: false },
          signup: "off",
          publicPages: "https://public.example",
        }),
      "GET /api/reports/named": () => ok({ title: "Ada Smith", page: "ada-smith" }),
    },
  },
  report("report-sent", "Report: received", [typed("#category", "other"), ...WRITE, { click: "#send" }]),
];
