// The homepage: press a thing on the phone and the mark carries it to the big screen, where it opens out of it. Pressed again,
// the screen goes back to its code. A tap on the mark brings the next thing; the mark thrown on the screen shows it there.
// Every press counts at once (the button, the line, the phone); the picture follows, and turns to the last one pressed.
// Without this file the page still says what Bloop is and has all its links (the four buttons stay off).
import { byId } from "../../js/core/dom.js";
import { floatMark } from "../../js/core/mark.js";
import { still } from "../../js/core/still.js";

/** @typedef {"code" | "slides" | "photo" | "video" | "link"} Name */
/** @typedef {[number, number]} Pt */

/** One line for each: what there is to know. The code's is the page's own. @type {Record<Name, string>} */
const LINES = {
  code: byId("line").textContent ?? "",
  slides: "Slides on the screen, your speaker notes on your phone",
  photo: "The screen gets only what you approve",
  video: "End it from your phone, or it ends by itself",
  link: "The screen never gets your account",
};
/** The link's line has a way on. */
const MORE = { href: "/articles/how-bloop-works", text: "How Bloop Works" };
/** @type {Name[]} */
const ORDER = ["slides", "photo", "video", "link"];

/** What there is to turn, ms: to the thing, to the screen, home again, a view that opens, and when it first shows by itself. */
const TAKE = 240;
const FLY = 460;
const HOME = 760;
const OPEN = 520;
const FIRST = 3600;
const EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
/** A press that moves this far, px, is a drag. */
const DRAG = 6;

const scene = byId("scene");
const screen = byId("screen");
const phone = byId("phone");
const host = byId("bloop");
const load = byId("load");
const line = byId("line");
const things = /** @type {HTMLButtonElement[]} */ ([...phone.querySelectorAll(".thing")]);
const view = (/** @type {Name} */ name) => /** @type {HTMLElement} */ (screen.querySelector(`[data-view="${name}"]`));

/** What is asked for; what the screen shows may still be on its way to it. @type {Name} */
let now = "code";
/** The last thing shown, so a tap on the mark knows the next. */
let turn = -1;
/** A trip's number: a later one takes over from it. */
let trip = 0;
/** @type {Animation[]} */
let runs = [];
let touched = false;

/** @param {Element} el @returns {Pt} */
const middle = (el) => {
  const box = el.getBoundingClientRect();
  return [box.left + box.width / 2, box.top + box.height / 2];
};
/** The drawn mark, or its host while there is none. */
const mark = () => host.querySelector(".m-hero") ?? host;
/** It is dragged, thrown or on its own way: core/mascot.js moves it then, nothing here does. */
const away = () => Boolean(host.querySelector(".is-out"));

/** Its eyes follow the pointer (core/mascot.js); a finger or a key has none, so they are told where to look. @param {Pt} at */
function look([clientX, clientY]) {
  if (away()) return;
  document.dispatchEvent(new PointerEvent("pointermove", { pointerType: "mouse", clientX, clientY }));
}

/** The view opens as a circle out of `at`, over what was there. @param {Name} name @param {Pt} at */
function open(name, at) {
  const next = view(name);
  const box = screen.getBoundingClientRect();
  screen.append(next);
  next.classList.add("is-on");
  next.classList.toggle("is-playing", name === "video");
  const done = () => {
    // Only what lies under it: a later one may be opening over it.
    for (let el = next.previousElementSibling; el; el = el.previousElementSibling)
      el.classList.remove("is-on", "is-playing");
  };
  if (still()) return done();
  const [x, y] = [at[0] - box.left - screen.clientLeft, at[1] - box.top - screen.clientTop];
  const far = Math.hypot(Math.max(x, box.width - x), Math.max(y, box.height - y));
  const circle = (/** @type {number} */ r) => `circle(${r}px at ${x}px ${y}px)`;
  next.animate({ clipPath: [circle(host.offsetWidth * 0.4), circle(far)] }, { duration: OPEN, easing: EASE }).onfinish =
    done;
}

/** Back to the code: what covers it closes to where the mark is. */
function close() {
  const top = /** @type {HTMLElement} */ (screen.lastElementChild);
  const code = view("code");
  if (top === code) return;
  top.before(code);
  code.classList.add("is-on");
  const done = () => {
    if (now === "code") screen.append(code);
    if (top !== screen.lastElementChild || now === "code") top.classList.remove("is-on", "is-playing");
  };
  if (still()) return done();
  top.animate(
    { clipPath: ["circle(75% at 50% 50%)", "circle(0% at 50% 50%)"] },
    { duration: OPEN, easing: EASE },
  ).onfinish = done;
}

/** Where the mark's host stands now, off its own place. @returns {Pt} */
function off() {
  const at = new DOMMatrixReadOnly(getComputedStyle(host).transform);
  return [at.e, at.f];
}
const shift = (/** @type {Pt} */ [x, y]) => `translate(${x}px, ${y}px)`;

