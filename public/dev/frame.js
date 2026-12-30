// `frame.html?src=<url-encoded page>&s=<WxH>`: one same-origin page at exactly that CSS size, scaled down to fit the tab.
// A size button resizes the same iframe, so the page keeps its state. `&states=<prefix,...>` (with `&proto=<name>`) steps
// through gallery states instead of showing `src`: Previous and Next, or the left and right arrow keys. A prefix may name
// its own size (`s-error@1440x900`); the others open at `s`. `&layouts=<a,b>` adds a button for each `&layout=` of the proto.
import { PATHS, STATES } from "./fixtures.js";
import { parseSize, SIZES } from "./sizes.js";

const query = new URLSearchParams(location.search);
const nav = /** @type {HTMLElement} */ (document.getElementById("sizes"));
const info = /** @type {HTMLElement} */ (document.getElementById("info"));
const box = /** @type {HTMLElement} */ (document.getElementById("box"));

const sheet = new CSSStyleSheet();
sheet.replaceSync(`
  body { margin: 0; padding: 8px; }
  #sizes { display: flex; flex-wrap: wrap; gap: 4px; }
  button[aria-pressed="true"] { background: #222; color: #fff; }
  #info { margin: 8px 0; }
  #box { overflow: hidden; outline: 1px solid #888; }
  #box iframe { display: block; border: 0; transform-origin: 0 0; }
`);
document.adoptedStyleSheets = [sheet];

const url = new URL(query.get("src") ?? "/dev/states", location.origin);
let size = parseSize(query.get("s") ?? "") ?? { w: 1280, h: 800 };
const frame = document.createElement("iframe");
frame.title = "Framed page";

function scaleDown() {
  const { w, h } = size;
  const top = box.getBoundingClientRect().top + scrollY;
  const scale = Math.min(1, (document.documentElement.clientWidth - 16) / w, (innerHeight - top - 8) / h);
  frame.style.width = `${w}px`;
  frame.style.height = `${h}px`;
  frame.style.transform = `scale(${scale})`;
  box.style.width = `${w * scale}px`;
  box.style.height = `${h * scale}px`;
  info.textContent = `${w}×${h} at ${Math.round(scale * 100)}%`;
  for (const b of nav.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.textContent === `${w}×${h}`));
}

for (const name of SIZES) {
  const button = Object.assign(document.createElement("button"), {
    type: "button",
    textContent: name.replace("x", "×"),
  });
  button.addEventListener("click", () => {
    size = /** @type {{w: number, h: number}} */ (parseSize(name));
    query.set("s", name);
    history.replaceState(null, "", `?${query}`);
    scaleDown();
  });
  nav.append(button);
}

const asked = query.get("states")?.split(",").filter(Boolean) ?? [];
const opening = size;
// In the order asked for, each once.
/** @type {Map<string, {state: (typeof STATES)[number], own: typeof size}>} */
const picked = new Map();
for (const [prefix = "", own = ""] of asked.map((a) => a.split("@")))
  for (const state of STATES)
    if (state.id.startsWith(prefix) && !picked.has(state.id))
      picked.set(state.id, { state, own: parseSize(own) ?? opening });
const states = [...picked.values()];
let at = Math.max(0, [...picked.keys()].indexOf(query.get("at") ?? ""));
const label = document.createElement("strong");
const layouts = query.get("layouts")?.split(",").filter(Boolean) ?? [];
const layoutButtons = layouts.map((name) => {
  const button = Object.assign(document.createElement("button"), { type: "button", textContent: name });
  button.addEventListener("click", () => {
    query.set("layout", name);
    step(0);
  });
  return button;
});

/** Shows the state `by` steps on, round the end. @param {number} by */
function step(by) {
  at = (at + by + states.length) % states.length;
  const { state, own } = /** @type {(typeof states)[number]} */ (states[at]);
  const proto = query.get("proto");
  const layout = query.get("layout") ?? layouts[0];
  const extra = [
    state.search,
    proto && `proto=${encodeURIComponent(proto)}`,
    layout && `layout=${encodeURIComponent(layout)}`,
  ]
    .filter(Boolean)
    .map((part) => `&${part}`)
    .join("");
  for (const button of layoutButtons) button.setAttribute("aria-pressed", String(button.textContent === layout));
  label.textContent = ` ${at + 1} of ${states.length}: ${state.title} `;
  query.set("at", state.id);
  history.replaceState(null, "", `?${query}`);
  size = own;
  scaleDown();
  frame.src = `${PATHS[state.surface]}?state=${state.id}${extra}`;
}

if (states.length || url.origin === location.origin) {
  box.append(frame);
  addEventListener("resize", scaleDown);
}
if (states.length) {
  const row = document.createElement("p");
  for (const [text, by] of /** @type {[string, number][]} */ ([
    ["Previous", -1],
    ["Next", 1],
  ])) {
    const button = Object.assign(document.createElement("button"), { type: "button", textContent: text });
    button.addEventListener("click", () => step(by));
    row.append(button);
  }
  row.children[0]?.after(label);
  row.append(...layoutButtons);
  nav.before(row);
  addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight") step(1);
    if (e.key === "ArrowLeft") step(-1);
  });
  step(0);
} else if (url.origin === location.origin) {
  scaleDown();
  frame.src = url.href;
} else info.textContent = "src must be a page of this origin.";
