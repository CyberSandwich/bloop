// The gallery's states for the screens the other fixture files leave out: the typed-code page, the phone's refusals and
// sheets, and the room screen's file, network and question states. fixtures.js registers them with its own builders.
import { HANG, ok, refuse } from "./stubs.js";

/** A 200 that is not bloop's (no marker): a filter's block page, which the pages read as the network blocking bloop. */
export const BLOCKED = { ...ok({}), headers: { "X-Bloop": "0" } };

/**
 * @param {{screen: any, phone: any, claim: any, screenView: any, phoneView: any, demo: object, ends: any, shown: any,
 *   items: Record<string, any>}} b
 */
export function gapStates(b) {
  const { DECK, HORIZONTAL, VERTICAL, CLIP, LINK, PDF } = b.items;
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

  return [
    code("code-entry", "Enter the code", {}),
    code("p-typed-wrong", "Enter the code: a wrong code", { "POST /api/claim": () => refuse("code_unknown", 404) }, [
      { type: ["#code", "K7MQ9X"] },
      { click: "#go" },
    ]),

    b.claim("p-guest-off", "Guest drop is off", refuse("drop_disabled", 403)),
    b.claim("p-guest-pass-needed", "Guest drop needs a pass", refuse("pass_required", 403)),
    b.claim("p-network-blocked", "This network blocks bloop", BLOCKED),
    b.phone(
      "p-match-wrong",
      "A wrong number tapped",
      b.phoneView({ match: null, choices: ["17", "42", "63"], confirmed: false }),
      { api: { "POST /api/match": () => refuse("match_wrong", 409) }, steps: [{ click: "#pick button.choice" }] },
    ),
    b.phone(
      "p-pdf-file",
      "A PDF opened on the screen",
      b.phoneView({ ...open([{ ...PDF, name: "Budget.pdf" }]), openMode: "pdf" }),
    ),
    b.phone("p-length", "Ends in: the expiry sheet", live, {
      api: { "POST /api/session/length": () => HANG },
      steps: [{ wait: "#ends:not([hidden])", click: "#ends" }],
    }),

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
