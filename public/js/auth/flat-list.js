// The search of Settings and Admin: while it is open every row of every section stands in one list, which the words narrow.
// The rows stay where they are in the page and are only laid out as one list (css/sections.css), so each keeps its buttons
// and their work, and one that is drawn again is in the list at once.
import { F } from "../core/copy-library.js";
import { el } from "../core/ui.js";
import { atOnce } from "./sections.js";

/**
 * @param {HTMLElement} view whose children are the sections @param {HTMLElement} field the search field, already in the page
 * @param {(id: string) => string} nameOf a section's name
 */
export function mountFlat(view, field, nameOf) {
  const input = /** @type {HTMLInputElement} */ (field.querySelector("input"));
  const none = el("p", { class: "small" }, [F.noMatches]);
  let open = false;
  // What a section draws again meanwhile is in the list at once; the list's own changes are none of that.
  const drawn = new MutationObserver(() => {
    if (open) draw();
  });
  drawn.observe(view, { childList: true, subtree: true });
  const rows = () => /** @type {NodeListOf<HTMLElement>} */ (view.querySelectorAll(".row"));

  function draw() {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    let found = false;
    for (const row of rows()) {
      const part = nameOf(row.closest(".part")?.id ?? "");
      const all = `${row.textContent} ${part}`.toLowerCase();
      row.dataset.part = part;
      row.hidden = !words.every((w) => all.includes(w));
      found ||= !row.hidden && !row.closest(".card [hidden]");
    }
    none.hidden = found;
    if (none.parentNode !== view) view.prepend(none);
    drawn.takeRecords();
  }

  function shut() {
    if (!open) return;
    open = false;
    input.value = "";
    none.remove();
    for (const row of rows()) row.hidden = false;
    document.body.classList.remove("is-flat");
  }
  function show() {
    if (!open) atOnce(() => scrollTo(0, 0));
    open = true;
    document.body.classList.add("is-flat");
    draw();
  }
  input.addEventListener("focus", show);
  input.addEventListener("input", show);
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    shut();
    input.blur();
  });
  field.querySelector(".fm-clear")?.addEventListener("click", (e) => {
    // In its label a press would go on to the field, which opens the list.
    e.preventDefault();
    shut();
    input.blur();
  });
  return { show, shut, isOpen: () => open };
}
