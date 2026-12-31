// /about: the mark and what it says, both lazy, and how much of it this device gets. The page is whole without this.

const el = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
const [says, words, host] = [el("says"), el("words"), el("mascot")];

// In a small window the words scroll (about.css), and then the keyboard can reach them.
new ResizeObserver(() => {
  if (words.scrollHeight > words.clientHeight + 1) words.tabIndex = 0;
  else words.removeAttribute("tabindex");
}).observe(words);

// A device that shows it cannot keep up gets the same page still: asked to save data or unable to cut the bubble, a plain
// card; five late frames (over 40 ms) in the first second of motion, no blur and no typing.
const plain = () => says.classList.add("is-still");
function watch() {
  let [late, from, last] = [0, 0, 0];
  requestAnimationFrame(function frame(now) {
    if (last && now - last > 40) late += 1;
    from ||= now;
    last = now;
    if (late >= 5) {
      document.documentElement.classList.add("is-slow");
      // A tap on the bubble shows the rest.
      says.click();
    } else if (now - from < 1000) requestAnimationFrame(frame);
  });
}

const saving = /** @type {{ connection?: { saveData?: boolean } }} */ (navigator).connection?.saveData;
const free = { things: () => [], changing: () => false };
/** @returns {Promise<unknown>} */
const float = () => import("./core/mark.js").then((m) => m.floatMark(host, free)).catch(() => {});
// Saving data: the mark's picture (about.css) in place of the mark.
if (saving) host.classList.add("has-tried");
const afloat = saving ? null : float();

if (saving || !CSS.supports("clip-path", 'path("M0 0Z")')) plain();
else
  import("./about-bubble.js").then(({ followMark, talk }) => {
    // On a slow line the words are there by now (about.css, `said`): shown, they stay, and are not typed.
    const shown = getComputedStyle(el("title")).visibility === "visible";
    const mark = followMark(says, host);
    if (!shown) talk(says, mark);
    // The frames are counted once the mark moves too.
    afloat?.then(watch);
  }, plain);
