// A phone in the audience with a question on it: its answer's way to the server and what the page says of it (join/ask.js);
// at the end the owner's phone, where questions are typed (modules/poll/remote.js). The server's half is answers.test.ts.
// Project `node`.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** As much of an element as the two files use. */
class Part {
  children: Part[] = [];
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  heard: Record<string, (e: object) => void> = {};
  style = { setProperty() {} };
  classes = new Set<string>();
  classList = { add: (c: string) => this.classes.add(c), remove: (c: string) => this.classes.delete(c) };
  text = "";
  value = "";
  checked = false;
  disabled = false;
  hidden = false;
  tag: string;
  constructor(tag = "") {
    this.tag = tag;
  }
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join("");
  }
  set textContent(text: string) {
    this.children = [];
    this.text = text;
  }
  append(...kids: (Part | string)[]) {
    for (const k of kids) {
      const kid = typeof k === "string" ? Object.assign(new Part(), { text: k }) : k;
      this.children.push(Object.assign(kid, { parent: this }));
    }
  }
  replaceChildren(...kids: (Part | string)[]) {
    this.children = [];
    this.append(...kids);
  }
  parent: Part | null = null;
  remove() {
    const all = this.parent?.children ?? [];
    if (all.includes(this)) all.splice(all.indexOf(this), 1);
  }
  replaceWith(other: Part) {
    const all = this.parent?.children ?? [];
    all[all.indexOf(this)] = Object.assign(other, { parent: this.parent });
  }
  get lastChild() {
    return this.children.at(-1);
  }
  focus() {}
  setAttribute(name: string, value: string) {
    this.attrs[name] = value;
  }
  toggleAttribute() {}
  addEventListener(name: string, run: (e: object) => void) {
    this.heard[name] = run;
  }
  querySelectorAll() {
    return [];
  }
  all(): Part[] {
    return [this, ...this.children.flatMap((c) => c.all())];
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.stubGlobal("addEventListener", () => {});
  vi.stubGlobal("document", { createElement: (tag: string) => new Part(tag), body: new Part() });
  vi.doMock("../public/js/core/sheet.js", () => ({ styled: async () => {} }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const file of ["sheet", "open-game"]) vi.doUnmock(`../public/js/core/${file}.js`);
});

const R1 = "i3:7.1.1";
type Asked = { round?: string; open?: boolean; begun?: boolean; mine?: unknown; seq?: number; v?: number };

/** The page with a question on it; `post` answers a request, `live` is whether a socket carries the page. */
async function page({ post, live = true }: { post: () => Promise<object>; live?: boolean }) {
  const main = new Part();
  let act: (answer: unknown) => void = () => {};
  let state: () => { mine: unknown; sending: boolean } = () => ({ mine: null, sending: false });
  vi.doMock("../public/js/core/open-game.js", () => ({
    openGame: (
      _: object,
      side: string,
      _host: object,
      io: { act: typeof act; view: () => { game: { state: never } } },
    ) => {
      expect(side).toBe("audience");
      act = io.act;
      state = () => io.view().game.state;
      return { failed: false, draw() {}, stop() {} };
    },
  }));
  const { asking } = await import("../public/js/join/ask.js");
  const frames: unknown[] = [];
  const posts: { at: number; path: string; body: object }[] = [];
  const refresh = vi.fn();
  const refused = vi.fn();
  let up = live;
  let v = 1;
  const view = ({ round = R1, open = true, begun = true, ...more }: Asked = {}) => ({
    ...{ state: "open", paused: false, seated: true, free: false, text: false, endsAt: 0, now: 0 },
    asked: { v: v++, item: "i3", module: "poll", version: 1, round, open, state: {}, begun, ...more },
  });
  const on = asking({
    main,
    api: {
      post: (path: string, body: object) => {
        posts.push({ at: Date.now(), path, body });
        return post();
      },
    },
    credential: "ref.key",
    send: (frame: unknown) => up && !!frames.push(frame),
    live: () => up,
    adopt: (next: object) => on.show(next as never),
    refused,
    refresh,
  } as never);
  const line = () => main.all().find((p) => p.attrs.class === "play-line")?.textContent;
  const hear = (asked?: Asked) => on.show(view(asked) as never);
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  return {
    on,
    hear,
    view,
    frames,
    posts,
    refresh,
    refused,
    line,
    pass,
    act: (a: unknown) => act(a),
    seen: () => state(),
    lose() {
      up = false;
    },
  };
}
const OFFLINE = { ok: false, error: "offline" };

