// What the room screen shows: the page's state read once into facts, the facts painted into the DOM, and the timers
// each state sets (the next code, the end of Session Ended, the recovery from an error).
/** @import {ScreenStateKey} from "../../src/shared/protocol.ts" */
/** @import {ScreenControl, ScreenLauncher} from "./types.js" */
import { screenCopy } from "./core/copy-screen.js";
import { itemName } from "./core/format.js";
import { firstFile, hasPdf, screenKey } from "./core/states.js";
import { PID_KEY, refOf, sameScreen } from "./core/store.js";
import { CODE_GRACE_MS, ENDED_QR_RETURN_MS, ENDED_SKIP_GRACE_MS, ERROR_RECOVER_MS } from "./core/timing.js";
import { focusTitle, lostFocus, setText, show } from "./core/ui.js";
import { drawCode, updateRing } from "./screen-code.js";
import { fitQr } from "./screen-qr.js";
import { after, buttons, cancel, DEMO, dom, ending, pids, reportLink, s, serverNow } from "./screen-state.js";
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

/** The network failures' words, loaded by the first one. @type {typeof import("./core/net-states.js") | null} */
let net = null;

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
      mine: sameScreen(s.sid, pids.get(PID_KEY)),
      click: launcher.needsClick(),
      endLine: ending.line,
      host: location.host,
      // A spent mint budget hides the item's fallbacks: another click could only be refused.
      mintable: !launcher.spent(target()),
      presentable: viewer.presentable(),
      arriving: viewer.arriving(),
      net,
    };
  }

  /** @param {ReturnType<typeof read>} f */
  function paint(f) {
    const { key, view: v, item } = f;
    const facts = {
      room: v?.room.name ?? "",
      match: v?.match ?? null,
      file: item ? itemName(item) : null,
      endsAt: v?.endsAt ? clockLabel(v.endsAt) : null,
      guest: v?.kind === "guest",
      waiting: v?.state === "offered" ? v.items.length : (v?.stagedCount ?? 0),
      demo: f.demo,
      openMode: v?.openMode ?? null,
      mine: f.mine,
      click: f.click,
      endLine: f.endLine,
      inSession: !!v?.endsAt && v.state !== "ended",
      host: f.host,
    };
    const copy = screenCopy(key, facts);
    if (key === "service_down" || key === "network_blocked") {
      if (f.net) Object.assign(copy, f.net.screenNet(key, facts));
      else
        void import("./core/net-states.js").then((m) => {
          net = m;
          render();
        });
    }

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
    dom.controls.classList.toggle("glass", mode === "viewer");
    dom.qrPanel.classList.toggle("is-scanned", mode === "scanned");
    const code = v?.code && mode === "waiting" ? v.code : null;
    if (code) drawCode(code);
    dom.qrPanel.classList.toggle("is-empty", s.shown === null);
    setText(dom.matchEl, v?.match ?? "");
    show(dom.matchEl, mode === "scanned");
    // A claim's status only: files waiting say how many.
    const claimed = key === "scanned" || key === "choosing";
    dom.main.classList.toggle("is-claimed", claimed);

    const has = (/** @type {ScreenControl} */ c) => copy.controls.includes(c);
    // Another phone's claim shows the title and the number alone; this browser's own shows its line and Continue.
    dom.main.classList.toggle("is-pending", claimed && !has("continue"));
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
    show(buttons.continue, has("continue"));
    show(buttons.waitlist, has("waitlist"));
    setText(dom.awaiting, copy.line);
    show(dom.awaiting, claimed && has("continue"));
    document.body.classList.add("is-ready");
    show(buttons.open, has("open") || f.click);
    setText(buttons.open, key === "files_waiting" ? "Show" : "Open");
    const viewing = key === "demo_open";
    // The viewer's Download is the item's; `approved` refuses a download mint until the first fetch opens the session.
    const download = viewing ? item?.kind === "file" && v?.state !== "approved" : has("download");
    show(buttons.download, f.mintable && download);
    show(dom.dlNote, !f.demo && f.mintable && download);
    // Until PowerPoint has failed, Download is the way out beside the launch: secondary to Open.
    const instead = !viewing && key !== "open_fallback";
    setText(buttons.download, instead ? "Download It Instead" : "Download");
    buttons.download.classList.toggle("secondary", instead);
    buttons.download.classList.toggle("primary", !instead);
    show(buttons.pdf, f.mintable && has("pdf") && hasPdf(v));
    // Only where a report can name the file on stage: a live viewer, never the demo; the pill is hidden while presenting.
    show(reportLink, viewing && !f.demo && !!s.sid && item?.kind === "file");
    if (s.sid) reportLink.setAttribute("href", `/report?s=${refOf(s.sid)}`);
    // A photo on its way holds Present's place, disabled, so the pill keeps one shape.
    show(buttons.present, viewing && (f.presentable || f.arriving));
    buttons.present.toggleAttribute("disabled", !f.presentable);
    // With the sidebar showing, the h1 is visually hidden: focus lands on the selected row instead. With no heading
    // (an unregistered room) there is no title to land on; the stage's live region announces the line.
    const row = document.querySelector("#items [aria-current]");
    const title = row instanceof HTMLElement && row.offsetParent ? row : copy.heading ? dom.heading : null;
    if (changed && title && lostFocus()) focusTitle(title);
    fitQr();
    if (mode === "waiting") updateRing();
    schedule(key);
  }

  function schedule(/** @type {ScreenStateKey} */ key) {
    const v = s.view;
    if (key === "waiting" && v) {
      if (!v.code) after("rotate", 0, requestCode);
      else after("rotate", Math.max(0, v.code.expiresAt - CODE_GRACE_MS - serverNow()), requestCode);
    } else cancel("rotate");

    if (key === "ended") after("ended", Math.max(0, ending.hold - (Date.now() - ending.since)), leaveEnded);
    else cancel("ended");

    if (key === "error") after("error", ERROR_RECOVER_MS, recover);
    else cancel("error");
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

  return { render, skipEnded, target };
}
