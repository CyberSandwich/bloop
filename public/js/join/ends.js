// The join page's dead ends, drawn: the message part, its sheet and the words. Lazy, asked for beside the first request.
import { styled } from "../core/sheet.js";
import { byId } from "../core/ui.js";

export { endWords } from "../core/copy-join-ends.js";
export { message } from "../core/message.js";

export const ready = styled("/css/message.css");

// Here since each visit loads this file, and the page's first load has no room: a seat of another session, long over.
import("./old-seat.js").then((m) => m.dropOld()).catch(() => {});

// Enter Code takes the place of the dead end, which Back would only lead through again.
byId("scan").addEventListener("click", (e) => {
  if (e.metaKey || e.ctrlKey || e.shiftKey) return;
  e.preventDefault();
  location.replace("/code");
});
