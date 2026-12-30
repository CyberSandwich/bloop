// The room screen's viewer (DEMO-01, design.md section 7): the page fetches the launched link itself, and a live
// library deck draws its converted pages (core/live-pages.js). A photo or a video is kept for the session: a second
// mint spends the budget. The parts: viewer-media (photo, video), viewer-place (what must be measured), viewer-rail (the
// list), viewer-present (present mode).
/** @import {Item, OpenMode, ScreenView} from "../../src/shared/protocol.ts" */
/** @import {Minted} from "./types.js" */
/** @import {Shot, Tune} from "./viewer-media.js" */

import { createBuilds, walk as walked } from "./core/builds.js";
import { ANIMATED_TITLE, CANT_PLAY, PREPARING } from "./core/copy-screen.js";
import { openTarget, pagesOf, stepPage, thumbOf } from "./core/demo.js";
import { hostOf, isVideo, itemIcon, itemLine, itemName } from "./core/format.js";
import { loader, setProgress } from "./core/loader.js";
import { linkTo, tile } from "./core/rows.js";
import { converting, onStage } from "./core/states.js";
import { still } from "./core/still.js";
import { swipe } from "./core/swipe.js";
import { byId, el, setText, show } from "./core/ui.js";
import { glyphOf } from "./shared/formats.js";
import { TUNE, tuneOf } from "./shared/session.js";
import { fetchOpen } from "./viewer-lazy.js";
import { film, STAGED, shoot } from "./viewer-media.js";
import { createPlacement } from "./viewer-place.js";
import { createPresenter } from "./viewer-present.js";
import { createRail } from "./viewer-rail.js";

/** A link's name ends in its type (mintLink). */
const isVideoLink = (/** @type {string} */ url) => {
  const ext = new URL(url).pathname.split(".").pop() ?? "";
  return glyphOf(ext) === "video";
};

/** How a document shows: portrait pages (taller than wide) scroll as one column; slides page one at a time. */
const pageMode = (/** @type {number} */ width, /** @type {number} */ height) => (height > width ? "scroll" : "paged");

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
 * @param {{relink: (item: number) => Promise<Minted>, bundle: (item: number) => Promise<string | null>, onChange: () => void, tapped?: () => void, drawn?: (view: ScreenView) => void, busy?: () => boolean}} deps
 * tapped: a tap here changed what it shows; drawn: what the phone asked for is on the stage; busy: a tap's report is on
 * its way; bundle: a converted item's link
 */
