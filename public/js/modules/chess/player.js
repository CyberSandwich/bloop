// Chess on a player's own phone: the board from their side, playable in their turn, a draw and resigning. What they may do
// is judged by the server (seats.js); here it is only not offered.
/** @import {View} from "../view.js" */
/** @import {Act} from "./rules.js" */
/** @import {Seen} from "./result.js" */
import { el, setText, show } from "../../core/ui.js";
import { button } from "../kit/parts.js";
import { SIDES } from "./result.js";
import { table } from "./table.js";

/** @typedef {Seen & {offer: number | null}} Played `offer`: the side that offers a draw */

/** @type {View<Played, Act & {at: string}>} */
export default {
  mount(host, io) {
    const { seat } = io.who;
    const other = 1 - seat;
    let told = "";
    /** The board on show, which each act names: on another one it does not count (seats.js). */
    let at = "";
    const act = (/** @type {Act} */ a) => io.act({ ...a, at });
    const draw = button("Offer Draw", () => act({ do: "draw" }));
    const resign = button("Resign", () => act({ do: "resign" }));
    // The page's row of buttons takes them (join/play.js).
    for (const b of [draw, resign]) b.dataset.often = "";
    resign.dataset.asks = "Resign This Game?";
    const keys = el("div", { class: "chess-keys" }, [draw, resign]);

    // Not a copy: `still` is read at each use.
    const game = table(host, Object.create(io, { act: { value: act } }), {
      keys,
      changed(seen, over, last) {
        at = seen.place;
        const { offer, claim, clock, count } = /** @type {Played} */ (seen);
        const running = !over && count > 0;
        const mine = count % 2 === seat;
        const asked = running && offer === other;
        const news = running && clock?.on === null ? ["Paused"] : [];
        if (asked) news.push(`${SIDES[other]} Offers a Draw`);
        const words = news.join(", ") || `You Play ${SIDES[seat]}`;
        if (asked && told !== words) io.say(words);
        told = words;
        setText(last, [last.textContent, words].filter(Boolean).join(" · "));
        show(draw, running);
        const claims = mine && claim;
        const offers = offer === seat ? "Draw Offered" : "Offer Draw";
        setText(draw, asked ? "Accept Draw" : claims ? "Claim Draw" : offers);
        draw.disabled = offer === seat && !claims;
        show(resign, running);
        resign.disabled = !mine;
      },
    });
    // What the page has to say stands with the table's own words (join/play.js).
    host.querySelector(".chess-words")?.setAttribute("data-line", "");
    // Black sits at the other side of the board.
    if (seat) game.turn();
    return game;
  },
};
