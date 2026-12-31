// A module file in the large view, played with no screen: the big screen's view over what the phone's adds to it, or the
// phone's alone where it has all of that (view.d.ts `data-shows`), both run by the same rules.js in this page. The game lies in this browser under the file's id, so a reload goes on; Save alone writes it
// into the file, by the ordinary upload. Loaded by module-view.js with the first module opened.
/** @import {Item} from "./tree.js" */
/** @import {AnyRules, Game as Played} from "../modules/contract.js" */
/** @typedef {Awaited<ReturnType<typeof import("../modules/kit/open.js").open>>} View */
/**
 * The game on show (module-view.js): its box, what ends with it, and its views. `id` follows a Save's new file.
 * @typedef {{id: string, node: HTMLElement, views: View[], ends: (() => void)[], over: () => boolean,
 *   settle: () => void, stop: () => void}} Game
 */
import { createApi } from "../core/api.js";
import { boardRoom } from "../core/board-room.js";
import { copyText } from "../core/copy-text.js";
import { lostPart } from "../core/reload.js";
import { styled } from "../core/sheet.js";
import { toast } from "../core/toast.js";
import { el } from "../core/ui.js";
import { device } from "./device.js";
import { linkOf } from "./links.js";
import { select } from "./picks.js";
import { signInAgain } from "./read.js";
import { need } from "./regions.js";
import { moduleOf } from "./source.js";
import { store } from "./state.js";

/** @param {string} id */
const keyOf = (id) => `bloop.module.${id}`;

const api = createApi();
/** How long a Save runs before it says it is waiting (ms): a module's file is a few KB, so it is the line. */
const SLOW_MS = 5_000;

