// The gallery's states for the screens the other fixture files leave out: the typed-code page, the phone's refusals and
// sheets, and the room screen's file, network and question states. fixtures.js registers them with its own builders.
import { act, seen } from "../js/modules/game.js";
import { RULES } from "../js/modules/rules.js";
import { SHOWS_END_TIME } from "../js/shared/session.js";
import { FAST, played as moves } from "./fixtures-chess.js";
import { played } from "./fixtures-modules.js";
import { asks, closed, LONG, opened, PRIMES, QUIZ, result, TELL } from "./fixtures-poll.js";
import { HANG, OFFLINE, ok, refuse } from "./stubs.js";

const MIN = 60_000;
const PAUSE = { do: "pause" };
/** A player names the board, here after 1. e4 e5 2. Nf3. */
const DRAW = { do: "draw", at: "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R" };

/** A 200 that is not bloop's (no marker): a filter's block page, which the pages read as the network blocking bloop. */
export const BLOCKED = { ...ok({}), headers: { "X-Bloop": "0" } };

const LONG_NOTE = `Start with the question from last week: who has used one of these at work? Wait for hands.

Then the three numbers. Read them slowly, and say where each comes from before you say what it means.

If anyone asks about the sample, it was 214 people over six weeks. The full table is at the end.

Leave this slide up while they talk in pairs for two minutes.`;

/**
 * @param {{screen: any, phone: any, claim: any, screenView: any, phoneView: any, demo: object, ends: any, shown: any,
 *   items: Record<string, any>}} b
 */
