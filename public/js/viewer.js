// The room screen's viewer (DEMO-01, design.md section 7): the page fetches the launched link itself, and a live
// library deck draws its converted pages (core/live-pages.js). A photo or a video is kept for the session: a second
// mint spends the budget. The parts: viewer-media (photo, video), viewer-tune (how a film plays), viewer-card (an item
// with nothing to show), viewer-place (what must be measured), viewer-present (present mode). What fills the screen is
// presented; until then it stands on the page, with the way to the other files, and what cannot fill it has a card.
/** @import {Item, OpenMode, ScreenView} from "../../src/shared/protocol.ts" */
/** @import {Minted} from "./types.js" */
/** @import {Shot} from "./viewer-media.js" */

import { createBuilds, walk as walked } from "./core/builds.js";
import { ANIMATED_TITLE, PREPARING } from "./core/copy-screen.js";
import { openTarget, pagesOf, thumbOf } from "./core/demo.js";
import { isVideo, itemName } from "./core/format.js";
import { loader, setProgress } from "./core/loader.js";
import { converting, firstFile, onStage, opensApart } from "./core/states.js";
import { stepPage } from "./core/steps.js";
import { still } from "./core/still.js";
import { swipe } from "./core/swipe.js";
import { toast, untoast } from "./core/toast.js";
import { byId, el, setText, show } from "./core/ui.js";
import { glyphOf, isText } from "./shared/formats.js";
import { inPlayer } from "./shared/links.js";
import { tuneOf, ZOOM } from "./shared/session.js";
import { createFileBar } from "./viewer-bar.js";
import { card } from "./viewer-card.js";
import { fetchOpen } from "./viewer-lazy.js";
import { film, STAGED, shoot, words } from "./viewer-media.js";
import { createPlacement } from "./viewer-place.js";
import { createPresenter } from "./viewer-present.js";
import { createTuner } from "./viewer-tune.js";

/** A link's name ends in its type (mintLink). */
const extOf = (/** @type {string} */ url) => new URL(url).pathname.split(".").pop() ?? "";
const isVideoLink = (/** @type {string} */ url) => glyphOf(extOf(url)) === "video";

/** Past the longest cross-fade. */
const FADED_MS = 1000;
/** How often a module that failed is opened again, each time with a new view: one that cannot load stays a card. */
const REOPENS = 3;

/** Whether the phone can be told of it: not of a live session's link with no player (`shown`). @param {Item} item @param {ScreenView | null} v */
const tells = (item, v) => item.kind !== "link" || inPlayer(item) || v?.mode === "demo";

/** What stands on the stage without pages; the links' rule is here alone, as the first load has no room for it. @param {Item | undefined} item */
const stands = (item) => onStage(item ?? null) || inPlayer(item);

/** Said for as long as a deck on the stage has no pages yet. */
const UNMADE = { title: PREPARING, body: "", ms: 0 };

/** The cross-fade, once loaded. @type {typeof import("./core/motion.js") | null} */
let fader = null;

const KEYS = /** @type {Record<string, number>} */ ({
  ArrowRight: 1,
  ArrowDown: 1,
  PageDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
  PageUp: -1,
});

/**
 * @param {{relink: (item: number) => Promise<Minted>, bundle: (item: number) => Promise<string | null>, onChange: () => void, tapped?: () => void, drawn?: (view: ScreenView) => void, busy?: () => boolean, now?: () => number}} deps
 * tapped: a tap here changed what it shows; drawn: what the phone asked for is on the stage; busy: a tap's report is on
 * its way; bundle: a converted item's link; now: the server's clock, for a module
 */
