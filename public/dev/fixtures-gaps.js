// The gallery's states for the screens the other fixture files leave out: the typed-code page, the phone's refusals and
// sheets, and the room screen's file, network and question states. fixtures.js registers them with its own builders.
import { HANG, ok, refuse } from "./stubs.js";

const MIN = 60_000;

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
    code("code-wrong", "Enter the code: a wrong code", { "POST /api/claim": () => refuse("code_unknown", 404) }, [
      { type: ["#code", "K7MQ9X"] },
      { click: "#go" },
    ]),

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
      "Session ended, demo (waitlist)",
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
    b.phone(
      "p-pdf-file",
      "A PDF opened on the screen",
      b.phoneView({ ...open([{ ...PDF, name: "Budget.pdf" }]), openMode: "pdf" }),
    ),
    b.phone("p-length", "Change End Time", live, {
      api: { "POST /api/session/length": () => HANG },
      steps: [{ wait: "#ends:not([hidden])", click: "#ends" }],
    }),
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
    // Black Screen, on the phone and in the room.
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
          steps: [{ wait: "[data-step='1']:enabled", click: "[data-step='1']" }],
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
    b.screen("s-narrow", "A window too small for a room screen", b.screenView()),
    {
      ...b.screen(
        "s-end-ask",
        "End This Session? asked",
        b.screenView({ ...b.demo, ...open([HORIZONTAL]), openMode: "view", shown: b.shown(HORIZONTAL.id) }),
      ),
      steps: [{ wait: "#view:not([hidden])", click: "#b-home" }],
    },
  ];
}
