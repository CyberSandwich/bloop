// All a guest may run (commands.js `allowGuests`): everything but what changes files or belongs to an owner's own places. A
// command not named here is the owner's alone, so a new one is never a guest's by accident. Only the visitors' page loads it.
export const GUEST = new Set([
  ...["open", "row", "toggle", "range", "pic", "toggle-open", "nav", "fold", "up", "reveal"],
  ...["next", "prev", "extend-next", "extend-prev", "step-in", "step-out", "jump", "help"],
  ...["select", "select-all", "clear-selection", "done", "sel-more", "more", "row-press", "bar-more"],
  ...["sort", "sort-menu", "col", "col-reset", "col-swap", "col-move", "find", "clear-q", "pane", "info", "flip"],
  ...["large", "large-flip", "large-page", "large-download", "present", "download", "play", "open-tab"],
  ...["copy-text", "save"],
]);
