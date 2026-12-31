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

/** Script errors and unhandled rejections from any page. @type {string[]} */
const errors = [];
const trail = createTrail();
let step = "start";
/** The person behind each DevTools session. @type {Map<string, string>} */
const names = new Map();
/** Takes each person's picture. @type {Map<string, () => Promise<{data: string}>>} */
const cameras = new Map();

/** @param {string} session @param {string} method @param {any} params */
function heard(session, method, params) {
  const name = names.get(session) ?? "";
  if (method !== "Runtime.exceptionThrown") return trail.event(name, method, params);
  const { text, exception, url } = params.exceptionDetails;
  errors.push(`${name}: ${text} ${exception?.description ?? ""} ${url ?? ""}`);
}

/** One person: a browser context of their own (no shared storage) with one page.
 * @param {Awaited<ReturnType<typeof startChrome>>} chrome @param {string} name
 * @param {{width: number, height: number, mobile: boolean}} size */
async function person(chrome, name, size) {
  const { browserContextId } = await chrome.send("Target.createBrowserContext");
  const { targetId } = await chrome.send("Target.createTarget", { url: "about:blank", browserContextId });
  const { sessionId } = await chrome.send("Target.attachToTarget", { targetId, flatten: true });
  names.set(sessionId, name);
  const send = (/** @type {string} */ method, /** @type {object} */ params = {}) =>
    chrome.send(method, params, sessionId);
  cameras.set(name, () => send("Page.captureScreenshot", { format: "png" }));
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
    /** @param {string} url */
    open: (url) => send("Page.navigate", { url }),
    /** Signed in from here on. @param {string} origin @param {string} value */
    signIn: (origin, value) =>
      send("Storage.setCookies", {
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
  const photo = await put(origin, sid, "Photo.jpg", readFileSync(picture));
  const clock = await put(origin, sid, "Clock.bloop", new TextEncoder().encode(CLOCK));
  const chrome = await startChrome(heard);
  console.log((await chrome.send("Browser.getVersion")).product);
  for (const sockets of [true, false]) await handover(chrome, origin, { sid, photo, clock, sockets });
  await handover(chrome, origin, null);
  if (errors.length) throw new Error("a page threw");
}

const began = Date.now();
try {
  const late = pause(RUN_MS, null, { ref: false }).then(() => {
    throw new Error(`not done after ${RUN_MS / 60_000} minutes`);
  });
  await Promise.race([run(), late]);
  console.log(`browser test: passed in ${Math.round((Date.now() - began) / 1000)} s`);
} catch (e) {
  console.error(`browser test: failed at "${step}": ${e instanceof Error ? e.message : e}`);
  for (const error of errors) console.error(error);
  console.error(trail.text());
  if (process.env.SHOTS) await pictures(process.env.SHOTS);
  process.exitCode = 1;
} finally {
  stop();
}