export function createViewer(deps) {
  const side = byId("side");
  const view = byId("view");
  const frame = byId("frame");
  const prev = /** @type {HTMLButtonElement} */ (byId("prev"));
  const next = /** @type {HTMLButtonElement} */ (byId("next"));
  const dots = byId("dots");
  const note = byId("parked");
  const pill = byId("controls");
  const tapSound = byId("b-sound");
  const rail = createRail({ side, list: byId("items"), handle: byId("handle"), select: (i) => select(i) });
  const presenter = createPresenter({
    view,
    frame,
    stop: byId("b-stop"),
    ask: (on) => ask(on),
    parked: () => parked,
    hide: () => hide(),
    dragged: () => slide.dragged(),
  });
  const { presenting } = presenter;
  const place = createPlacement({ frame, pill, dots, tapSound, prev, next, presenting });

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
  /** @type {Set<string>} */
  const tall = new Set();
  /** A live deck's page reader, and the bundle link it reads, by server id. @type {Map<string, ReturnType<typeof import("./core/live-pages.js").openDeck>>} */
  const decks = new Map();
  /** @type {Map<string, string>} */
  const bundles = new Map();
  /** Bumped by every clear: a link minted for an earlier session is never installed. */
  let epoch = 0;
  const seen = new IntersectionObserver(
    (entries) => {
      const was = page;
      for (const e of entries) if (e.isIntersecting) page = Number(e.target.getAttribute("data-page"));
      paintDots();
      if (page !== was) deps.tapped?.();
    },
    { root: frame, threshold: 0.5 },
  );

  const items = () => shown?.items ?? [];
  const keyOf = (/** @type {number} */ i) => items()[i]?.id ?? "";
  /** Presenting as asked, held until the item can present. */
  let want = false;
  /** The picture is hidden behind black: the phone's button, or a clicker's blank key. */
  let black = false;
  let followed = "";
  /** A video's play state (design.md section 7, Video), and what the one on stage was last set to. */
  /** @type {Tune} */
  let tune = { ...TUNE };
  let tuned = "";
  const pages = () => {
    const item = items()[at];
    return item && shown ? pagesOf(item, shown) : null;
  };

  function picture(/** @type {string} */ base, /** @type {number} */ n, /** @type {number} */ of) {
    const it = items()[at];
    const pdf = it?.kind === "file" && it.type === "pdf";
    const img = el("img", {
      src: `${base}.webp`,
      decoding: "async",
      alt: `${pdf ? "Page" : "Slide"} ${n + 1} of ${of}`,
      "data-page": String(n),
    });
    const key = keyOf(at);
    img.addEventListener("load", () => {
      for (const n of [img, view]) n.style.setProperty("--ratio", String(img.naturalWidth / img.naturalHeight));
      if (n === 0 && !tall.has(key) && pageMode(img.naturalWidth, img.naturalHeight) === "scroll") {
        tall.add(key);
        framed = null;
        paint();
      }
    });
    return el("picture", {}, [el("source", { type: "image/avif", srcset: `${base}.avif` }), img]);
  }

  /** Present holds for pages, or a photo or video on its way. */
  const can = () => !!pages() || onStage(items()[at] ?? null);
  /** Presentable now or when its photo lands: a re-present has no gesture for full screen. */
  const alive = () => can() && !images.get(keyOf(at))?.failed && !refused.has(keyOf(at));

  /** Where each item was left, by server id; a session's end empties it (clear). @type {Map<string, {page: number, step: number}>} */
  const lastPlace = new Map();
  /** Remembers the place of the item on stage before another takes its place. */
  const leave = () => lastPlace.set(keyOf(at), { page, step: builds.shown().step });

  function select(/** @type {number} */ i) {
    // A new item starts as a phone's command starts it: playing, sound tried again; the same one keeps its state.
    if (i !== at) tune = { ...TUNE };
    // A deck left on page 3 at its second build comes back there; the row of the item already on stage starts it over.
    const back = i !== at ? lastPlace.get(items()[i]?.id ?? "") : undefined;
    leave();
    at = i;
    builds.drop();
    page = builds.settle(Math.min(back?.page ?? 0, Math.max(0, (pages()?.length ?? 1) - 1)), back?.step ?? 0);
    want &&= can();
    black = false;
    rail.close();
    // A deck that was refused (a failed mint) is asked for again when its row is chosen.
    refused.delete(keyOf(i));
    deps.onChange();
    deps.tapped?.();
  }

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
    if (tall.has(keyOf(at))) frame.querySelector(`[data-page="${page}"]`)?.scrollIntoView({ block: "start" });
    else paint();
    if (builds.reports({ tap: to < 0, page, was })) deps.tapped?.();
  }

  /** Next or Prev from a key or a button: a build while the page has one that way, else the page. */
  function walk(/** @type {number} */ dir) {
    if (lift()) return;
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

  /** A clip that played to its end starts over when presented, from either entry; one paused mid-way keeps its place. */
  function restartEnded() {
    const video = staged()?.node;
    if (!(video instanceof HTMLVideoElement) || !video.ended) return;
    video.currentTime = 0;
    tune = { ...tune, play: true };
    play();
  }

  /** Black over the picture, and a video under it stopped; it plays on when the picture is back. */
  function dim() {
    const on = black && presenting();
    if (view.classList.toggle("is-black", on)) hush(frame.querySelector("video"));
    if (on) tuned = "";
  }

  /** While black, a key or a tap only brings the picture back. @returns {boolean} whether it did */
  function lift() {
    if (!black) return false;
    blank(false);
    return true;
  }

  function blank(/** @type {boolean} */ on) {
    if (on && !presenting()) return;
    black = on;
    dim();
    play();
    deps.tapped?.();
  }

  function ask(/** @type {boolean} */ on) {
    if (on === want && on === presenting()) return;
    want = on;
    black = false;
    rail.close();
    if (on && !presenting()) restartEnded();
    presenter.present(on);
    deps.tapped?.();
  }

  const buildList = () => shown && rail.build(shown, bundles);

  /** @param {Item} item */
  function card(item, unplayable = false) {
    const host = item.kind === "link" ? hostOf(item.url) : "";
    return el("div", unplayable ? { class: "item-card", role: "alert" } : { class: "item-card" }, [
      tile(itemIcon(item)),
      el("p", { class: "item-title" }, [unplayable ? CANT_PLAY : host || itemName(item)]),
      el("p", { class: "small" }, [item.kind === "link" ? item.title : converting(item) ? PREPARING : itemLine(item)]),
      ...(item.kind === "link"
        ? [linkTo(item.url, { class: "btn primary" }, [`Open ${host}`, el("span", { class: "sr" }, [" in a New Tab"])])]
        : []),
    ]);
  }

  function image(/** @type {number} */ i) {
    const key = keyOf(i);
    const shot = images.get(key);
    if (shot || asked.has(key) || refused.has(key)) return shot ?? null;
    // While approved, the launch item's link is the launcher's to recover; a second ask would spend a mint.
    if (shown?.state === "approved" && shown.items.findIndex((x) => x.kind === "file") === i) return null;
    asked.add(key);
    deps.relink(i).then(() => {
      asked.delete(key);
      if (shown && !images.has(key)) refused.add(key);
      paint();
    });
    return null;
  }

  /** A live deck's pages are drawn from its bundle (core/live-pages.js); the demo's are pictures. */
  const lived = () => !!pages() && shown?.mode === "live";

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
    deps.bundle(i).then(async (url) => {
      const m = url ? await import("./core/live-pages.js").catch(() => null) : null;
      // An answer from before a reset belongs to a session that is over: its link is revoked.
      if (era !== epoch) return;
      asked.delete(key);
      if (!shown) return;
      if (m && url) {
        decks.set(key, m.openDeck(url, deps.onChange));
        bundles.set(key, url);
        buildList();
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

  function paintDots() {
    const p = pages();
    if (parked) return;
    // The text first: a growing segment is measured with it.
    if (p) {
      prev.disabled = page === 0 && builds.step === 0;
      next.disabled = page === p.length - 1 && builds.step >= builds.steps;
      setText(dots, `${page + 1} / ${p.length}`);
    }
    place.setDots(!!p && p.length > 1);
  }

  function paint() {
    const v = shown;
    const item = items()[at];
    if (!v || !item || parked) return;
    rail.mark(v, at);

    const p = pages();
    const live = lived();
    const scroll = !!p && !live && tall.has(keyOf(at));
    // A deck or PDF not converted has no pages, only a card; a converted deck is drawn like a photo, a page at a time.
    const photo = live || (!p && onStage(item));
    const key = keyOf(at);
    const reader = live ? deck(at) : null;
    // The neighbors first: the page asked for last is the one the reader keeps.
    if (reader && page > 0) reader.shot(page);
    if (reader && p && page < p.length - 1) reader.shot(page + 2);
    const shot = live ? (reader?.shot(page + 1) ?? null) : photo ? image(at) : null;
    const calls = live && !animator?.live() && !whole(page);
    const img = shot?.ready && !calls ? shot.node : null;
    const loading = photo && !img && alive() && !shot?.failed;
    arriving = loading;
    // A page still on its way leaves the last one in place.
    const keeps = live && !img && !shot?.failed && !!framed?.startsWith(`l${at}:`);
    const stood = img ? `i${at}` : loading ? `w${at}` : `c${at}`;
    const want = keeps
      ? framed
      : live && img
        ? `l${at}:${page}`
        : p && !live
          ? `p${at}:${scroll ? "all" : page}`
          : stood;
    if (want !== framed) {
      framed = want;
      /** @type {HTMLElement[]} */
      let nodes;
      if (scroll && p) nodes = p.map((base, n) => picture(base, n, p.length));
      else if (p && !live) nodes = [picture(p[page] ?? "", page, p.length)];
      else if (img) {
        img.setAttribute("aria-label", live ? `Slide ${page + 1} of ${p?.length}` : itemName(item));
        nodes = [img];
      } else if (loading) {
        // While the photo loads, the loader holds the stage in its box, over the row's thumbnail.
        if (waiting?.key !== key) {
          const part = loader(itemName(item), calls ? null : thumbOf(item, v));
          part.classList.add("stand-in");
          waiting = { key, part };
        }
        nodes = [waiting.part];
      } else nodes = [card(item, !!shot?.failed && isVideo(item))];
      const commit = () => {
        if (building !== nodes) return;
        building = null;
        seen.disconnect();
        view.classList.toggle("is-card", !(p && !live) && !img && !loading);
        // Another item, or a photo after its loader, cross-fades over the last (core/motion.js); a page turn or a
        // document scrolling as one column (to or from; its pages are many) swaps at once. One still fading out from an
        // earlier change leaves now.
        const last = /** @type {HTMLElement[]} */ ([...frame.children]).filter((n) => !nodes.includes(n) && !n.inert);
        const cross = fader && !still() && last.length === 1 && !scroll && !(p && stagedKey === key);
        frame.classList.toggle("is-scroll", scroll);
        const leaving = frame.querySelector("video");
        if (!nodes.some((n) => n === leaving || n.contains?.(leaving))) hush(leaving);
        for (const n of nodes) n.inert = false;
        // The animated frame is never taken out: a node that is moved reloads (core/animated.js ends it for that).
        const kept = frame.querySelector("iframe");
        if (kept) {
          for (const n of /** @type {HTMLElement[]} */ ([...frame.children]))
            if (n !== kept && !nodes.includes(n) && !(cross && last.includes(n))) n.remove();
          kept.before(...nodes, ...(cross ? last : []));
        } else frame.replaceChildren(...nodes, ...(cross ? last : []));
        stagedKey = key;
        if (!loading) waiting = null;
        if (cross) fader?.crossfade(nodes, last);
        if (scroll && p) {
          frame.querySelector(`[data-page="${page}"]`)?.scrollIntoView({ block: "start" });
          for (const one of frame.querySelectorAll("img")) seen.observe(one);
        }
        // Under the last item fading out, the new one's box is the one the place reads.
        const target =
          frame.querySelector(STAGED) ?? frame.querySelector(".stand-in:not([inert])") ?? frame.firstElementChild;
        place.watch([target, view]);
        // A swap moves or replaces the video: it is set again.
        tuned = "";
        play();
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
      for (const n of [img ?? waiting?.part, frame.querySelector("iframe"), view])
        n?.style.setProperty("--ratio", String(ratio));
    }
    show(view, true);
    show(frame, true);
    show(note, false);
    show(prev, !!p && !scroll && (p.length > 1 || builds.steps > 0));
    show(next, !!p && !scroll && (p.length > 1 || builds.steps > 0));
    paintDots();
    animate();
    dim();
    play();
    settled();
  }

  /** Tells the page once the stage holds what the phone asked for last (`view.awaits`). */
  function settled() {
    const told = shown?.shown;
    if (!shown?.awaits || !told || building || arriving || JSON.stringify(told) !== followed) return;
    if (told.item === keyOf(at) && (!pages() || told.page === page + 1)) deps.drawn?.(shown);
  }

  /** Off the stage or parked, a video stops and reports nothing: its events would retune the item after it. */
  const hush = (/** @type {HTMLVideoElement | null} */ v) => {
    if (!v) return;
    v.onplay = v.onpause = v.onvolumechange = null;
    v.pause();
  };

  /** The current item's video when it is the one in the frame: never another video still showing in its place. */
  const staged = () => {
    const shot = parked ? undefined : images.get(keyOf(at));
    return shot?.tune && shot.node && frame.contains(shot.node) ? shot : undefined;
  };

  /** Sets the video on stage to `tune`, once per change (viewer-video.js); what it reports back is reported on. */
  function play() {
    if (view.classList.contains("is-black")) return;
    const set = staged()?.tune;
    show(tapSound, !!set && tune.sound === "blocked");
    place.fitSound();
    const key = set ? keyOf(at) + tune.play + tune.sound : "";
    if (key === tuned) return;
    tuned = key;
    const mine = keyOf(at);
    set?.(tune, (/** @type {Tune} */ next) => {
      // A late answer for an item no longer on stage, or while parked, is not this one's.
      if (parked || keyOf(at) !== mine || (next.play === tune.play && next.sound === tune.sound)) return;
      tune = next;
      tuned = "";
      play();
      deps.tapped?.();
    });
  }

  function hide() {
    rail.hide();
    show(view, false);
    place.setDots(false, true);
  }

  function clear() {
    for (const shot of [...images.values(), ...early.values()]) shot.stop();
    images.clear();
    early.clear();
    waiting = null;
    building = null;
    epoch += 1;
    asked.clear();
    refused.clear();
    for (const reader of decks.values()) reader.stop();
    decks.clear();
    bundles.clear();
    lastPlace.clear();
    animator?.stop();
    grounded.clear();
    builds.drop();
    seen.disconnect();
    rail.clear();
    frame.replaceChildren();
    built = framed = null;
    stagedKey = "";
    at = page = 0;
    parked = want = black = false;
    followed = tuned = "";
    tune = { ...TUNE };
    hide();
    // A hidden stage while presenting is a black screen: only a real end leaves it.
    presenter.present(false);
  }

  /** Pages, a loaded photo or a playable video; a link or a file card has nothing to present. */
  const presentable = () => !!pages() || !!images.get(keyOf(at))?.ready;
  let arriving = false;

  // Only pages swipe (a drag on a video scrubs, a scrolling document scrolls): the page on show follows the drag with its
  // neighbour beside it. A swipe that ends on a zone it began on would page twice; core/swipe.js swallows that click.
  const slide = swipe(view, {
    box: frame,
    face: () => {
      // A drag moves the page image: the frame is clear while it lasts (viewer.css), and the turn lands on a page.
      const n =
        pages() &&
        !tall.has(keyOf(at)) &&
        whole(page) &&
        frame.querySelector(":scope > :is(picture, canvas):not([inert])");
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
  // The gesture sound, and a play refused even muted, need; the video's own events then report it.
  tapSound.addEventListener("click", () => {
    const video = /** @type {HTMLVideoElement | undefined} */ (staged()?.node);
    if (!video) return;
    video.muted = false;
    if (video.paused) video.play().catch(() => {});
  });
  view.addEventListener("click", (e) => black && !(/** @type {Element} */ (e.target).closest("#b-stop")) && lift());
  prev.addEventListener("click", () => walk(-1));
  next.addEventListener("click", () => walk(1));
  /** First or last page, reported to the phone as a tap here is. */
  function jump(/** @type {number} */ to) {
    if (lift()) return;
    const was = { page, step: builds.step };
    go(0, to);
    if (page !== was.page || builds.step !== was.step) deps.tapped?.();
  }
  const typing = (/** @type {EventTarget | null} */ t) =>
    t instanceof Element && (rail.contains(t) || t.matches("input, textarea"));
  let clicker = false;
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") ask(false);
    const dir = KEYS[e.key];
    const plain = !e.altKey && !e.ctrlKey && !e.metaKey;
    if (!shown || parked || !dir || !plain || !pages() || typing(e.target)) return;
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
      shown = nextView;
      parked = false;
      if (!clicker && nextView.items.length) {
        clicker = true;
        void import("./core/clicker.js").then(
          (m) =>
            m.clickerKeys({
              live: () => !!shown && !parked,
              typing,
              presenting,
              can,
              pages: () => !!pages(),
              ask,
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
        framed = null;
        // A file joining the list ahead of the selection must not change what is on screen.
        const moved = nextView.items.findIndex((x) => x.id === id);
        at = moved >= 0 ? moved : Math.max(0, Math.min(at, nextView.items.length - 1));
        buildList();
      }
      // Followed once, and never while a tap here is on its way.
      const told = nextView.shown;
      const sig = JSON.stringify(told);
      if (told && sig !== followed && !deps.busy?.()) {
        followed = sig;
        const i = nextView.items.findIndex((x) => x.id === told.item);
        if (i >= 0) {
          if (i !== at) {
            leave();
            page = 0;
            builds.drop();
          }
          at = i;
          rail.close();
          want = told.present && can();
          black = want && !!told.black;
          tune = tuneOf(told);
          builds.hear(told);
          go(0, told.page - 1, told.step ?? 0);
        }
      }
      if (presenting() && !(want && alive())) presenter.present(false);
      else if (want && !presenting() && presentable()) {
        restartEnded();
        presenter.present(true, true);
      }
      paint();
    },

    /** As `POST /api/screen/shown` takes it; a link's card is page 1. */
    shown() {
      const item = items()[at];
      return item
        ? { item: item.id, page: page + 1, present: want, ...builds.shown(), ...tune, ...(black ? { black } : {}) }
        : null;
    },

    /** A transient state hides the stage; presenting, it stays with a status line. @param {string} line */
    park(line) {
      parked = true;
      // A hidden video would play on unseen; unparked, it is set again (as off the stage, paint).
      hush(frame.querySelector("video"));
      show(tapSound, false);
      tuned = "";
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
      const shot = !target
        ? { ready: false, failed: true, fraction: null, stop() {} }
        : isVideoLink(target)
          ? film(target, done)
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

    presentable,
    /** The photo on stage is still on its way. */
    arriving: () => arriving,
    present: ask,
  };
}
