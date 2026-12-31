// End on the phone over a module whose game no file holds: what the question says and offers, and that a save which
// fails or hangs never ends the session (phone/actions.js, core/unsaved.js). What counts as changed is the server's:
// module-session.test.ts. Project `node`.
import { afterEach, expect, it, vi } from "vitest";

class Element {
  closest() {
    return { getAttribute: () => "end" };
  }
}
const MOCKED = ["core/ask", "core/toast", "core/save-game", "phone/page"];
afterEach(() => {
  for (const file of MOCKED) vi.doUnmock(`../public/js/${file}.js`);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const module = (id: string, name: string, title: string) => ({ kind: "module", id, module: name, title });
const CHESS = module("i1", "chess", "Chess 3+2");
const QUIZ = module("i2", "poll", "Quiz");
const TIMER = module("i3", "clock", "Timer 5 Minutes");

/** By names the types do not follow: the pages are not among this project's types. */
const ACTIONS = "../public/js/phone/actions.js" as string;
const UNSAVED = "../public/js/core/unsaved.js" as string;
type Question = { line: string; other?: string };

/** The phone in a session of `items`, `changed` as the server tells it; End is tapped and its question given `said`. */
async function room(items: object[], changed: object | undefined, saveGame: (path: string) => Promise<string | null>) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.resetModules();
  const taps: ((e: object) => void)[] = [];
  const box = { dataset: {}, addEventListener: (_: string, run: (e: object) => void) => taps.push(run) };
  vi.stubGlobal("addEventListener", () => {});
  vi.stubGlobal("Element", Element);
  vi.stubGlobal("document", { getElementById: () => ({ ...box, parentElement: box }) });
  const c = { pid: "ref.secret", view: { state: "approved", items, changed }, info: {} };
  const sent: string[] = [];
  const api = {
    post: async (path: string) => {
      sent.push(path);
      return { ok: true, value: { state: "ended" } };
    },
  };
  vi.doMock("../public/js/phone/page.js", () => ({ api, c, drop() {}, home: "/" }));
  const asked: Question[] = [];
  let said: string | null = null;
  vi.doMock("../public/js/core/ask.js", () => ({
    ask: async (question: Question) => {
      asked.push(question);
      return said;
    },
  }));
  const toast = vi.fn();
  vi.doMock("../public/js/core/toast.js", () => ({ toast }));
  const store = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  });
  const saved: string[] = [];
  vi.doMock("../public/js/core/save-game.js", () => ({
    saveGame: (path: string) => {
      saved.push(path.split("item=")[1] ?? "");
      return saveGame(path);
    },
  }));
  const { createActions } = await import(ACTIONS);
  const page = { render() {}, setView() {}, fail() {} };
  createActions(page as never, { drop: {}, list: {}, letGo() {} } as never);
  const { landed } = await import(UNSAVED);
  return {
    ...{ c, sent, asked, saved, landed },
    toasts: () => toast.mock.calls.map(([t]) => [t.title, t.body]),
    async end(answer: string | null) {
      said = answer;
      const before = asked.length;
      taps.at(-1)?.({ target: new Element() });
      await vi.waitFor(() => expect(asked.length).toBe(before + 1));
      await vi.advanceTimersByTimeAsync(0);
      return asked.at(-1) as Question;
    },
  };
}

// Break: a game is gone without a word; a timer nobody would keep is named; or a session with nothing to lose, or one on
// a server that says nothing of changes, is asked about it.
it("End names what is not saved and offers to save it, and otherwise asks as it did", async () => {
  const all = [CHESS, QUIZ, TIMER];
  const one = await room(all, { i1: 5, i3: 9 }, async () => "saved");
  expect(await one.end(null)).toMatchObject({ line: "Chess 3+2 isn't saved", other: "Save and End" });
  expect([one.sent, one.saved]).toEqual([[], []]);
  await one.end("End Session");
  expect([one.sent, one.saved]).toEqual([["/api/end"], []]);
  const two = await room(all, { i1: 5, i2: 6 }, async () => "saved");
  expect((await two.end(null)).line).toBe("Chess 3+2 and Quiz aren't saved");
  for (const changed of [undefined, { i3: 9 }]) {
    const none = await room(all, changed, async () => "saved");
    const { line, other } = await none.end("End Session");
    expect([line, other, none.sent]).toEqual(["", undefined, ["/api/end"]]);
  }

  // What a Save put into the file is not asked about until it changes again.
  const kept = await room([CHESS], { i1: 5 }, async () => "saved");
  kept.landed("/api/control/module/file?item=i1", 5);
  expect((await kept.end(null)).other).toBeUndefined();
  kept.c.view.changed = { i1: 6 };
  expect((await kept.end(null)).other).toBe("Save and End");
});

