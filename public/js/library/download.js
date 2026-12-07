// Download: each selected file, or the one a menu points at, saved as its original (the server's link, links.js).
import { M } from "../core/copy-files-menus.js";
import { register } from "./commands.js";
import { store } from "./files-state.js";
import { download } from "./links.js";
import { downloadable } from "./source.js";

/** The files a command acts on: the one it points at, else the selection. @param {string | undefined} arg */
const targets = (arg) => {
  const { tree, sel } = store.get();
  return (arg ? [arg] : [...sel]).flatMap((id) => tree?.byId.get(id) ?? []).filter(downloadable);
};

register([
  {
    id: "download",
    label: M.cmd.download,
    keys: [{ key: "s", mod: true }],
    when: (_s, arg) => targets(arg).length > 0,
    async run(arg) {
      // One after another: a browser takes a burst of downloads from a page for a flood.
      for (const it of targets(arg)) await download(it.id);
    },
  },
]);
