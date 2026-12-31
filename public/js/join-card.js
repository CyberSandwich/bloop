// The code people join by, over the module on the big screen or beside it: the room screen's own two ways in
// (qr-card.css, core/ways.js), as large as the stage allows. It stands for as long as the owner shows it. Loaded
// with the first code (viewer-module.js).
/** @import {JoinShown} from "../../src/shared/contract/join.ts" */
import { qrCard, SCAN } from "./core/qr-card.js";
import { styled } from "./core/sheet.js";
import { el, icon, setText } from "./core/ui.js";
import { copies, fitter } from "./core/ways.js";
import { format } from "./shared/codes.js";

/** A page that links a sheet keeps it where it stands: a second link would lift it over the page's own rules. @param {string} name */
const missing = (name) => ![...document.styleSheets].some((sheet) => sheet.href?.endsWith(name));

await Promise.all(["/css/head.css", "/css/qr-card.css", "/css/join-card.css"].filter(missing).map(styled));

/** A stage at least this wide for its height has room for a board and, at its right, the code. */
const ROOMY = 1.5;
/** Lucide's keyboard, copy and check. @type {Record<string, import("./types.js").IconPart[]>} */
const ICONS = {
  type: [
    "M6 8h.01M10 8h.01M14 8h.01M18 8h.01M8 12h.01M12 12h.01M16 12h.01M7 16h10",
    ["rect", { width: "20", height: "16", x: "2", y: "4", rx: "2" }],
  ],
  copy: [
    ["rect", { width: "14", height: "14", x: "8", y: "8", rx: "2", ry: "2" }],
    "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2",
  ],
  check: ["M20 6 9 17l-5-5"],
};

const head = (/** @type {import("./types.js").IconPart[]} */ mark, /** @type {string} */ title) =>
  el("div", { class: "head plate" }, [
    el("span", { class: "thumb", "aria-hidden": "true" }, [icon(mark)]),
    el("strong", {}, [title]),
  ]);

/** A button that says what is typed, and copies it. */
function typed() {
  const [value, done] = [el("span", { class: "way-value" }), icon(ICONS.check ?? [])];
  done.classList.add("done");
  const words = [icon(ICONS.copy ?? []), done, el("span", { class: "sr" }, ["Copy"]), " ", value];
  return { value, button: el("button", { class: "copies", type: "button" }, words) };
}

/**
 * @param {HTMLElement} host
 * @param {{beside?: boolean}} [look] `beside`: whether the module keeps the rest of the stage: `true` always, `false` where
 *   the stage is wide; left out, the code has the module's place
 */
export function joinCard(host, { beside: apart } = {}) {
  const qr = qrCard();
  const [site, code] = [typed(), typed()];
  const says = el("p", { class: "sr", "aria-live": "polite" });
  const steps = [site, code].map(({ button }) => el("li", { class: "step" }, [button]));
  const ways = el("div", { class: "ways" }, [
    el("div", { class: "way" }, [head(SCAN, "Scan to Join"), el("div", { class: "qr-card plate" }, [qr.node])]),
    el("p", { class: "or" }, ["or"]),
    el("div", { class: "way" }, [head(ICONS.type ?? [], "Enter Code"), el("ol", { class: "steps plate" }, steps)]),
  ]);
  const node = el("div", { class: "join-card" }, [ways, says]);
  const room = fitter({ root: node, ways });
  copies(
    [site, code].map(({ button, value }) => [button, () => value.textContent]),
    says,
  );
  let unwatch = () => {};
  let drawn = "";

  const measure = () => {
    const wide = host.clientWidth >= host.clientHeight * ROOMY;
    if (apart !== undefined) host.dataset.join = apart || wide ? "beside" : "over";
    room.fit();
    if (apart !== undefined || !host.parentElement) return;
    // What stands under the module's place keeps to the card (play.css): its width, and the ground left under it.
    const { offsetWidth, offsetHeight } = ways;
    host.parentElement.style.setProperty("--card-w", `${offsetWidth}px`);
    host.parentElement.style.setProperty("--card-under", `${Math.max(0, (node.clientHeight - offsetHeight) / 2)}px`);
  };

  return {
    /** @param {JoinShown | undefined} join */
    draw(join) {
      if (!join) {
        unwatch();
        node.remove();
        delete host.dataset.join;
        return;
      }
      if (drawn !== join.code) {
        drawn = join.code;
        const { host: at } = new URL(join.url);
        qr.draw(join.url, `QR code, scan with your phone, or enter the code at ${at}/code`);
        setText(site.value, `${at}/code`);
        setText(code.value, format(join.code));
      }
      if (node.isConnected) return;
      host.append(node);
      measure();
      unwatch = room.watch(measure);
    },
  };
}
