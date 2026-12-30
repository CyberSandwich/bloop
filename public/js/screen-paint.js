// What the room screen shows: the page's state read once into facts, the facts painted into the DOM, and the timers
// each state sets (the next code, the end of Session Ended, the recovery from an error).
/** @import {ScreenStateKey} from "../../src/shared/protocol.ts" */
/** @import {ScreenControl, ScreenLauncher} from "./types.js" */
import { retryIn } from "./core/channel.js";
import { screenCopy } from "./core/copy-screen.js";
import { itemName } from "./core/item-name.js";
import { firstFile, hasPdf, screenKey } from "./core/states.js";
import { refOf } from "./core/store.js";
import { CODE_GRACE_MS, ENDED_QR_RETURN_MS, ENDED_SKIP_GRACE_MS, ERROR_RECOVER_MS } from "./core/timing.js";
import { focusTitle, lostFocus, setText, show } from "./core/ui.js";
import { drawCode, dropCode, updateCount } from "./screen-code.js";
import { fitQr } from "./screen-qr.js";
import { after, buttons, cancel, DEMO, dom, ending, reportLink, s, serverNow } from "./screen-state.js";
import { clockLabel } from "./shared/date.js";
import { IN_SESSION } from "./shared/session.js";

const MODE = {
  waiting: "waiting",
  scanned: "scanned",
  choosing: "scanned",
  files_waiting: "scanned",
  demo_open: "viewer",
  ended: "ended",
};

/**
 * What draws a dead end (core/message.js) and the network failures' words, asked for as the screen starts: once it is offline
 * they could not come. Until then, and if they never do, a plain heading and line. @type {(typeof import("./core/message.js") & typeof import("./core/net-states.js")) | null}
 */
let ends = null;
let endsAsked = false;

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
 * @param {{viewer: ReturnType<typeof import("./viewer.js").createViewer>, launcher: ScreenLauncher}} deps
 */
