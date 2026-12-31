// Two people, two browser contexts, one local Worker: the room screen shows a code, the phone approves a file, the
// screen shows it, the phone turns a page and revokes. Live, a signed-in owner goes from a photo to a clock and back in
// one session, with sockets and again with none. Any script error on either page fails the run.
//   node test/browser/pair.mjs      (an installed Chrome, or CHROME=/path/to/it; no packages; exit 0 is a pass)
// It starts its own Worker (values from .dev.vars.example, fresh state) and headless Chrome, and stops both.
// With SHOTS=folder a failed run leaves a picture of each open page there.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { LIMIT_MS, startChrome, startWorker, stop } from "./launch.mjs";
import { CLOCK, COOKIE, owner, put } from "./owner.mjs";
import { createTrail } from "./trail.mjs";

/** The whole run, shorter than the job's own limit (ci.yml), which would end it without a word. */
const RUN_MS = 6 * 60_000;
/** Between two presses of one person: the phone drops one on a new button this soon after another (core/double-tap.js). */
const PRESS_MS = 700;

/** Script errors and unhandled rejections from any page. @type {string[]} */
const errors = [];
const trail = createTrail();
let step = "start";
/** The person behind each DevTools session. @type {Map<string, string>} */
const names = new Map();
/** Takes each person's picture. @type {Map<string, () => Promise<{data: string}>>} */
const cameras = new Map();
/** Who has read the screen's state over plain requests, as a page with no socket does. @type {Set<string>} */
const polled = new Set();
/** The browser contexts of the round under way. @type {string[]} */
const contexts = [];

/** @param {string} session @param {string} method @param {any} params */
function heard(session, method, params) {
  const name = names.get(session) ?? "";
  if (method === "Network.responseReceived" && new URL(params.response.url).pathname === "/api/screen/state")
    polled.add(name);
  if (method !== "Runtime.exceptionThrown") return trail.event(name, method, params);
  const { text, exception, url } = params.exceptionDetails;
  errors.push(`${name}: ${text} ${exception?.description ?? ""} ${url ?? ""}`);
}

/** One person: a browser context of their own (no shared storage) with one page.
 * @param {Awaited<ReturnType<typeof startChrome>>} chrome @param {string} name
 * @param {{width: number, height: number, mobile: boolean}} size */
