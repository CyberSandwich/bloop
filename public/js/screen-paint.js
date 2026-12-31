// What the room screen shows: the page's state read once into facts, the facts painted into the DOM, and the timers
// each state sets (the next code, the end of Session Ended, the recovery from an error).
/** @import {ScreenStateKey, ScreenView} from "../../src/shared/protocol.ts" */
/** @import {ScreenControl, ScreenLauncher} from "./types.js" */
import { retryIn } from "./core/channel.js";
import { screenCopy } from "./core/copy-screen.js";
import { itemName } from "./core/item-name.js";
import { firstFile, hasPdf, opensApart, opensByHand, screenKey } from "./core/states.js";
import { refOf } from "./core/store.js";
import { CODE_GRACE_MS, ENDED_QR_RETURN_MS, ENDED_SKIP_GRACE_MS, ERROR_RECOVER_MS } from "./core/timing.js";
import { focusTitle, lostFocus, setText, show } from "./core/ui.js";
import { drawCode, dropCode } from "./screen-code.js";
import { fitQr } from "./screen-qr.js";
import { after, buttons, cancel, DEMO, dom, ending, reportLink, s, serverNow } from "./screen-state.js";
import { clockLabel } from "./shared/date.js";
import { IN_SESSION, SHOWS_END_TIME } from "./shared/session.js";
import { staged } from "./shared/stage.js";

const MODE = {
  waiting: "waiting",
  demo_open: "viewer",
  resting: "resting",
  ended: "ended",
};
/** The number a claim of an older build still waits on; its server sends one for every claim. */
const numberOf = (/** @type {ScreenView | null} */ v) => (v?.confirmed === false ? v.match : null);
/** States that are one scene to who watches: the next comes in place, with no motion. Any other key is its own. */
const SCENE = { choosing: "scanned", files_waiting: "scanned", approved: "opening", open: "opening" };

/**
 * What draws a dead end (core/message.js, its sheets) and the network failures' words, asked for as the screen starts: once it is offline
 * they could not come. Until then, and if they never do, a plain heading and line. @type {(typeof import("./core/message.js") & typeof import("./core/net-states.js")) | null}
 */
let ends = null;
let endsAsked = false;
/** The mark beside a card (screen-mark.js), loaded with the first. @type {Promise<typeof import("./screen-mark.js") | null> | null} */
let mark = null;
let marked = false;

export const keyNow = () =>
  screenKey({
    view: s.view,
    link: s.link,
    errored: s.errored,
    limited: s.limited,
  });

export function requestCode() {
  s.channel?.send({ t: "code.next" });
}

/**
 * @param {{viewer: ReturnType<typeof import("./viewer-lazy.js").createLazyViewer>, launcher: ScreenLauncher}} deps
 */
