// The gallery's states of a phone or a computer that presents (/a in a live session): several files at once, every kind, the
// barest and the fullest, a module in the page's own frame, and what fails or waits. fixtures.js registers them with its own
// builders. What the server cannot give yet is the sample's own: a large picture of every page, photo and film, from the
// route that today answers a converted file's small pages alone.
/** @import {AnyRules, Game} from "../js/modules/contract.js" */
import { act, reset, seen, undo } from "../js/modules/game.js";
import { RULES } from "../js/modules/rules.js";
import { chosenFrom, tree } from "./fixtures-files.js";
import { MODULE_STATES, played } from "./fixtures-modules.js";
import { OFFLINE, ok, refuse } from "./stubs.js";

const MB = 1024 * 1024;
const SLIDES = [1, 2, 3, 4, 5].map((n) => `/img/demo-slide-${n}.webp`);
/** What the route draws of a file with no pages, by its id. @type {Record<string, string>} */
const STILLS = {
  photo: "/dev/fixtures/portrait.jpg",
  wide: "/img/demo-horizontal.webp",
  film: "/img/demo-slide-2.webp",
  tallfilm: "/img/demo-vertical.webp",
};
/** Files whose pages have another shape than the sample's slides, by id: their pages are drawn, no file of ours needed. @type {Record<string, [number, number, string]>} */
const DRAWN = {
  tall: [1080, 1920, "#f3e3d3"],
  handout: [1240, 1754, "#ffffff"],
  sheet: [1754, 1240, "#ffffff"],
};

/** What the drawn pages say, a paragraph each, going round. */
const PROSE = [
  "A tariff is a tax on goods that cross a border. The importer pays it, and most of it reaches the shopper as a higher price. What the state collects is the smallest of its effects.",
  "Two countries gain from trade even when one of them makes everything with less work. Each does best to make what it gives up least for, and to buy the rest from the other.",
  "In the worked example Home makes four yards of cloth or two casks of wine in an hour. Abroad makes one of either. Home gives up half a cask for each yard; Abroad gives up a whole one.",
  "Prices then settle between the two. Where they settle decides who gains more, and that is what most arguments about trade are really about, whatever they say they are about.",
  "Losses fall on few people and can be seen: a mill closes, and a town knows its name. Gains are spread thin over many: a shirt costs a little less, and nobody writes a letter about it.",
  "For the group task, take one good and one country. Say who pays, who is paid, and what each of them would do next year. Leave the slogans at the door, and bring one number.",
  "Reading for next week: chapters three and four, and the short note on quotas. Come with one question that the reading did not answer, written down in a full sentence.",
];

/** A page of a title and text, in the file's shape. @param {[number, number, string]} shape @param {number} page @returns {Promise<Blob>} */
async function drawnPage([w, h, ground], page) {
  const canvas = Object.assign(document.createElement("canvas"), { width: w, height: h });
  const pen = /** @type {CanvasRenderingContext2D} */ (canvas.getContext("2d"));
  const edge = w / 10;
  pen.fillStyle = ground;
  pen.fillRect(0, 0, w, h);
  pen.fillStyle = "#33322e";
  pen.font = `600 ${w / 14}px system-ui`;
  pen.fillText(`Page ${page}`, edge, edge * 1.8);
  const size = Math.min(w, h) / 38;
  pen.font = `${size}px system-ui`;
  let y = edge * 2.8;
  for (let i = page - 1; y < h - edge; i++, y += size * 1.1) {
    let line = "";
    for (const word of [...(PROSE[i % PROSE.length] ?? "").split(" "), ""]) {
      const next = line ? `${line} ${word}` : word;
      if (word && pen.measureText(next).width < w - 2 * edge) {
        line = next;
        continue;
      }
      if (y < h - edge) pen.fillText(line, edge, y);
      line = word;
      y += size * 1.55;
    }
  }
  return new Promise((done, fail) => canvas.toBlob((b) => (b ? done(b) : fail(Error("no page"))), "image/png"));
}

/** Read when a state is asked for a picture, never as the fixtures load. @param {any} _body @param {URLSearchParams} query */
async function picture(_body, query) {
  const page = Number(query.get("page")) || 1;
  if (query.get("item") === "gone") return refuse("not_found", 404);
  const drawn = DRAWN[query.get("item") ?? ""];
  if (drawn) return ok(await drawnPage(drawn, page));
  const src = STILLS[query.get("item") ?? ""] ?? SLIDES[(page - 1) % SLIDES.length] ?? "";
  return ok(await (await fetch(src)).blob());
}

