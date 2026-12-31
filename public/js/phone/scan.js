// Scan Code: the card's live picture and what a code that was read leads to. Lazy, asked for by the tap (phone/ends.js).
/** @import {PhonePage} from "../types.js" */
import { didntLoad } from "../core/did-not-load.js";
import { fold, timing } from "../core/motion.js";
import { still } from "../core/still.js";
import { toast, untoast } from "../core/toast.js";
import { keepClear } from "../core/toast-place.js";
import { pastedCode } from "../core/typed.js";
import { byId, el, focusTitle } from "../core/ui.js";
import { pairCode } from "../shared/codes.js";
import { openCamera } from "./camera.js";

/** One object, so that any number of wrong codes is one toast (core/toast.js). */
const NOT_OURS = /** @type {const} */ ({ title: "Not a Bloop Code", body: "", tone: "warning" });
/** A wrong code still in view is not told again until it has been out of view this long. */
const AWAY_MS = 3000;

/**
 * The pairing code in a scanned text that is an address of ours and nothing more, in capitals or small: /a?c=CODE or
 * /A/CODE; null for all else. A pasted text may be a sentence (core/typed.js), a code on a wall may not.
 * @param {string} text only ever read, never opened or shown @param {string} origin the page's own
 */
export function scannedCode(text, origin) {
  const site = [origin, "https://bloop.here"].find((it) => text.slice(0, it.length).toLowerCase() === it.toLowerCase());
  if (!site || !/^\/a(?:\?c=|\/)[a-z\d]{6}$/i.test(text.slice(site.length))) return null;
  return pairCode(pastedCode(text.toLowerCase(), new URL(site).host) ?? "");
}

/** The picture's box, while it is on the card or on its way out. @type {{box: HTMLElement, video: HTMLVideoElement} | null} */
let view = null;
/** Its motion. @type {ReturnType<typeof fold> | null} */
let run = null;
let turns = 0;

function drawn() {
  const video = el("video", { playsinline: "", muted: "", "aria-label": "Camera" });
  // The attribute alone mutes no video made by a script.
  video.muted = true;
  const box = el("div", { class: "scan" }, [el("div", { class: "skel" }, [video])]);
  byId("flow").after(box);
  return { box, video };
}

/** The picture opens or folds away on the card; asked again on the way, it turns back from where it is. @param {boolean} on @param {() => void} change what else the card shows */
function turn(on, change) {
  const main = byId("main");
  const from = main.getBoundingClientRect();
  const turned = ++turns;
  const old = view;
  view ??= drawn();
  change();
  const { box } = view;
  // Beside the words (css/scan.css) the card itself grows: the words stay as they are.
  const beside = getComputedStyle(main).display === "grid";
  const gone = () => {
    if (turned !== turns) return;
    run?.cancel();
    run = null;
    if (on) return;
    box.remove();
    view = null;
  };
  if (beside) {
    run?.cancel();
    run = null;
    if (!on) gone();
    const to = main.getBoundingClientRect();
    if (!still())
      main.animate(
        {
          width: [`${from.width}px`, `${to.width}px`],
          height: [`${from.height}px`, `${to.height}px`],
          overflow: "clip",
        },
        timing("--dur-pop", "--ease-fold"),
      );
    return;
  }
  let done;
  if (run && old) done = run.turn();
  else {
    run = fold([box], on);
    done = run.done;
  }
  done.then(gone, gone);
}

/**
 * The card looks for a code until it reads one of ours or is told to stop.
 * @param {PhonePage} c @param {{render: () => void, scanned: (code: string) => void}} page
 * @returns {() => void} Cancel
 */
export function scan(c, { render, scanned }) {
  const over = new AbortController();
  /** The wrong code last seen, and when. */
  let wrong = "";
  let at = 0;

  /** The camera is off before anything else happens. @param {PhonePage["camera"]} state */
  function close(state) {
    if (over.signal.aborted) return;
    over.abort();
    byId("flow").removeAttribute("data-toast");
    camera.stop();
    untoast(NOT_OURS);
    turn(false, () => {
      c.camera = state;
      render();
    });
  }
  const cancel = () => {
    close("there");
    focus("scan");
  };
  const focus = (/** @type {string} */ id) =>
    /** @type {HTMLElement | null} */ (byId("actions").querySelector(`[data-action="${id}"]`))?.focus();

  turn(true, () => {
    c.camera = "on";
    render();
  });
  focus("scan-stop");
  // A toast keeps off Cancel and the picture: with no room beside the card it takes the words' place, as on /code.
  byId("flow").setAttribute("data-toast", "give");
  keepClear(byId("main"), null, over.signal);
  const camera = openCamera({
    video: /** @type {NonNullable<typeof view>} */ (view).video,
    texts(texts) {
      const code = texts.map((text) => scannedCode(text, location.origin)).find(Boolean);
      if (code) {
        close("there");
        return scanned(code);
      }
      const [text = ""] = texts;
      const now = Date.now();
      if (text !== wrong || now - at > AWAY_MS) toast(NOT_OURS);
      [wrong, at] = [text, now];
    },
    failed(why) {
      close(why === "unread" ? "there" : why);
      if (why === "unread") toast(didntLoad("Scan Code"));
      else focusTitle(byId("title"));
    },
  });
  addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      cancel();
    },
    { signal: over.signal },
  );
  return cancel;
}
