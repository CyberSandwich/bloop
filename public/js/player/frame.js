// The document inside the player's sandboxed iframe (public/x/player.html, opaque origin, no network). It takes the
// deck's bytes from the screen page once, converts and mounts them with the vendored PPTX2HTML, then answers commands
// with the player's state (seam: animated view; the parent end is core/animated.js). The parent is the only peer: a
// message is read only from `window.parent`, and the nonce this frame made ties every message to this document.
// Messages in: {t:"deck", nonce, bytes} once; {t:"go", nonce, seq, how:"play"|"seek", slide, step}.
// Messages out (each with nonce): hello; ready {slides, steps[], diagnostics}; state {seq, slide, step, steps, running,
// transition}; error. `step` is the groups completed with the one in flight counted, the unit core/steps.js speaks.

// The vendored unit's names as L3 serves them (`/x/`, hashed).
const CONVERTER = "/x/pptx2html-1eb0b518.js";
const PLAYER = "/x/pptx2html-1eb0b518.player.js";

/** How often a settling player is read, ms. */
const WATCH_MS = 50;
/** The player's own chrome and its notes: the screen's page owns controls. */
const HIDE = ".pp-ui,.pp-notes,.pp-progress,.pp-blank{display:none!important}";
/** Input the player would act on; the frame is inert, and these are dropped before the player sees them. */
const INPUTS = ["keydown", "keyup", "click", "contextmenu", "wheel", "touchstart", "touchend"];

/** @typedef {{slide: number, step: number, steps: number, running: boolean, transition: string | null}} PlayerState */
/** @typedef {{state(): PlayerState, next(): void, seek(slide: number, step: number): unknown, data: {slides: {timing?: {main: unknown[]} | null}[], show?: object}}} Player */

/** Tags a deck's slides can never carry into this document. */
const BARRED =
  "script,style,link,iframe,object,embed,base,meta,form,frame,frameset,animate,set,animateMotion,animateTransform,animateColor";