// Break: an answer counts as stored though nothing was, or a socket that swallowed the answer loses it.
it("CROWD-11 an answer goes by the socket, by a request too if that one says nothing, and is this phone's own only once it is stored", async () => {
  let next: () => object = () => OFFLINE;
  const p = await page({ post: async () => next() });
  p.hear({ begun: false, mine: null });
  expect(p.line()).toBe("");
  p.act([1]);
  const sent = { round: R1, seq: 1, answer: [1] };
  const going = { mine: null, sending: true };
  expect([p.seen(), p.frames]).toEqual([going, [{ t: "act", act: { key: "ref.key", ...sent } }]]);
  // The room's word to everybody says nothing of this phone's own.
  p.hear();
  await p.pass(2900);
  expect([p.line(), p.seen(), p.posts.length]).toEqual(["", going, 0]);
  next = () => ({ ok: true, value: p.view({ mine: [1], seq: 1 }) });
  await p.pass(200);
  expect(p.posts.map(({ path, body }) => [path, body])).toEqual([["/j/answer", sent]]);
  // The card says that it was received; no second place does.
  expect([p.line(), p.seen()]).toEqual(["", { mine: [1], sending: false }]);

  p.act([0]);
  p.hear({ mine: [0], seq: 2 });
  expect(p.seen()).toEqual({ mine: [0], sending: false });
  await p.pass(10_000);
  expect([p.posts.length, p.frames.length]).toEqual([1, 2]);

  // A socket lost as the vote closes: by a request at once, with the same number.
  vi.resetModules();
  const lost = await page({ post: async () => ({ ok: true, value: lost.view({ mine: [1], seq: 1 }) }) });
  lost.hear({ begun: false, mine: null });
  lost.act([1]);
  await lost.pass(500);
  expect(lost.posts).toEqual([]);
  lost.lose();
  await lost.pass(100);
  expect(lost.posts.map(({ body }) => body)).toEqual([{ round: R1, seq: 1, answer: [1] }]);
  expect(lost.seen()).toEqual({ mine: [1], sending: false });
  await lost.pass(10_000);
  expect(lost.posts).toHaveLength(1);

  // With no network it is sent again until the server says that it came too late.
  vi.resetModules();
  next = () => OFFLINE;
  const off = await page({ post: async () => next(), live: false });
  off.hear({ begun: false, mine: null });
  off.act([1]);
  await off.pass(20_000);
  const tries = off.posts.length;
  expect(tries).toBeGreaterThan(2);
  expect(off.line()).toBe("Not sent yet, trying again");
  next = () => ({ ok: true, value: off.view({ open: false, mine: null }) });
  await off.pass(20_000);
  expect([off.line(), off.seen().sending]).toEqual(["Too late, voting is closed", false]);
  await off.pass(60_000);
  expect(off.posts.length).toBe(tries + 1);
  // It is not said of the next question.
  off.hear({ round: "i3:7.2.1", begun: false, mine: null });
  expect(off.line()).toBe("");
});

