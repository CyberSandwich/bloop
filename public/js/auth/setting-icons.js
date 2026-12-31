// The icons of the rows in Settings, as Lucide draws them; the mail and the fingerprint are the log-in card's (way.js). Kept
// apart from the Library's lists of icons, which are far more than this page's first load needs.
/** @typedef {import("../types.js").IconPart[]} Icon */

/** @type {Record<"flag" | "money" | "chart" | "sliders" | "help" | "lock" | "user" | "phone" | "laptop" | "download" | "history" | "trash" | "logOut" | "screen" | "disk" | "file" | "deck", Icon>} */
export const SET = {
  flag: [
    "M4 22V4a1 1 0 0 1 .4-.8A6 6 0 0 1 8 2c3 0 5 2 7.333 2q2 0 3.067-.8A1 1 0 0 1 20 4v10a1 1 0 0 1-.4.8A6 6 0 0 1 16 16c-3 0-5-2-8-2a6 6 0 0 0-4 1.528",
  ],
  money: [["circle", { cx: "12", cy: "12", r: "10" }], "M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8", "M12 18V6"],
  chart: ["M3 3v16a2 2 0 0 0 2 2h16", "M18 17V9", "M13 17V5", "M8 17v-3"],
  sliders: ["M21 4h-7", "M10 4H3", "M21 12h-9", "M8 12H3", "M21 20h-5", "M12 20H3", "M14 2v4", "M8 10v4", "M16 18v4"],
  help: [["circle", { cx: "12", cy: "12", r: "10" }], "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3", "M12 17h.01"],
  lock: [["rect", { width: "18", height: "11", x: "3", y: "11", rx: "2" }], "M7 11V7a5 5 0 0 1 10 0v4"],
  user: [["circle", { cx: "12", cy: "8", r: "5" }], "M20 21a8 8 0 0 0-16 0"],
  phone: [["rect", { width: "14", height: "20", x: "5", y: "2", rx: "2" }], "M12 18h.01"],
  laptop: [["rect", { width: "18", height: "12", x: "3", y: "4", rx: "2" }], "M2 20h20"],
  download: ["M12 15V3", "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "m7 10 5 5 5-5"],
  history: ["M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8", "M3 3v5h5", "M12 7v5l4 2"],
  trash: ["M3 6h18", "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6", "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"],
  logOut: ["m16 17 5-5-5-5", "M21 12H9", "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"],
  disk: [
    "M22 12H2",
    "M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z",
    "M6 16h.01",
    "M10 16h.01",
  ],
  file: ["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z", "M14 2v4a2 2 0 0 0 2 2h4"],
  deck: ["M2 3h20", "M21 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3", "m7 21 5-5 5 5"],
  screen: [["rect", { width: "20", height: "14", x: "2", y: "3", rx: "2" }], "M8 21h8", "M12 17v4"],
};

/** What a device looks like, by the name it logged in with ("Safari on iPhone"). @param {string} label */
export const deviceIcon = (label, other = SET.laptop) =>
  /iphone|ipad|android|phone|tablet/i.test(label)
    ? SET.phone
    : /laptop|macbook|\bmac\b|windows|\bpc\b|computer|desktop/i.test(label)
      ? SET.laptop
      : other;
