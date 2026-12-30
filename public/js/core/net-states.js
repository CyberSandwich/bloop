// The room screen's two network failures, loaded as the screen starts (screen-paint.js shows copy-screen.js's plain line
// until then). The phone's own are in copy-ends.js.
/** @import {ScreenCopy, ScreenFacts} from "../types.js" */
import { BLOCKED, IF_IT_LASTS } from "../shared/errors.js";

/** @param {"service_down" | "network_blocked"} key @param {ScreenFacts} f @returns {Partial<ScreenCopy>} */
export const screenNet = (key, f) =>
  key === "service_down"
    ? { heading: "Bloop Isn't Responding", line: `Trying again by itself, ${IF_IT_LASTS}` }
    : {
        heading: BLOCKED,
        line: `Ask IT to allow ${f.host ?? "Bloop"}, or try another network`,
        face: ["shield-x", "error"],
      };