/** Fills the box of `it` with its game. @param {Item} it @param {Game} shown */
export async function play(it, shown) {
  const { node, views, ends, over } = shown;
  const [{ MODULES }, game, { open }] = await Promise.all([
    import("../modules/index.js"),
    import("../modules/game.js"),
    import("../modules/kit/open.js"),
    styled("/css/module-box.css"),
    styled("/js/library/module-view.css"),
  ]);
  const id = moduleOf(it.id) ?? "";
  const entry = Object.hasOwn(MODULES, id) ? MODULES[id] : undefined;
  if (!entry) throw new Error(`no module ${id}`);
  const rules = /** @type {AnyRules} */ ((await entry.rules()).default);
  const link = await linkOf(it.id, "original");
  const res = link ? await fetch(link.base) : null;
  const file = res?.ok ? game.readFile(await res.text(), { [id]: rules }) : null;
  if (!file) throw new Error("the file could not be read");
  // One device and no session: whoever taps is the owner, on the big view too (game.js refuses the screen).
  const who = /** @type {const} */ ({ role: "owner", seat: 0 });
  /** @returns {import("../modules/contract.js").Env} */
  const env = () => ({ now: Date.now(), rand: Math.random(), who });
  // Save writes the file anew under a new id, and the game moves along with it.
  let fileId = it.id;
  let key = keyOf(fileId);
  let kept = null;
  // A guest plays what the owner made, new each time, and nothing of it is kept.
  const { guest } = store.get();
  try {
    if (!guest) kept = JSON.parse(device.get(key) ?? "null");
  } catch {
    // A broken entry is as no entry: the file's own game starts.
  }
  /**
   * Whether a newer page keeps this game, which this one must not write over: it then ends here and says so. Looked at
   * again at every write, since a tab open since before shares the store with the newer one.
   */
  const outdated = () => {
    if (guest) return false;
    let version = 0;
    try {
      version = Number(JSON.parse(device.get(key) ?? "null")?.version);
    } catch {}
    if (!(version > rules.version)) return false;
    for (const end of ends.splice(0)) end();
    node.replaceChildren(el("p", { class: "fm-module-failed" }, ["Newer Game Kept. Reload the Page"]));
    return true;
  };
  if (outdated()) return;
  let played = /** @type {Played | null} */ (
    game.wake(rules, kept) ?? game.begin(rules, guest ? { ...file, saved: null } : file, env())
  );
  if (!played) throw new Error("the module did not start");
  if (over()) return;

  const stage = el("div", { class: "fm-module-stage" });
  // The phone's own box and row (css/module-box.css), filled as in a session (core/remote-module.js).
  const remote = el("div", { class: "module-area" });
  const bar = el("div", { class: "module-bar" });
  // With room for it, what the phone's view shows of the big screen is as large as there (css/module-box.css).
  ends.push(boardRoom(remote, node));
  const rare = () =>
    /** @type {HTMLButtonElement[]} */ (
      [...remote.querySelectorAll("[data-rare]")].filter((b) => !(/** @type {HTMLElement} */ (b).hidden))
    );
  const draw = () => {
    const now = /** @type {Played} */ (played);
    for (const view of views) view.draw(game.seen(rules, now, who));
    undo.disabled = now.past.length === 0;
    more.hidden = rare().length === 0;
  };
  /** A step: kept in this browser where it changed something, and drawn either way, since a view waits for that. @param {Played | null} next */
  const take = (next) => {
    if (over()) return;
    if (next && next !== played) {
      if (outdated()) return;
      played = next;
      if (!guest) device.set(key, JSON.stringify(next));
    }
    draw();
  };
  const button = (/** @type {string} */ label, /** @type {() => void} */ run) => {
    const b = el("button", { class: "btn secondary", type: "button" }, [label]);
    b.addEventListener("click", run);
    return b;
  };
  const more = button("More", async () => {
    const [{ openFileMenu }, { menuLook }] = await Promise.all([
      import("../core/menu-sheet.js"),
      import("../core/module-menu.js"),
    ]);
    if (over()) return;
    const items = rare().map((b) => {
      const label = b.textContent ?? "";
      const text = b.dataset.copy;
      return {
        label,
        ...menuLook(b),
        run: () => void (text ? copyText(label, text, { title: "Copied", body: it.name }, () => !over()) : b.click()),
      };
    });
    openFileMenu(store.get().layout === "phone", { label: "More", items, done: "Done", opener: more });
  });
  more.setAttribute("aria-haspopup", "menu");
  const undo = button("Undo", () => take(game.undo(rules, /** @type {Played} */ (played))));
  const reset = button("Reset", () => take(game.reset(rules, /** @type {Played} */ (played), env())));
  const save = button("Save", () => void write());
  /** Whether the file holds the game now; where it does not, the page has said so. */
  async function write() {
    if (outdated()) return false;
    for (const view of views) {
      const ready = view.settle();
      if (ready === true) continue;
      save.disabled = true;
      const ok = await ready;
      save.disabled = false;
      if (ok) continue;
      toast({ title: "Couldn't Save", body: it.name, tone: "error", named: true });
      return false;
    }
    const now = /** @type {Played} */ (played);
    const text = game.writeFile(rules, now.setup, { game: now, env: env() });
    save.disabled = true;
    // What stands on screen is what the file holds: a running clock stops here, not only in the file.
    const lying = text === null ? null : game.readFile(text, { [id]: rules })?.saved;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let slow;
    const settled = () => {
      clearTimeout(slow);
      save.disabled = false;
      return false;
    };
    // `named`: a file's name is no next step, so the toast leaves by itself. Where the old file went stays.
    const failed = (/** @type {string} */ body) => {
      toast({ title: "Couldn't Save", body, tone: "error", named: body === it.name });
      return settled();
    };
    // What this page cannot read back, the server refuses, after it has binned the old file.
    if (text === null || !lying) return failed(it.name);
    take({ ...now, state: lying });
    const inFile = played;
    // Read again first: another tab or person may have saved since this list was read. Their save took this id away, and
    // a replace by name would put their copy in the Trash.
    // Null: the session ended, and the page goes to Log In and back, as a write does (writes.js). The game stays kept.
    const list = async () => {
      const read = await api.call("GET", "/api/library/tree");
      if (!read.ok && read.status === 401) {
        signInAgain();
        return null;
      }
      return /** @type {{id: string, name: string, folderId?: string}[] | undefined} */ (
        read.ok ? read.value.files : undefined
      );
    };
    // A save goes on by itself over a cut line; after a few seconds it says what it waits for.
    slow = setTimeout(() => toast({ title: "Waiting for Network", body: it.name, named: true }), SLOW_MS);
    const files = await list();
    if (files === null) return settled();
    const live = files?.find((f) => f.id === fileId);
    const up = files ? await need("upload") : null;
    const made = up
      ? await up.replace(
          new File([text], live?.name ?? it.name),
          { id: fileId, parent: live ? (live.folderId ?? null) : it.parent },
          !live,
        )
      : null;
    // A failed Save keeps the game here. A file that was there and is gone now went to the Trash.
    if (made === null) {
      const after = up ? await list() : undefined;
      if (after === null) return settled();
      const binned = live && after?.every((f) => f.id !== fileId);
      return failed(binned ? "The old file is in Trash" : it.name);
    }
    settled();
    if (!live) toast({ title: "Changed Elsewhere", body: "Saved beside it" });
    device.remove(key);
    const old = fileId;
    fileId = made;
    key = keyOf(fileId);
    // The file holds the game, so this browser keeps none until the next step, save for one made while the Save ran.
    if (played !== inFile) device.set(key, JSON.stringify(played));
    // The list and its details go on with the new file: the one they have selected is now in the Trash.
    const { chooser, sel, peek } = store.get();
    if (!chooser && sel?.has(old)) select([fileId]);
    else if (chooser)
      store.set({ sel: new Set([...sel].map((id) => (id === old ? fileId : id))), peek: peek === old ? fileId : peek });
    if (over()) return true;
    shown.id = fileId;
    store.set({ large: fileId });
    return true;
  }
  const own = !guest && it.status === "ready" && store.get().view !== "trash";
  const tools = [...(rules.limits.undo ? [undo] : []), reset, more, ...(own ? [save] : [])];
  bar.append(...tools);
  /** Above the boards: it leads away from them, and under them nobody would find it. @type {HTMLElement[]} */
  const first = [];
  if (own && entry.player && store.get().answer?.switches.crowd === "on") {
    /** The server starts it from the file, so what stands here goes into the file first. Not saved, nothing starts. */
    const share = async () => {
      // Again for a move made while it was on its way.
      while (device.get(key) !== null) if (!(await write()) || over()) return;
      await (await import("./two-phones.js")).twoPhones(fileId);
    };
    const two = button("Play on Two Phones", async () => {
      two.disabled = true;
      await share().catch(() => toast({ title: "Game Not Started", body: "Tap it again", tone: "error" }));
      two.disabled = false;
    });
    first.push(two);
  }
  node.replaceChildren(...first, stage, remote, bar);

  for (const [side, host] of /** @type {const} */ ([
    ["stage", stage],
    ["remote", remote],
  ])) {
    const view = await open(entry, side, host, {
      id: it.id,
      act(a, done) {
        take(game.act(rules, /** @type {Played} */ (played), a, env()));
        done?.(true);
      },
      reset: () => reset.click(),
      now: Date.now,
      who,
      failed: () => host.replaceChildren(lostPart("Didn't Load", "fm-module-failed")),
    });
    if (over()) return view.stop();
    ends.push(view.stop);
    views.push(view);
  }
  // The module's main button, the row's one dark one, leads it.
  bar.replaceChildren(...remote.querySelectorAll("[data-often]"), ...tools);
  draw();
}
