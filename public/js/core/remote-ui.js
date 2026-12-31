// A session driven from the hand or the desk (design.md section 7, Phone page): the Library's large view, whole
// (library/large-view.js), over what this pairing may read, with what driving needs besides: Present and Stop,
// the notes and a module's controls; on a phone the bar is at the foot, under the thumb. The time and End are the page's own
// (phone/actions.js); the session's files (phone/session-list.js) open under the name. Where each stands is css/presenting.css's.
/** @import {PhoneView} from "../../../src/shared/protocol.ts" */
/** @import {PhonePage} from "../types.js" */
/** @import {Item} from "../library/tree.js" */

import { createLargeView, NARROW } from "../library/large-view.js";
import { save } from "../library/links.js";
import { bigTile, boxMedia, copyOf, dropDecks } from "../library/media.js";
import { warmText } from "../library/regions.js";
import { steer } from "../library/steer.js";
import { sizeButtons, zoomOf } from "../library/text-size.js";
import { home, OWN_SCREEN } from "../phone/page.js";
import { libraryItem, originalPictures, sentPictures, showsOwn } from "../phone/session-item.js";
import { isText } from "../shared/formats.js";
import { playerOf, steeredLink } from "../shared/links.js";
import { tuneOf } from "../shared/session.js";
import { createApi } from "./api.js";
import { keepAwake } from "./awake.js";
import { countLabel } from "./copy-phone.js";
import { PREPARING } from "./copy-screen.js";
import { guardDoubleTap } from "./double-tap.js";
import { createFilmLine } from "./film-line.js";
import { hostOf, itemName } from "./format.js";
import { refused, styled } from "./lazy.js";
import { loader } from "./loader.js";
import { glide } from "./motion.js";
import { sentThumb } from "./own-thumbs.js";
import { LOW, layoutFor } from "./placement.js";
import { lostPart } from "./reload.js";
import { buildsOf, buildTo, canPresent, createRemote, isFilm, isPage, timeOf, unseen } from "./remote.js";
import { mountSplit } from "./split.js";
import { converting, opensByHand } from "./states.js";
import { placeText } from "./text-place.js";
import { cover } from "./thumb.js";
import { solved, toast, untoast } from "./toast.js";
import { byId, el, setText } from "./ui.js";
import { WAIT } from "./wait.js";

const UNCHANGED = "Screen Unchanged";

// The Library's own sheets first: the last says only what differs here.
const SHEETS = ["loader", "library-tokens", "library-motion", "library-pane", "library-large", "presenting"];
await Promise.all(SHEETS.map((sheet) => styled(`/css/${sheet}.css`)));

const api = createApi();
/** A tap the room screen has not followed by now says so. */
const SLOW_MS = 1000;
const WAITING = "Waiting for the Screen";
/** In place of the page count, while a deck has no pages yet. */
const UNMADE = "Waiting";
/** What takes the keys while it is open. */
const OVER = "dialog[open], [role='menu']:popover-open";
/** What the row on top leaves the name at the least, px. */
const NAME = 200;

/**
 * @param {PhonePage} c
 * @param {(view: PhoneView) => void} onView a new view alone: it sets the page's clock
 * @param {() => void} render draws the page as it is
 * @returns {(on: boolean) => void} shows or takes away the remote
 */
