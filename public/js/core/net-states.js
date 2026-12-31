// What the room screen's message card needs past the first load, loaded as the screen starts (screen-paint.js shows
// copy-screen.js's plain line until then): its two network failures (the phone's own are in copy-ends.js), and a line that
// starts with a file's name.
/** @import {ScreenCopy, ScreenFacts} from "../types.js" */
import { BLOCKED, IF_IT_LASTS } from "../shared/errors.js";
import { splitExt } from "../shared/formats.js";
import { el } from "./ui.js";

/** @param {"service_down" | "network_blocked"} key @param {ScreenFacts} f @returns {Partial<ScreenCopy>} */
export const screenNet = (key, f) =>
  key === "service_down"
    ? { heading: "Bloop Isn't Responding", line: `Trying again, ${IF_IT_LASTS}` }
    : {
        heading: BLOCKED,
        line: `Ask IT to allow ${f.host ?? "Bloop"}`,
        face: ["shield-x", "error"],
      };

/** Lets the name a line starts with give way before its extension (css/message.css), so what is said of it stays on the one line. @param {HTMLElement} line @param {string} name */
export function nameLine(line, name) {
  if (line.childElementCount) return;
  const [stem, tail] = splitExt(name);
  line.title = name;
  const rest = (line.textContent ?? "").slice(name.length);
  line.replaceChildren(
    el("span", { class: "named" }, [el("span", { class: "stem" }, [stem]), el("span", {}, [tail + rest])]),
  );
}