// Break: the big screen has lost its line and keeps its slide, and End says nothing of it.
it("End over a screen that does not follow says how long the slide may stay", async () => {
  const s = await room([TIMER], undefined, async () => "saved");
  Object.assign(s.c, { late: true });
  expect((await s.end(null)).line).toBe("That screen isn't answering, the slide may stay up to 5 minutes more");
  Object.assign(s.c, { late: false });
  expect((await s.end(null)).line).toBe("");
});

/** As much of an element as a module's view touches. */
class Node {
  kids: (Node | string)[] = [];
  attrs: Record<string, string> = {};
  dataset = {};
  style = { setProperty() {} };
  classList = { add() {} };
  value = "";
  hidden = false;
  textContent = "";
  heard: Record<string, () => void> = {};
  setAttribute(name: string, value: string) {
    this.attrs[name] = value;
  }
  addEventListener(type: string, run: () => void) {
    this.heard[type] = run;
  }
  append(...kids: (Node | string)[]) {
    this.kids.push(...kids);
  }
  replaceChildren() {}
  toggleAttribute() {}
  getBoundingClientRect() {}
  focus() {}
  all(): Node[] {
    return [this, ...this.kids.flatMap((kid) => (typeof kid === "string" ? [] : kid.all()))];
  }
}

/** The owner's phone with `item` open, its real view over its real rules; each act is answered after `wait` ms. */
async function typing(item: { id: string; module: string }, setup: object, wait: number) {
  const s = await room([item], undefined, async () => {
    // What the server would answer Save with, at that moment.
    files.push(writeFile(rules, game.setup, { game, env }) as string);
    return "saved";
  });
  const files: string[] = [];
  const env = { now: 0, rand: 0, who: { role: "owner", seat: 0 } as const };
  const { act, begin, writeFile } = await import("../public/js/modules/game.js");
  const { default: rules } = await import(`../public/js/modules/${item.module}/rules.js`);
  let game = begin(rules, { setup, saved: null }, env) as NonNullable<ReturnType<typeof begin>>;
  vi.stubGlobal("document", { createElement: () => new Node(), createElementNS: () => new Node() });
  const { default: view } = await import(`../public/js/modules/${item.module}/remote.js`);
  const host = new Node();
  const c = s.c as { view: { changed?: object }; settle?: () => boolean | Promise<boolean> };
  let turn = Promise.resolve();
  const on = view.mount(host, {
    ...{ id: item.id, now: () => 0, who: env.who, still: false, say() {} },
    act(one: object, done?: (heard: boolean) => void) {
      turn = turn.then(async () => {
        await new Promise((next) => setTimeout(next, wait));
        const next = act(rules, game, one, env);
        if (next) c.view = { ...c.view, changed: { [item.id]: wait } };
        game = next ?? game;
        on.draw(rules.see ? rules.see(game.state, env.who) : game.state);
        done?.(true);
      });
    },
  });
  on.draw(rules.see ? rules.see(game.state, env.who) : game.state);
  c.settle = on.settle;
  const press = (label: string) =>
    host
      .all()
      .find((n) => n.heard.click && n.kids[0] === label)
      ?.heard.click?.();
  const field = host.all().find((n) => n.attrs.rows) as Node;
  return { ...s, files, press, field };
}