export function createPaint({ viewer, launcher }) {
  /** The item the viewer shows, as the launcher's mint targets it. */
  const target = () => (viewer.item() ? viewer.at() : undefined);
  /** When the code that `rotate` replaces runs out, 0 with none; null while the screen does not wait. @type {number | null} */
  let runsOut = null;

  function warm() {
    if (endsAsked) return;
    endsAsked = true;
    Promise.all([import("./core/message.js"), import("./core/net-states.js")]).then(
      ([part, net]) => {
        ends = { ...part, ...net };
        if (s.scene !== null) render();
      },
      () => (endsAsked = false),
    );
  }

  function render() {
    const key = keyNow();
    const mode = MODE[/** @type {keyof typeof MODE} */ (key)] ?? key;
    // A claim keeps the waiting layout in place (design.md section 7), so waiting and scanned are one scene.
    const scene = mode === "scanned" ? "waiting" : mode;
    const changed = s.scene !== null && scene !== s.scene;
    s.scene = scene;
    paint(read(key));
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
    return {
      key,
      view,
      parks,
      item: viewer.item() ?? firstFile(view?.items ?? []),
      demo: DEMO,
      click: launcher.needsClick(),
      endLine: ending.line,
      errored: s.errored,
      host: location.host,
      // A spent mint budget hides the item's fallbacks: another click could only be refused.
      mintable: !launcher.spent(target()),
      presentable: viewer.presentable(),
      arriving: viewer.arriving(),
      endLeft: ending.left,
    };
  }

  /** @param {ReturnType<typeof read>} f */
  function paint(f) {
    const { key, view: v, item } = f;
    const facts = {
      match: v?.match ?? null,
      file: item ? itemName(item) : null,
      endsAt: v?.endsAt ? clockLabel(v.endsAt) : null,
      guest: v?.kind === "guest",
      waiting: v?.state === "offered" ? v.items.length : (v?.stagedCount ?? 0),
      demo: f.demo,
      openMode: v?.openMode ?? null,
      click: f.click,
      endLine: f.endLine,
      left: f.endLeft,
      errored: f.errored,
      inSession: !!v?.endsAt && v.state !== "ended",
      host: f.host,
    };
    const copy = screenCopy(key, facts);
    if (ends && (key === "service_down" || key === "network_blocked")) Object.assign(copy, ends.screenNet(key, facts));
    ends?.message(dom.pane, copy.face);
    if (copy.face) warm();

    if (f.parks) viewer.park(copy.heading);
    const changed = dom.heading.textContent !== copy.heading;
    setText(dom.heading, copy.heading);
    // An unregistered room has no name: no empty heading for assistive tech to meet.
    show(dom.heading, !!copy.heading);
    setText(dom.line, copy.line);
    dom.stage.setAttribute("role", copy.alert ? "alert" : "status");
    dom.stage.setAttribute("aria-live", copy.alert ? "assertive" : "polite");

    const mode = MODE[/** @type {keyof typeof MODE} */ (key)] ?? "busy";
    dom.main.dataset.mode = mode;
    for (const c of ["glass", "fm-controls"]) dom.controls.classList.toggle(c, mode === "viewer");
    dom.qrPanel.classList.toggle("is-scanned", mode === "scanned");
    const code = v?.code && mode === "waiting" && v.code.expiresAt > serverNow() ? v.code : null;
    if (code) drawCode(code);
    else if (mode === "waiting") dropCode();
    show(dom.count, !!code);
    dom.qrPanel.classList.toggle("is-empty", s.shown === null);
    setText(dom.matchEl, v?.match ?? "");
    show(dom.matchEl, mode === "scanned");
    // A claim shows the number alone; the line keeps the status for screen readers.
    const claimed = key === "scanned" || key === "choosing";
    dom.main.classList.toggle("is-claimed", claimed);

    const has = (/** @type {ScreenControl} */ c) => copy.controls.includes(c);
    // Waiting or refreshing is all a busy room screen can do: Back would leave the lectern on the home page.
    show(
      buttons.back,
      !has("start_over") &&
        !has("end") &&
        !["ended", "offline", "service_down", "network_blocked", "rate_limited"].includes(key),
    );
    show(buttons.start_over, has("start_over"));
    show(buttons.home, has("end"));
    show(buttons.end, has("end"));
    // The item sheet's tap-outside dismiss opens only in a session. Failed, a popover still closes; the tap can land.
    // The module installs itself once (a module runs once); a later paint asks again.
    if (has("end")) import("./core/dismiss.js").catch(() => {});
    show(buttons.here, has("here") && !!code);
    show(buttons.phone, has("here") && !!code);
    if (code) for (const b of [buttons.here, buttons.phone]) b.setAttribute("href", `/a?c=${code.code}`);
    show(buttons.waitlist, has("waitlist"));
    document.body.classList.add("is-ready");
    const opens = has("open") || f.click;
    show(buttons.open, opens);
    setText(buttons.open, key === "files_waiting" ? "Show" : "Open");
    const viewing = key === "demo_open";
    const presents = viewing && (f.presentable || f.arriving);
    // The viewer's Download is the item's; a click before the first fetch opens the session waits for it (screen-boot.js).
    const download = viewing ? item?.kind === "file" : has("download");
    show(buttons.download, f.mintable && download);
    show(dom.dlNote, !f.demo && f.mintable && download);
    // Until PowerPoint has failed, Download is the way out beside the launch.
    const instead = !viewing && key !== "open_fallback";
    setText(buttons.download, instead ? "Download It Instead" : "Download");
    // One primary per bar: Open or Present leads; Download takes it only when it is the bar's one action.
    const lead = opens || presents;
    buttons.download.classList.toggle("secondary", lead);
    buttons.download.classList.toggle("primary", !lead);
    show(buttons.pdf, f.mintable && has("pdf") && hasPdf(v));
    // Only where a report can name the file on stage: a live viewer, never the demo; the pill is hidden while presenting.
    show(reportLink, viewing && !f.demo && !!s.sid && item?.kind === "file");
    if (s.sid) reportLink.setAttribute("href", `/report?s=${refOf(s.sid)}`);
    // A photo on its way holds Present's place, disabled, so the pill keeps one shape.
    show(buttons.present, presents);
    buttons.present.toggleAttribute("disabled", !f.presentable);
    // With more items the h1 is visually hidden and the list's button names the item: focus lands there. With no heading
    // (an unregistered room) there is no title to land on; the stage's live region announces the line.
    const handle = document.getElementById("handle");
    const title = handle?.offsetParent ? handle : copy.heading ? dom.heading : null;
    if (changed && title && lostFocus()) focusTitle(title);
    fitQr();
    if (mode === "waiting") updateCount();
    schedule(key);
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