/** @param {string} id @param {string} name @param {string} type @param {string} show @param {object} [more] */
const file = (id, name, type, show, more = {}) => ({
  kind: "file",
  id,
  name,
  type,
  size: 4 * MB,
  show,
  derived: null,
  ...more,
});
/** @param {number} pages @param {boolean} [notes] */
const made = (pages, notes = false) => ({
  derived: { slides: true, pdf: true, pages, motion: false },
  extra: { notes, fontsMissing: [] },
});
const LECTURE = "Lecture 5 - Trade and Tariffs.pptx";
const DECK = file("i1", LECTURE, "pptx", "deck", made(5));
const NOTED = { ...DECK, ...made(5, true) };
const PHOTO = file("photo", "Site Photo.jpg", "jpg", "image");
const WIDE = file("wide", "Horizontal.jpg", "jpg", "image");
const FILM = file("film", "Site Tour.mp4", "mp4", "video");
/** A deck before its slides are made, or whose slides never will be. @param {object} [more] */
const UNMADE = (more = {}) => file("i1", LECTURE, "pptx", "deck", more);
const HANDOUT = file("doc", "Handout.pdf", "pdf", "pdf", made(12));
const LINK = { kind: "link", id: "link", url: "https://example.com/talk", title: "A Talk on Startups" };
/** The fewest files that show every kind a session can hold, each in the shapes it comes in. */
const KINDS = [
  file("sheet", "Floor Plans, Wide.pdf", "pdf", "pdf", { ...made(4), folderId: "posters" }),
  file("tall", "Poster Talk, Tall.pptx", "pptx", "deck", { ...made(8), folderId: "posters" }),
  file("handout", "Handout, Tall.pdf", "pdf", "pdf", { ...made(12), folderId: "handouts" }),
  file("md", "Lecture Notes.md", "md", "text", { size: 3200, folderId: "handouts" }),
  file("txt", "Speaker Notes.txt", "txt", "text", { size: 600, folderId: "handouts" }),
  { ...FILM, folderId: "films" },
  file("tallfilm", "Stage Clip, Tall.mp4", "mp4", "video", { folderId: "films" }),
  {
    folderId: "films",
    kind: "link",
    id: "youtube",
    url: "https://www.youtube.com/watch?v=CULVBpF5UEQ",
    title: "Memory Management is easy? Well, sort of...",
  },
  {
    folderId: "films",
    kind: "link",
    id: "ted",
    url: "https://www.ted.com/talks/sir_ken_robinson_do_schools_kill_creativity",
    title: "Do Schools Kill Creativity?",
  },
  {
    folderId: "films",
    kind: "link",
    id: "loom",
    url: "https://www.loom.com/share/0281766fa2d04bb788eaf19e65135184",
    title: "Loom, a Screen Recording",
  },
  {
    kind: "link",
    id: "page",
    url: "https://en.wikipedia.org/wiki/Comparative_advantage",
    title: "Comparative Advantage - Wikipedia",
    preview: "/img/demo-slide-3.webp",
  },
  { ...WIDE, folderId: "media" },
  { ...PHOTO, folderId: "media" },
  { ...DECK, ...made(5, true) },
  file("many", "All Lectures, 100 Slides.pptx", "pptx", "deck", made(100)),
  file("new", "New Slides, Preparing.pptx", "pptx", "deck"),
  file("gone", "Old Slides, No Preview.pptx", "pptx", "deck", made(5)),
];
/** Their ids in their owner's library, but for one whose file came from the phone. */
const OWN_IDS = Object.fromEntries(KINDS.filter((x) => x.id !== "gone").map((x) => [x.id, `own-${x.id}`]));
/** That library: the session's files are in it, among others. */
const ownLibrary = () => {
  const all = tree();
  const mine = KINDS.flatMap((x) => (OWN_IDS[x.id] ? { ...x, own: OWN_IDS[x.id] } : []));
  const { files } = tree(
    mine
      .filter((x) => x.kind === "file")
      .map((/** @type {any} */ x, i) => {
        const thumb = STILLS[x.id] ?? (x.derived && !DRAWN[x.id] ? SLIDES[0] : null);
        return [x.own, x.name, null, 20 + i, x.size / 1024, { pages: x.derived?.pages, thumb }];
      }),
  );
  const links = mine
    .filter((x) => x.kind === "link")
    .map((/** @type {any} */ x) => ({ ...all.links[0], id: x.own, name: x.title, url: x.url, pic: x.preview }));
  return { ...all, files: [...all.files, ...files], links: [...all.links, ...links] };
};
const OWNER_API = { ...chosenFrom(ownLibrary), "GET /api/session/own": () => ok({ own: OWN_IDS }) };
/** Two levels of folders, for the list under the name. */
const FOLDERS = [
  { id: "handouts", parentId: null, name: "Handouts" },
  { id: "posters", parentId: "handouts", name: "Posters and Plans" },
  { id: "media", parentId: null, name: "Photos and Films" },
  { id: "films", parentId: "media", name: "Films" },
];
/** Notes as they are spoken from: a long one, a short one, a page with none. */
const SPOKEN = [
  [
    "Welcome everybody. Say how long this takes: **forty minutes**, then ten for questions. Phones can stay on, as the poll later needs them.",
    "Start with the shirt. Ask who knows what theirs cost, and who knows where it was made. Wait for two or three answers. Somebody always says Portugal.",
    "Then the point of the whole lecture, slowly: **a tariff is a tax that the buyer pays**, and the argument is about who the buyer is.",
    "- Do not go into quotas yet. They come back in part three, and it only confuses people here.\n- If somebody asks about currency:\n  - say it is a good question\n  - take it _at the end_\n- The number to remember is **12 percent**. It is on slide three as well.",
    "The picture is from the market in the square. Most of what is on that plate crossed at least one border, the plate too. That is the bridge to the next slide.",
    "If the room is quiet, use the story of the two bakers. One bakes faster at everything, and still buys her rolls from the other. Let them work out why before you tell them. Give it a full minute, even when it feels long.",
    "If you are behind by now, skip the history. Nobody misses it, and it is in the handout on page two.",
    "Last line before you move on: keep the shirt in mind, because we come back to it when we ask who gains.",
  ].join("\n\n"),
  "Open with the problem.",
  "Three numbers matter here.",
  "",
  "Thank them.",
];
/** The same as PowerPoint has them: `**bold**`, `_italic_`, "- " a bullet, two blanks more for each level. This sample's own shorthand. @param {string} note */
const richOf = (note) =>
  note.split(/\n+/).flatMap((line) => {
    const [, gap = "", dash, text = ""] = /^( *)(- )?(.*)$/.exec(line) ?? [];
    if (!text) return [];
    const runs = text.split(/(\*\*[^*]+\*\*|_[^_]+_)/).flatMap((t) => {
      if (!t) return [];
      if (t.startsWith("**")) return [{ text: t.slice(2, -2), bold: true }];
      return t.startsWith("_") ? [{ text: t.slice(1, -1), italic: true }] : [{ text: t }];
    });
    return [{ ...(dash && { list: "bullet", level: gap.length / 2 }), runs }];
  });
