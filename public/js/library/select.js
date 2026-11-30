// Select mode (library.md section 2), fetched on the first Select: on a phone a selection is a mode, as in iOS Files. The
// ticks (Up Next) give way to selection circles, a tap on a row selects it instead of opening it, and a bar at the foot
// holds Move and Trash for what is selected. Leaving the mode, or the folder, puts the ticks back.
import { ICONS } from "../core/icons.js";
import { el, icon } from "../core/ui.js";

/** @param {any} page the page object library.js passes */
export function start(page) {
  const main = /** @type {HTMLElement} */ (document.getElementById("main"));
  /** @type {Set<string>} ids of files and folders both: they never collide */
  const picked = new Set();
  /** @type {HTMLElement | null} */
  let bar = null;
  /** @type {HTMLElement | null} */
  let opener = null;
  const count = el("h2", { class: "lib-selcount", "aria-live": "polite" });
  /** @param {string} label @param {string} feature */
  const barButton = (label, feature) =>
    /** @type {HTMLButtonElement} */ (
      el("button", { class: "btn text", type: "button", "data-feature": feature }, [label])
    );
  const all = barButton("Select All", "select-all");
  const move = barButton("Move", "select-move");
  const trash = barButton("Move to Trash", "select-trash");
  trash.classList.add("lib-danger");
  const done = barButton("Done", "select-done");

  const rows = () => [...main.querySelectorAll("#file-list > li[data-id]:not([data-upload])")];

  /** Each row gets its circle, drawn again after every paint; what is no longer listed leaves the selection. */
  function decorate() {
    const present = new Set(rows().map((r) => r.getAttribute("data-id") ?? ""));
    for (const id of [...picked]) if (!present.has(id)) picked.delete(id);
    for (const row of rows()) {
      const id = row.getAttribute("data-id") ?? "";
      const name = row.querySelector(".row-name")?.textContent ?? "";
      const box = el("input", { type: "checkbox", "aria-label": `Select ${name}`, "data-key": `pick:${id}` });
      box.checked = picked.has(id);
      row.prepend(el("label", { class: "lib-tick lib-pick" }, [box, icon(ICONS.check)]));
    }
    count.textContent = picked.size ? `${picked.size} Selected` : "Select Items";
    move.disabled = trash.disabled = picked.size === 0;
    all.textContent = picked.size === present.size && present.size > 0 ? "Select None" : "Select All";
  }

  /** @param {string} id */
  const toggle = (id) => {
    if (!picked.delete(id)) picked.add(id);
    page.render();
  };

  /** The selection as the two lists the server takes. */
  const split = () => {
    const ids = [...picked];
    const folder = (/** @type {string} */ id) =>
      rows().some((r) => r.getAttribute("data-id") === id && r.hasAttribute("data-folder"));
    return { files: ids.filter((id) => !folder(id)), folders: ids.filter(folder) };
  };

  /** A tap on a row or its circle selects it; nothing under the mode opens, ticks or changes. @param {Event} e */
  const intercept = (e) => {
    const target = /** @type {Element} */ (e.target);
    const row = target.closest("#file-list > li[data-id]");
    if (!row || row.hasAttribute("data-upload")) return;
    const pickBox = target.closest(".lib-pick");
    if (e.type === "change" ? !pickBox : !target.closest(".lib-open")) return;
    e.stopPropagation();
    e.preventDefault?.();
    toggle(row.getAttribute("data-id") ?? "");
  };

  function end() {
    if (!bar) return;
    bar.remove();
    bar = null;
    picked.clear();
    page.after = null;
    page.els.body.classList.remove("is-selecting");
    for (const type of ["click", "change"]) main.removeEventListener(type, intercept, true);
    for (const circle of main.querySelectorAll(".lib-pick")) circle.remove();
    if (opener) opener.textContent = "Select";
    page.render();
  }

  all.addEventListener("click", () => {
    const every = rows().map((r) => r.getAttribute("data-id") ?? "");
    const none = picked.size === every.length;
    picked.clear();
    if (!none) for (const id of every) picked.add(id);
    page.render();
  });
  done.addEventListener("click", end);
  move.addEventListener("click", async () => {
    const { files, folders } = split();
    (await page.need("folders"))?.moveSheet(files, folders, move);
  });
  trash.addEventListener("click", async () => {
    const { files, folders } = split();
    const worker = await page.need("folders");
    if (worker && (await worker.trashMany(files, folders))) end();
  });

  /** The button toggles the mode. @param {HTMLElement} button */
  function toggleMode(button) {
    if (bar) return end();
    opener = button;
    button.textContent = "Cancel";
    bar = el("div", { class: "lib-selbar glass", role: "toolbar", "aria-label": "Selection" }, [
      count,
      all,
      move,
      trash,
      done,
    ]);
    document.body.append(bar);
    page.els.body.classList.add("is-selecting");
    for (const type of ["click", "change"]) main.addEventListener(type, intercept, true);
    page.after = decorate;
    page.render();
  }

  return { start: toggleMode, reset: end };
}
