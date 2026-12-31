// A session's items in the Library's own list (phone/choose.js mounts it): while one runs, the shell is laid with the session's
// rows in front of the library (library/state.js `lay`), under the name of what is shown, or on the page where nothing is driven.
// A press shows a file; an item of the member's own library does all else a row there does, any other what needs no library.
/** @import {PhoneView} from "../../../src/shared/protocol.ts" */
/** @import {Item, Tree} from "../library/tree.js" */
/** @import {State} from "../library/state.js" */
import { M } from "../core/copy-library-menus.js";
import { markEdges } from "../core/edges.js";
import { stubRow } from "../core/file-rows.js";
import { ICONS } from "../core/icons.js";
import { refused } from "../core/lazy.js";
import { unseen } from "../core/remote.js";
import { toast } from "../core/toast.js";
import { ariaFlag, byId, el, icon } from "../core/ui.js";
import { chosen } from "../library/chosen.js";
import { commandById, register } from "../library/commands.js";
import { ownLink, setLinkSource } from "../library/links.js";
import { closure, pathOf } from "../library/places.js";
import { picking, store } from "../library/state.js";
import { folderItem, plant } from "../library/tree.js";
import { dress } from "./dress.js";
import { takesMore, takesOut } from "./items.js";
import { api, c } from "./page.js";
import { libraryItem } from "./session-item.js";

/** What every row has: finding it and showing it. */
const LOOKS = new Set([
  ...["open", "row", "range", "pic", "toggle-open", "more", "row-press", "sel-more", "open-tab", "clear-selection"],
  ...["next", "prev", "step-in", "step-out", "jump", "find", "clear-q", "help"],
  ...["undo", "redo"],
]);
/** What is done with a file of the member's library: never what takes it from there or moves it. */
const OWN = new Set(["rename", "info", "preselect", "unpreselect", "retry", "support"]);
/** Ticks are for taking out several. */
const TICKS = new Set(["toggle", "select", "select-all", "extend-next", "extend-prev"]);

/**
 * @param {{setView: (view: PhoneView) => void}} page
 * @param {(item: string) => string | undefined} ownOf the library's id of an item, if it is the member's own (phone/own-ids.js)
 */