const plainOf = (/** @type {string} */ note) => note.replace(/\*\*|_/g, "");
/** What the text files hold. @type {Record<string, string>} */
const WORDS = { md: "/dev/fixtures/text/Lecture%20Notes.md", txt: "/dev/fixtures/text/Speaker%20Notes.txt" };
const REELS = { film: "/dev/fixtures/media/film.mp4", tallfilm: "/dev/fixtures/media/tallfilm.mp4" };
const LONG = "Cell biology, revision seminar with the worked answers and the figures from the second edition.pptx";
const NOTES = [
  "Welcome everybody, and say how long this takes.",
  "Open with the problem.",
  "Three numbers matter here.",
  "",
  "Thank them.",
];
/** Pages enough for the rail to scroll. */
const MANY = 100;

/** The module states a phone holds, shown here in the page's own frame. */
const PLAYED = ["m-clock-remote-timer", "m-score-remote", "m-chess-remote", "m-poll-remote-open", "m-wheel-remote"];

/** @param {{phone: any, phoneView: any, screen: any, screenView: any, shown: any, ends: any}} b */
export function presentingStates(b) {
  /** @param {any[]} items @param {object} at @param {string} [id] @param {object} [more] */
  const view = (items, at, id = items[0].id, more = {}) =>
    b.phoneView({ state: "open", openMode: "protocol", ...b.ends(), items, shown: b.shown(id, at), ...more });
  /** @param {string} id @param {string} title @param {any} now @param {{api?: object, notes?: string[], rich?: object[][], steps?: object[]}} [o] */
  const state = (id, title, now, { api = {}, ...o } = {}) =>
    b.phone(`p-remote-${id}`, `Presenting: ${title}`, now, {
      notes: NOTES,
      api: { "GET /api/notes/slide": picture, ...api },
      ...o,
    });
  const on = { present: true };
  const several = [DECK, PHOTO, FILM, HANDOUT, LINK];

  /** A module with its rules, so its buttons work as they do in a session. @param {string} from @param {boolean} present */
  function module(from, present) {
    const of = /** @type {(typeof MODULE_STATES)[number]} */ (MODULE_STATES.find((s) => s.id === from));
    const rules = /** @type {AnyRules} */ (RULES[of.module]);
    const who = { role: /** @type {const} */ ("owner"), seat: 0 };
    let game = /** @type {Game} */ (played(rules, of, Date.now()));
    let seq = 0;
    const title = of.title.replace("Phone: ", "").replace(/^./, (a) => a.toUpperCase());
    const item = { kind: "module", id: "i1", title, module: of.module };
    const now = view([item, DECK], { present });
    // Read at each answer: the game as it then is.
    Object.defineProperty(now, "game", {
      enumerable: true,
      get: () => ({
        item: "i1",
        version: rules.version,
        state: seen(rules, game, who),
        undo: game.past.length > 0,
        seq,
      }),
    });
    const tally = () => ({
      shown: null,
      seats: rules.seats?.max ?? 0,
      taken: 0,
      phones: 0,
      open: true,
      players: of.module === "chess",
    });
    const made = state(`${of.module}${present ? "-on" : ""}`, `${title}${present ? "" : ", not on yet"}`, now);
    return Object.assign(made, {
      api: {
        ...made.api,
        "GET /api/join": () => ok(tally()),
        "POST /api/join": () => ok(tally()),
        "POST /api/control/module": (/** @type {any} */ step) => {
          const env = { now: Date.now(), rand: Math.random(), who, text: true };
          const next =
            step.do === "undo"
              ? undo(rules, game)
              : step.do === "reset"
                ? reset(rules, game, env)
                : act(rules, game, step.act, env);
          if (!next) return refuse("bad_request");
          game = next;
          seq = step.seq;
          return made.api["GET /api/pair/state"]();
        },
      },
    });
  }

  /** The line goes once the session is there: the socket is refused, and no read after the page's first one is answered. @param {any} made */
  function cut(made) {
    const first = made.api["GET /api/pair/state"];
    let reads = 0;
    let lines = 0;
    return {
      ...made,
      api: { ...made.api, "GET /api/pair/state": () => (reads++ ? OFFLINE : first()) },
      // The first socket brings the session, then none does: it stays away.
      frames: () => [...(lines++ ? [] : made.frames()), { t: "error", code: "unauthorized", now: Date.now() }],
    };
  }

  /** A big screen nobody has tapped yet: its browser holds the first film's sound, and someone taps it after a while. @param {any} made */
  function untapped(made) {
    const control = made.api["POST /api/control"];
    let tapped = false;
    /** @type {((frame: object) => void) | undefined} */
    let push;
    made.live = (/** @type {(frame: object) => void} */ to) => {
      push = to;
    };
    let waits = false;
    let moment = () => 0;
    /** @type {any} */
    let last = null;
    made.api["POST /api/control"] = (/** @type {any} */ body) => {
      last = body;
      const sent = Date.now();
      moment = () => (body.time ?? 0) + (body.play ? (Date.now() - sent) / 1000 : 0);
      if (tapped || !body.present || !body.play || body.sound === "off") return control(body);
      if (!waits) {
        waits = true;
        setTimeout(() => {
          tapped = true;
          if (last.sound !== "off")
            push?.({ t: "state", view: control({ ...last, sound: "on", time: moment() }).body });
        }, 9000);
      }
      return control({ ...body, sound: "blocked" });
    };
    let asks = 0;
    made.api["POST /api/control/link"] = (/** @type {{item: string, seq: number}} */ { item, seq }) => {
      const now = control({ ...made.api["GET /api/pair/state"]().body.shown, seq });
      return { ...now, body: { ...now.body, linkOpen: { item, n: ++asks, opened: true } } };
    };
    return made;
  }

  return [
    state("files", "several files, the deck on", view([NOTED, ...several.slice(1)], { page: 2, ...on })),
    untapped(
      state("kinds", "every kind of file", view(KINDS, { page: 1, ...on }, "i1", { folders: FOLDERS }), {
        notes: SPOKEN.map(plainOf),
        rich: SPOKEN.map(richOf),
        api: {
          ...OWNER_API,
          "POST /api/session/download": ({ item }) =>
            ok({ url: { ...WORDS, ...REELS }[item] ?? "/img/demo-horizontal.webp" }),
        },
      }),
    ),
    state(
      "folders",
      "a file two folders deep on, the list open",
      view(KINDS, { page: 1, ...on }, "tall", { folders: FOLDERS }),
      { api: OWNER_API, steps: [{ click: "button.fm-large-name" }] },
    ),
    ...textStates(b, state, view),
    state("files-plain", "several files, no notes", view(several, { page: 1, ...on })),
    state("files-off", "several files, before Present", view(several, { page: 1 })),
    state("files-photo", "several files, the photo on", view(several, on, "photo")),
    state("files-film", "several files, the film on", view(several, on, "film")),
    state("files-wide", "a wide photo on", view([WIDE, ...several], on)),
    state("files-doc", "several files, a document's pages", view(several, { page: 3, ...on }, "doc")),
    state(
      "twelve",
      "twelve files, the first with a long name",
      view(
        [
          file("i1", LONG, "pptx", "deck", made(5)),
          ...Array.from({ length: 11 }, (_, i) =>
            i % 3 === 1
              ? { ...PHOTO, id: `n${i}`, name: `Site Photo ${i + 1}.jpg` }
              : { ...DECK, id: `n${i}`, name: `Seminar ${i + 1}.pptx` },
          ),
        ],
        { page: 2, ...on },
      ),
    ),
    state("hundred", "a hundred pages", view([{ ...DECK, ...made(MANY) }], { page: 57, ...on })),
    state("one", "one page", view([{ ...DECK, ...made(1) }], on)),
    state("last", "the last page", view([DECK], { page: 5, ...on })),
    state("preparing", "a deck still being prepared", view([UNMADE(), PHOTO], {})),
    state("held", "a deck that could not be prepared", view([UNMADE({ held: "failed" }), PHOTO], {})),
    state("lost", "the pages do not load", view(several, { page: 2, ...on }), {
      api: { "GET /api/notes/slide": () => refuse("not_found", 404) },
    }),
    cut(state("reconnecting", "the line is gone", view(several, { page: 2, ...on }))),
    state("guest", "a guest's files", view([DECK, PHOTO], { page: 2, ...on }, "i1", { kind: "guest" })),
    ...PLAYED.flatMap((from) => [module(from, true), module(from, false)]),
  ];
}

