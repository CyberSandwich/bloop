// The gallery's states for a live session of a library file (the room screen's viewer, the phone's remote and the Up
// Next pick). fixtures.js registers them with its own builders, so a state is built the way every other one is.
import { chosenFrom, NOW, tree } from "./fixtures-files.js";
import { ok, refuse } from "./stubs.js";

const MB = 1024 * 1024;
const abs = (/** @type {string} */ path) => new URL(path, location.href).href;
/** Three pages in one pack, read by range as the bundle's are (public/dev/fixtures/bundle). */
const BUNDLE = "/dev/fixtures/bundle/";
const SLIDES = ["/img/demo-slide-1.webp", "/img/demo-slide-2.webp", "/img/demo-slide-3.webp"];

/** @param {string} id @param {string} name @param {string} type @param {string} show @param {object | null} derived */
const library = (id, name, type, show, derived) => ({ kind: "file", id, name, type, size: 4 * MB, show, derived });
const READY = { slides: true, pdf: true, pages: SLIDES.length, motion: false };
const DECK = library("i1", "Quarterly Review.pptx", "pptx", "deck", READY);
const CONVERTING = library("i1", "Quarterly Review.pptx", "pptx", "deck", null);
const PHOTO = library("i1", "Site Photo.jpg", "jpg", "image", null);
const VIDEO = library("i1", "Site Tour.mp4", "mp4", "video", null);
const withNotes = (/** @type {any} */ item, /** @type {boolean} */ notes) => ({
  ...item,
  extra: { notes, fontsMissing: [] },
});
const NOTES = ["", "Open with the problem.", "Three numbers matter here."];
/** What a deck says of itself once its slides are made. */
export const MADE = { derived: READY, extra: { notes: false, fontsMissing: [] } };
/** The preview's picture of a slide. @param {any} _body @param {URLSearchParams} query */
export async function slidePicture(_body, query) {
  const page = Number(query.get("page")) || 1;
  const bytes = await (await fetch(SLIDES[page - 1] ?? SLIDES[0] ?? "")).blob();
  return ok(bytes, { "Content-Type": "image/webp" });
}
/** A member's library with modules off. */
const plain = () => {
  const all = tree();
  return { ...all, switches: { ...all.switches, modules: "off" } };
};
/** New Module, once the chooser has its rows: a button of its own, or on a phone a row of Add's menu. */
const NEW = { wait: "#list .fm-row", act: "new-module" };
/** The phone's list as it says modules are open to this member. */
const modulesOpen = (/** @type {object[]} */ items) => ({ "GET /api/files": () => ok({ items, modules: "on" }) });

