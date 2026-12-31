// The poll's rules: when a result waits for a second yes, and what becomes of its counts. Every module's own trial is
// all.test.ts; the room's half is answers.test.ts. Project `node`.
import { expect, it } from "vitest";
import type { Game } from "../../public/js/modules/contract.d.ts";
import { act, begin, counted, reset, seen, undo, wake } from "../../public/js/modules/game.js";
import { questionsOf } from "../../public/js/modules/poll/lines.js";
import poll from "../../public/js/modules/poll/rules.js";

const env = { now: 0, rand: 0.5, who: { role: "owner", seat: 0 }, text: true } as const;
const [SENSE, SEVEN] = questionsOf("Did this make sense?\nYes\nNo\n\nWhat is 7 x 8?\n54\n*56");

function played(questions: unknown[]) {
  let game = begin(poll, { setup: poll.setup({ chart: "column", questions }, 1), saved: null }, env) as Game;
  const round = () => poll.collect?.(game.state as never)?.round ?? "";
  const say = (raw: object, on: object = env) => {
    const next = act(poll, game, raw, on as typeof env);
    if (next) game = next;
    return next !== null;
  };
  const tally = (counts: number[], n = counts.reduce((a, b) => a + b, 0), at = round()) => {
    game = counted(poll, game, { round: at, n, counts, words: [] });
  };

  const see = (role: "owner" | "screen" | "audience" = "screen") =>
    // biome-ignore lint/suspicious/noExplicitAny: what each sees of it differs
    seen(poll, game, { role, seat: 0 }) as any;
  return { say, tally, see, round, set: (next: Game) => (game = next), game: () => game };
}

// Break: three people answer, and the room reads off the chart who said no.
it("under five answers, in this vote or the one before beside it, the result waits for a second yes", () => {
  const p = played([SENSE]);
  p.say({ do: "open" });
  p.tally([3, 1]);
  p.say({ do: "close" });
  expect([p.see("owner").few, p.say({ do: "show" }), p.see().phase]).toEqual([true, false, "closed"]);
  expect([p.say({ do: "show", sure: true }), p.see().phase]).toEqual([true, "shown"]);
  p.say({ do: "again", vote: 2 });
  p.tally([9, 9]);
  p.say({ do: "close" });
  expect([p.see("owner").few, p.say({ do: "show" })]).toEqual([true, false]);
});

// Break: Undo or a restart loses the count, an emptied room takes a shown result off the wall, or answers to the round
// before a reset count in the new one.
it("a count outlives Undo, a sleep and an emptied room, and never enters another round", () => {
  const p = played([SENSE, SEVEN]);
  p.say({ do: "open" });
  p.tally([6, 2]);
  p.say({ do: "close" });
  p.say({ do: "show" });
  p.set(undo(poll, p.game()) as Game);
  expect(p.see()).toMatchObject({ phase: "closed", n: 8 });
  p.say({ do: "show" });
  p.tally([0, 0]);
  expect(p.see().now).toMatchObject({ n: 8, counts: [6, 2] });
  p.set(wake(poll, JSON.parse(JSON.stringify(p.game()))) as Game);
  expect(p.see().now.counts).toEqual([6, 2]);
  const old = p.round();
  p.set(reset(poll, p.game(), env) as Game);
  p.say({ do: "open" }, { ...env, rand: 0.25 });
  p.tally([6, 2], 8, old);
  expect(p.see()).toMatchObject({ phase: "open", n: 0 });
  // Changed, it is another question.
  p.tally([5, 5]);
  p.say({ do: "write", id: p.see("owner").id, q: { ...SENSE, text: "Did it make sense?" } });
  expect(p.see()).toMatchObject({ phase: "ready", n: 0, text: "Did it make sense?" });

  // A vote that opens after Undo is another one, and one opened again after closing is the same: Vote Again by mistake,
  // some answer, Undo, and the next vote must not start with their answers.
  let rand = 0;
  const q = played([SENSE]);
  const say = (raw: object) => {
    rand += 0.01;
    q.say(raw, { ...env, rand });
  };
  const back = () => q.set(undo(poll, q.game()) as Game);
  say({ do: "open" });
  const first = q.round();
  back();
  say({ do: "open" });
  const second = q.round();
  expect(second).not.toBe(first);
  q.tally([6, 2]);
  say({ do: "close" });
  say({ do: "open" });
  expect(q.round()).toBe(second);
  say({ do: "close" });
  say({ do: "again", vote: 2 });
  const wrong = q.round();
  back();
  expect(q.round()).toBe(second);
  say({ do: "again", vote: 2 });
  expect(q.round()).not.toBe(wrong);
  q.tally([3, 0], 3, wrong);
  expect(q.see()).toMatchObject({ vote: 2, n: 0 });
  // A change of mind in the last moment of the vote before: as many, and not the same.
  q.tally([5, 3], 8, second);
  q.tally([9, 0]);
  say({ do: "close" });
  say({ do: "show" });
  expect(q.see().was.counts).toEqual([5, 3]);
});