/**
 * A text on the phone and on the big screen, which hear each other when both are open in one browser: what the server passes on.
 * @param {any} b @param {(id: string, title: string, now: any, o?: object) => any} state @param {(items: any[], at: object, id?: string, more?: object) => any} view
 */
function textStates(b, state, view) {
  const TEXT = file("md", "Lecture Notes.md", "md", "text", { size: 3200 });
  const LINE = "bloop.sample.text";
  /** @param {string} to @param {any} shown */
  const tell = (to, shown) => {
    const line = new BroadcastChannel(LINE);
    line.postMessage({ to, shown });
    line.close();
  };
  let v = 1;
  /** @param {string} me @param {(shown: any) => object} made */
  const hear = (me, made) => (/** @type {(frame: object) => void} */ push) => {
    new BroadcastChannel(LINE).onmessage = ({ data }) => data.to === me && push({ t: "state", view: made(data.shown) });
  };
  const at = { present: true };
  const phone = state("text", "a long text, the big screen follows", view([TEXT, PHOTO], at), {
    api: { "POST /api/session/download": () => ok({ url: WORDS.md }) },
  });
  const control = phone.api["POST /api/control"];
  phone.api["POST /api/control"] = (/** @type {any} */ body) => {
    const { seq: _, ...shown } = body;
    tell("screen", shown);
    return control(body);
  };
  const room = b.screenView({
    state: "open",
    openMode: "view",
    ...b.ends(),
    items: [TEXT, PHOTO],
    shown: b.shown("md", at),
  });
  const screen = b.screen("s-view-text", "Viewer: a long text, presented", room);
  screen.live = hear("screen", (shown) => ({ ...room, shown, v: ++v, now: Date.now() }));
  screen.api["POST /api/screen/link"] = (/** @type {any} */ body) =>
    ok({
      item: body?.item ?? 0,
      links: { protocol: null, download: null, pdf: null, view: `${location.origin}${WORDS.md}` },
    });
  return [phone, screen];
}