export function mountSession({ setView }, ownOf) {
  const [shell, list, files] = [byId("fm-main"), byId("list"), byId("files")];
  /** The session in front, null while files are chosen. @type {PhoneView | null} */
  let view = null;
  /** The item on show, null where nothing is driven from here. @type {string | null} */
  let here = null;
  /** The one the big screen shows, which stays while a link is looked at here. @type {string | null} */
  let live = null;
  let opened = false;
  /** The session's items by the id of their row: the library's own where it is there, else the session's. @type {Map<string, PhoneView["items"][number]>} */
  let items = new Map();
  /** The rows that are the library's own files. @type {Set<string>} */
  let owned = new Set();
  /** What the rows were made from. @type {{said: string, lib: Tree | null}} */
  let from = { said: "", lib: null };
  /** The list as it is, or was left while files are added. @type {Partial<State>} */
  let face = {
    tree: null,
    loading: false,
    error: null,
    view: "files",
    folder: null,
    space: null,
    group: null,
    sel: new Set(),
    anchor: null,
    focus: null,
    multi: false,
    selmode: false,
    open: new Set(),
    sort: { key: "name", dir: 1 },
    // The size, on the second line: the panel's rows are the phone's (library/shell.js).
    cols: ["size"],
    q: "",
    found: null,
    pull: false,
    peek: null,
    paneOn: false,
    chooser: false,
    bare: true,
    kept: null,
    acts: undefined,
    dress: (row, it) => {
      dress(row, it);
      mark(row);
    },
    show,
    may,
  };

  const add = el("div", { class: "adds" }, [
    stubRow({ tag: "button", attrs: { type: "button", "data-add": "" }, glyph: icon(ICONS.plus), label: "Add Items" }),
  ]);
  add.hidden = true;
  files.append(add);
  const card = list.querySelector(":scope > .list");
  if (card) markEdges(list, card);

  /** Whether a command may run on the rows it is asked for. @param {string} id @param {string} [arg] */
  function may(id, arg) {
    if (LOOKS.has(id)) return true;
    if (TICKS.has(id) || id === "unlist") return takesOut();
    const rows = arg ? [arg] : chosen(store.get());
    if (OWN.has(id)) return rows.length > 0 && rows.every((row) => owned.has(row));
    // A demo's files are the site's own: the server hands none out.
    if (id === "download") return view?.mode !== "demo" && rows.some((row) => items.get(row)?.kind === "file");
    return id === "done" && picking(store.get());
  }

  /** A press on a row shows it; where nothing is driven a link is asked of the screen (LINK-01). @param {string} id */
  function show(id) {
    const item = items.get(id);
    if (!item || item.kind === "other") return;
    if (!here) return item.kind === "link" ? c.follow?.(item) : undefined;
    close();
    c.drive?.show(item.id);
  }

  /** What a module's row wears, asked for with the first of them: "in" once it is here, or did not come. @type {"in" | "asked" | null} */
  let dressed = null;
  function askIcons() {
    if (dressed) return;
    dressed = "asked";
    void import("../core/module-icons.js")
      .catch(() => null)
      .then(() => {
        dressed = "in";
        grow();
        if (opened) unfold(rowOf(here), false);
      });
  }

  /** The session's rows. Drawn again only when what they are of changed: as slides turn nothing here moves. */
  function grow() {
    if (!view) return;
    const v = view;
    if (dressed !== "in" && v.items.some((x) => x.kind === "module")) return askIcons();
    const lib = c.reload ? store.behind.get().tree : null;
    // A guest's folders are the phone's alone: the session's view has none. A demo is not told which file is which.
    const kept = v.mode === "live" ? c.sessionLibrary : undefined;
    const placed = v.folders?.length ? v.folders : (kept?.folders() ?? []);
    /** @param {PhoneView["items"][number]} x */
    const placeOf = (x) => x.folderId ?? kept?.folderOf(x.kind === "link" ? x.url : (ownOf(x.id) ?? ""));
    const said = JSON.stringify([v.items.map((x) => [x, ownOf(x.id), placeOf(x)]), placed, [...c.lost]]);
    if (said === from.said && lib === from.lib) return;
    from = { said, lib };
    const was = items;
    const folders = new Map(placed.map((f) => [f.id, f]));
    const inside = (/** @type {string | null | undefined} */ id) => (id && folders.has(id) ? id : null);
    /** The folders that hold something. @type {Map<string, Item>} */
    const held = new Map();
    items = new Map();
    owned = new Set();
    const rows = v.items
      .filter((x) => !unseen(x, v, c.lost))
      .map((x) => {
        const parent = inside(placeOf(x));
        for (let f = folders.get(parent ?? ""); f && !held.has(f.id); f = folders.get(f.parentId ?? ""))
          held.set(f.id, folderItem(f, inside(f.parentId)));
        const id = ownOf(x.id);
        const own = id && !items.has(id) ? lib?.byId.get(id) : undefined;
        const kept = own && own.days === 0 && !lib?.trash.includes(own) ? own : null;
        if (kept) owned.add(kept.id);
        const row = kept ?? libraryItem(x, v, c.pid ?? "", async () => null);
        items.set(row.id, x);
        return { ...row, parent };
      });
    const tree = plant([...held.values()], rows);
    // A row whose file turns out to be the library's takes that id: what was ticked or in focus stays so.
    const now = (/** @type {string} */ id) => rowOf(was.get(id)?.id) ?? id;
    const { sel, focus, anchor } = store.get();
    const at = document.activeElement?.closest("#list .fm-row")?.getAttribute("data-id");
    store.set({ tree, bare: !lib });
    if ([...was.keys()].every((id) => now(id) === id)) return;
    store.set({ sel: new Set([...sel].map(now)), focus: focus && now(focus), anchor: anchor && now(anchor) });
    if (!at || now(at) === at) return;
    store.flush();
    nodeOf(now(at))?.focus({ preventScroll: true });
  }

  /** The row on the screen says so, and a row with no picture takes its first page once that is read. @param {HTMLElement} row */
  function mark(row) {
    const item = items.get(row.dataset.id ?? "");
    const on = !!item && item.id === here;
    ariaFlag(row, "aria-current", on);
    row.classList.toggle("no-tick", !takesOut());
    // An item alone needs no word for it.
    const says = !!item && item.id === live && items.size > 1;
    const word = row.querySelector(".on-screen");
    if (!says) word?.remove();
    else if (!word)
      row.querySelector(".fm-line2")?.prepend(el("span", { class: "on-screen fm-fact" }, ["On Screen · "]));
    const tile = row.querySelector(".thumb:not(canvas, img:not(.loading))");
    const small = item && tile && c.drive?.small(item.id);
    if (small) tile.replaceWith(small);
  }

  /** A row of the session's item. @param {string | null | undefined} id */
  const rowOf = (id) => [...items].find(([, item]) => item.id === id)?.[0];
  /** @param {string} row */
  const nodeOf = (row) =>
    /** @type {HTMLElement | null} */ (list.querySelector(`.fm-row[data-id="${CSS.escape(row)}"]`));

  /** Under the name it stands while it is open; where nothing is driven it is on the page. */
  function stand() {
    shell.classList.toggle("is-open", opened);
    store.set({ away: !!here && !opened });
  }

  /** @param {boolean} [keyed] opened by a key, which goes on in the list; the slides keep theirs else */
  function open(keyed = false) {
    if (!view) return;
    opened = true;
    c.drive?.turned(true);
    unfold(rowOf(here), keyed);
  }
  /** Brings a row into sight, however deep it lies. @param {string | undefined} row @param {boolean} focus */
  function unfold(row, focus) {
    const s = store.get();
    const up = row ? pathOf(s.tree, row).slice(0, -1) : [];
    if (up.some((id) => !s.open.has(id))) store.set({ open: new Set([...s.open, ...up]) });
    if (row) store.set({ focus: row });
    stand();
    store.flush();
    const node = row ? nodeOf(row) : null;
    node?.scrollIntoView({ block: "nearest" });
    if (focus) node?.focus({ preventScroll: true });
  }
  const letGo = () => store.set({ sel: new Set(), multi: false, selmode: false });
  /** @param {boolean} [focus] whether the focus goes back to the name */
  function close(focus = true) {
    if (!view || !opened) return;
    opened = false;
    letGo();
    store.set({ q: "", found: null, pull: false });
    stand();
    c.drive?.turned(false, focus);
  }

  // The last tick taken away ends the picking a phone began.
  let ticks = 0;
  store.on(["sel"], (s) => {
    if (s.show && s.selmode && ticks && !s.sel.size) store.set({ selmode: false });
    ticks = s.sel.size;
  });
  // The library was read, or changed by a write here: a new name is on its row at once.
  store.on(["answer"], grow);

  /** The session's items the rows stand for, a folder's all. @param {string | undefined} arg */
  const outOf = (arg) => {
    const { tree } = store.get();
    const rows = arg ? [arg] : chosen(store.get());
    return [...new Set(rows.flatMap((id) => (tree ? closure(tree, id) : [])))].flatMap((id) => items.get(id)?.id ?? []);
  };
  register([
    {
      id: "unlist",
      label: "Remove from Session",
      keys: commandById("trash")?.keys ?? [],
      // Never the last: a session without items is End's.
      when: (_s, arg) => outOf(arg).length > 0 && outOf(arg).length < (view?.items.length ?? 0),
      run(arg) {
        const [row, more] = arg ? [arg] : chosen(store.get());
        const ids = outOf(arg);
        const name = !more && store.get().tree?.byId.get(row ?? "")?.name;
        letGo();
        void remove(ids, name || M.nItems(ids.length), !!name);
      },
    },
  ]);
  /** Takes items out of the session, or puts them back where they were. @param {string[]} ids @param {string} body @param {boolean} named @param {boolean} [undo] */
  async function remove(ids, body, named, undo = false) {
    const res = await api.post("/api/session/remove", { items: ids, undo }, c.pid, true);
    if (!res.ok) return void refused(undo ? "Not Undone" : "Not Removed")(res.error);
    setView(res.value);
    if (undo) return;
    const action = { label: "Undo", run: () => void remove(ids, body, named, true) };
    toast({ title: "Removed from Session", body, named, action });
  }

  // A file's bytes: by the member's own library, or as the session hands it out. With neither a row shows its tile and details.
  setLinkSource(async (id, asset) => {
    const item = owned.has(id) ? undefined : items.get(id);
    if (!item) return c.reload ? ownLink(id, asset) : null;
    if (asset !== "original" || c.view?.mode === "demo") return null;
    const res = await api.post("/api/session/download", { item: item.id }, c.pid, true);
    return res.ok ? { base: res.value.url, exp: 0 } : null;
  });

  c.list = {
    open,
    close,
    isOpen: () => !!view && opened,
    back: () => (picking(store.get()) ? letGo() : close()),
    mark(at, presented = null) {
      here = at;
      live = presented;
      if (!at) opened = false;
      if (!view) return;
      // Asked for before the list was in, or before anything stood over it.
      if (c.listAsked && at) {
        c.listAsked = false;
        open();
      } else stand();
      for (const row of list.querySelectorAll(".fm-row")) mark(/** @type {HTMLElement} */ (row));
    },
    added(id) {
      if (here && !opened) open();
      unfold(rowOf(id ?? null), true);
    },
  };

  return {
    grow,
    /** At each render: the session whose items show, or null. @param {PhoneView | null} v */
    sync(v) {
      add.hidden = !v || !takesMore();
      if (!v !== !view) {
        if (v) store.lay(face);
        else {
          face = store.lay(null) ?? face;
          store.set({ away: true });
        }
        shell.classList.toggle("is-session", !!v);
      }
      view = v;
      if (!v) return;
      grow();
      stand();
    },
  };
}
