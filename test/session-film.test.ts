// A film on the stage, a file's or a link's: what may be shown (LINK-01), and one clock for the phone and the big screen
// (VID-06). The machine alone. Project `node`.
import { describe, expect, it } from "vitest";
import { shown } from "../src/shared/contract/requests.ts";
import { playsOn } from "../src/worker/machine/film.ts";
import { createMachine, type Event, type Machine, transition } from "../src/worker/machine.ts";

const CFG = {
  codeTtlSeconds: 60,
  codeGraceSeconds: 10,
  claimTimeoutSeconds: 300,
  closeAfterSeconds: 600,
  maxCodesPerMinute: 6,
  endedMinSeconds: 3,
  idleSeconds: 1800,
  apartSeconds: 7200,
  aloneSeconds: 12 * 3600,
  demoMaxSeconds: 7200,
};
const T = 1_800_000_000_000;
const ref = (letter: string) => `${letter.repeat(22)}:1`;
const file = (letter: string, type: string) => ({
  ...{ kind: "file", source: "library", ref: ref(letter), name: `${letter}.${type}`, type },
});
const link = (url: string) => ({ kind: "link", ref: url, url, title: "A link" });
const YOUTUBE = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

/** An approved session. `phone` and `screen` send a `shown` at a second after T; both answer "ok" or the refusal. */
function session(items: object[]) {
  let m: Machine = createMachine("live", T, CFG);
  let seq = 0;
  const at = (act: Record<string, unknown> & { e: Event["e"] }) => {
    const step = transition(m, { now: T, ...act } as Event, CFG);
    if (step.ok) m = step.next;
    return step.ok ? "ok" : step.error;
  };
  at({ e: "code.next", value: "AAAAAA" });
  at({
    ...{ e: "claim", code: "AAAAAA", sessionId: "s", secretHash: "h", match: "12", kind: "owner", passHash: null },
    userId: "u",
  });
  at({ e: "listed", ids: items.map((i) => (i as { ref: string }).ref) });
  expect(at({ e: "approve", items })).toBe("ok");
  const send =
    (from: "phone" | "screen") =>
    (sec: number, shown: object, more: object = {}) =>
      at({
        ...{ e: "control", from, now: T + sec * 1000, seq: ++seq, base: m.v },
        ...{ shown: { item: "i1", page: 1, present: true, ...shown }, ...more },
      });
  return {
    at,
    phone: send("phone"),
    screen: send("screen"),
    get v() {
      return m.v;
    },
    get ends() {
      return m.session?.endsAt;
    },
    get shown() {
      return m.session?.shown;
    },
  };
}

describe("LINK-01 a link on the big screen", () => {
  it.each([
    [YOUTUBE, "ok"],
    ["https://www.youtube.com.evil.example/watch?v=dQw4w9WgXcQ", "wrong_state"],
    ["http://www.youtube.com/watch?v=dQw4w9WgXcQ", "wrong_state"],
    ["https://www.vevox.com/", "wrong_state"],
  ])("%s: %s, from the phone and from the screen", (url, answer) => {
    const s = session([file("a", "pptx"), link(url)]);
    const refused = answer === "ok" ? "ok" : "file_not_found";
    expect([s.phone(1, { item: "i2" }), s.screen(2, { item: "i2" })]).toEqual([refused, answer]);
  });

  // Break: a player that takes no commands reads as playing, and holds the session open by itself.
  it("VID-05 keeps no play and no sound where the player takes none", () => {
    const s = session([link("https://www.ted.com/talks/some_talk"), link("https://www.loom.com/share/abc123DEF")]);
    const tune = { play: true, sound: "blocked" };
    s.phone(1, tune);
    expect(s.shown).toEqual({ item: "i1", page: 1, present: true });
    s.screen(2, { item: "i2", ...tune });
    expect(s.shown).toEqual({ item: "i2", page: 1, present: true, ...tune });
  });
});

// Seconds after T: what is sent, and where the film is then.
const film = { sound: "on" };
const at = (sec: number) => T + sec * 1000;

describe("VID-06 where a film is, for the phone and the big screen", () => {
  const start = () => {
    const s = session([file("a", "mp4"), file("b", "mp4"), file("c", "pptx")]);
    expect(s.phone(10, { ...film, play: true, time: 30 })).toBe("ok");
    return s;
  };

  // Break: the screen, still at the old place, takes back what the phone was just dragged to.
  it("VID-06 a late report undoes no newer drag; one on the newest view may correct it", () => {
    const s = start();
    const base = s.v;
    s.phone(12, { ...film, play: true, time: 70 });
    s.screen(13, { ...film, play: true, time: 33, length: 90 }, { base });
    expect(s.shown).toMatchObject({ time: 70, since: at(12) });
    s.screen(15, { ...film, play: true, time: 71, length: 90 }, { base: s.v });
    expect(s.shown).toMatchObject({ time: 71, since: at(15), length: 90 });
  });

  it("a report that agrees with the clock sends no view, and is no act that keeps the session", () => {
    const s = start();
    s.screen(11, { ...film, play: true, length: 90 }, { base: s.v });
    const { v, ends } = s;
    s.screen(1300, { ...film, play: true, time: 90 }, { base: v });
    expect([s.v, s.ends]).toEqual([v + 1, ends]);
    s.screen(1301, { ...film, play: true, time: 20 }, { base: s.v });
    s.screen(1311, { ...film, play: true, time: 30.3 }, { base: s.v });
    expect([s.shown?.time, s.shown?.since, s.ends]).toEqual([20, at(1301), ends]);
  });

  // Break: the word that a film ended is lost, and an empty room holds the session open for half a day.
  it("is over at its end though nobody said so, and a link's counts once its player has spoken", () => {
    const seen = { item: "i1", page: 1, present: true, play: true, time: 30, since: T };
    expect([playsOn(seen, false, at(9999)), playsOn(seen, true, at(1))]).toEqual([true, false]);
    const long = { ...seen, length: 60 };
    expect([playsOn(long, true, at(29)), playsOn(long, false, at(30))]).toEqual([true, false]);
    expect([playsOn({ ...long, black: true }, false, T), playsOn({ ...long, play: false }, false, T)]).toEqual([
      false,
      false,
    ]);
  });

  it.each([-1, 1_000_001, Number.NaN, Number.POSITIVE_INFINITY, "3", null])("%s is no place and no length", (bad) => {
    const body = { item: "i1", page: 1, present: true };
    expect(shown.safeParse({ ...body, time: 0, length: 1_000_000 }).success).toBe(true);
    expect([
      shown.safeParse({ ...body, time: bad }).success,
      shown.safeParse({ ...body, length: bad }).success,
    ]).toEqual([false, false]);
  });
});