/** From the phone to the screen: the thing jumps to the mark, and both fly. @param {Name} name */
async function carry(name) {
  const mine = ++trip;
  const from = off();
  const free = !away();
  const pic = /** @type {HTMLElement} */ (phone.querySelector(`[data-thing="${name}"] > .pic`));
  const [start, goal, box, ground] = [
    middle(pic),
    middle(screen),
    pic.getBoundingClientRect(),
    scene.getBoundingClientRect(),
  ];
  const here = middle(mark());
  for (const run of runs) run.cancel();
  load.replaceChildren(pic.cloneNode(true));
  load.style.width = `${box.width}px`;
  load.style.height = `${box.height}px`;
  load.classList.add("is-out");
  // It leans toward the thing, and holds it at its lower edge on the way.
  /** @type {Pt} */
  const meet = free ? [here[0] + (start[0] - here[0]) * 0.3, here[1] + (start[1] - here[1]) * 0.3] : start;
  const low = host.offsetWidth * 0.36;
  const small = Math.min(1, (host.offsetWidth * 0.5) / box.width);
  const at = (/** @type {Pt} */ [x, y], /** @type {number} */ size) =>
    `translate(${x - ground.left - box.width / 2}px, ${y - ground.top - box.height / 2}px) scale(${size})`;
  const whole = TAKE + FLY;
  const offset = TAKE / whole;
  const clock = /** @type {const} */ ({ duration: whole, fill: "forwards" });
  const held = load.animate(
    [
      { transform: at(start, 1), easing: "ease-in" },
      { transform: at([meet[0], meet[1] + (free ? low : 0)], small), offset, easing: EASE },
      { transform: at([goal[0], goal[1] + (free ? low : 0)], small) },
    ],
    clock,
  );
  runs = [held];
  if (free) {
    /** @type {(to: Pt) => Pt} */
    const by = (to) => [from[0] + to[0] - here[0], from[1] + to[1] - here[1]];
    runs.push(
      host.animate(
        [
          { transform: shift(from), easing: "ease-in" },
          { transform: shift(by(meet)), offset, easing: EASE },
          { transform: shift(by(goal)) },
        ],
        clock,
      ),
    );
    look(start);
    setTimeout(() => mine === trip && look(goal), TAKE);
  }
  try {
    await held.finished;
  } catch {
    return;
  }
  open(name, goal);
  load.classList.remove("is-out");
  if (free) goHome();
}

/** The mark goes home from wherever its trip left it. */
function goHome() {
  const from = off();
  for (const run of runs) run.cancel();
  runs = [];
  if (Math.hypot(...from) < 1) return;
  runs = [host.animate({ transform: [shift(from), "none"] }, { duration: HOME, easing: EASE })];
  look(middle(phone));
}

/** @param {Name} name @param {Pt} [at] it is there already: it opens at once */
function show(name, at) {
  now = name;
  if (name !== "code") turn = ORDER.indexOf(name);
  for (const el of things) el.setAttribute("aria-pressed", String(el.dataset.thing === name));
  phone.dataset.show = name;
  line.textContent = LINES[name];
  if (name === "link") {
    const more = Object.assign(document.createElement("a"), { href: MORE.href, textContent: MORE.text });
    line.append(". ", more);
  }
  if (name === "code" || at || still()) {
    trip++;
    load.classList.remove("is-out");
    goHome();
    if (name === "code") close();
    else open(name, at ?? middle(screen));
  } else void carry(name);
}
const next = () => /** @type {Name} */ (ORDER[(turn + 1) % ORDER.length]);

for (const el of things) {
  el.disabled = false;
  el.addEventListener("click", () => {
    const name = /** @type {Name} */ (el.dataset.thing);
    show(name === now ? "code" : name);
  });
}
phone.addEventListener("focusin", (e) => {
  if (e.target instanceof HTMLElement && e.target.matches(":focus-visible")) look(middle(e.target));
});
// Whoever does something first is not shown it.
for (const type of ["pointerdown", "keydown"])
  addEventListener(type, () => (touched = true), { once: true, capture: true });

/** Let go over the screen, or thrown there: what it carries opens where it is. It is looked for as long as a throw lasts. */
function landing() {
  const until = performance.now() + 900;
  const frame = () => {
    if (!away() || performance.now() > until) return;
    const [x, y] = middle(mark());
    const box = screen.getBoundingClientRect();
    if (x > box.left && x < box.right && y > box.top && y < box.bottom) return show(next(), [x, y]);
    requestAnimationFrame(frame);
  };
  frame();
}

// A tap is ours, a drag the mark's own (core/mascot.js): it hears of the press once it has moved.
/** @type {PointerEvent | null} */
let press = null;
host.addEventListener(
  "pointerdown",
  (e) => {
    if (!e.isTrusted || e.button || away()) return;
    e.stopPropagation();
    e.preventDefault();
    press = e;
  },
  true,
);
addEventListener("pointermove", (e) => {
  if (!press || e.pointerId !== press.pointerId) return;
  if (Math.hypot(e.clientX - press.clientX, e.clientY - press.clientY) < DRAG) return;
  const { pointerId, pointerType, clientX, clientY, buttons } = press;
  press = null;
  // On its way it is not caught: it carries something.
  if (runs.some((run) => run.playState === "running")) return;
  mark().dispatchEvent(
    new PointerEvent("pointerdown", {
      bubbles: true,
      cancelable: true,
      pointerId,
      pointerType,
      clientX,
      clientY,
      buttons,
    }),
  );
});
// Heard before the mark hears it, which lets go then.
addEventListener(
  "pointerup",
  () => {
    if (press) show(next());
    else if (host.querySelector(".is-held")) requestAnimationFrame(landing);
    press = null;
  },
  true,
);
addEventListener("pointercancel", () => (press = null));
// The page is laid out anew: everything stands where it belongs.
addEventListener("resize", () => {
  if (!runs.length) return;
  trip++;
  for (const run of runs) run.cancel();
  runs = [];
  load.classList.remove("is-out");
  if (now !== "code" && screen.lastElementChild !== view(now)) open(now, middle(screen));
});

void floatMark(host, { things: () => [{ el: phone }], changing: () => false });
// Once, by itself, so that whoever only looks sees what it does.
if (!still())
  setTimeout(() => {
    if (!touched && !document.hidden && now === "code") show("slides");
  }, FIRST);