/** Attributes that fetch or navigate; a value that is not inline data or a fragment is dropped (the CSP is the second layer). */
const LOCATORS = ["src", "srcset", "poster", "href", "xlink:href", "action", "formaction", "data", "background"];
/** CSS that fetches by a function or rule this frame has no use for. */
const FETCHES = /@import|(?:image-set|cross-fade|image|element|src)\(/i;
const ESCAPE = /\\(?:([0-9a-f]{1,6})\s?|([^\n]))/gi;
const INLINE = /^(data:|blob:|#)/i;

/**
 * Whether CSS (a stylesheet or an attribute's value, escapes resolved) reaches for anything but inline data or a fragment.
 * @param {string} text
 */
export function reaches(text) {
  if (!/[(\\@]/.test(text)) return false;
  const css = text.replace(ESCAPE, (_, hex, ch) =>
    hex ? String.fromCodePoint(Math.min(Number.parseInt(hex, 16), 0x10ffff)) : ch,
  );
  if (FETCHES.test(css)) return true;
  for (const m of css.matchAll(/url\(\s*["']?\s*([^)"']*)/gi)) if (!INLINE.test((m[1] ?? "").trim())) return true;
  return false;
}

/**
 * The player's own clock and loop off, so a deck's auto-advance timers never start and the phone alone moves it.
 * @param {{show?: object}} data
 */
export function quiet(data) {
  data.show = { ...data.show, useTimings: false, loop: false };
}

/**
 * Takes from rendered slides everything that could run or reach out: barred tags, event handlers, and any locator that
 * is not inline data. A hyperlink to anywhere leaves nothing to follow.
 * @param {ParentNode} root
 */
export function scrub(root) {
  for (const el of root.querySelectorAll(BARRED)) el.remove();
  for (const el of root.querySelectorAll("*"))
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      if (name.startsWith("on") || reaches(attr.value) || (LOCATORS.includes(name) && !INLINE.test(attr.value.trim())))
        el.removeAttribute(attr.name);
    }
}

/** The pictures a browser draws as they are; every other kind takes the converter's own path. */
const PICTURE = /^image\/(?:png|jpeg|gif|webp)$/;
/** What a deck's pictures may come to in all, 512 MiB as for its unpacked parts. Written out: `/x/` serves no units.js. */
const PICTURES_MAX = 536_870_912;

/**
 * The converter's `mediaUrl`: a picture as an address of this document's own over its bytes, so none is spelled out as
 * text; "" hands any other kind back to the converter. Past `max` bytes in all it throws, and the deck stays on images.
 * The addresses end with the document.
 * @param {Window & typeof globalThis} win
 */
export function pictures(win, max = PICTURES_MAX) {
  /** @type {string[]} */
  const made = [];
  let left = max;
  win.addEventListener("pagehide", () => {
    for (const url of made.splice(0)) win.URL.revokeObjectURL(url);
  });
  return (
    /** @type {{id: string, mime: string}} */ media,
    /** @type {{bytes(id: string): Uint8Array<ArrayBuffer> | null}} */ store,
  ) => {
    const bytes = PICTURE.test(media.mime) ? store.bytes(media.id) : null;
    if (!bytes) return "";
    left -= bytes.length;
    if (left < 0) throw Error("pictures");
    const url = win.URL.createObjectURL(new win.Blob([bytes], { type: media.mime }));
    made.push(url);
    return url;
  };
}

/**
 * The browser's half: warm the converter and the player script before bytes arrive, then render and mount them. The
 * converter's own document (inline player, style tag) is never used: its parts are rendered and set in by DOM calls.
 * @param {Window & typeof globalThis} win
 */
export function browserMount(win) {
  const doc = win.document;
  /** @type {Promise<{loadPresentation: (b: Uint8Array, o: object) => any, renderSlides: (p: any, o: object) => {slides: string[], css: string, data: object}}> | null} */
  let module = null;
  const load = () => {
    // The converter's import is the warm start; the player script is preloaded in this document's cache partition.
    module ??= import(/* @vite-ignore */ CONVERTER);
    return module;
  };
  return {
    warm() {
      const link = doc.createElement("link");
      link.rel = "preload";
      link.as = "script";
      link.href = PLAYER;
      doc.head.append(link);
      load().catch(() => {});
    },
    /** @param {ArrayBuffer} bytes @returns {Promise<number>} the converter's diagnostics */
    async run(bytes) {
      const { loadPresentation, renderSlides } = await load();
      const pres = loadPresentation(new Uint8Array(bytes), {});
      const { slides, css, data } = renderSlides(pres, { mediaUrl: pictures(win) });
      if (reaches(css)) throw Error("css");
      quiet(/** @type {{show?: object}} */ (data));
      const style = doc.createElement("style");
      style.textContent = css;
      doc.head.append(style);
      // An inert document parses the slides' markup; only scrubbed nodes move into this one.
      const parsed = new DOMParser().parseFromString(`<body>${slides.join("\n")}`, "text/html");
      scrub(parsed);
      const deck = doc.createElement("div");
      deck.className = "pp-deck pp-deck";
      deck.setAttribute("data-width", String(Number(pres.width)));
      deck.setAttribute("data-height", String(Number(pres.height)));
      deck.append(...parsed.body.children);
      const json = doc.createElement("script");
      json.type = "application/json";
      json.id = "pp-data";
      json.textContent = JSON.stringify(data);
      doc.body.append(deck, json);
      // One player: the script starts it on finding the deck and its data.
      await new Promise((ok, no) => {
        const script = doc.createElement("script");
        script.src = PLAYER;
        script.onload = ok;
        script.onerror = () => no(Error("player"));
        doc.body.append(script);
      });
      if (!(/** @type {any} */ (win).pptxPlayer)) throw Error("player");
      return pres.diagnostics.list().length;
    },
  };
}

/**
 * Answers the parent for this window. `mount` is `browserMount(win)`'s shape.
 * @param {Window & typeof globalThis} win
 * @param {{warm(): void, run(bytes: ArrayBuffer): Promise<number>}} mount
 */
export function serve(win, mount) {
  const nonce = win.crypto.randomUUID();
  /** @type {Player | null} */
  let player = null;
  let taken = false;
  let watching = 0;
  const post = (/** @type {object} */ m) => win.parent.postMessage({ ...m, nonce }, "*");

  const state = (/** @type {number} */ seq) => {
    const s = /** @type {Player} */ (player).state();
    return {
      t: "state",
      seq,
      slide: s.slide,
      step: s.running && !s.transition ? s.step + 1 : s.step,
      steps: s.steps,
      running: s.running,
      transition: !!s.transition,
    };
  };
  // The player reports when a step ends only by being asked: read it until it settles, posting each change.
  const watch = (/** @type {number} */ seq) => {
    clearTimeout(watching);
    let last = JSON.stringify(state(seq));
    const tick = () => {
      const now = state(seq);
      const key = JSON.stringify(now);
      if (key !== last) post(now);
      last = key;
      if (now.running) watching = setTimeout(tick, WATCH_MS);
    };
    if (/** @type {Player} */ (player).state().running) watching = setTimeout(tick, WATCH_MS);
  };

  /** @param {any} m */
  const go = (m) => {
    const p = /** @type {Player} */ (player);
    if (m.how === "seek") p.seek(m.slide, m.step);
    else p.next();
    post(state(m.seq));
    watch(m.seq);
  };

  const int = (/** @type {unknown} */ v, /** @type {number} */ max) =>
    Number.isInteger(v) && /** @type {number} */ (v) >= 0 && /** @type {number} */ (v) <= max;

  /** @param {any} m */
  const run = async (m) => {
    const diagnostics = await mount.run(m.bytes);
    player = /** @type {Player} */ (/** @type {any} */ (win).pptxPlayer);
    post({
      t: "ready",
      slides: player.data.slides.length,
      steps: player.data.slides.map((s) => s.timing?.main.length ?? 0),
      diagnostics,
    });
  };

  win.addEventListener("message", (/** @type {MessageEvent} */ e) => {
    const m = e.data;
    if (e.source !== win.parent || !m || typeof m !== "object" || m.nonce !== nonce) return;
    if (m.t === "deck" && !taken && m.bytes instanceof ArrayBuffer) {
      taken = true;
      run(m).catch(() => post({ t: "error" }));
    } else if (
      m.t === "go" &&
      player &&
      int(m.seq, Number.MAX_SAFE_INTEGER) &&
      int(m.slide, player.data.slides.length - 1) &&
      int(m.step, 1000) &&
      (m.how === "play" || m.how === "seek")
    ) {
      try {
        go(m);
      } catch {
        post({ t: "error" });
      }
    }
  });
  win.addEventListener("error", () => post({ t: "error" }));
  win.addEventListener("unhandledrejection", () => post({ t: "error" }));
  for (const type of INPUTS)
    win.addEventListener(type, (e) => e.stopImmediatePropagation(), {
      capture: true,
    });
  const style = win.document.createElement("style");
  style.textContent = HIDE;
  win.document.head.append(style);
  mount.warm();
  post({ t: "hello" });
}

// Framed: a window that has a parent other than itself (a test imports this module without one).
const here = /** @type {any} */ (globalThis);
if (here.parent && here.parent !== here) serve(here, browserMount(here));