// Break: twenty questions are pasted, all are there, and the phone says not all were added; one that was refused is gone
// with its words, or the reason given is another question's; or the reason stays under every question that follows.
it("what was not added stays in the field with the right reason, and nothing is said of what was", async () => {
  const [{ default: rules }, { default: remote }, game] = await Promise.all([
    import("../public/js/modules/poll/rules.js"),
    import("../public/js/modules/poll/remote.js"),
    import("../public/js/modules/game.js"),
  ]);
  const env = { now: 0, rand: 0, who: { role: "owner", seat: 0 } } as const;
  const host = new Part();
  let on = game.begin(rules, { setup: { chart: "column", questions: [] }, saved: null }, env);
  if (!on) throw new Error("no game");
  const waiting: (() => void)[] = [];
  let heard = true;
  const draw = () => on && view.draw(game.seen(rules, on, env.who) as never);
  const io = {
    act(raw: unknown, done?: (heard: boolean) => void) {
      waiting.push(() => {
        if (on && heard) on = game.act(rules, on, raw, env) ?? on;
        // The page draws what it was answered twice, and in between whatever else has come.
        for (let i = 0; i < 3; i++) draw();
        done?.(heard);
      });
    },
    say: vi.fn(),
  };
  const view = remote.mount(host as never, io as never);
  draw();
  const button = (label: string) => host.all().find((p) => p.tag === "button" && p.textContent === label);
  const field = () => host.all().find((p) => p.tag === "textarea") as Part;
  const add = async (text: string) => {
    button("Add Questions")?.heard.click?.({});
    field().value = text;
    button("Add")?.heard.click?.({});
    draw();
    for (let next = waiting.shift(); next; next = waiting.shift()) next();
    await vi.advanceTimersByTimeAsync(0);
    const why = host
      .all()
      .filter((p) => /needs|full|long|Up to|yet, tap/.test(p.text) && !p.text.startsWith("The question,"));
    const form = host.all().find((p) => p.children.some((c) => c.tag === "textarea"));
    return [game.seen(rules, on as never, env.who).of, form?.hidden ? "" : field().value, why.map((p) => p.text)];
  };
  const ask = (n: number) => `Question ${n}?\nYes\nNo`;
  expect(await add([1, 2, 3].map(ask).join("\n\n"))).toEqual([3, "", []]);
  expect(io.say).not.toHaveBeenCalled();
  const long = `${"x".repeat(241)}\nYes\nNo`;
  expect(await add(`${long}\n\n${ask(4)}`)).toEqual([4, long, ["A question is too long"]]);
  button("Cancel")?.heard.click?.({});
  // Words are off here: a question without answers is one the server alone refuses.
  expect(await add(`Where?\n\n${ask(5)}`)).toEqual([5, "Where?", ["A question needs two answers"]]);
  button("Cancel")?.heard.click?.({});
  expect(await add(Array.from({ length: 16 }, (_, i) => ask(i + 6)).join("\n\n"))).toEqual([
    20,
    ask(21),
    ["The poll is full"],
  ]);
  button("Cancel")?.heard.click?.({});
  // The line is lost: it is not the poll that is full.
  heard = false;
  expect(await add(ask(21))).toEqual([20, ask(21), ["Not added yet, tap Add again"]]);
  heard = true;
  // Escape would close the library's large view, and what is typed with it.
  const kept = () => {
    const key = { key: "Escape", preventDefault: vi.fn(), stopPropagation: vi.fn() };
    host
      .all()
      .find((p) => p.children.includes(field()))
      ?.heard.keydown?.(key);
    return [key.preventDefault, key.stopPropagation].map((f) => f.mock.calls.length);
  };
  expect(kept()).toEqual([1, 1]);
  button("Cancel")?.heard.click?.({});
  button("Edit Question")?.heard.click?.({});
  expect(kept()).toEqual([0, 0]);
  field().value += "!";
  expect(kept()).toEqual([1, 1]);
  button("Cancel")?.heard.click?.({});
  button("Next")?.heard.click?.({});
  for (let next = waiting.shift(); next; next = waiting.shift()) next();
  expect(
    host.all().filter((p) => !p.hidden && /full|needs/.test(p.text) && !p.text.startsWith("The question,")),
  ).toEqual([]);
});
