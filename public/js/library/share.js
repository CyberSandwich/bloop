// Share in a row's menu: the item goes on the member's public page or gets a link, by the sheet /page uses. Someone with no
// name yet picks one first; what is public already opens the same sheet to change it. Loaded when it is asked for.
/** @import {Item} from "./tree.js" */
/** @import {PageView} from "../page/parts.js" */
import { M } from "../core/copy-library-menus.js";
import { PAGE as T } from "../core/copy-page.js";
import { askName } from "../page/name.js";
import { call, copy, isDead, itemsOf, kindOfFile, refused, say } from "../page/parts.js";
import { showSheet } from "../page/show.js";
import { register } from "./commands.js";
import { shareable } from "./pending.js";
import { store } from "./state.js";
import { isLink } from "./tree.js";

const warn = { tone: /** @type {const} */ ("warning") };

/** @param {Item} it */
async function share(it) {
  const res = await call("GET", "/api/page");
  if (!res.ok) {
    if (res.status !== 401) refused(res.error);
    return;
  }
  /** @type {PageView | null} */
  let page = res.value;
  const kind = isLink(it) ? "link" : kindOfFile(it.ext);
  if (!page || !kind || !page.kinds.includes(kind)) return void say(T.kindRefused, "", warn);
  if (page.publishing !== "on") return void say(page.publishing === "paused" ? T.paused : T.stopped, T.adminLine, warn);
  const known = itemsOf(page).find((i) => i.source === it.id);
  if (known && isDead(known)) return void say(T.state.cannot?.[0] ?? "", T.neutral, warn);
  const shared = known?.visibility === "me" ? undefined : known;
  if (!known && page.room === 0) return void say(T.full, T.fullLine, warn);
  if (page.name === null) page = await askName(page, { title: T.claimTitle, line: T.claimShare, go: T.claim });
  if (!page) return;
  const title = isLink(it) ? it.name : it.name.replace(/\.[^.]+$/, "");
  const done = await showSheet({ page, things: [{ source: it.id, kind, title }], ...(shared ? { shared } : {}) });
  const item = done?.items[0];
  if (!done || !item) return;
  if (done.see === "me") return void say(T.only, item.title, { named: true });
  const { address } = item;
  const looked = item.state === "looking";
  say(
    looked ? T.looking : done.see === "page" ? T.shown : (T.state.link?.[0] ?? ""),
    looked ? T.lookingLine : item.title,
    {
      named: !looked,
      ...(address ? { action: { label: T.copyLink, run: () => void copy(address) } } : {}),
    },
  );
}

register([
  {
    id: "share",
    label: M.cmd.share,
    keys: [],
    when: shareable,
    run(arg) {
      const s = store.get();
      const it = s.tree?.byId.get(arg ?? [...s.sel][0] ?? "");
      if (it) void share(it);
    },
  },
]);
