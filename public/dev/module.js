// One module on its own (dev only, under DEV_LOCAL): `?state=<id>` shows a state of fixtures-modules.js through the
// real view, kit and rules, and its buttons work. On the phone's side the page's own row of buttons stands under it
// (core/remote-module.js), answered here as the server would.

// First: it pins the clock and says when the page is still, as stage.js does for the real pages.
import "./metrics.js";
import { act, reset, seen, undo } from "../js/modules/game.js";
import { MODULES } from "../js/modules/index.js";
import { open } from "../js/modules/kit/open.js";
import { turnPlain } from "../js/modules/kit/plain.js";
import { MODULE_STATES, played } from "./fixtures-modules.js";
import { installStubs, ok, refuse } from "./stubs.js";

const sheet = new CSSStyleSheet();
sheet.replaceSync(`
  .stage { position: fixed; inset: 0; }
  :where(.stage) > div > .module { position: absolute; inset: 0; }
  /* the whole width and the row under it, as in a session (presenting.css) */
  .remote {
    position: fixed;
    inset: 0;
    display: grid;
    grid-template: "slide" minmax(0, 1fr) "bar" auto / minmax(0, 1fr);
    gap: var(--space-2);
    padding: var(--inset);
  }
`);
document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];

/** At the address people see: the card is fitted to it. */
const CODE = { code: "4K7Q9X", url: "https://bloop.here/j/4K7Q9X" };
const wanted = new URLSearchParams(location.search).get("state");
const state = MODULE_STATES.find((s) => s.id === wanted);
const host = /** @type {HTMLElement} */ (document.getElementById("host"));

async function show() {
  const entry = state && MODULES[state.module];
  if (!state || !entry) {
    host.textContent = `No module state named ${wanted}.`;
    return;
  }
  if (state.plain) turnPlain();
  const rules = (await entry.rules()).default;
  const game = played(rules, state, Date.now());
  if (!game) host.textContent = `${state.id}: its setup or one of its acts is refused.`;
  else if (state.surface === "mstage") await stage(state, entry, rules, game);
  else await remote(state, entry, rules, game);
}

/** @typedef {NonNullable<typeof state>} State @typedef {NonNullable<(typeof MODULES)[string]>} Entry */
/** @typedef {import("../js/modules/contract.js").AnyRules} Rules @typedef {import("../js/modules/contract.js").Game} Game */

/** @param {State} of @param {Entry} entry @param {Rules} rules @param {Game} game */
async function stage(of, entry, rules, game) {
  host.className = "stage";
  const who = { role: /** @type {const} */ ("screen"), seat: 0 };
  const view = await open(entry, "stage", host, {
    id: of.id,
    act: (_raw, done) => done?.(false),
    now: () => Date.now(),
    who,
    failed: (error) => console.error("module failed", error),
  });
  view.draw(seen(rules, game, who));
  if ("join" in of) {
    const { joinCard } = await import("../js/join-card.js");
    joinCard(host, { beside: !!entry.audience }).draw(CODE);
  }
}

/** @param {State} of @param {Entry} entry @param {Rules} rules @param {Game} begun */
async function remote(of, entry, rules, begun) {
  host.className = "remote";
  const who = { role: /** @type {const} */ ("owner"), seat: 0 };
  const item = { kind: /** @type {const} */ ("module"), id: of.id, title: entry.name, module: of.module };
  let game = begun;
  let seq = 0;
  let coded = false;
  const view = () => ({
    state: "active",
    items: [item],
    shown: null,
    game: { item: of.id, version: rules.version, state: seen(rules, game, who), undo: game.past.length > 0, seq },
  });
  const tally = () => ({
    shown: coded ? CODE : null,
    seats: rules.seats?.max ?? 0,
    taken: 0,
    phones: 0,
    open: true,
    players: !!entry.player,
  });
  installStubs(window, {
    api: {
      "GET /api/join": () => ok(tally()),
      "POST /api/join": (body) => {
        coded = body.act === "show";
        return ok(tally());
      },
      "POST /api/control/module": (step) => {
        const env = { now: Date.now(), rand: Math.random(), who, text: true };
        /** @type {Game | null} */
        let next;
        if (step.do === "undo") next = undo(rules, game);
        else if (step.do === "reset") next = reset(rules, game, env);
        else next = act(rules, game, step.act, env);
        if (!next) return refuse("bad_request");
        game = next;
        seq = step.seq;
        return ok(view());
      },
    },
  });
  const { mount } = await import("../js/core/remote-module.js");
  /** Of a phone's page, what the row reads. */
  const page = /** @type {any} */ ({ view: view(), skew: 0, pid: "gallery" });
  const adopt = (/** @type {any} */ now) => {
    page.view = now;
  };
  const part = mount(page, adopt, () => paint());
  const paint = () => {
    const node = part.show(item);
    if (node.parentNode !== host) host.replaceChildren(node);
  };
  paint();
}

show();