export function createPaint({ viewer, launcher }) {
  /** In a session whose item is not in the viewer, the item meant: the viewer still holds the one before it. */
  const apart = () =>
    s.view && keyNow() !== "demo_open" && IN_SESSION.includes(s.view.state) ? staged(s.view.items, s.view.shown) : null;
  /** The item meant, as the launcher's mint targets it; none before the viewer has held one. */
  const target = () => {
    const item = apart();
    if (!viewer.item()) return undefined;
    return item && s.view ? s.view.items.indexOf(item) : viewer.at();
  };
  /** The last view the server was told is shown, its item opened apart. @type {ScreenView | null} */
  let told = null;

  /** The phone's turn went to an item that opened apart: with it open, the phone need not wait (`awaits`). */
  function tell(/** @type {ScreenView} */ view) {
    if (view === told || view.state !== "open" || !view.openMode || launcher.needsClick()) return;
    // By the socket alone: a report would name what the viewer holds.
    if (opensApart(view, staged(view.items, view.shown)) && s.channel?.send({ t: "seen", base: view.v })) told = view;
  }
  /** When the code that `rotate` replaces runs out, 0 with none; null while the screen does not wait. @type {number | null} */
  let runsOut = null;

  function warm() {
    if (endsAsked) return;
    endsAsked = true;
    const sheets = import("./core/sheet.js").then(({ styled }) =>
      Promise.all(["/css/message.css", "/css/message-wall.css"].map(styled)),
    );
    Promise.all([import("./core/message.js"), import("./core/net-states.js"), sheets]).then(
      ([part, net]) => {
        ends = { ...part, ...net };
        if (s.scene !== null) render();
      },
      () => (endsAsked = false),
    );
  }

  function render() {
    const key = keyNow();
    const f = read(key);
    // Connected is one card from the claim until a file stands on the page: it comes in once, and its words change.
    const scene = f.rests ? "scanned" : (SCENE[/** @type {keyof typeof SCENE} */ (key)] ?? key);
    const changed = s.scene !== null && scene !== s.scene;
    s.scene = scene;
    paint(f);
    if (!changed) return;
    dom.pane.classList.remove("enter");
    void dom.pane.offsetWidth;
    dom.pane.classList.add("enter");
  }

  /**
   * Everything paint reads of the page's state, taken once, so paint itself reads no module state but the code drawn.
   * The viewer is brought up to date first: it holds the item on the stage.
   * @param {ScreenStateKey} key
   */
  function read(key) {
    const view = s.view;
    const parks = key !== "demo_open" && !!view && IN_SESSION.includes(view.state);
    if (key === "demo_open") viewer.render(view);
    else if (!parks) viewer.render(null);
    const item = apart() ?? viewer.item() ?? firstFile(view?.items ?? []);
    const rests = key === "demo_open" && viewer.rests();
    return {
      key,
      view,
      parks,
      item,
      // A spent mint budget hides the item's fallbacks: another click could only be refused.
      mintable: !launcher.spent(target()),
      rests,
      facts: {
        match: numberOf(view),
        file: item ? itemName(item) : null,
        endsAt: SHOWS_END_TIME && view?.endsAt ? clockLabel(view.endsAt) : null,
        waiting: rests ? (view?.items.length ?? 0) : (view?.stagedCount ?? 0),
        demo: DEMO,
        openMode: view?.openMode ?? null,
        click: launcher.needsClick(),
        endLine: ending.line,
        left: ending.left,
        errored: s.errored,
        inSession: !!view?.endsAt && view.state !== "ended",
        host: location.host,
      },
    };
  }

  /** @param {ReturnType<typeof read>} f */
  function paint(f) {
    const { view: v, item, facts } = f;
    /** @type {ScreenStateKey | "resting"} */
    const key = f.rests ? "resting" : f.key;
    const copy = screenCopy(key, facts);
    if (ends && (key === "service_down" || key === "network_blocked")) Object.assign(copy, ends.screenNet(key, facts));
    ends?.message(dom.pane, copy.face, undefined, "");
    if (copy.face) warm();

    if (f.parks) viewer.park(copy.heading);
    if (f.parks && v?.awaits) tell(v);
    const changed = dom.heading.textContent !== copy.heading;
    setText(dom.heading, copy.heading);
    // An unregistered room has no name: no empty heading for assistive tech to meet.
    show(dom.heading, !!copy.heading);
    setText(dom.line, copy.line);
    if (copy.named) ends?.nameLine(dom.line, copy.named);
    dom.stage.setAttribute("role", copy.alert ? "alert" : "status");
    dom.stage.setAttribute("aria-live", copy.alert ? "assertive" : "polite");

    const number = facts.match;
    // In the code's own card.
    const mode = number ? "pick" : (MODE[/** @type {keyof typeof MODE} */ (key)] ?? "busy");
    dom.main.dataset.mode = mode;
    // While a file opens or is open the room is the file's.
    marked = key === "resting" || (!!copy.face && !copy.controls.includes("end"));
    if (marked) mark ??= import("./screen-mark.js").catch(() => (mark = null));
    // As it is once loaded: the phone may have presented meanwhile.
    mark?.then((m) => m?.beside(dom.pane, marked));
    const code = v?.code && mode === "waiting" && v.code.expiresAt > serverNow() ? v.code : null;
    if (code) drawCode(code);
    // Out of waiting the code is dead: kept, it would stand beside the blank QR on the way back.
    else dropCode();
    dom.qrPanel.classList.toggle("is-empty", s.shown === null);
    setText(dom.matchEl, number ?? "");
    show(dom.matchEl, !!number);
    setText(dom.wayTitle, number ? "Tap on Your Phone" : "Scan to Present");

    const has = (/** @type {ScreenControl} */ c) => copy.controls.includes(c);
    // Waiting or refreshing is all a busy room screen can do: Back would leave the lectern on the home page.
    show(
      buttons.back,
      !has("start_over") &&
        !has("end") &&
        !["ended", "offline", "service_down", "network_blocked", "rate_limited"].includes(key),
    );
    show(buttons.start_over, has("start_over"));
    show(buttons.home, has("end") && !marked);
    show(buttons.end, has("end"));
    show(buttons.here, has("here") && !!code);
    if (code) buttons.here.setAttribute("href", `/a?c=${code.code}`);
    show(buttons.get_started, has("get_started"));
    document.body.classList.add("is-ready");
    const viewing = key === "demo_open";
    const opens = has("open") || facts.click || (viewing && f.mintable && opensByHand(s.view, item));
    show(buttons.open, opens);
    // The viewer's Download is the item's; a click before the first fetch opens the session waits for it (screen-boot.js).
    const download = viewing ? item?.kind === "file" : has("download");
    show(buttons.download, f.mintable && download);
    show(dom.dlNote, !facts.demo && f.mintable && download);
    // Until PowerPoint has failed, Download is the way out beside the launch.
    const instead = !viewing && key !== "open_fallback";
    setText(buttons.download, instead ? "Download It Instead" : "Download");
    // Not presented, the file stands on this page as in the account's view of it, with its name (viewer-bar.js).
    const waits = viewing && viewer.waits();
    show(buttons.present, waits);
    // One primary per bar: Open or Present leads; Download takes it only where the file did not open.
    const lead = opens || instead || waits;
    buttons.download.classList.toggle("secondary", lead);
    buttons.download.classList.toggle("primary", !lead);
    show(buttons.pdf, f.mintable && has("pdf") && hasPdf(v));
    // Whatever is on stage in a live viewer, never the demo's; the server says what it was, by the id. The bar is hidden while presenting.
    show(reportLink, f.key === "demo_open" && !facts.demo && !!s.sid && !!item);
    if (s.sid) reportLink.setAttribute("href", `/report?s=${refOf(s.sid)}&on=${v?.approvedAt}.${item?.id}`);
    // With no heading (an unregistered room) there is no title to land on; the stage's live region announces the line.
    if (changed && copy.heading && lostFocus()) focusTitle(dom.heading);
    fitQr();
    schedule(f.key);
  }

  function schedule(/** @type {ScreenStateKey} */ key) {
    const v = s.view;
    if (key === "waiting" && v) {
      const at = v.code?.expiresAt ?? 0;
      // A repaint over the same code leaves the asks as they run.
      if (at !== runsOut) {
        runsOut = at;
        after("rotate", at - CODE_GRACE_MS - serverNow(), rotate);
        after("expire", at - serverNow(), render);
      }
    } else {
      runsOut = null;
      cancel("rotate");
    }

    if (key === "ended") after("ended", ending.hold - (Date.now() - ending.since), leaveEnded);
    else cancel("ended");

    if (key === "error") after("error", ERROR_RECOVER_MS, recover);
    else cancel("error");
  }

  // Asks until a view brings another code. From the third wait on: the server takes six asks a minute.
  function rotate(tries = 3) {
    // Nobody sees the code of a hidden tab, so it stops asking (PAIR-09) and asks as it shows again.
    if (document.hidden) {
      const at = runsOut;
      return document.addEventListener("visibilitychange", () => at === runsOut && rotate(), { once: true });
    }
    requestCode();
    after("rotate", retryIn(tries), () => rotate(tries + 1));
    render();
  }

  // A refusal (rate_limited) changes no view, so the timer asks again after each floor until the screen leaves ended.
  function leaveEnded() {
    const since = Date.now() - ending.asked;
    if (since < ENDED_QR_RETURN_MS) return after("ended", ENDED_QR_RETURN_MS - since, leaveEnded);
    ending.asked = Date.now();
    requestCode();
    after("ended", ENDED_QR_RETURN_MS, leaveEnded);
  }

  function recover() {
    s.errored = false;
    render();
    s.channel?.refresh();
  }

  // A tap anywhere but a link, or Enter, cuts Session Ended to the server's floor (design.md section 7, Ended).
  function skipEnded() {
    if (keyNow() !== "ended" || Date.now() - ending.since < ENDED_SKIP_GRACE_MS) return;
    // The line under the title stays what the end set: a tap only shortens the hold.
    ending.hold = ENDED_QR_RETURN_MS;
    render();
  }

  return { render, warm, skipEnded, target };
}
