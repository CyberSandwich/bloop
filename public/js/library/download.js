// Download: each selected file, or the one a menu points at, saved as its original (the server's link, links.js). On the
// phone one file goes to the system's share sheet (Save to Files, Save to Photos, AirDrop), fetched first; where that
// fetch outlasts the tap's permission a toast's Save asks for a second tap, and where files cannot be shared it is a
// plain download.
/** @import {Item} from "./tree.js" */
import { M } from "../core/copy-library-menus.js";
import { V } from "../core/copy-library-pane.js";
import { toast } from "../core/toast.js";
import { chosen } from "./chosen.js";
import { register } from "./commands.js";
import { download, linkOf } from "./links.js";
import { MENU_ICONS } from "./menu-icons.js";
import { downloadable } from "./source.js";
import { store } from "./state.js";

/** The files a command acts on: the one it points at, else the selection. @param {string | undefined} arg */
const targets = (arg) => {
  const s = store.get();
  const { tree } = s;
  return (arg ? [arg] : chosen(s)).flatMap((id) => tree?.byId.get(id) ?? []).filter(downloadable);
};

/** The original as a file the share sheet takes, or null when it did not load. @param {Item} it */
async function fileOf(it) {
  const link = await linkOf(it.id, "original");
  const got = link && (await fetch(link.base).catch(() => null));
  if (!got?.ok) return null;
  const blob = await got.blob().catch(() => null);
  if (!blob) return null;
  return new File([blob], it.name, { type: blob.type });
}

/**
 * The share sheet with the original; a plain download where files cannot be shared or it did not load.
 * @param {Item} it @param {{canShare?: (data: ShareData) => boolean, share: (data: ShareData) => Promise<void>}} [nav]
 */
export async function shareFile(it, nav = navigator) {
  const file = await fileOf(it);
  const data = file ? { files: [file] } : null;
  if (!data || !nav.canShare?.(data)) return download(it.id);
  const share = () =>
    nav.share(data).catch((/** @type {unknown} */ e) => {
      // The tap's permission ran out while the file was fetched: one more tap shares it.
      if (e instanceof DOMException && e.name === "NotAllowedError")
        toast({
          title: V.saveReady,
          body: it.name,
          named: true,
          icon: MENU_ICONS.share,
          action: { label: V.save, run: () => void share() },
        });
    });
  return share();
}

register([
  {
    id: "download",
    label: M.cmd.download,
    keys: [{ key: "s", mod: true }],
    when: (_s, arg) => targets(arg).length > 0,
    async run(arg) {
      const list = targets(arg);
      const [one] = list;
      if (one && list.length === 1 && store.get().layout === "phone" && "share" in navigator) return shareFile(one);
      // One after another: a browser takes a burst of downloads from a page for a flood.
      for (const it of list) await download(it.id);
    },
  },
]);
