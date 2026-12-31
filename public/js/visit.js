// A visitor's page: the Library's own list, preview pane, menus, keys and large view in their `guest` state
// (library/guest.js says what a guest may run), over what was published. The HTML already reads whole (src/shared/public/render.ts);
// this takes its name card and foot, and puts the list where its plain links stood. The public Worker serves it with the
// modules it reaches and no other (tools/build-assets.mjs). As in the Library, the list comes first and what stands around
// it (dock, menus, preview pane, pull, gestures) after; a key pressed before that waits for it.
/** @import {Published} from "./page/published.js" */
/** @import {Host} from "./library/commands.js" */
import { el } from "./core/ui.js";
import { allowGuests, perform } from "./library/commands.js";
import * as dispatch from "./library/dispatch.js";
import { GUEST } from "./library/guest.js";
import { mountShell } from "./library/shell.js";
import { store } from "./library/state.js";
import { build } from "./library/tree.js";
import { fitCard } from "./page/fit-card.js";
import { alone, answerOf, linkOf, linkSource } from "./page/published.js";

allowGuests(GUEST);

/** @param {string} address @param {RequestInit} [init] @returns {Promise<Response | null>} null when it did not come */
const read = (address, init) =>
  fetch(address, init).then(
    (res) => (res.ok ? res : null),
    () => null,
  );
/** @param {string} slug @returns {Promise<any>} the item's data.json, or null */
const manifestOf = async (slug) =>
  (await read(`/i/${slug}/data.json`))?.json().then(
    (manifest) => manifest,
    () => null,
  ) ?? null;

/**
 * A file opened by its own address: a page of that one item, and where closing it leads.
 * @param {string} slug @returns {Promise<{published: Published, back: string} | null>} null: the HTML stands as it is
 */
async function single(slug) {
  const file = await manifestOf(slug);
  if (file?.is !== "file") return null;
  const picture = file.image.length
    ? await read(`/i/${slug}/${file.copy}/image-${Math.max(...file.image)}.jpg`, { method: "HEAD" })
    : null;
  const size = Number(picture?.headers.get("Content-Length")) || undefined;
  return { published: alone(file, size), back: file.page ? `/${file.page}` : "" };
}

/** The Library's parts around the list, built where the plain links stood. */
function frame() {
  const card = /** @type {HTMLElement | null} */ (document.querySelector(".fm-page"));
  // With no name filled in, the page is still called something to a screen reader.
  const title = card ? null : document.querySelector("main > h1");
  const files = el("section", { class: "fm-files", id: "files", "aria-label": "Files" }, [
    ...(card ? [card] : []),
    ...(title ? [title] : []),
    el("div", { class: "fm-pull", id: "pull" }),
    el("div", { id: "list" }),
    ...document.querySelectorAll(".visit-foot"),
  ]);
  const pane = el("div", { class: "fm-right", hidden: "" }, [
    el("aside", { class: "list fm-pane", id: "pane", "aria-label": "Preview", tabindex: "-1" }),
  ]);
  const dock = el("div", { class: "fm-dock", id: "dock", hidden: "" }, [
    el("div", { class: "fm-slot", id: "dock-slot" }),
  ]);
  const main = el("main", { class: "fm-main", id: "main", tabindex: "-1" }, [files, pane]);
  const skip = document.querySelector(".skip");
  document.body.className = "fm-body";
  document.body.replaceChildren(
    ...(skip ? [skip] : []),
    el("div", { class: "fm-app visitor", id: "app" }, [main, dock]),
  );
  const words = card?.querySelector(":scope > div");
  if (card && words instanceof HTMLElement) fitCard(card, words);
  return { main, files, pull: /** @type {HTMLElement} */ (files.querySelector("#pull")) };
}

/** @param {Published} page @returns {Host} */
function mount(page) {
  const now = Date.now();
  const { answer, copies } = answerOf(page);
  // A published row has no bytes to count against a quota and no upload: only what the list reads of a library's row.
  const tree = build(/** @type {any} */ (answer), now);
  for (const item of tree.byId.values()) item.link = linkOf(page.name, item);
  const at = new URLSearchParams(location.search).get("f");
  const { main, files, pull } = frame();
  const member = document.documentElement.hasAttribute("data-member");
  store.set({
    ...{ guest: true, signedIn: member, rootName: page.title || document.title, loading: false, now, answer, tree },
    folder: at && tree.byId.get(at)?.isFolder ? at : null,
  });
  store.flush();
  /** @type {Host} */
  const host = { load: () => {}, ready: Promise.resolve() };
  host.ready = Promise.all([
    import("./library/viewing.js"),
    import("./library/sizes.js"),
    import("./library/pull.js"),
    import("./library/links.js"),
    member && page.name ? import("./page/save.js") : null,
  ]).then(([viewing, sizes, pulled, links, save]) => {
    links.setLinkSource(linkSource(copies, manifestOf));
    if (page.name) save?.mountSave(page.name);
    sizes.mountSizes(store);
    viewing.mountFrame(store);
    pulled.mountPull(store, pull);
    viewing.mountActs(store, host);
  });
  void mountShell(store, host, main, files, Promise.resolve(dispatch));
  return host;
}

async function start() {
  const block = document.getElementById("page");
  if (!block?.textContent) return;
  const data = JSON.parse(block.textContent);
  if (!data.item) return void mount(data);
  const one = await single(data.item);
  if (!one) return;
  const host = mount(one.published);
  store.set({ sel: new Set([data.item]) });
  store.flush();
  await host.ready;
  perform("open", data.item, host);
  // Closed, a file of a page leads to that page; one shared by its link alone stays, the one row of its list.
  if (one.back)
    store.on(["large"], (s) => {
      if (s.large === null) location.assign(one.back);
    });
}

void start();