export function mount(c, onView, render) {
  const parts = /** @type {HTMLTemplateElement} */ (document.getElementById("remote-parts")).content;
  const button = (/** @type {string} */ s) => /** @type {HTMLButtonElement} */ (parts.querySelector(`[data-${s}]`));
  const [toggle, keep] = [button("present"), button("save")];
  const [play, sound] = [button("play"), button("sound")];
  const list = byId("fm-main");
  const column = byId("main");
  const ends = /** @type {HTMLElement} */ (document.getElementById("ends"));
  /** The bar the time stands in, and with it what closes the session, outside the bar. */
  const row = /** @type {HTMLElement} */ (ends.parentElement);
  const corner = /** @type {HTMLElement} */ (row.parentElement);
  const note = el("p", { class: "drive-note", role: "status" });
  /** On a phone the page count, on the slide itself: the bar at the foot holds only what is pressed. */
  const count = el("p", { class: "count-pill glass", "aria-hidden": "true" });
  const frame = el("section", { "aria-label": "The Screen" });
  // Present and Stop are one button, in one place.
  guardDoubleTap(column);
  const awake = keepAwake(navigator.wakeLock, document);
  let on = false;

  const remote = createRemote({
    view: () => c.view,
    lost: () => c.lost,
    post: async (command) => {
      const res = await api.post("/api/control", command, c.pid, true);
      if (res.ok) solved(UNCHANGED);
      return res;
    },
    adopt: onView,
    refused: refused(UNCHANGED),
    paint,
    now: () => Date.now() + c.skew,
  });

  /** The session's items as the Library's, each the same object for as long as nothing of it changes: its reader goes with it. @type {Map<string, {said: string, item: Item}>} */
  const items = new Map();
  /** @param {string | undefined} id */
  function itemOf(id) {
    const v = c.view;
    const item = v?.items.find((x) => x.id === id);
    if (!v || !item) return undefined;
    const said = `${c.pid}:${v.mode}:${JSON.stringify(item)}`;
    const held = items.get(item.id);
    if (held?.said === said) return held.item;
    const made = libraryItem(item, v, c.pid ?? "", original);
    items.set(item.id, { said, item: made });
    return made;
  }

  const picture = originalPictures(original);
  const sentPicture = sentPictures();

  /** A text's letters, here and on the big screen. */
  const sizes = sizeButtons((zoom) => {
    view.stay();
    void remote.tap({ zoom });
  });

  /** What the frame shows: where the room is, but for the time a turn slides there. @type {{item: string, page: number} | null} */
  let shown = null;
  /** This phone's own turn is sent and still sliding: the page is drawn again once it lands. */
  let riding = false;
  /** @type {HTMLElement | null} */
  let notesBox = null;

  const isPhone = () => layoutFor(innerWidth) === "phone" && innerHeight > LOW;
  /** Under the slide in every window: the other look of two still to be chosen from (dev/flips.js). */
  const allUnder = () => document.body.hasAttribute("data-notes-under");
  /** The notes stand beside the slide, or under it in a window taller than wide; a wide one has room for both, however tall. */
  const notesSide = () =>
    isPhone() || (innerHeight > innerWidth && innerWidth < NARROW) || allUnder() ? "under" : "side";
  /** Dragged away, until the page loads again; a low window has no handle, so none is away there. */
  let folded = false;
  const notesPlace = () => (!notesBox ? "" : folded && innerHeight > LOW ? "folded" : notesSide());

  const view = createLargeView({
    frame,
    bar: { opens: { "aria-expanded": "false", "aria-controls": list.id, title: "Files in This Session" } },
    source: {
      item: () => itemOf(shown?.item),
      pages: (it) => it.pages,
      page: () => (shown?.page ?? 1) - 1,
      turn: (_it, to) => void remote.tap({ page: to + 1 }),
      media,
      parts: partsOf,
      phone: isPhone,
      width: () =>
        notesPlace() === "side"
          ? innerWidth - Number.parseFloat(getComputedStyle(frame).scrollMarginRight)
          : frame.offsetWidth,
      beside: () => (notesBox ? [notesBox, split.edge] : []),
      // A low window has no room for small pages: side by side they fill it, or its notes do.
      rail: (it) => {
        const place = notesPlace();
        if (c.lost.has(it.id)) return "none";
        if (innerHeight > LOW) return place === "under" ? "none" : "rail";
        return place ? "none" : "across";
      },
      own: (it) => it.palette === "module" && !!module && view.slideBox.contains(module),
      steps: canStep,
      commit: (d) => send({ slide: d }),
      step: land,
      // A text comes after its item: from then on it is followed.
      shown: () => {
        followText();
        placeLine();
      },
    },
  });
  const { slideBox, bar } = view;
  const split = mountSplit(
    frame,
    view.stage,
    () => {
      view.place();
      view.placeBar();
    },
    (on) => {
      folded = on;
      view.relay(() => layNotes(notesBox));
    },
  );
  // A frame of the page's own, not a dialog: open as long as it is there.
  frame.setAttribute("open", "");
  view.stage.append(note);

  /** What the box holds: the item as the Library's large view has it, with a word where it has nothing to look at. @type {import("../library/large-view.js").Source["media"]} */
  function media(it, how) {
    if (it.palette === "module") {
      const lost = modules === null;
      const node = lost
        ? lostPart(`${it.name} Didn't Load`, "drive-said")
        : el("p", { class: "drive-said" }, [it.name]);
      return [node];
    }
    const prepared = it.status !== "converting";
    const nodes = prepared ? boxMedia(it, how) : [];
    // Where the big screen left it is newer than where it stood here.
    if (told !== null) spots.delete(filmOn);
    else if (film && filmOn) spots.set(filmOn, film.state().time);
    film?.end();
    film = steer(nodes, paintFilm);
    filmOn = film ? it.id : "";
    const deaf = film ? undefined : nodes.find((x) => x instanceof HTMLIFrameElement);
    alone = deaf instanceof HTMLIFrameElement ? deaf : null;
    followFilm();
    paintFilm();
    // A page of its own opens on the big screen: here it is its picture, and whose it is.
    if (it.url && !playerOf(it.url))
      return [...nodes, el("p", { class: it.pic ? "count-pill glass is-on" : "drive-said" }, [hostOf(it.url)])];
    if (it.text || it.url) return nodes;
    // A photo or a film whose picture did not come is a line that sends to Download: there is none here.
    const none = it.from && !it.pages && nodes[0]?.nodeName === "P";
    if (it.from && prepared && !none) return nodes;
    const held = c.view?.items.some((x) => x.id === it.id && x.kind === "file" && x.held);
    // The big screen shows such a picture from its own file: so does this page.
    const own = none && !held ? (mayKeep() ? picture : sentPicture)(it, how.repaint) : null;
    if (own === "loading") return [loader(it.name, it.thumb)];
    if (own) {
      const [w, h] = own instanceof HTMLImageElement ? [own.naturalWidth, own.naturalHeight] : [own.width, own.height];
      if (!owns.has(it.id)) {
        owns.set(it.id, cover({ source: own, w, h }));
        queueMicrotask(paint);
      }
      // The box takes the picture's shape once it is in it, as for a page.
      queueMicrotask(() => own.parentElement?.style.setProperty("--ar", String(w / h)));
      return [own];
    }
    const said = (/** @type {string} */ words) => el("p", { class: "drive-said" }, [words]);
    // The page is not told how far a deck is: a slide that is on its way, not a ring.
    if (!prepared && !held) return [el("div", { class: "loader" }), el("p", { class: "sr" }, [PREPARING])];
    const byHand = opensByHand(
      c.view,
      c.view?.items.find((x) => x.id === it.id),
    );
    if (!held)
      return [
        ...(none ? [bigTile(it)] : nodes),
        said(byHand ? "Click Open on the Screen" : "No Preview for This File"),
      ];
    // It cannot be shown: the way on is another file.
    const other = el("button", { class: "btn primary", type: "button" }, ["Choose Another File"]);
    other.addEventListener("click", (e) => {
      e.stopPropagation();
      open();
    });
    return [el("div", { class: "fm-lost" }, [el("p", { class: "drive-said" }, ["This File Can't Be Shown"]), other])];
  }

  /** What plays in the box. @type {import("../library/steer.js").Film | null} */
  let film = null;
  /** A player that takes no messages. @type {HTMLIFrameElement | null} */
  let alone = null;
  /** What it was last told while the big screen plays it; null: it is this page's own. @type {string | null} */
  let told = null;
  /** Whose film that is, and where each was left on this page. */
  let filmOn = "";
  /** @type {Map<string, number>} */
  const spots = new Map();
  /** It moves in one place: while the big screen has it, the film here is a still picture without controls, at the place it was put to. */
  function followFilm() {
    const at = remote.at();
    const on = !!at?.present;
    if (!film) {
      told = null;
      if (alone && alone.inert !== on) {
        alone.inert = on;
        // What plays in it stops only with its page.
        if (on && alone.isConnected) alone.src = String(alone.src);
      }
      return;
    }
    // Another item is on: this film is about to go, as it was last told (`media`).
    if (at?.item !== filmOn) return;
    const { node } = film;
    const fresh = !node.isConnected;
    if (node.inert !== on) {
      node.inert = on;
      if (node instanceof HTMLVideoElement) node.controls = !on;
    }
    const time = at?.time ?? 0;
    const want = on ? `${at?.item} ${time}` : null;
    if (want === told && !fresh) return;
    if (on) {
      film.set({ sound: false, play: false });
      film.seek(time);
    } else if (fresh) film.seek(spots.get(filmOn) ?? time);
    else {
      film.set({ sound: true });
      film.seek(time);
    }
    told = want;
  }
  /** Where the big screen's film is, over the picture of it. */
  const line = createFilmLine(
    (time) => void remote.tap({ time }),
    (time) => film?.seek(time),
  );
  /** @type {ReturnType<typeof setInterval> | undefined} */
  let ticking;
  let lifted = 0;
  /** A toast stands over the line where that is at the window's foot. @param {number} px */
  function lift(px) {
    if (px === lifted) return;
    lifted = px;
    document.documentElement.style.setProperty("--line-lift", `${px}px`);
  }
  /** How long the film is; 0: not known yet. */
  const lengthOf = () => remote.at()?.length ?? film?.state().length ?? 0;
  /** The seconds alone: each half second while it plays. */
  function tick() {
    const at = remote.at();
    const length = lengthOf();
    if (at && length) line.show(timeOf({ ...at, length }, Date.now() + c.skew), length);
  }
  function placeLine() {
    const at = remote.at();
    const shows = on && !!at?.present && !!film && lengthOf() > 0;
    const foot = shows ? innerHeight - slideBox.getBoundingClientRect().bottom : Number.POSITIVE_INFINITY;
    lift(foot < 60 ? Math.round(foot + 56) : 0);
    if (shows) {
      tick();
      if (line.node.parentElement !== slideBox) slideBox.append(line.node);
    } else line.node.remove();
    const ticks = shows && tuneOf(at).play;
    if (ticks) ticking ??= setInterval(tick, 500);
    else {
      clearInterval(ticking);
      ticking = undefined;
    }
  }
  /** Play and Sound show, and work, what is seen: the big screen's film, else the one here. */
  function paintFilm() {
    const at = remote.at();
    const tune = tuneOf(at);
    const now = at?.present ? { play: tune.play, sound: tune.sound === "on" } : film?.state();
    for (const [b, set] of /** @type {const} */ ([
      [play, !!now?.play],
      [sound, now?.sound ?? true],
    ])) {
      b.disabled = !now;
      b.setAttribute("aria-pressed", String(set));
      b.children[0]?.toggleAttribute("hidden", !set);
      b.children[1]?.toggleAttribute("hidden", set);
    }
    placeLine();
  }
  /** @param {"play" | "sound"} what */
  function work(what) {
    if (remote.at()?.present) void remote.tap(what === "play" ? { play: true } : { sound: true });
    else film?.set({ [what]: !film.state()[what] });
  }

  /** Whether a step that way does something: a build, a page, or the picture back from black. @param {number} d */
  function canStep(d) {
    if (text) return text.place.can(d);
    const at = remote.at();
    const it = itemOf(at?.item);
    if (!at || !it?.pages) return false;
    return !!at.black || buildTo(at, d) !== null || (at.page + d >= 1 && at.page + d <= it.pages);
  }

  /** @param {Item} it @returns {import("../library/large-bar.js").Parts} */
  function partsOf(it) {
    const [phone, at] = [isPhone(), remote.at()];
    const small = smallOf(it);
    // A site's player that cannot be worked from outside has its own controls alone.
    const plays = it.url ? steeredLink(it.url) : it.glyph === "video";
    const apart = plays ? [sound, play] : isText(it.ext) ? sizes.nodes : [];
    const act = [keep, toggle];
    // The page's own Close stands over it, or over the notes as far as those are wide (css/presenting.css).
    const corner = el("span", { class: "drive-end" });
    // The one-device demo's way back to its screen, beside Close.
    const home = phone ? column.querySelector("[data-action='back']") : null;
    const unmade = isUnmade();
    const label = at && it.pages ? countLabel({ noun: "", page: at.page, total: it.pages, ...buildsOf(at) }).pill : "";
    return {
      key: [phone, !!small, plays, !!home, notesPlace(), unmade].join(),
      bare: true,
      // On a phone it is on the slide (`count`).
      ...(phone
        ? { count: "" }
        : unmade
          ? { count: UNMADE }
          : it.pages > 1 && c.lost.has(it.id)
            ? { count: "" }
            : it.pages > 1 && label && { count: stateOf() || label }),
      ...(small && { pic: () => [thumb(small)] }),
      // The arrows are on the slide, as in the Library.
      make: () =>
        phone
          ? { apart, foot: act, end: home ? [/** @type {HTMLElement} */ (home), corner] : [corner] }
          : { apart, mid: act, end: [corner] },
    };
  }

  /** The first page of each item, small, for its row and its name. @type {Map<string, {from: unknown, deck: ReturnType<import("../library/tree.js").Reader>}>} */
  const smalls = new Map();
  /** The same of a picture with no preview, from its own file once that was in the box (`media`). @type {Map<string, HTMLCanvasElement>} */
  const owns = new Map();
  /** @param {Item} it @returns {HTMLCanvasElement | null} */
  function smallOf(it) {
    const from = it.small ?? it.from;
    if (!from || it.thumb) return null;
    let held = smalls.get(it.id);
    if (held?.from !== from) {
      held?.deck.stop();
      held = { from, deck: from(paint) };
      smalls.set(it.id, held);
    }
    const shot = held?.deck.shot(1);
    return shot?.ready ? shot.node : (owns.get(it.id) ?? sentThumb({ name: it.name, size: it.bytes }));
  }
  /**
   * A file whose first page does not come leaves the list, and one toast says so: nothing of it could be looked at. Where none
   * comes it is the line, not the files, and they stay. The one on show gives way to the next, but never while the room looks at it.
   */
  function loseUnread() {
    const { view: v, lost } = c;
    if (!v || navigator.onLine === false) return;
    const small = (/** @type {string} */ id) => smalls.get(id)?.deck.shot(1);
    if (!v.items.some((x) => small(x.id)?.ready)) return;
    const gone = v.items.filter((x) => {
      const it = itemOf(x.id);
      // A picture that can show its own file is not lost with its preview (`media`).
      return it && (it.pages || it.glyph === "image") && !showsOwn(it) && !lost.has(x.id) && small(x.id)?.failed;
    });
    if (!gone.length) return;
    for (const item of gone) {
      lost.add(item.id);
      const again = () => {
        lost.delete(item.id);
        smalls.get(item.id)?.deck.retry(1);
        render();
      };
      const action = { label: "Try Again", run: again };
      toast({ title: "File Didn't Load", body: itemName(item), named: true, tone: "warning", action });
    }
    if (lost.has(remote.at()?.item ?? "")) stepFile(1);
    render();
  }
  const thumb = (/** @type {HTMLCanvasElement} */ from) => {
    const to = copyOf(from);
    to.className = "thumb";
    return to;
  };

  /** A module's controls (core/remote-module.js), loaded with the first one on the stage; null: they did not load. @type {ReturnType<typeof import("./remote-module.js").mount> | null | undefined} */
  let modules;
  let modulesAsked = false;
  /** The controls that stand in the box. @type {HTMLElement | null} */
  let module = null;
  function askModules() {
    if (modulesAsked) return;
    modulesAsked = true;
    const came = (/** @type {typeof modules} */ m) => {
      modules = m;
      slideBox.dataset.item = "";
      paint();
      // After the paint, which would ask again at once: the next view's paint does.
      modulesAsked = m !== null;
    };
    import("./remote-module.js").then(
      (m) => came(m.mount(c, onView, paint)),
      () => came(null),
    );
  }

  /** The notes (core/notes.js), loaded at the first Present of a paged item; not loaded, the slide has the room. @type {ReturnType<typeof import("./notes.js").mount> | null} */
  let notes = null;
  let notesAsked = false;
  function askNotes() {
    if (notesAsked) return;
    notesAsked = true;
    import("./notes.js").then(
      (m) => {
        notes = m.mount(c, () => on && remote.at(), paint);
        paint();
      },
      () => (notesAsked = false),
    );
  }

  /** A presenter's clicker (core/clicker.js), loaded with the first item. */
  let clicker = false;
  function askClicker() {
    if (clicker) return;
    clicker = true;
    import("./clicker.js").then(
      (m) =>
        m.clickerKeys({
          live: () => free(document.activeElement),
          typing: (target) => !free(target),
          presenting: () => !!remote.at()?.present,
          pages: () => !!itemOf(remote.at()?.item)?.pages,
          start: () => !toggle.disabled && !toggle.hidden && present(),
          jump: (to) => remote.tap({ page: Math.min(to, Number.MAX_SAFE_INTEGER - 1) + 1 }),
          blank: () => remote.tap({ black: true }),
          lift: () => {
            const was = !!remote.at()?.black;
            if (was) void remote.tap({ step: 1 });
            return was;
          },
        }),
      () => (clicker = false),
    );
  }

  /** The text in the box, and where it was last told or heard to stand. @type {{box: HTMLElement, place: ReturnType<typeof placeText>, at: number} | null} */
  let text = null;
  /** A text's page scrolls freely, and the big screen with it; a new one starts where that is. */
  function followText() {
    const at = remote.at()?.at ?? 0;
    const box = /** @type {HTMLElement | null} */ (slideBox.querySelector(":scope > .fm-text"));
    if (!box) {
      text = null;
      return;
    }
    const fresh = text?.box !== box;
    if (fresh) {
      const mine = { box, at: 0, place: placeText(box, tell) };
      /** @param {number} to */
      function tell(to) {
        if (text !== mine || to === mine.at) return;
        mine.at = to;
        void remote.tap({ at: to });
      }
      text = mine;
      // A tap goes on or back by its side, as on a slide; not one that ends a selection, or is a link's.
      box.addEventListener("click", (e) => {
        if (/** @type {Element} */ (e.target).closest("a, input") || !getSelection()?.isCollapsed) return;
        const { left, width } = box.getBoundingClientRect();
        turn(e.clientX < left + width / 2 ? -1 : 1);
      });
    }
    // Its own taps are on their way, or it stands there already.
    if (!text || (!fresh && remote.busy()) || at === text.at) return;
    text.at = at;
    text.place.go(at, !fresh);
  }

  /** Since when the room screen has owed this phone its last tap; 0 when it owes none. */
  let owed = 0;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  /** Whether the room screen has not followed the last tap for SLOW_MS. */
  function slow() {
    // A screen that is this very tab is not there to follow until something is presented.
    const waits = on && (remote.busy() || (!!c.view?.awaits && !home()));
    if (!waits) owed = 0;
    else if (!owed) owed = Date.now();
    clearTimeout(timer);
    const left = owed && owed + SLOW_MS - Date.now();
    if (left > 0) timer = setTimeout(paint, left);
    return !!owed && left <= 0;
  }
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let fading;
  /** The page count on the slide shows for a moment; what the page waits for stays. */
  function peek() {
    count.classList.add("is-on");
    clearTimeout(fading);
    if (!stateOf()) fading = setTimeout(() => count.classList.remove("is-on"), WAIT.count);
  }
  for (const type of ["pointerdown", "pointermove"]) slideBox.addEventListener(type, peek, { passive: true });

  /** Whether what is shown is a deck whose pages are still being made. */
  function isUnmade() {
    const v = c.view;
    const item = v?.items.find((x) => x.id === remote.at()?.item);
    return !!v && !!item && !canPresent(item, v) && converting(item);
  }
  /** The room's state, where the page count is: the eye is there already. */
  const stateOf = () => (c.late ? WAITING : "");
  /** Only a clicker's blank key hides the picture: a tap on it brings it back. */
  const BLACK = "Hidden, Tap to Show";
  const PLAYING = "Playing on the Big Screen";
  const PLAY_THERE = "Press Play on the Big Screen";
  const nounOf = (/** @type {PhoneView["items"][number]} */ item) =>
    item.kind === "file" && item.type === "pdf" ? "Page" : "Slide";

  function land() {
    riding = false;
    paint();
  }
  /** @param {Parameters<typeof remote.tap>[0]} tap a page turn, sent as its slide sets off */
  function send(tap) {
    riding = true;
    void remote.tap(tap);
  }
  /** Next (1) or Previous (-1): a build, or the picture back from black, changes the count only; a page slides, Previous landing on its last build. @param {number} dir @param {boolean} [down] */
  function turn(dir, down) {
    if (text) return void text.place.step(dir);
    const from = remote.at();
    if (!from || !canStep(dir)) return;
    if (from.black || buildTo(from, dir) !== null) void remote.tap({ step: dir });
    else view.turn.go(dir, land, () => send({ step: dir }), down);
  }
  /** The next or the last file there is something to see of, as in the Library: never while the room looks at one. @param {number} dir */
  function stepFile(dir) {
    const v = c.view;
    if (remote.presented()) return;
    const ids = v?.items.filter((x) => !unseen(x, v, c.lost)).map((x) => x.id) ?? [];
    const to = ids[ids.indexOf(remote.at()?.item ?? "") + dir];
    if (to) void remote.tap({ item: to });
  }

  function paint() {
    if (!on) riding = false;
    const v = c.view;
    const at = remote.at();
    const item = at && v?.items.find((x) => x.id === at.item);
    c.late = slow();
    awake.hold(on && !!at?.present);
    if (!on || item?.kind !== "module") {
      modules?.stop();
      module = null;
    }
    column.classList.toggle("is-driven", on && !!item);
    column.classList.toggle("is-showing", on && !!item && !!at?.present);
    if (!on || !v || !at || !item) {
      if (frame.isConnected) leave();
      return;
    }
    if (riding) return;
    if (!frame.isConnected) corner.parentElement?.after(frame);
    askClicker();
    // An item only a later version can present has none of these: its Stop would send nothing.
    const can = canPresent(item, v);
    // A deck still being prepared has it too, off until its slides are there.
    const unmade = isUnmade();
    const page = isPage(item);
    // A page opens beside the big screen's own, never in place of it: with one tab for both there is none.
    toggle.hidden = !can && !unmade && !(page && !home());
    toggle.disabled = unmade;
    setText(toggle, at.present ? "Stop Presenting" : page ? "Open on Big Screen" : "Present");
    // As in the Library, beside Present, and beside Stop too: the row never changes its pieces.
    keep.hidden = item.kind !== "file" || !mayKeep();
    followFilm();
    paintFilm();

    const zoom = zoomOf(at.zoom ?? 0);
    sizes.show(at.zoom ?? 0);
    if (frame.style.getPropertyValue("--zoom") !== zoom) {
      frame.style.setProperty("--zoom", zoom);
      // Its lines break anew: what was at the top stays there.
      text?.place.go(text.at, false);
    }

    if (at.present && itemOf(at.item)?.pages) askNotes();
    placeNotes(at);
    if (item.kind === "module") {
      if (modules) {
        module = modules.show(item);
        if (module.parentElement !== slideBox) slideBox.replaceChildren(module);
      } else askModules();
    }

    // A step that came from elsewhere (the screen's keys, another phone) slides the same way; this phone's own is under way.
    const way = shown?.item === at.item ? at.page - shown.page : 0;
    const next = { item: at.item, page: at.page };
    const from = shown;
    if (Math.abs(way) === 1 && !view.turn.busy() && slideBox.querySelector(":scope > canvas")) {
      view.turn.go(way, () => {
        // A newer page drawn while this one slid stays.
        if (shown === from) shown = next;
        view.render();
      });
    } else {
      shown = next;
      view.render();
    }
    followText();
    readFirst(v);
    c.list?.mark(at.item, remote.presented());
    said(item, at);
    if (c.list?.isOpen()) placeList();
  }

  /** The big screen's browser holds sound until someone taps there: said for as long as that is so. */
  const TAP_THERE = { title: "Tap the Big Screen", body: "Its browser holds the sound until then", ms: 0 };
  let holding = false;
  /** @param {boolean} now */
  function holdsSound(now) {
    if (now === holding) return;
    holding = now;
    if (now) toast(TAP_THERE);
    else untoast(TAP_THERE);
  }

  /** What a screen reader is told of the page, and what nothing else on the page says. @param {import("../../../src/shared/protocol.ts").Item} item @param {import("../../../src/shared/protocol.ts").Shown} at */
  function said(item, at) {
    const pages = itemOf(at.item)?.pages ?? 0;
    const counted = pages > 1;
    const noun = nounOf(item);
    const name = pages ? countLabel({ noun, page: at.page, total: pages, ...buildsOf(at) }).name : "";
    if (pages) slideBox.setAttribute("aria-label", `${itemName(item)}, ${name}`);
    else slideBox.removeAttribute("aria-label");
    holdsSound(!!at.present && isFilm(item) && at.sound === "blocked");
    // Seen on the dimmed picture (css/presenting.css), so the count keeps its place.
    const word = item.kind === "link" && !steeredLink(item.url) ? PLAY_THERE : tuneOf(at).play ? PLAYING : "";
    const dark = at.black ? BLACK : at.present && isFilm(item) ? word : "";
    const state = stateOf();
    if (counted && isPhone()) {
      const told = state || countLabel({ noun: "", page: at.page, total: pages, ...buildsOf(at) }).pill;
      const news = told !== count.textContent || !count.isConnected;
      setText(count, told);
      if (count.parentElement !== slideBox) slideBox.append(count);
      if (news) peek();
    } else count.remove();
    setText(note, dark || state || name);
    note.classList.toggle("sr", !!dark || counted || !state);
    if (dark) slideBox.dataset.said = dark;
    else delete slideBox.dataset.said;
  }

  /** Present, or Stop Presenting: the notes come or go, and the button with them. */
  async function present() {
    const item = c.view?.items.find((x) => x.id === remote.at()?.item);
    if (item?.kind === "link" && isPage(item)) return void c.follow?.(item);
    view.travel();
    // A film goes to the big screen where it stands here, as a deck does on its slide.
    const time = remote.at()?.present ? undefined : film?.state().time;
    await remote.tap({ present: true, ...(time !== undefined && { time: Math.round(10 * time) / 10 }) });
    // This tab is the screen too (Present Here): it shows what is presented, and Stop there comes back (screen-boot.js).
    if (home() && remote.presented()) location.assign(OWN_SCREEN);
  }

  /** The slide the frame is laid out for. */
  let laid = { key: "", page: 0 };
  /** The one it waits on. */
  let next = 0;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let resting;
  /**
   * The notes of the slide on show. As slides turn the frame keeps its layout, with or without a note, and takes the new one once a
   * slide stays: turned through quickly nothing moves.
   * @param {import("../../../src/shared/protocol.ts").Shown} at
   */
  function placeNotes(at) {
    const box = notes?.() ?? null;
    const key = `${at.item} ${!!at.present}`;
    if (laid.key !== key || laid.page === at.page) {
      clearTimeout(resting);
      next = 0;
      laid = { key, page: at.page };
      return layNotes(box);
    }
    frame.classList.toggle("is-noteless", !box);
    if (next === at.page) return;
    next = at.page;
    clearTimeout(resting);
    resting = setTimeout(() => {
      next = 0;
      laid = { key, page: at.page };
      const now = notes?.() ?? null;
      if (!now === !notesBox) return layNotes(now);
      view.relay(() => layNotes(now));
    }, WAIT.page);
  }

  /** @param {HTMLElement | null} box */
  function layNotes(box) {
    frame.classList.remove("is-noteless");
    if (box !== notesBox) notesBox?.remove();
    if (box && box !== notesBox) sized.observe(box);
    notesBox = box;
    const place = notesPlace();
    if (place) frame.dataset.notes = place;
    else delete frame.dataset.notes;
    if (place === "folded") frame.dataset.fold = notesSide();
    else delete frame.dataset.fold;
    if (!box) split.edge.remove();
    else if (box.parentElement !== frame) frame.append(split.edge, box);
    split.turned();
    endPlace();
  }

  /** Close's place: over the notes, or left of those that need the window's height (css/presenting.css has-tall-notes). */
  function endPlace() {
    if (!frame.isConnected) return;
    const inset = Number.parseFloat(getComputedStyle(frame).getPropertyValue("--inset"));
    const room = frame.offsetHeight - bar.top.offsetHeight - inset;
    // Only where the row then still holds the name.
    const wide = frame.offsetWidth >= NAME + bar.mid.offsetWidth + corner.offsetWidth + 4 * inset;
    const tall =
      wide &&
      !frame.hasAttribute("data-strip") &&
      !!notesBox?.isConnected &&
      notesPlace() === "side" &&
      notesBox.scrollHeight > room;
    const at = tall ? `${innerWidth - frame.getBoundingClientRect().right}px` : "0px";
    if (next || column.style.getPropertyValue("--end-r") === at) return;
    const turned = frame.classList.contains("has-tall-notes") !== tall;
    const was = row.getBoundingClientRect();
    if (turned) view.travel();
    frame.classList.toggle("has-tall-notes", tall);
    column.style.setProperty("--end-r", at);
    if (!turned) return;
    glide(row, was, row.getBoundingClientRect());
    view.placeBar();
  }
  const sized = new ResizeObserver(endPlace);
  sized.observe(frame);

  /** Each item's first page is read, for its row and to know that it can be. @param {PhoneView} v */
  function readFirst(v) {
    for (const item of v.items) {
      if (unseen(item, v, c.lost)) continue;
      if (item.kind === "file") warmText(item.type);
      const it = itemOf(item.id);
      if (it) smallOf(it);
    }
    queueMicrotask(loseUnread);
  }

  /** Takes the frame away, and frees what it read. */
  function leave() {
    c.list?.close(false);
    c.list?.mark(null);
    // The page's own row keeps what is its own.
    for (const b of [keep, toggle]) b.remove();
    const home = bar.top.querySelector("[data-action='back']");
    if (home) row.append(home);
    frame.remove();
    film?.end();
    film = null;
    clearInterval(ticking);
    ticking = undefined;
    lift(0);
    holdsSound(false);
    clearTimeout(resting);
    next = 0;
    laid = { key: "", page: 0 };
    notesBox?.remove();
    notesBox = null;
    for (const { deck } of smalls.values()) deck.stop();
    smalls.clear();
    owns.clear();
    items.clear();
    dropDecks("large", new Set());
    view.rail.clear();
    slideBox.replaceChildren();
    slideBox.dataset.item = "";
    shown = text = null;
  }

  // ---- The session's files, under the name ----
  /** Under the name, whose place changes with what is shown (the notes come and go, the bar moves). */
  function placeList() {
    const at = bar.name.getBoundingClientRect();
    column.style.setProperty("--list-x", `${at.left}px`);
    column.style.setProperty("--list-y", `${at.bottom}px`);
  }
  new ResizeObserver(() => c.list?.isOpen() && placeList()).observe(slideBox);
  c.drive = {
    show: (item) => void remote.tap({ item }),
    small(id) {
      const it = itemOf(id);
      const from = it && smallOf(it);
      return from ? thumb(from) : null;
    },
    turned(open, focus) {
      placeList();
      bar.name.setAttribute("aria-expanded", String(open));
      if (focus) bar.name.focus({ preventScroll: true });
    },
  };
  /** @param {boolean} [keyed] asked by a key */
  function open(keyed) {
    if (c.list) return c.list.open(keyed);
    // It is asked for now, and opens as it comes (phone.js).
    c.listAsked = true;
    render();
  }
  bar.name.addEventListener("click", (/** @type {Event} */ e) =>
    c.list?.isOpen() ? c.list.close() : open(/** @type {MouseEvent} */ (e).detail === 0),
  );
  document.addEventListener("pointerdown", (e) => {
    const to = /** @type {Element} */ (e.target);
    if (list.contains(to) || bar.name.contains(to) || to.closest('[role="menu"], dialog')) return;
    c.list?.close(false);
  });

  /** A demo's files are the site's own: the server hands none out. */
  const mayKeep = () => c.view?.mode !== "demo";
  const linkOf = (/** @type {string} */ item) => api.post("/api/session/download", { item }, c.pid, true);
  /** @param {string} item */
  async function original(item) {
    const res = await linkOf(item);
    return res.ok ? (res.value.url ?? null) : null;
  }
  /** @param {string | undefined} item */
  async function download(item) {
    if (!item) return;
    const res = await linkOf(item);
    if (res.ok) save(res.value.url);
    else refused("Couldn't Download")(res.error);
  }

  // ---- What is pressed ----
  toggle.addEventListener("click", present);
  keep.addEventListener("click", () => void download(remote.at()?.item));
  // The first tap on a hidden picture only brings it back, whatever it lands on.
  slideBox.addEventListener(
    "click",
    (e) => {
      if (!remote.at()?.black) return;
      e.preventDefault();
      e.stopPropagation();
      void remote.tap({ black: true });
    },
    true,
  );
  play.addEventListener("click", () => work("play"));
  sound.addEventListener("click", () => work("sound"));
  // A press on the film itself, as on any player: its own controls are away while the big screen plays it.
  slideBox.addEventListener("click", () => film && remote.at()?.present && work("play"));
  // The arrows on the slide and the thumbnails name their acts as in the Library, whose commands are away here.
  frame.addEventListener("click", (e) => {
    const b = /** @type {Element} */ (e.target).closest("[data-act]");
    const arg = b?.getAttribute("data-arg");
    const to = Number(arg);
    if (b?.getAttribute("data-act") === "large-flip") view.flip(arg, turn);
    else if (b?.getAttribute("data-act") !== "large-page") return;
    else if (remote.at()?.black) void remote.tap({ page: to + 1 });
    else view.goTo(to, land, () => send({ page: to + 1 }));
  });

  /** Whether a key pressed on `target` is the page's: not a field's, a menu's, a dialog's or a module's own. @param {EventTarget | null} target */
  const free = (target) =>
    on &&
    frame.isConnected &&
    !document.querySelector(OVER) &&
    !(
      target instanceof Element && target.closest("input, textarea, select, [contenteditable], .module-area, #fm-main")
    );
  const keys = view.keys(stepFile, turn);
  document.addEventListener("keydown", (e) => {
    if (!on || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
    // Files are being added over it (phone/add.js): the keys are theirs.
    if (frame.closest("[inert]")) return;
    // In its search field the key only leaves the field, over a menu or a dialog it is theirs.
    if (e.key === "Escape" && c.list?.isOpen()) {
      if (/** @type {Element} */ (e.target).closest("input") || document.querySelector(OVER)) return;
      e.preventDefault();
      return c.list.back();
    }
    if (!free(e.target)) return;
    const presenting = !!remote.at()?.present;
    const target = /** @type {Element} */ (e.target);
    /** @type {Record<string, () => void>} */
    const all = { ...keys, ...(presenting && { Escape: present }) };
    // A clicker's Space is Next, also where the last tap left the focus; a button reached by key keeps it.
    const pressed = target.closest("button, a") && document.documentElement.classList.contains("keyed");
    if (!pressed) all[" "] = () => turn(1);
    // The notes are scrolled by their own keys.
    if (target.closest(".notes") && /^(Arrow(Up|Down)|Page)/.test(e.key)) return;
    const run = all[e.key];
    if (!run) return;
    e.preventDefault();
    run();
  });
  addEventListener("resize", paint);
  // The time and End, over the frame's top right corner: as much room as they take is kept there.
  new ResizeObserver(() => {
    column.style.setProperty("--row-w", `${corner.offsetWidth}px`);
    if (on && frame.isConnected) view.placeBar();
  }).observe(corner);

  return (next) => {
    on = next;
    paint();
  };
}
