// What goes with a session's items besides their list (phone/session-list.js), lazy: phone.js asks for it once the claim is in.
// The button that adds more (phone/add.js), the ask a link's row makes of the screen (core/link-ask.js), and the word on a file
// whose slides are ready, or that has nothing to show.
/** @import {ErrorCode, PhoneView} from "../../../src/shared/protocol.ts" */
import { didntLoad } from "../core/did-not-load.js";
import { ICONS } from "../core/icons.js";
import { itemName } from "../core/item-name.js";
import { unseen } from "../core/remote.js";
import { converting } from "../core/states.js";
import { toast } from "../core/toast.js";
import { byId, el, icon } from "../core/ui.js";
import { IN_SESSION } from "../shared/session.js";
import { c } from "./page.js";
import { linked } from "./states.js";

/** A session takes more of its owner's library, or of what a guest's or a demo's phone sends itself; OneDrive's list is not kept. */
export const takesMore = () => !!c.view && IN_SESSION.includes(c.view.state) && !c.account && !c.error;
/** Items are taken out by an owner on a live screen. */
export const takesOut = () => takesMore() && c.view?.mode === "live" && c.view.kind === "owner";

/**
 * @param {{render: () => void, setView: (view: PhoneView) => void}} page
 * @param {{listFiles: (lost?: (code: ErrorCode) => void) => void, holding: () => number}} list
 * @returns {(v: PhoneView | null) => void} called at each render: the view whose items show, or null for none
 */
export function mount(page, list) {
  const ends = byId("ends");
  /** Add Items is the list's last row; where no list stands (a file that did not open), a button of the top row. */
  const pill = el("button", { type: "button", "data-add": "", class: "btn secondary", "aria-label": "Add Items" }, [
    icon(ICONS.plus),
  ]);
  /** @type {(() => void) | null} */
  let open = null;
  byId("main").addEventListener("click", (e) => {
    if (!(e.target instanceof Element && e.target.closest("[data-add]"))) return;
    import("./add.js").then(
      (m) => {
        open ??= m.mount(page, list);
        if (takesMore()) open();
      },
      () => toast(didntLoad("Files")),
    );
  });
  /** core/link-ask.js, asked for with the first link; while it is not in, or none is asked, a link opens on the phone. @type {ReturnType<typeof import("../core/link-ask.js").mount> | null} */
  let ask = null;
  let asked = false;
  c.follow = (item) => {
    // An address typed on a phone with no library is never opened on the PC (LINK-02).
    const typed = c.view?.kind === "guest" || c.sessionLibrary?.isLink(item.url);
    if (ask && linked(c.view) && !typed) void ask.open(item.id);
    else window.open(item.url, "_blank", "noopener");
  };
  /** Decks seen without their slides yet. @type {Set<string>} */
  const late = new Set();
  /** Files said to have nothing to show. @type {Set<string>} */
  const told = new Set();
  /** Whose items those are: their ids start again with each session. */
  let { pid } = c;

  return function sync(v) {
    if (c.pid !== pid) {
      pid = c.pid;
      late.clear();
      told.clear();
    }
    if (v || !takesMore()) pill.remove();
    else if (!pill.isConnected) ends.after(pill);
    for (const item of v?.items ?? []) {
      const none = !!v && unseen(item, v, c.lost);
      // What has nothing to show is no row: it is said once. The one on show says it in its place, and what did not load has
      // its own toast (core/remote-ui.js).
      const alone = v?.items.every((x) => unseen(x, v, c.lost));
      if (none && !c.lost.has(item.id) && !alone && v?.shown?.item !== item.id && !told.has(item.id)) {
        told.add(item.id);
        late.delete(item.id);
        toast({ title: "Can't Be Shown", body: itemName(item), named: true, tone: "warning" });
      }
      if (converting(item)) late.add(item.id);
      else if (item.kind === "file" && late.delete(item.id) && item.derived)
        toast({ title: "Slides Ready", body: item.name, named: true, tone: "success" });
    }
    if (linked(v) && !asked) {
      asked = true;
      import("../core/link-ask.js").then(
        (m) => {
          ask = m.mount(c, page.setView);
        },
        () => {},
      );
    }
    ask?.answer();
  };
}
