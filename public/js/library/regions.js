// The one table of /files' lazy regions: each is its module and the sheets it draws with, fetched whole, so a region holds no
// lazy hop of its own (its static imports are its own). First paint imports none of them, nor this table (files.js loads it).
import { createParts } from "./lazy.js";

/** A region with the sheets it draws with, fetched together: the module is the answer, a sheet that fails shows it unstyled.
 * @param {() => Promise<any>} load @param {string[]} css */
const withSheets =
  (load, ...css) =>
  async () => {
    const [module] = await Promise.all([
      load(),
      import("../core/lazy.js").then((m) => Promise.all(css.map((href) => m.styled(href)))),
    ]);
    return module;
  };

/** @typedef {typeof table} Regions */
const table = {
  chrome: withSheets(() => import("./chrome.js"), "/css/files-chrome.css", "/css/files-menus.css"),
  pane: withSheets(() => import("./pane.js"), "/css/files-pane.css"),
  info: withSheets(() => import("./info-sheet.js"), "/css/files-pane.css"),
  large: withSheets(() => import("./large.js"), "/css/files-pane.css", "/css/files-large.css"),
  download: () => import("./download.js"),
  dialogs: () => import("./dialogs.js"),
  search: () => import("./search.js"),
  text: () => import("./preview-text.js"),
  markdown: () => import("./markdown.js"),
};

export const { need, warm } = createParts(table);
