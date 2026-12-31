// Chess on the phone: both sides move on its board; below it the clock's pause, a draw, resigning and the game as text.
// In a session the page takes `data-often` into its own row and `data-rare` behind More, and copies what `data-copy` holds
// (core/remote-module.js).
/** @import {View} from "../view.js" */
/** @import {Act} from "./rules.js" */
/** @import {Seen} from "./result.js" */
import { again } from "../../core/module-again.js";
import { el, setText, show } from "../../core/ui.js";
import { button } from "../kit/parts.js";
import { gameText } from "./pgn.js";
import { SIDES } from "./result.js";
import { table } from "./table.js";

/** @type {View<Seen, Act>} */
export default {
  mount(host, io) {
    /** @type {Seen | undefined} */
    let seen;

    const pause = button("Pause", () => io.act({ do: seen?.clock?.on === null ? "go" : "pause" }), { kind: "primary" });
    const next = again("New Game", io);
    const draw = button("Agree a Draw", () => io.act({ do: "draw" }));
    const resign = button("Resign", () => io.act({ do: "resign" }));
    const turn = button("Turn Board", () => game.turn());
    const copy = button("Copy Game", async () => {
      const text = copy.dataset.copy ?? "";
      try {
        await navigator.clipboard.writeText(text);
        setText(copy, "Copied");
        io.say("Copied");
      } catch {
        // No clipboard here: the text stands there to be copied by hand.
        paper.value = text;
        show(paper, true);
        paper.select();
      }
    });
    pause.dataset.often = "";
    for (const [b, glyph] of /** @type {const} */ ([
      [draw, "draw"],
      [resign, "resign"],
      [turn, "turn"],
      [copy, "copy"],
    ])) {
      b.dataset.rare = "";
      b.dataset.icon = glyph;
    }
    const paper = el("textarea", {
      class: "field chess-paper",
      readonly: "",
      rows: "4",
      "aria-label": "Game",
      hidden: "",
    });
    const keys = el("div", { class: "chess-keys" }, [pause, next.node, draw, resign, turn, copy, paper]);

    const game = table(host, io, {
      keys,
      changed(now, ended) {
        seen = now;
        const running = !ended && now.count > 0;
        show(pause, running && !!now.clock);
        setText(pause, now.clock?.on === null ? "Resume" : "Pause");
        next.show(!!ended);
        show(draw, running);
        setText(draw, now.claim ? "Claim Draw" : "Agree a Draw");
        show(resign, running);
        setText(resign, `${SIDES[now.count % 2]} Resigns`);
        show(copy, now.count > 0);
        copy.dataset.copy = gameText(now.moves, ended);
        setText(copy, "Copy Game");
        show(paper, false);
      },
    });
    return game;
  },
};
