// `frame.html?src=<url-encoded page>&s=<WxH>`: one same-origin page at exactly that CSS size, scaled down to fit the tab.
// A size button resizes the same iframe, so the page keeps its state.
import { parseSize, SIZES } from "./sizes.js";

const query = new URLSearchParams(location.search);
const nav = /** @type {HTMLElement} */ (document.getElementById("sizes"));
const info = /** @type {HTMLElement} */ (document.getElementById("info"));
const box = /** @type {HTMLElement} */ (document.getElementById("box"));

const sheet = new CSSStyleSheet();
sheet.replaceSync(`
  body { margin: 0; padding: 8px; }
  #sizes { display: flex; flex-wrap: wrap; gap: 4px; }
  #sizes button[aria-pressed="true"] { background: #222; color: #fff; }
  #info { margin: 8px 0; }
  #box { overflow: hidden; outline: 1px solid #888; }
  #box iframe { display: block; border: 0; transform-origin: 0 0; }
`);
document.adoptedStyleSheets = [sheet];

const url = new URL(query.get("src") ?? "/dev/states", location.origin);
let size = parseSize(query.get("s") ?? "") ?? { w: 1280, h: 800 };
const frame = document.createElement("iframe");
frame.title = "Framed page";

function fit() {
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
    fit();
  });
  nav.append(button);
}

if (url.origin === location.origin) {
  box.append(frame);
  addEventListener("resize", fit);
  fit();
  frame.src = url.href;
} else info.textContent = "src must be a page of this origin.";