// Break: a name or a question typed in the last second is not in the file that Save and End wrote, and the session is over;
// or a line that is down keeps the owner from ending.
it.each([
  ["answered at once", 50],
  ["answered after the question stood", 2000],
])("Save and End saves what was typed and not sent, %s", async (_how, wait) => {
  const wheel = await typing(module("i4", "wheel", "Names"), { names: ["Ada"] }, wait);
  wheel.field.value = "Ada\nGrace";
  wheel.field.heard.input?.();
  const poll = async (text: string) => {
    const s = await typing(QUIZ, { chart: "column", questions: [] }, wait);
    s.press("Add Questions");
    s.field.value = text;
    return s;
  };
  const ends = async (s: typeof wheel, title: string) => {
    const asked = s.end("Save and End");
    await vi.advanceTimersByTimeAsync(300);
    expect((await asked).line).toBe(`${title} isn't saved`);
    await vi.advanceTimersByTimeAsync(4000);
  };
  await ends(wheel, "Names");
  expect([JSON.parse(wheel.files[0] ?? "").saved.names, wheel.sent]).toEqual(["Ada\nGrace", ["/api/end"]]);

  const good = await poll("Tea?\nYes\nNo");
  await ends(good, "Quiz");
  expect([JSON.parse(good.files[0] ?? "").saved.list[0].text, good.sent]).toEqual(["Tea?", ["/api/end"]]);

  const half = await poll("Tea?\nYes");
  await ends(half, "Quiz");
  expect([half.files, half.sent, half.toasts()]).toEqual([[], [], [["Couldn't Save", "Quiz"]]]);
  expect(half.field.value).toBe("Tea?\nYes");

  // End hears first of what the open module had not sent, and does not wait for it for good.
  const s = await room([QUIZ], undefined, async () => "saved");
  const c = s.c as { view: { changed?: object | undefined }; settle?: () => Promise<boolean> };
  c.settle = async () => {
    c.view.changed = { i2: 7 };
    return true;
  };
  expect((await s.end(null)).line).toBe("Quiz isn't saved");
  c.view.changed = undefined;
  // Refused, or no answer in a moment: the module it is typed in is named as it stands.
  c.settle = async () => false;
  expect(await s.end(null)).toMatchObject({ line: "Quiz isn't saved", other: "Save and End" });
  c.settle = () => new Promise(() => {});
  const asked = s.end("End Session");
  await vi.advanceTimersByTimeAsync(300);
  expect((await asked).line).toBe("Quiz isn't saved");
  expect([s.sent, s.saved]).toEqual([["/api/end"], []]);
});

// Break: a save fails or hangs and the session ends all the same, or never can be ended again.
it("Save and End ends once every game is saved; one that fails or hangs is said, and the session runs on", async () => {
  const good = await room([CHESS, QUIZ], { i1: 5, i2: 6 }, async () => "saved");
  await good.end("Save and End");
  await vi.waitFor(() => expect(good.sent).toEqual(["/api/end"]));
  expect([good.saved, good.toasts()]).toEqual([["i1", "i2"], []]);

  const bad = await room([CHESS, QUIZ], { i1: 5, i2: 6 }, async (path) => (path.endsWith("i2") ? null : "saved"));
  await bad.end("Save and End");
  await vi.waitFor(() => expect(bad.toasts()).toEqual([["Couldn't Save", "Quiz"]]));
  expect(bad.sent).toEqual([]);
  await bad.end("End Session");
  expect(bad.sent).toEqual(["/api/end"]);

  const slow = await room([CHESS], { i1: 5 }, () => new Promise(() => {}));
  await slow.end("Save and End");
  await vi.waitFor(() => expect(slow.saved).toEqual(["i1"]));
  await vi.advanceTimersByTimeAsync(14_000);
  expect(slow.toasts()).toEqual([]);
  await vi.advanceTimersByTimeAsync(2_000);
  expect([slow.toasts(), slow.sent]).toEqual([[["Couldn't Save", "Chess 3+2"]], []]);
  await slow.end("End Session");
  expect(slow.sent).toEqual(["/api/end"]);
});