/** @param {{screen: any, phone: any, screenView: any, phoneView: any, shown: any, ends: any, entry: any}} b */
export function liveStates(b) {
  const open = (/** @type {object} */ items, /** @type {object} */ at = {}) =>
    b.screenView({ state: "open", openMode: "protocol", items, ...b.ends(), shown: b.shown("i1", at) });
  /** The room screen with a live link route: the bundle's address, or the photo's own bytes. */
  const room = (/** @type {string} */ id, /** @type {string} */ title, /** @type {any} */ view) => {
    const state = b.screen(id, title, view);
    state.api["POST /api/screen/link"] = (/** @type {any} */ body) =>
      ok({
        item: body?.item ?? 0,
        links: b.linkSet(
          body?.purpose === "bundle" ? { bundle: abs(BUNDLE) } : { view: abs("/dev/fixtures/portrait.jpg") },
        ),
      });
    return state;
  };
  const waiting = room(
    "s-staged-waiting",
    "Connected, two files added",
    b.screenView({ state: "claimed", kind: "guest", stagedCount: 2 }),
  );
  /** The screen takes a command: the phone's view comes back with it, a version newer each time. */
  let version = 1;
  const control = (/** @type {any} */ item, /** @type {any} */ command) => {
    version += 1;
    const { seq, ...shown } = command;
    return ok(b.phoneView({ state: "open", openMode: "protocol", ...b.ends(), items: [item], shown, seq, v: version }));
  };
  const remote = (
    /** @type {string} */ id,
    /** @type {string} */ title,
    /** @type {any} */ item,
    /** @type {object} */ at,
    /** @type {object} */ o = {},
  ) =>
    b.phone(
      id,
      title,
      b.phoneView({ state: "open", openMode: "protocol", ...b.ends(), items: [item], shown: b.shown("i1", at) }),
      {
        notes: NOTES,
        api: {
          "POST /api/control": (/** @type {any} */ command) => control(item, command),
          "GET /api/notes/slide": slidePicture,
        },
        ...o,
      },
    );
  const LISTED = [
    b.entry({ ...DECK, id: "u1:1", name: "Opening Keynote.pptx" }, 6 * MB),
    b.entry({ ...DECK, id: "u2:1", name: "Closing Remarks.pptx" }, 2 * MB, 30 * 60_000),
    b.entry({ ...PHOTO, id: "u3:1", name: "Site Photo.jpg" }, 3 * MB, 5 * 24 * 60 * 60_000),
  ];

  return [
    waiting,
    room("s-view-live-deck", "Live: a converted deck", open([DECK], { page: 2, present: true })),
    room("s-view-live-photo", "Live: a photo", open([PHOTO], { present: true })),
    room("s-view-live-converting", "Live: a deck still converting", open([CONVERTING])),
    remote("p-remote-live-notes", "Live remote: presenting with notes", withNotes(DECK, true), {
      page: 2,
      present: true,
    }),
    remote("p-remote-live-nonotes", "Live remote: presenting, no notes", withNotes(DECK, false), {
      page: 2,
      present: true,
    }),
    remote(
      "p-remote-live-nopreview",
      "Live remote: the slide's picture does not load",
      withNotes(DECK, true),
      { page: 2 },
      { api: { "GET /api/notes/slide": () => refuse("not_found", 404) } },
    ),
    remote(
      "p-remote-live-swipe",
      "Live remote: swiped to the last slide",
      withNotes(DECK, true),
      { page: 1 },
      {
        steps: [{ swipe: [".fm-stage", -200] }, { swipe: [".fm-stage", -200] }],
      },
    ),
    ...[PHOTO, VIDEO].flatMap((item) =>
      [false, true].map((present) => {
        const noun = item === VIDEO ? "video" : "photo";
        return remote(
          `p-remote-live-${noun}${present ? "-on" : ""}`,
          `Live: a ${noun} on the screen${present ? ", presenting" : ""}`,
          item,
          { present },
        );
      }),
    ),
    b.phone("p-choose-live-upnext", "Live: three files to choose", b.phoneView({}), {
      files: LISTED,
    }),
    remote(
      "p-add-live",
      "Live: more to add to the session",
      withNotes(DECK, true),
      { page: 2 },
      {
        // The member's own library, with all it adds; modules are off, as they are live.
        api: { ...chosenFrom(plain), "GET /api/notes/slide": slidePicture },
        clock: NOW,
        steps: [{ wait: "[data-add]:not([hidden])", click: "[data-add]" }],
      },
    ),
    // New Module where files are chosen: modules open to the member, as the list then says.
    ...[
      ["p-choose-module", "Choose: New Module stands by the other adds", []],
      ["p-choose-module-kinds", "Choose: New Module's kinds", [NEW]],
      // The fifth row is Clock, a kind with presets of its own; the menu is a sheet on the phone, else a popover.
      [
        "p-choose-module-kind",
        "Choose: a kind's own presets",
        [NEW, { click: ":is(.sheet-menu, .menu) .menu-item:nth-of-type(5)" }],
      ],
    ].map(([id, title, steps]) =>
      b.phone(id, title, b.phoneView({}), { api: modulesOpen(LISTED), steps: /** @type {object[]} */ (steps) }),
    ),
    b.phone(
      "p-add-live-module",
      "Live: New Module in the list to add from",
      b.phoneView({
        state: "open",
        openMode: "protocol",
        ...b.ends(),
        items: [DECK],
        shown: b.shown("i1", { page: 1 }),
      }),
      {
        api: modulesOpen(LISTED),
        steps: [{ wait: "[data-add]:not([hidden])", click: "[data-add]" }, NEW],
      },
    ),
  ];
}