export function gapStates(b) {
  const { DECK, HORIZONTAL, VERTICAL, CLIP, LINK, PDF } = b.items;
  const LONG_LINK = { ...LINK, id: "long-link", url: `https://${`${"w".repeat(60)}.`.repeat(4)}example/talk` };
  const open = (/** @type {any[]} */ list) => ({ state: "open", ...b.ends(), items: list });
  /** @param {string} id @param {string} title @param {Record<string, any>} api @param {object[]} [steps] */
  const code = (id, title, api, steps = []) => ({
    id,
    group: "Phone",
    title,
    surface: "code",
    search: "",
    api,
    frames: () => [],
    steps,
  });
  /** A whole code, which sends itself, and the claim's answer. @param {string} id @param {string} title @param {any} answer */
  const claimed = (id, title, answer) =>
    code(id, title, { "POST /api/claim": () => answer }, [{ type: ["#code", "K7MQ9X"] }]);
  /** The join page: a look's answer, and what a phone that has a seat reads. @param {string} id @param {string} title @param {any} open @param {any} [seat] */
  const join = (id, title, open, seat) => ({
    id,
    group: "Phone",
    title,
    surface: "j",
    search: "",
    api: { "POST /j/open": () => open, ...(seat && { "GET /j/state": () => seat }) },
    local: seat && {
      "bloop.seat": JSON.stringify({ key: "gallery.seat", code: "4K7Q9X" }),
    },
    // The page reads its code from the path; stage.js puts the gallery's own address back.
    before: () => history.replaceState(null, "", "/j/4K7Q9X"),
    frames: () => [],
  });
  const audience = (/** @type {object} */ over = {}) => ({
    state: "open",
    paused: false,
    seated: false,
    free: true,
    endsAt: Date.now() + 60 * MIN,
    now: Date.now(),
    ...over,
  });
  const looked = (/** @type {object} */ view) => ok({ pass: "gallery.pass", view });
  /** A quiz on the stage. @param {string} title "" while the wall hides it */
  const quiz = (title) => ({ stage: { module: "poll", title, kind: "quiz" } });
  const game = { stage: { module: "chess", title: "" } };
  /**
   * A player's phone, by the real rules: `acts` led there, and the board takes this side's next ones.
   * @param {string} id @param {string} title @param {number} seat @param {[ago: number, raw: unknown, seat?: number][]} acts
   * @param {boolean} [free] @param {object} [duel] a game with no Screen
   */
  const player = (id, title, seat, acts, free = false, duel) => {
    const chess = /** @type {import("../js/modules/contract.js").AnyRules} */ (RULES.chess);
    const who = { role: /** @type {const} */ ("player"), seat };
    const start = { setup: FAST, acts };
    let game = /** @type {import("../js/modules/contract.js").Game} */ (played(chess, start, Date.now()));
    let v = 1;
    const view = () => {
      const now = { item: "i1", module: "chess", version: chess.version, state: seen(chess, game, who), seq: 0 };
      return audience({ seated: true, free, play: { v, seat, game: now }, ...(duel && { duel }) });
    };
    const state = join(id, title, looked(audience()), ok(view()));
    const sent = (/** @type {{act: unknown}} */ body) => {
      game = act(chess, game, body.act, { now: Date.now(), rand: 0, who }) ?? game;
      v += 1;
      return ok(view());
    };
    return {
      ...state,
      api: { ...state.api, "GET /j/game": () => ok(view()), "POST /j/game": sent },
      frames: () => [{ t: "state", view: view() }],
    };
  };

  /**
   * A phone in the audience, by the real rules: `steps` led there, `mine` is what it answered, and it can answer.
   * @param {string} id @param {string} title @param {string} lines @param {import("./fixtures-poll.js").Step[]} steps
   * @param {number[] | string | null} [mine]
   */
  const answers = (id, title, lines, steps, mine = null) => {
    const poll = /** @type {import("../js/modules/contract.js").AnyRules} */ (RULES.poll);
    const game = /** @type {import("../js/modules/contract.js").Game} */ (
      played(poll, { setup: asks(lines), acts: steps }, Date.now())
    );
    const { round = "", open = false } = poll.collect?.(game.state) ?? {};
    const state = seen(poll, game, { role: "audience", seat: 0 });
    let own = mine;
    const view = () => {
      const at = { v: 1, item: "i1", module: "poll", version: poll.version, round };
      return audience({ seated: true, asked: { ...at, open, state, begun: true, mine: own } });
    };
    const page = join(id, title, looked(audience()), ok(view()));
    const sent = (/** @type {{answer: number[] | string}} */ { answer }) => {
      own = answer;
      return ok(view());
    };
    return {
      ...page,
      api: { ...page.api, "GET /j/state": () => ok(view()), "POST /j/answer": sent },
      frames: () => [{ t: "state", view: view() }],
    };
  };

  // The live phone's open view, as the "Ends in" row's sheet needs it.
  const live = b.phoneView({ ...open([DECK]), openMode: "protocol" });

  /** A view, then what the server pushes after it. @param {any} view @param {object} next */
  const then = (view, next) => [{ t: "state", view: { ...view, now: Date.now() } }, next];

  /** Download tapped, and its link refused. @param {any} state */
  const refusedOpen = (state) => ({
    ...state,
    api: { ...state.api, "POST /api/screen/link": () => refuse("bad_request", 400) },
    // A window too small for a room screen shows no Download to wait for.
    steps: globalThis.innerWidth < 600 ? [] : [{ click: "#b-download:not([hidden])" }],
  });

  return [
    code("code-entry", "Enter the code", {}),
    code("code-part", "Enter the code: half of it", {}, [{ type: ["#code", "K7MQ"] }]),
    claimed("code-checking", "Enter the code: on its way", HANG),
    claimed("code-wrong", "Enter the code: a wrong code", refuse("code_unknown", 404)),
    claimed("code-expired", "Enter the code: the screen shows a new one", refuse("code_expired", 410)),
    claimed("code-taken", "Enter the code: another phone was first", refuse("code_taken", 409)),
    code("code-letters", "Enter the code: a letter no code has", {}, [{ type: ["#code", "K7O"] }]),
    code("code-first", "Enter the code: a letter no code starts with", {}, [{ type: ["#code", "B7"] }]),
    claimed("code-many", "Enter the code: too many tries", refuse("rate_limited", 429)),
    claimed("code-offline", "Enter the code: offline", OFFLINE),
    claimed("code-down", "Enter the code: no answer from Bloop", refuse("internal", 500)),
    claimed("code-blocked", "Enter the code: the network blocks Bloop", BLOCKED),
    {
      ...code("code-no-paste", "Enter the code: a browser that cannot paste", {}),
      before: () => Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true }),
    },

    join("join-ready", "Join a session", looked(audience(quiz("Cell Biology Quiz")))),
    join("join-ready-word", "Join: the wall hides the quiz's title", looked(audience(quiz("")))),
    join("join-ready-game", "Join: chess is on the stage", looked(audience(game))),
    join("join-ready-plain", "Join: no module on the stage", looked(audience())),
    join(
      "join-ready-long",
      "Join: a title longer than its line",
      looked(audience(quiz("Introduction to Cell Biology, Week 12 Revision and Past Questions"))),
    ),
    {
      ...join("join-refused", "Join: a nickname that is not taken", looked(audience(quiz("Cell Biology Quiz")))),
      api: {
        "POST /j/open": () => looked(audience(quiz("Cell Biology Quiz"))),
        "POST /j/seat": () => refuse("name_refused", 422),
      },
      steps: [{ wait: "#join:enabled", type: ["#nickname", "Happy Panda"], click: "#join" }],
    },
    join(
      "join-seated",
      "Join: in",
      looked(audience()),
      ok(audience({ seated: true, name: "Happy Panda", ...quiz("Cell Biology Quiz") })),
    ),
    player("join-play-waits", "Player: White, with no Black yet", 0, [], true),
    player("join-play-new", "Player: White, before move one", 0, []),
    player("join-play", "Player: White, the other's turn", 0, moves("e2e4 e7e5 g1f3")),
    player("join-play-black", "Player: Black, to move", 1, moves("e2e4 e7e5 g1f3")),
    player("join-play-offer", "Player: Black is offered a draw", 1, [...moves("e2e4 e7e5 g1f3"), [9000, DRAW, 0]]),
    player("join-play-offer-paused", "Player: Black is offered a draw, the clock stopped", 1, [
      ...moves("e2e4 e7e5 g1f3"),
      [9000, DRAW, 0],
      [9000, PAUSE],
    ]),
    player("join-play-paused", "Player: the clock is stopped", 0, [...moves("e2e4 e7e5"), [9000, PAUSE]]),
    player("join-play-over", "Player: White is mated", 0, moves("f2f3 e7e5 g2g4 d8h4")),
    answers("join-ask-ready", "Audience: the question alone", QUIZ, []),
    answers("join-ask", "Audience: a choice", QUIZ, opened([4, 61, 9, 12])),
    answers("join-ask-sent", "Audience: answered", QUIZ, opened([4, 61, 9, 12]), [1]),
    answers("join-ask-many", "Audience: several answers", PRIMES, opened([4, 6, 9, 12, 8])),
    answers("join-ask-long", "Audience: twelve long answers", LONG, opened(Array(12).fill(3))),
    answers("join-ask-text", "Audience: a short text", "One word for today?", opened([])),
    answers("join-ask-closed", "Audience: closed", QUIZ, closed([4, 61, 9, 12]), [1]),
    answers("join-ask-told", "Audience: the result", QUIZ, [...result([4, 61, 9, 12]), TELL], [1]),
    join(
      "join-side",
      "Join: in, and a side is free",
      looked(audience()),
      ok(audience({ seated: true, side: true, name: "Happy Panda", ...game })),
    ),
    join(
      "join-duel-ready",
      "Two phones: a friend opens the link",
      looked(audience({ duel: { host: false, shown: null }, ...game })),
    ),
    player("join-duel-waits", "Two phones: the owner's code", 0, [], true, {
      host: true,
      shown: { code: "4K7Q9X", url: "https://bloop.here/j/4K7Q9X" },
    }),
    player("join-duel-play", "Two phones: the owner plays", 0, moves("e2e4 e7e5"), false, { host: true, shown: null }),
    join("join-full", "Join: every seat is taken", looked(audience({ free: false }))),
    join("join-closed", "Join: the code is hidden or unknown", refuse("code_unknown", 404)),
    join("join-many", "Join: many phones at once", refuse("rate_limited", 429)),
    join("join-paused", "Join: paused", looked({ state: "open", paused: true, now: Date.now() })),
    join("join-ended", "Join: the session has ended", looked({ state: "ended", now: Date.now() })),

    b.claim("p-guest-off", "Guest drop is off", refuse("drop_disabled", 403)),
    b.claim("p-network-blocked", "This network blocks bloop", BLOCKED),
    b.phone(
      "p-match-wrong",
      "A wrong number tapped",
      b.phoneView({ match: null, choices: ["17", "42", "63"], confirmed: false }),
      { api: { "POST /api/match": () => refuse("match_wrong", 409) }, steps: [{ click: "#pick button.num-tile" }] },
    ),
    // Dead ends the other lists miss: a demo's end, the refusals only a live source sends, and a session's own failures.
    b.phone(
      "p-ended-demo",
      "Session ended, demo (Get Started)",
      b.phoneView({ ...b.demo, state: "ended", endReason: "auto" }),
    ),
    b.phone("p-needs-admin", "The organization must approve bloop", b.phoneView({}), {
      api: { "GET /api/files": () => refuse("admin_consent_required", 403) },
    }),
    // An approve that landed while its answer was lost: the session is up, the page still says offline.
    {
      ...b.phone("p-live-offline", "Offline in a live session", live),
      frames: () => then(live, { t: "error", code: "offline", now: Date.now() }),
    },
    // The same with an answer that said it failed.
    {
      ...b.phone("p-live-error", "A failure in a live session, with End", live),
      frames: () => then(live, { t: "error", code: "upstream_failed", now: Date.now() }),
    },
    // Bloop itself does not answer while the files may be up.
    {
      ...b.phone("p-live-down", "Bloop isn't responding in a live session", live),
      frames: () => then(live, { t: "error", code: "internal", now: Date.now() }),
    },
    {
      ...b.phone("p-ended-left", "Session ended, a download left on the PC", live),
      frames: () =>
        then(
          { ...live, openMode: "download" },
          { t: "state", view: b.phoneView({ state: "ended", endReason: "phone", v: 2 }) },
        ),
    },
    b.phone("p-approve-failed", "The file did not reach the screen", b.phoneView({ ...b.demo }), {
      api: { "POST /api/approve": () => refuse("bad_request", 400) },
      steps: [{ click: "[data-action=approve]:enabled" }],
    }),
    b.phone("p-revoke-failed", "End did not go through", live, {
      api: { "POST /api/end": () => refuse("internal", 503) },
      steps: [{ click: "[data-action=end]" }, { click: "[data-feature=ask-go]" }],
    }),
    b.phone("p-revoke-pending", "End on its way", live, {
      api: { "POST /api/end": () => HANG },
      steps: [{ click: "[data-action=end]" }, { click: "[data-feature=ask-go]" }],
    }),
    b.phone(
      "p-pdf-file",
      "A PDF opened on the screen",
      b.phoneView({ ...open([{ ...PDF, name: "Budget.pdf" }]), openMode: "pdf" }),
    ),
    b.phone(
      "p-pdf-file-long",
      "A PDF with a long name opened on the screen",
      b.phoneView({
        ...open([{ ...PDF, name: "Introduction to Cell Biology, Week 12 Revision and Past Questions (final).pdf" }]),
        openMode: "pdf",
      }),
    ),
    ...(SHOWS_END_TIME
      ? [
          b.phone("p-length", "Change End Time", live, {
            api: { "POST /api/session/length": () => HANG },
            steps: [{ wait: "#ends:not([hidden])", click: "#ends" }],
          }),
        ]
      : []),
    // The last five minutes: the phone's toast adds time in one tap, the room screen's only says when it ends.
    b.phone(
      "p-ends-soon",
      "Remote: under five minutes left",
      b.phoneView({
        ...b.demo,
        ...open([DECK, HORIZONTAL]),
        endsAt: Date.now() + 4.5 * MIN,
        shown: b.shown(DECK.id, { page: 2, present: true }),
      }),
    ),
    b.screen(
      "s-ends-soon",
      "Viewer: five minutes left",
      b.screenView({
        ...b.demo,
        ...open([DECK]),
        openMode: "view",
        endsAt: Date.now() + 5 * MIN + 1000,
        shown: b.shown(DECK.id),
      }),
    ),
    // The longest address a host may have: its card, alone and with the Open pill the phone's ask leaves.
    ...[false, true].map((asked) =>
      b.screen(
        asked ? "s-view-card-long-ask" : "s-view-card-long",
        `Viewer: a link with the longest address${asked ? ", asked for by the phone" : ""}`,
        b.screenView({
          ...b.demo,
          ...open([LONG_LINK]),
          openMode: "view",
          shown: b.shown(LONG_LINK.id),
          linkOpen: asked ? { item: LONG_LINK.id, n: 1, opened: null } : null,
        }),
      ),
    ),
    // A clicker's blank key, on the phone and in the room.
    b.phone(
      "p-remote-black",
      "Remote: the screen is black",
      b.phoneView({
        ...b.demo,
        ...open([DECK, HORIZONTAL]),
        shown: b.shown(DECK.id, { page: 2, present: true, black: true }),
      }),
    ),
    b.screen(
      "s-view-black",
      "Viewer: the screen is black",
      b.screenView({
        ...b.demo,
        ...open([DECK]),
        openMode: "view",
        shown: b.shown(DECK.id, { page: 2, present: true, black: true }),
      }),
    ),
    b.phone(
      "p-remote-waiting",
      "Remote: the screen has not followed the last tap",
      b.phoneView({
        ...b.demo,
        ...open([DECK, HORIZONTAL]),
        shown: b.shown(DECK.id, { page: 2, present: true }),
        awaits: true,
      }),
    ),
    {
      ...b.claim("p-early", "Not logged in, sign-ups open", refuse("auth_required", 401)),
      api: {
        "POST /api/claim": () => refuse("auth_required", 401),
        "GET /api/me": () => ok({ source: "library", signedIn: false, launchMode: "open" }),
      },
    },
    b.phone("p-log-in", "The list needs a log-in", b.phoneView({}), {
      api: { "GET /api/files": () => refuse("auth_required", 401) },
    }),

    // Presenting something with no pages: the phone's Stop still has to be there.
    ...[VERTICAL, CLIP].map((item) =>
      b.phone(
        item === CLIP ? "p-remote-video-on" : "p-remote-photo-on",
        item === CLIP ? "Remote: presenting a video" : "Remote: presenting a photo",
        b.phoneView({ ...b.demo, ...open([item, DECK]), shown: b.shown(item.id, { present: true }) }),
      ),
    ),
    {
      ...b.phone(
        "p-remote-refused",
        "Remote: a command the screen did not take, with its toast",
        b.phoneView({ ...b.demo, ...open([DECK, HORIZONTAL]), shown: b.shown(DECK.id, { page: 2, present: true }) }),
        {
          notes: ["", LONG_NOTE, "", ""],
          api: { "POST /api/control": () => refuse("internal", 503) },
          steps: [{ wait: ".fm-flip.next:enabled", click: ".fm-flip.next" }],
        },
      ),
    },
    b.phone(
      "p-remote-notes-long",
      "Remote: presenting, a note longer than its box",
      b.phoneView({ ...b.demo, ...open([DECK]), shown: b.shown(DECK.id, { page: 2, present: true }) }),
      { notes: ["", LONG_NOTE, "", ""] },
    ),
    // The demo on one device: this tab holds the screen too, so the phone shows the way back to it.
    ...[false, true].map((present) => ({
      ...b.phone(
        present ? "p-remote-home-on" : "p-remote-home",
        present ? "Demo on one device: presenting" : "Demo on one device: the way back to the screen",
        b.phoneView({
          ...b.demo,
          ...open([DECK, HORIZONTAL, LINK]),
          shown: b.shown(DECK.id, { page: 2, present }),
        }),
        { notes: ["", LONG_NOTE, "", ""] },
      ),
      session: { "bloop.sid": "gallery.screen-secret" },
    })),
    b.screen(
      "s-view-presenting-portrait",
      "Viewer: presenting a page taller than wide",
      b.screenView({
        ...b.demo,
        ...open([VERTICAL]),
        openMode: "view",
        shown: b.shown(VERTICAL.id, { present: true }),
      }),
    ),

    b.screen(
      "s-demo-open",
      "Demo: the first file open on the screen",
      b.screenView({
        ...b.demo,
        ...open([DECK, HORIZONTAL, VERTICAL, CLIP, LINK]),
        openMode: "view",
        shown: b.shown(DECK.id),
      }),
    ),
    b.screen(
      "s-pdf-file",
      "A PDF opened on the screen",
      b.screenView({ ...open([{ ...PDF, name: "Budget.pdf" }]), openMode: "pdf" }),
    ),
    b.screen("s-network-blocked", "This network blocks bloop", b.screenView(), { create: () => BLOCKED }),
    b.screen("s-rate-limited-demo", "Too many demos", b.screenView(b.demo), {
      demo: true,
      create: () => refuse("rate_limited", 429, { retryAfter: 60 }),
    }),
    refusedOpen(
      b.screen(
        "s-live-error",
        "A file refused in a live session, with End",
        b.screenView({ ...open([DECK]), openMode: "view" }),
      ),
    ),
    {
      ...b.screen(
        "s-end-ask",
        "End This Session? asked",
        b.screenView({ ...b.demo, ...open([HORIZONTAL]), openMode: "view", shown: b.shown(HORIZONTAL.id) }),
      ),
      steps: [{ wait: "#view:not([hidden])", click: "#b-end" }],
    },
  ];
}