async function person(chrome, name, size) {
  const { browserContextId } = await chrome.send("Target.createBrowserContext");
  contexts.push(browserContextId);
  const { targetId } = await chrome.send("Target.createTarget", { url: "about:blank", browserContextId });
  const { sessionId } = await chrome.send("Target.attachToTarget", { targetId, flatten: true });
  names.set(sessionId, name);
  const send = (/** @type {string} */ method, /** @type {object} */ params = {}) =>
    chrome.send(method, params, sessionId);
  cameras.set(name, () => send("Page.captureScreenshot", { format: "png" }));
  let pressed = 0;
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Emulation.setDeviceMetricsOverride", { ...size, deviceScaleFactor: 1 });
  if (size.mobile) await send("Emulation.setTouchEmulationEnabled", { enabled: true });

  /** The value of `expression` in the page once it is truthy. @param {string} what @param {string} expression */
  async function until(what, expression) {
    step = `${name}: ${what}`;
    const end = Date.now() + LIMIT_MS;
    for (;;) {
      if (errors.length) throw new Error("a page threw");
      // A navigation under way destroys the context: ask again.
      const answer = await send("Runtime.evaluate", { expression, returnByValue: true }).catch(() => null);
      const value = answer?.result?.value;
      if (value) return value;
      if (Date.now() > end) {
        const seen = await send("Runtime.evaluate", { expression: "location.href + '\\n' + document.body.innerText" });
        throw new Error(`never happened; the page: ${String(seen.result.value).slice(0, 600)}`);
      }
      await pause(50);
    }
  }

  return {
    until,
    async polls() {
      step = `${name}: polls`;
      for (const end = Date.now() + LIMIT_MS; !polled.has(name); await pause(50))
        if (Date.now() > end) throw new Error("it never did");
    },
    /** @param {string} url */
    open: (url) => send("Page.navigate", { url }),
    /** Signed in from here on. Asked of the browser: a page's own session refuses a context. @param {string} origin
     * @param {string} value */
    signIn: (origin, value) =>
      chrome.send("Storage.setCookies", {
        browserContextId,
        cookies: [{ name: COOKIE, value, url: origin, path: "/", secure: true, httpOnly: true }],
      }),
    /** A network that lets no socket through: each one goes to a port where nothing listens. */
    noSockets: () =>
      send("Page.addScriptToEvaluateOnNewDocument", {
        source: `window.WebSocket = class extends WebSocket { constructor() { super("ws://localhost:9"); } };`,
      }),
    /** A real click at the element's middle, once it is there, enabled and on top. @param {string} selector */
    async click(selector) {
      await pause(Math.max(0, pressed + PRESS_MS - Date.now()));
      const at = await until(
        `click ${selector}`,
        `(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el || el.disabled || el.getAttribute("aria-disabled") === "true") return null;
          el.scrollIntoView({ block: "nearest" });
          const box = el.getBoundingClientRect();
          const x = box.left + box.width / 2, y = box.top + box.height / 2;
          return el.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
        })()`,
      );
      for (const type of ["mousePressed", "mouseReleased"])
        await send("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 });
      pressed = Date.now();
      trail.note(name, `pressed ${selector} at ${Math.round(at.x)}, ${Math.round(at.y)}`);
    },
  };
}

/** A picture the screen's stage has drawn (not the loader's stand-in) whose address holds `part`. */
const drawn = (/** @type {string} */ part) =>
  `[...document.querySelectorAll("#frame img")].some((i) => !i.closest(".stand-in") && i.checkVisibility() &&
    i.complete && i.naturalWidth > 0 && i.currentSrc.includes(${JSON.stringify(part)}))`;

/** The live photo: script draws its bytes on a canvas (viewer-media.js), so one with a painted middle, not just its size. */
const PHOTO = `[...document.querySelectorAll("#frame canvas")].some((c) => c.checkVisibility() &&
    c.getContext("2d").getImageData(c.width / 2, c.height / 2, 1, 1).data[3] === 255)`;

/** What a clock on this page reads, or "" with none on show. @param {string} within */
const reading = (within) =>
  `([...document.querySelectorAll(${JSON.stringify(`${within} .mod-figure`)})].find((t) => t.checkVisibility())?.textContent ?? "")`;

/** A row of the session's list: by the item's id, or once the page knows that the file is the owner's, by the library's. @param {string} item @param {string} file */
const row = (item, file) => `#list .fm-row:is([data-id="${item}"], [data-id="${file}"]) .row-text`;

/**
 * @param {Awaited<ReturnType<typeof startChrome>>} chrome @param {string} origin
 * @param {{sid: string, photo: string, clock: string, sockets: boolean} | null} live the signed-in owner and what they show; null: the demo
 */
async function handover(chrome, origin, live) {
  const mode = !live ? "demo" : live.sockets ? "live" : "socketless";
  const screen = await person(chrome, `${mode} screen`, { width: 1280, height: 800, mobile: false });
  const phone = await person(chrome, `${mode} phone`, { width: 390, height: 844, mobile: true });
  if (live) await phone.signIn(origin, live.sid);
  if (live && !live.sockets) await Promise.all([screen.noSockets(), phone.noSockets()]);
  await screen.open(`${origin}/s${live ? "" : "?mode=demo"}`);
  const code = await screen.until(
    "shows a code",
    `document.querySelector("#typed-code")?.textContent.replace(/[^0-9a-z]/gi, "")`,
  );
  // With no socket the screen first says that it can draw a module when it polls, some seconds after it opened. Presented
  // sooner, one is refused with "Reload the Screen", and the same press works a moment later.
  if (live && !live.sockets) await screen.polls();
  await phone.open(`${origin}/a?c=${code}`);

  // The code alone pairs them. A live phone then ticks what to show, in the owner's own library: nothing is ticked for it.
  if (live)
    for (const id of [live.photo, live.clock]) await phone.click(`#list .fm-row[data-id="${id}"] [data-act="pic"]`);
  await phone.click('[data-action="approve"]');
  // Live: the photo's own bytes through its link. Demo: the deck's first page.
  await screen.until("shows the file", live ? PHOTO : drawn("demo-slide-1."));

  if (live) {
    // From the photo to the clock and back, in one session, by its list under the name.
    await phone.click(".fm-large-name");
    await phone.click(row("i2", live.clock));
    await screen.until("shows the clock, stopped", `${reading("#frame")} === "5:00"`);
    await phone.click(".module-bar [data-often]");
    await screen.until("runs the clock", `!["", "5:00"].includes(${reading("#frame")})`);
    await phone.until("runs it too", `!["", "5:00"].includes(${reading(".module-remote")})`);
    await phone.click(".fm-large-name");
    await phone.click(row("i1", live.photo));
    await screen.until("shows the photo again", `${reading("#frame")} === "" && ${PHOTO}`);
  } else {
    // The slide's right half.
    await phone.click(".fm-large .fm-flip.next");
    await screen.until("shows the next page", drawn("demo-slide-2."));
  }

  await phone.click('[data-action="end"]');
  await phone.click('[data-feature="ask-go"]');
  await phone.until("says it ended", `document.querySelector("#title")?.textContent === "Session Ended"`);
  await screen.until(
    "no longer shows the file",
    `document.querySelector("#heading")?.textContent === "Session Ended" && !document.querySelector("#frame :is(img, canvas)")`,
  );
}

/** A picture of each page into `folder`; a page that does not answer is left out. @param {string} folder */
async function pictures(folder) {
  mkdirSync(folder, { recursive: true });
  for (const [name, take] of cameras) {
    const shot = await Promise.race([take().catch(() => null), pause(5000, null)]);
    if (shot) writeFileSync(join(folder, `${name.replace(" ", "-")}.png`), Buffer.from(shot.data, "base64"));
  }
}

async function run() {
  const { sid, sql } = owner();
  const origin = await startWorker({}, { FILE_SOURCE: "library" }, sql);
  const picture = new URL("../../src/worker/seams/file-source/demo-files/demo-horizontal.jpg", import.meta.url);
  // What is ticked goes up in the phone's order, newest first (phone/choose.js): the photo last, so it is what opens.
  const clock = await put(origin, sid, "Clock.bloop", new TextEncoder().encode(CLOCK));
  const photo = await put(origin, sid, "Photo.jpg", readFileSync(picture));
  const chrome = await startChrome(heard);
  console.log((await chrome.send("Browser.getVersion")).product);
  // Each round runs, also after a failed one, so one run tells all that is wrong.
  const failed = [];
  for (const live of [{ sid, photo, clock, sockets: true }, { sid, photo, clock, sockets: false }, null]) {
    try {
      await handover(chrome, origin, live);
      if (errors.length) throw new Error("a page threw");
    } catch (e) {
      failed.push(step);
      await tell(e);
    }
    // Nothing of this round's pages is heard in the next.
    for (const browserContextId of contexts.splice(0))
      await chrome.send("Target.disposeBrowserContext", { browserContextId });
    cameras.clear();
    names.clear();
    errors.length = 0;
  }
  if (failed.length) throw new Error(`${failed.length} of 3 rounds failed: ${failed.join("; ")}`);
}

/** What went wrong at the step under way, with what the pages did before it and their pictures. @param {unknown} e */
async function tell(e) {
  console.error(`browser test: failed at "${step}": ${e instanceof Error ? e.message : e}`);
  for (const error of errors) console.error(error);
  console.error(trail.text());
  if (process.env.SHOTS) await pictures(process.env.SHOTS);
}

const began = Date.now();
try {
  const late = pause(RUN_MS, null, { ref: false }).then(() => {
    throw new Error(`not done after ${RUN_MS / 60_000} minutes`);
  });
  await Promise.race([run(), late]);
  console.log(`browser test: passed in ${Math.round((Date.now() - began) / 1000)} s`);
} catch (e) {
  // A round tells its own failure as it happens; what is left is the start, or a run that took too long.
  if (cameras.size || step === "start") await tell(e);
  else console.error(`browser test: ${e instanceof Error ? e.message : e}`);
  process.exitCode = 1;
} finally {
  stop();
}