export function createViewer(deps) {
  const view = byId("view");
  const frame = byId("frame");
  const prev = /** @type {HTMLButtonElement} */ (byId("prev"));
  const next = /** @type {HTMLButtonElement} */ (byId("next"));
  const note = byId("parked");
  const tapSound = byId("b-sound");
  const presenter = createPresenter({
    view,
    frame,
    stops: byId("stops"),
    stop: byId("b-stop"),
    ask: (on) => ask(on),
    parked: () => parked,
    hide: () => hide(),
    dragged: () => slide.dragged(),
  });
  const { presenting } = presenter;
  const place = createPlacement({ frame, tapSound, prev, next });

  /** @type {ScreenView | null} */
  let shown = null;
  /** @type {string | null} */
  let built = null;
  let at = 0;
  /** Held for a transient state: nothing repaints it until render. */
  let parked = false;
  let page = 0;
  /** @type {ReturnType<typeof import("./viewer-animated.js").createAnimator> | null} */
  let animator = null;
  /** The builds shown on this page and how many it has: 0 of 0 on images. */
  const builds = createBuilds((n, s) => animator?.resolve(keyOf(at), n, s) ?? null);
  let animatorLoading = false;
  /** Decks whose frame failed: images for the rest of the session. @type {Set<string>} */
  const grounded = new Set();
  /** @type {string | null} */
  let framed = null;
  /** The item the frame holds, by server id: another one cross-fades in. */
  let stagedKey = "";
  /** The nodes waiting on an image decode: a stale swap must not land. @type {unknown} */
  let building = null;
  // Per-item state is keyed by the server's item id (`keyOf`): a file sorting in ahead shifts every position.
  /** @type {Map<string, Shot>} */
  const images = new Map();
  /** @type {Map<number, Shot>} taken before the first render */
  const early = new Map();
  /** The loader on the stage and the item it stands in for: progress lands on it, and the photo fades in over it. */
  let waiting = /** @type {{key: string, part: HTMLElement} | null} */ (null);
  /** @type {Set<string>} */
  const asked = new Set();
  /** @type {Set<string>} minting failed: the card instead, and no retry loop */
  const refused = new Set();
  /** @type {Map<string, number>} how often a failed module was opened again */
  const reopened = new Map();
  /** A live deck's page reader, and the bundle link it reads, by server id. @type {Map<string, ReturnType<typeof import("./core/live-pages.js").openDeck>>} */
  const decks = new Map();
  /** @type {Map<string, string>} */
  const bundles = new Map();
  /** Bumped by every clear: a link minted for an earlier session is never installed. */
  let epoch = 0;

  const items = () => shown?.items ?? [];
  const keyOf = (/** @type {number} */ i) => items()[i]?.id ?? "";
  /** Presenting as asked, held until the item can present. */
  let want = false;
  /** The picture is hidden behind black: the phone's button, or a clicker's blank key. */
  let black = false;
  let followed = "";
  let base = 0;
  const tuner = createTuner({
    view,
    frame,
    tapSound,
    shots: images,
    key: () => keyOf(at),
    parked: () => parked,
    fitSound: () => place.fitSound(),
    tapped: () => deps.tapped?.(),
    now: deps.now ?? Date.now,
  });
  /** Where the text on the stage stands (core/text-place.js). */
  let textAt = 0;
  /** How large its letters are (library/text-size.js). */
  let zoom = 0;
  const text = () => (parked ? undefined : images.get(keyOf(at))?.text);
  const pages = () => {
    const item = items()[at];
    return item && shown ? pagesOf(item, shown) : null;
  };

  /** A page of the demo's own deck. */
  function picture(/** @type {string} */ base, /** @type {number} */ n, /** @type {number} */ of) {
    const img = el("img", { src: `${base}.webp`, decoding: "async", alt: `Slide ${n + 1} of ${of}` });
    // A picture that failed stays white by itself: asked again once, then with the line back (mend).
    img.addEventListener("error", () => setTimeout(() => again(img), 1000), { once: true });
    img.addEventListener("load", () => {
      for (const n of [img, view]) n.style.setProperty("--ratio", String(img.naturalWidth / img.naturalHeight));
    });
    return el("picture", {}, [el("source", { type: "image/avif", srcset: `${base}.avif` }), img]);
  }

  /** Asks once more for a picture that failed: complete, and of no size. */
  const again = (/** @type {HTMLImageElement} */ img) => {
    if (img.complete && !img.naturalWidth) img.setAttribute("src", img.getAttribute("src") ?? "");
  };
  /** The line is back (`online`, or a new view): the stage's failed pictures are asked for. */
  const mend = () => {
    frame.querySelectorAll("img").forEach(again);
  };

  /** Present holds for pages, or a photo or video on its way. */
  const can = () => !!pages() || stands(items()[at]);
  /** What is on stage can fill the screen and does not yet: it stands on the page, with Present under it (screen-paint.js). */
  const waits = () => alive() && !presenting();

  /** Whether keys may turn or scroll. */
  const turns = () => !!(pages() || text());

  /** Presentable now or when its photo lands: a re-present has no gesture for full screen. */
  const alive = () => can() && !images.get(keyOf(at))?.failed && !refused.has(keyOf(at));

  /**
   * Steps `by` pages, or goes to page `to` (0-based), at build `build` (END is its last): the slide follows when it is one
   * page away from the one shown.
   */
  function go(/** @type {number} */ by, /** @type {number} */ to = -1, /** @type {number} */ build = 0) {
    // A link that was refused is asked for again at the next step or command, never at every paint.
    refused.delete(keyOf(at));
    const p = pages();
    if (!p || parked) return;
    const dir = stepPage(to < 0 ? page : to, to < 0 ? by : 0, p.length) - page;
    // The player's own transition is the motion while its frame is on show: sliding the frame would show the page twice.
    if (Math.abs(dir) === 1 && stagedKey === keyOf(at) && !animator?.live()) slide.go(dir, () => turn(by, to, build));
    else turn(by, to, build);
  }

  function turn(/** @type {number} */ by, /** @type {number} */ to = -1, /** @type {number} */ build = 0) {
    const p = pages();
    if (!p || parked) return;
    const was = { page, step: builds.step };
    page = builds.settle(stepPage(to < 0 ? page : to, to < 0 ? by : 0, p.length), build);
    decks.get(keyOf(at))?.retry(page + 1);
    paint();
    if (builds.reports({ tap: to < 0, page, was })) deps.tapped?.();
  }

  /** Next or Prev from a key or a button: a build while the page has one that way, else the page. */
  function walk(/** @type {number} */ dir) {
    if (lift()) return;
    if (text()) return text()?.step(dir);
    const p = pages();
    const { step, steps } = builds;
    const counted = steps > 0 || animator?.resolve(keyOf(at), page + 1, step);
    const to = p && counted ? walked({ page: page + 1, step, steps }, dir, p.length) : null;
    if (!to) return go(dir);
    if (to.page === page + 1) {
      turn(0, page, to.step);
      deps.tapped?.();
    } else go(dir, -1, to.step);
  }

  /** Black over the picture, and a video under it stopped; it plays on when the picture is back. */
  function dim() {
    const on = black && presenting();
    if (view.classList.toggle("is-black", on)) tuner.hush();
    if (on) tuner.forget();
  }

  /** While black, a key or a tap only brings the picture back. @returns {boolean} whether it did */
  function lift() {
    if (!black) return false;
    blank(false);
    return true;
  }

  function blank(/** @type {boolean} */ on) {
    if (on && !presenting()) return;
    if (on) tuner.hold();
    black = on;
    dim();
    tuner.play();
    deps.tapped?.();
  }

  function ask(/** @type {boolean} */ on) {
    if (on === want && on === presenting()) return;
    want = on;
    black = false;
    if (on && !presenting()) tuner.restartEnded();
    presenter.present(on);
    deps.onChange();
    deps.tapped?.();
  }

  /**
   * Whether a hand here can put it on the stage: not what the phone could not follow, nor what opens in a window of its own,
   * which would take this page's way to the others along. @param {number} i its place
   */
  function picks(i) {
    const item = items()[i];
    return !!item && !!shown && (shown.mode === "demo" || (tells(item, shown) && !opensApart(shown, item)));
  }

  /** Another file on stage, by a hand here while none is presented. @param {number} to its place */
  function pick(to) {
    if (parked || presenting() || to === at || !picks(to)) return;
    at = to;
    page = textAt = zoom = 0;
    want = false;
    builds.drop();
    refused.delete(keyOf(at));
    tuner.ask();
    deps.onChange();
    deps.tapped?.();
  }

  const fileBar = createFileBar({ picks, pick, turn: (to) => jump(to) });

  /** A hand here has scrolled the text: told, as a turned page is. @param {Shot} shot @param {number} to */
  function scrolled(shot, to) {
    if (images.get(keyOf(at)) !== shot || to === textAt) return;
    textAt = to;
    deps.tapped?.();
  }
  const sizeText = () => frame.style.setProperty("--zoom", String(ZOOM.by ** zoom));
  /** @param {number} i */
  const sizeOf = (i) => {
    const item = items()[i];
    return (item?.kind === "file" && item.size) || 0;
  };

  /** The demo's own pages are files of this site: they come ahead. @param {ScreenView} v */
  const ahead = (v) => {
    for (const item of v.items)
      if (item.kind === "file" && !item.derived) pagesOf(item, v)?.map((s) => (new Image().src = `${s}.avif`));
  };

  function image(/** @type {number} */ i) {
    const key = keyOf(i);
    const shot = images.get(key);
    if (shot || asked.has(key) || refused.has(key)) return shot ?? null;
    // While approved, the launch item's link is the launcher's to recover; a second ask would spend a mint.
    if (shown?.state === "approved" && i === 0 && firstFile(shown.items)) return null;
    asked.add(key);
    deps.relink(i).then(() => {
      asked.delete(key);
      if (shown && !images.has(key)) refused.add(key);
      paint();
    });
    return null;
  }

  /** @param {Extract<Item, {kind: "module" | "link"}>} item @returns {Promise<() => Shot>} */
  const opener = (item) =>
    item.kind === "module"
      ? import("./viewer-module.js").then(
          (m) => () => m.playOn(item, { view: () => shown, now: deps.now ?? Date.now, changed: deps.onChange }),
        )
      : import("./viewer-link.js").then((m) => () => m.playLink(item));

  /**
   * The module or the film's link at `i`, a module drawn as its game now is; opened as it comes on the stage, by a part that
   * loads with the first one.
   * @param {number} i
   */
  function played(i) {
    const key = keyOf(i);
    const item = items()[i];
    images.get(key)?.draw?.();
    const shot = images.get(key);
    if (shot || (item?.kind !== "module" && item?.kind !== "link") || asked.has(key) || refused.has(key))
      return shot ?? null;
    asked.add(key);
    const era = epoch;
    /** @param {(() => Shot) | null} open */
    const came = (open) => {
      if (era !== epoch) return;
      asked.delete(key);
      if (open) images.set(key, open());
      else refused.add(key);
      // The page paints its bar with the stage: Present stands as soon as it is ready.
      deps.onChange();
    };
    opener(item).then(came, () => came(null));
    return null;
  }

  /** The network that lost a part of the module on the stage may be back: a new view opens it again. @param {string} key */
  function reopen(key) {
    const shot = images.get(key);
    const lost = shot?.draw ? shot.failed : refused.has(key) && items()[at]?.kind !== "file";
    const times = reopened.get(key) ?? 0;
    if (!lost || times === REOPENS) return;
    reopened.set(key, times + 1);
    shot?.stop();
    images.delete(key);
    refused.delete(key);
  }

  /** What the stage alone opens ends as it leaves, once it has faded: a clock nobody sees must not ring. */
  function endOthers(/** @type {string} */ key) {
    for (const [id, shot] of images) {
      if (id === key || !shot.draw) continue;
      images.delete(id);
      setTimeout(shot.stop, FADED_MS);
    }
  }

  /** A converted deck's pages are drawn from its bundle (core/live-pages.js); the demo's own are pictures. */
  const lived = () => {
    const item = items()[at];
    return item?.kind === "file" && !!item.derived && !!pages();
  };

  /**
   * The bundle link of the deck on stage when its player may show it: a live deck that carries motion, whose frame has not
   * failed, on the file origin (on this one there is no player).
   */
  const moving = () => {
    const item = items()[at];
    const bundle = bundles.get(keyOf(at));
    const on = lived() && item?.kind === "file" && !!item.derived?.motion && !grounded.has(keyOf(at));
    return on && bundle && new URL(bundle).origin !== location.origin ? bundle : null;
  };

  /**
   * Whether page `n`'s image shows only what was called: it has every build on it. The player shows the rest; until it
   * can, the last slide or the loader stands.
   */
  const whole = (/** @type {number} */ n) => {
    if (!moving()) return true;
    const clicks = animator?.clicks(keyOf(at), n + 1) ?? null;
    return clicks !== null && (n === page ? builds.step : 0) >= clicks;
  };

  /** The deck's page reader: its bundle link, then the module; null while they are on their way or refused. */
  function deck(/** @type {number} */ i) {
    const key = keyOf(i);
    const held = decks.get(key);
    if (held || asked.has(key) || refused.has(key)) return held ?? null;
    asked.add(key);
    const era = epoch;
    // The reader's module comes beside the link, not after it.
    const module = import("./core/live-pages.js").catch(() => null);
    deps.bundle(i).then(async (url) => {
      const m = url ? await module : null;
      // An answer from before a reset belongs to a session that is over: its link is revoked.
      if (era !== epoch) return;
      asked.delete(key);
      if (!shown) return;
      if (m && url) {
        decks.set(key, m.openDeck(url, deps.onChange));
        bundles.set(key, url);
      } else refused.add(key);
      paint();
    });
    return null;
  }

  /**
   * The animated frame of the live deck on stage, when it carries motion (viewer-animated.js): after the pages' first
   * paint, so nothing of it loads before. A deck whose frame failed, or none, has the images only.
   */
  function animate() {
    const key = keyOf(at);
    const reader = decks.get(key);
    const bundle = moving();
    if (!animator) {
      if (!reader || !bundle || animatorLoading) return;
      animatorLoading = true;
      void import("./viewer-animated.js").then(
        (m) => {
          animator = m.createAnimator({
            host: frame,
            title: ANIMATED_TITLE,
            // Builds are known now: the place carries them, and the phone is told.
            ready: () => {
              page = builds.ready(page);
              paint();
              deps.tapped?.();
            },
            staged: paint,
            late: () => {
              builds.late();
              paint();
              deps.tapped?.();
            },
            failed: (lost) => {
              grounded.add(lost);
              if (lost !== keyOf(at)) return;
              builds.drop();
              paint();
              deps.tapped?.();
            },
          });
          paint();
        },
        () => {
          // A module that will not load is not asked for again by every paint: this deck stays on images.
          animatorLoading = false;
          grounded.add(key);
          paint();
        },
      );
      return;
    }
    const target = reader && bundle && pages();
    animator.sync(
      target ? { key, bundle, pages: target.length, timing: () => reader.timing() } : null,
      page + 1,
      builds.step,
    );
  }

  let said = "";
  /** Told once a deck, so one tapped away stays away. @param {string} [id] the deck's; none: no deck is being made here */
  function tellUnmade(id = "") {
    if (!id) return untoast(UNMADE);
    if (id === said) return;
    said = id;
    toast(UNMADE);
  }

  function paint() {
    const v = shown;
    const item = items()[at];
    const p = pages();
    const unmade = !!item && !p && !parked && converting(item);
    tellUnmade(unmade ? item.id : "");
    if (!v || !item || parked) return;

    const live = lived();
    // A deck or PDF that is not converted has no pages, only a card, or the loader while they are made; a converted deck is
    // drawn like a photo, a page at a time.
    const photo = live || (!p && stands(item));
    const key = keyOf(at);
    const reader = live ? deck(at) : null;
    const bundle = bundles.get(key) ?? null;
    const read = p && p.length > 1 && item.kind === "file" && (!live || bundle);
    fileBar.show(
      v,
      at,
      read ? { id: key, glyph: glyphOf(item.type), pages: p.length, page, site: live ? null : p, bundle } : null,
      presenting(),
    );
    const shot = live ? (reader?.shot(page + 1) ?? null) : photo ? (item.kind === "file" ? image : played)(at) : null;
    // The neighbors once the page asked for has come or failed: until then it has the line to itself.
    if (reader && p && (shot?.ready || shot?.failed)) {
      if (page > 0) reader.shot(page);
      if (page < p.length - 1) reader.shot(page + 2);
      // Asked for again, last: the reader keeps the pages around the last one asked for.
      reader.shot(page + 1);
      if (shot.ready) void reader.ahead(page + 1);
    }
    if (page === 0 && shot?.ready && shot.node instanceof HTMLCanvasElement) fileBar.seen(shot.node);
    const calls = live && !animator?.live() && !whole(page);
    const img = shot?.ready && !calls ? shot.node : null;
    // A failed module is opened again behind its card, which stands until the module is there.
    const quiet = reopened.has(key) && framed === `c${at}`;
    const loading = photo && !img && alive() && !shot?.failed && !quiet;
    // A page still on its way, or one that could not be read, leaves the last one in place, and is not yet drawn: unless
    // the player stands over it, which shows the slide itself.
    const keeps = live && !img && !!framed?.startsWith(`l${at}:`);
    // A deck still being made is not arriving: the phone does not wait on the screen for it.
    arriving = loading || (keeps && !animator?.live());
    const holds = loading || unmade;
    const stood = img ? `i${at}` : holds ? `w${at}` : `c${at}`;
    const want = keeps ? framed : live && img ? `l${at}:${page}` : p && !live ? `p${at}:${page}` : stood;
    if (want !== framed) {
      framed = want;
      /** @type {HTMLElement[]} */
      let nodes;
      if (p && !live) nodes = [picture(p[page] ?? "", page, p.length)];
      else if (img) {
        img.setAttribute("aria-label", live ? `Slide ${page + 1} of ${p?.length}` : itemName(item));
        nodes = [img];
      } else if (holds) {
        // While the photo loads or the deck is made, the loader holds the stage in its box, over the row's thumbnail.
        if (waiting?.key !== key) {
          const part = loader(itemName(item), calls ? null : thumbOf(item, v));
          part.classList.add("stand-in");
          waiting = { key, part };
        }
        nodes = [waiting.part];
      } else nodes = [card(item, !!shot?.failed || refused.has(key))];
      const commit = () => {
        if (building !== nodes) return;
        building = null;
        view.classList.toggle("is-card", !(p && !live) && !img && !holds);
        // Another item, or a photo after its loader, cross-fades over the last (core/motion.js); a page turn
        // swaps at once. One still fading out from an earlier change leaves now.
        const last = /** @type {HTMLElement[]} */ ([...frame.children]).filter((n) => !nodes.includes(n) && !n.inert);
        const cross = fader && !still() && last.length === 1 && !(p && stagedKey === key);
        tuner.hush(nodes);
        for (const n of nodes) n.inert = false;
        // A frame is never taken out nor moved, or it loads anew: not the animated one (core/animated.js ends it for
        // that), nor a site's player that stays.
        for (const n of [...frame.children])
          if (
            n.localName !== "iframe" &&
            !nodes.includes(/** @type {HTMLElement} */ (n)) &&
            !(cross && last.includes(/** @type {HTMLElement} */ (n)))
          )
            n.remove();
        frame.prepend(...nodes.filter((n) => n.parentNode !== frame || !n.querySelector("iframe")));
        stagedKey = key;
        endOthers(key);
        if (!holds) waiting = null;
        if (cross) fader?.crossfade(nodes, last);
        // Under the last item fading out, the new one's box is the one the place reads.
        const target =
          frame.querySelector(STAGED) ?? frame.querySelector(".stand-in:not([inert])") ?? frame.firstElementChild;
        place.watch([target, view]);
        // A swap moves or replaces the video: it is set again.
        tuner.forget();
        tuner.play();
        sizeText();
        images.get(key)?.text?.go(textAt, false);
        settled();
      };
      building = nodes;
      // The old item stays until the new one has decoded.
      const first = /** @type {HTMLImageElement | undefined} */ (
        nodes.map((n) => n.querySelector?.("img") ?? n).find((n) => "decode" in n)
      );
      if (frame.firstElementChild && first && !first.complete)
        first
          .decode()
          .catch(() => {})
          .then(commit);
      else commit();
    }
    if (loading && waiting) setProgress(waiting.part, shot?.fraction ?? null);
    // Loader and item share one box (viewer.css); a video's loader is the stage's shape until the metadata.
    const ratio = shot?.ratio || (isVideo(item) && view.offsetWidth / view.offsetHeight);
    if (ratio) {
      for (const n of [img ?? waiting?.part, frame.querySelector(":scope > iframe"), view])
        if (n instanceof HTMLElement) n.style.setProperty("--ratio", String(ratio));
    }
    // The phone asks to open the very link whose card this is: the card's own button is the one to press (viewer.css).
    view.classList.toggle("is-asked", item.kind === "link" && v.linkOpen?.item === item.id);
    show(view, true);
    show(frame, true);
    show(note, false);
    for (const zone of [prev, next]) show(zone, !!p && (p.length > 1 || builds.steps > 0));
    if (p) {
      prev.disabled = page === 0 && builds.step === 0;
      next.disabled = page === p.length - 1 && builds.step >= builds.steps;
    }
    animate();
    dim();
    tuner.play();
    settled();
  }

  /** Tells the page once the stage holds what the phone asked for last (`view.awaits`). */
  function settled() {
    const told = shown?.shown;
    if (!shown?.awaits || !told || building || arriving || JSON.stringify(told) !== followed) return;
    if (told.item === keyOf(at) && (!pages() || told.page === page + 1)) deps.drawn?.(shown);
  }

  const hide = () => show(view, false);

  function clear() {
    tellUnmade();
    said = "";
    for (const shot of [...images.values(), ...early.values()]) shot.stop();
    images.clear();
    early.clear();
    waiting = null;
    building = null;
    epoch += 1;
    asked.clear();
    refused.clear();
    reopened.clear();
    for (const reader of decks.values()) reader.stop();
    decks.clear();
    bundles.clear();
    animator?.stop();
    grounded.clear();
    builds.drop();
    frame.replaceChildren();
    built = framed = null;
    stagedKey = "";
    at = page = textAt = zoom = 0;
    parked = want = black = false;
    followed = "";
    tuner.ask();
    tuner.forget();
    hide();
    fileBar.clear();
    // A hidden stage while presenting is a black screen: only a real end leaves it.
    presenter.present(false);
  }

  /** Pages, a loaded photo or a playable video; a link or a file card has nothing to present. */
  const presentable = () => !!pages() || !!images.get(keyOf(at))?.ready;
  let arriving = false;

  // Only pages swipe (a drag on a video scrubs): the page on show follows the drag with its neighbour beside it. A swipe that ends on a zone it began on would page twice; core/swipe.js swallows that click.
  const slide = swipe(view, {
    box: frame,
    face: () => {
      // A drag moves the page image: the frame is clear while it lasts (viewer.css), and the turn lands on a page.
      const n = pages() && whole(page) && frame.querySelector(":scope > :is(picture, canvas):not([inert])");
      return n ? /** @type {HTMLElement | null} */ (n.localName === "picture" ? n.querySelector("img") : n) : null;
    },
    ghost: (dir) => {
      const p = pages();
      const n = page + dir;
      if (!p || n < 0 || n >= p.length || !whole(n)) return null;
      if (!lived()) return picture(p[n] ?? "", n, p.length);
      const from = decks.get(keyOf(at))?.shot(n + 1);
      const src = from?.ready ? from.node : null;
      if (!(src instanceof HTMLCanvasElement)) return null;
      const copy = el("canvas", { role: "img" });
      copy.width = src.width;
      copy.height = src.height;
      copy.getContext("2d")?.drawImage(src, 0, 0);
      copy.style.cssText = src.style.cssText;
      return copy;
    },
    can: (dir) => !!pages() && page + dir >= 0 && page + dir < (pages()?.length ?? 0),
    step: (dir) => turn(dir),
  });
  addEventListener("online", mend);
  // Asked for from the other device, the file fills the window alone: a browser gives its full screen only to a hand here.
  view.addEventListener("pointerup", (e) => {
    if (!presenting() || document.fullscreenElement || !document.fullscreenEnabled) return;
    if (!(/** @type {Element} */ (e.target).closest("#stops"))) view.requestFullscreen().catch(() => {});
  });
  view.addEventListener("click", (e) => black && !(/** @type {Element} */ (e.target).closest("#stops")) && lift());
  prev.addEventListener("click", () => walk(-1));
  next.addEventListener("click", () => walk(1));
  /** First or last page, reported to the phone as a tap here is. */
  function jump(/** @type {number} */ to) {
    if (lift()) return;
    const was = { page, step: builds.step };
    refused.delete(keyOf(at));
    // At once, never by a slide: that turns the page later, and the phone would not be told.
    turn(0, to);
    if (page !== was.page || builds.step !== was.step) deps.tapped?.();
  }
  // An open list of files has its keys.
  const typing = (/** @type {EventTarget | null} */ t) =>
    t instanceof Element && t.matches("input, textarea, [role='menu'] *");
  let clicker = false;
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") ask(false);
    // Presenting, Space is Next, as in the Library's large view; a button under the focus keeps it.
    const space = e.key === " " && !(e.target instanceof HTMLButtonElement);
    const dir = space ? 1 : KEYS[e.key];
    const plain = !e.altKey && !e.ctrlKey && !e.metaKey;
    if (!shown || parked || !dir || !plain || !turns() || typing(e.target)) return;
    e.preventDefault();
    walk(dir);
  });

  return {
    /** null takes the viewer down and drops every image. */
    render(/** @type {ScreenView | null} */ nextView) {
      if (!nextView) {
        if (shown) clear();
        shown = null;
        return;
      }
      const id = keyOf(at);
      // A page that could not be read is read again with the next view; a repaint passes the same one.
      if (nextView !== shown) {
        decks.get(id)?.retry(page + 1);
        reopen(id);
        mend();
      }
      const last = JSON.stringify(shown?.items[at]);
      shown = nextView;
      // What reads a text is in before one is presented.
      const texts = nextView.items.flatMap((x) => (x.kind === "file" && isText(x.type) ? [x.type] : []));
      if (texts.length)
        void import("./viewer-text.js").then(
          (m) => texts.forEach(m.warmText),
          () => {},
        );
      parked = false;
      if (!clicker && nextView.items.length) {
        clicker = true;
        void import("./core/clicker.js").then(
          (m) =>
            m.clickerKeys({
              live: () => !!shown && !parked,
              typing,
              presenting,
              pages: () => turns() && !!pages(),
              jump,
              blank: () => blank(!black),
              lift,
            }),
          () => (clicker = false),
        );
        // Failed, an item swaps at once.
        void import("./core/motion.js").then(
          (m) => (fader = m),
          () => {},
        );
      }
      for (const [i, img] of early) images.set(keyOf(i), img);
      early.clear();
      const key = JSON.stringify(nextView.items);
      if (key !== built) {
        built = key;
        // A file joining the list ahead of the selection must not change what is on screen.
        const moved = nextView.items.findIndex((x) => x.id === id);
        at = moved >= 0 ? moved : Math.max(0, Math.min(at, nextView.items.length - 1));
        // Another item added, or its slides ready, leaves the stage as it is: a video plays on.
        if (JSON.stringify(nextView.items[at]) !== last) framed = null;
        ahead(nextView);
      }
      // Followed once, and never while a tap here is on its way.
      const told = nextView.shown;
      const sig = JSON.stringify(told);
      if (!deps.busy?.()) base = nextView.v;
      if (told && sig !== followed && !deps.busy?.()) {
        followed = sig;
        const i = nextView.items.findIndex((x) => x.id === told.item);
        if (i >= 0) {
          if (i !== at) {
            page = 0;
            builds.drop();
          }
          at = i;
          want = told.present && can();
          black = want && !!told.black;
          const resized = zoom !== (told.zoom ?? 0);
          textAt = told.at ?? 0;
          zoom = told.zoom ?? 0;
          sizeText();
          text()?.go(textAt, !resized);
          tuner.ask({
            ...tuneOf(told),
            time: told.time,
            since: black ? undefined : told.since,
            length: told.length,
          });
          builds.hear(told);
          go(0, told.page - 1, told.step ?? 0);
        }
      }
      if (presenting() && !(want && alive())) presenter.present(false);
      else if (want && !presenting() && presentable()) {
        tuner.restartEnded();
        presenter.present(true, true);
      }
      paint();
    },

    /** The `v` of the last view the stage followed: what a report is made on (REL-13). */
    base: () => base,

    /**
     * As `POST /api/screen/shown` takes it; null for a live session's link with no player, which the phone cannot steer
     * (PAIR-13); a demo's card is page 1. A film whose clock is not the server's says where it is
     * now, never where it was when it last spoke; under black it says nothing, and the server keeps the place.
     */
    shown() {
      const item = items()[at];
      const tune = tuner.tune();
      return item && tells(item, shown)
        ? {
            ...{ item: item.id, page: page + 1, present: want, ...builds.shown(), ...tune },
            ...(tune.since === undefined && { time: black ? undefined : tuner.staged()?.place?.(tune.play) }),
            ...(black && { black }),
            ...(textAt ? { at: textAt } : {}),
            ...(zoom ? { zoom } : {}),
          }
        : null;
    },

    /** A transient state hides the stage; presenting, it stays with a status line. @param {string} line */
    park(line) {
      tuner.hold();
      parked = true;
      tellUnmade();
      fileBar.close();
      // A hidden video would play on unseen; unparked, it is set again (as off the stage, paint).
      tuner.hush();
      show(tapSound, false);
      tuner.forget();
      if (!presenting()) return hide();
      for (const part of [frame, prev, next]) show(part, false);
      setText(note, line);
      show(note, true);
    },

    /** A link the launcher would open in a window. @param {string} url @param {number} item @param {OpenMode} mode */
    take(url, item, mode) {
      const target = openTarget(url, location.origin);
      if (mode !== "view") return !!target && fetchOpen(target);
      // Before the first render there is no list: it waits by position.
      const was = shown ? images.get(keyOf(item)) : early.get(item);
      // On stage, it stays: a fresh link would only put its loader back.
      if (was?.ready) return true;
      was?.stop();
      const done = () => deps.onChange();
      // Off this origin: the card, never a window retry.
      /** @type {Shot} */
      const shot = !target
        ? { ready: false, failed: true, fraction: null, stop() {} }
        : isVideoLink(target)
          ? film(target, done)
          : isText(extOf(target))
            ? words(target, { bytes: sizeOf(item), ext: extOf(target), moved: (to) => scrolled(shot, to) }, done)
            : shoot(
                target,
                (s) => waiting && images.get(waiting.key) === s && setProgress(waiting.part, s.fraction),
                done,
              );
      if (!shown) early.set(item, shot);
      else {
        images.set(keyOf(item), shot);
        asked.delete(keyOf(item));
      }
      framed = null;
      if (shown) paint();
      return true;
    },

    item: () => (shown ? (items()[at] ?? null) : null),
    at: () => at,

    waits,
    picks,
    pick,
    present: () => ask(true),
    presentable,
    /** The photo on stage is still on its way. */
    arriving: () => arriving,
  };
}
