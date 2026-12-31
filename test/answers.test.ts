// A question to a room: who may answer, what is kept of it, and who hears how many, before the owner shows it and after.
// The rules of the poll alone are test/modules/poll.test.ts. Project `worker`.
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AskedView, JoinView } from "../src/shared/contract/join.ts";
import { ModuleHost, OWNER } from "../src/worker/do/modules.ts";
import { poll, seated, setRow, socketOf, stage, watcher } from "./crowd-live.ts";
import { api, d1, later, type View } from "./harness.ts";

const POLL = "i3";
const refusal = (r: { status: number; body: { code?: string } }) => [r.status, r.body.code];
const WRONG = [409, "wrong_state"];
const pick = (text: string, options: string[], right: number[] = [], many = false) => ({ text, options, right, many });
const SEVEN = pick("What is 7 x 8?", ["54", "56", "63"], [1]);
const PRIMES = pick("Which are prime?", ["2", "4", "7"], [0, 2], true);

beforeEach(async () => {
  await setRow("crowd", "on");
  await setRow("modules", "on");
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await d1("DELETE FROM setting");
});

type Seen = Extract<JoinView, { paused: false }> & { code?: string };
/** A phone in the audience, by its key. */
const phone = (key: string) => {
  const see = async () => (await poll(key)).body as unknown as Seen;
  const answer = async (said: unknown, round?: string, seq?: number) => {
    const at = round ?? (await see()).asked?.round;
    return api<Seen>("/j/answer", { auth: key, body: { round: at, answer: said, ...(seq && { seq }) } });
  };
  return { key, see, answer, mine: async () => (await see()).asked?.mine };
};
type Phone = ReturnType<typeof phone>;

/** A session with the poll on the stage, and `phones` that sit in it. */
async function hall(phones: number, questions: object[] = [SEVEN, PRIMES]) {
  const s = await stage(undefined, {}, false, questions);
  await s.turn(POLL);
  const { code } = (await s.act("show")).body.shown;
  const sits: Phone[] = [];
  for (let i = 0; i < phones; i++) sits.push(phone(await seated(code)));
  let seq = Date.now();
  const step = async (body: object, item = POLL) => {
    const done = await api<View>("/api/control/module", { auth: s.pid, body: { item, seq: ++seq, ...body } });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    return done.body.game;
  };
  const owner = (act: object) => step({ do: "act", act });
  const game = async () => (await api<View>("/api/pair/state", { auth: s.pid })).body.game;
  /** Until the owner's phone hears that so many answered. */
  const counted = (n: number) => vi.waitFor(async () => expect((await game()).state.n).toBe(n), { timeout: 4000 });
  /** Until the phones are asked what the owner's last tap made of it. */
  const asked = (match: (asked: AskedView) => boolean, at = sits[0] as Phone) =>
    vi.waitFor(async () => {
      const now = (await at.see()).asked;
      if (!now || !match(now)) throw new Error(`asked: ${JSON.stringify(now)}`);
      return now;
    });
  const open = async () => {
    await owner({ do: "open" });
    return asked((a) => a.open);
  };
  return { ...s, code, sits, step, owner, game, counted, asked, open };
}
const rows = (crowd: Awaited<ReturnType<typeof stage>>["crowd"]) =>
  runInDurableObject(crowd, async (_, { storage }) => [...(await storage.list({ prefix: "a:" }))]);

/** What of a result, or of the answer, lies anywhere in `value`; `also`: another name that may not. */
function tells(value: unknown, also = ""): string[] {
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, held]) => [
    // The time of a view is a `now` too.
    ...(["counts", "was", "words", "right", "few", also].includes(key) || (key === "now" && typeof held === "object")
      ? [key]
      : []),
    ...tells(held, also),
  ]);
}

// Break: the running counts or the right answer travel in a frame, and one look with a browser's tools tells the room
// which answer leads.
it("CROWD-10 no frame to a phone or to the Screen holds a count or the right answer before the owner shows them", async () => {
  const s = await hall(6);
  const sock = await socketOf(s.sits[0]?.key as string);
  const said = [1, 1, 1, 1, 0, 2];
  await s.open();
  for (const [i, one] of s.sits.entries()) expect((await one.answer([said[i]])).status).toBe(200);
  await s.counted(6);
  await s.sock.stateWhere((v) => v.game?.state.n === 6);
  await s.owner({ do: "close" });
  await sock.stateWhere((v) => v.asked?.state.phase === "closed");
  await s.sock.stateWhere((v) => v.game?.state.phase === "closed");
  expect(tells(s.sock.frames)).toEqual([]);
  expect(tells([sock.frames, await s.sits[1]?.see()], "n")).toEqual([]);
  // The owner's phone holds the answer it wrote and whether few answered, and no count either.
  expect(tells((await s.game()).state)).toEqual(["right", "few", "words"]);

  await s.owner({ do: "show" });
  const shown = await s.sock.stateWhere((v) => v.game?.state.phase === "shown");
  expect((shown.view as View).game.state).toMatchObject({ now: { n: 6, counts: [1, 4, 1] }, was: null });
  expect(JSON.stringify(shown)).not.toContain('"right"');
  await s.owner({ do: "tell" });
  const out = await sock.stateWhere((v) => v.asked?.state.told === true);
  expect((out.view as View).asked.state).toMatchObject({ right: [1], now: { counts: [1, 4, 1] } });
});

// Break: a phone on a bad network sends again, by the other way, and is two people; or its change of mind is a second vote.
it("CROWD-11 an answer sent twice, once by socket and once by request, counts once, and the last one before closing counts", async () => {
  const s = await hall(2);
  const [one, two] = s.sits as [Phone, Phone];
  const { round } = await s.open();
  const sock = await socketOf(one.key);
  sock.send({ t: "act", act: { key: one.key, round, answer: [0] } });
  await sock.stateWhere((v) => v.asked?.mine?.[0] === 0);
  expect((await one.answer([0])).body.asked?.mine).toEqual([0]);
  await two.answer([1]);
  await s.counted(2);
  expect((await one.answer([1])).body.asked?.mine).toEqual([1]);
  expect(await rows(s.crowd)).toHaveLength(2);
  await s.owner({ do: "close" });
  await s.asked((a) => !a.open);
  await s.owner({ do: "show", sure: true });
  await vi.waitFor(async () => expect((await s.game()).state.now).toMatchObject({ n: 2, counts: [0, 2, 0] }));
  // It comes back after a reload with what it said, by either way.
  expect(await one.mine()).toEqual([1]);
  const again = await socketOf(one.key);
  expect((again.frames.at(-1) as View).view.asked.mine).toEqual([1]);

  // An older answer that arrives late, by either way, never replaces a newer one, after a sleep of the room too.
  const late = await hall(1);
  const only = late.sits[0] as Phone;
  const { round: first } = await late.open();
  expect((await only.answer([1], first, 2)).body.asked).toMatchObject({ mine: [1], seq: 2 });
  expect((await only.answer([0], first, 1)).body.asked).toMatchObject({ mine: [1], seq: 2 });
  await evictDurableObject(late.crowd);
  const woken = await socketOf(only.key);
  const from = woken.frames.length;
  woken.send({ t: "act", act: { key: only.key, round: first, seq: 1, answer: [0] } });
  expect((await woken.waitFor((f) => f.t === "state", 5000, from)).view).toMatchObject({
    asked: { mine: [1], seq: 2 },
  });
  // The same choice again under a newer number: what is older than that one changes nothing either.
  await only.answer([1], first, 4);
  expect((await only.answer([2], first, 3)).body.asked).toMatchObject({ mine: [1], seq: 4 });
  expect((await only.answer([2], first, 5)).body.asked).toMatchObject({ mine: [2], seq: 5 });
  await late.owner({ do: "close" });
  await late.owner({ do: "show", sure: true });
  await vi.waitFor(async () => expect((await late.game()).state.now).toMatchObject({ n: 1, counts: [0, 0, 1] }));

  // An answer counts for a second after closing, then no more, and never once the result is out.
  const shut = await hall(3);
  const [early, slow, other] = shut.sits as [Phone, Phone, Phone];
  const { round: before } = await shut.open();
  await shut.owner({ do: "close" });
  await shut.asked((a) => !a.open);
  expect((await early.answer([1], before)).body.asked?.mine).toEqual([1]);
  later(1500);
  const after = await slow.answer([1], before);
  expect([after.status, after.body.asked?.mine]).toEqual([200, null]);
  vi.useRealTimers();
  await shut.owner({ do: "again", vote: 2 });
  const next = await shut.asked((a) => a.open && a.round !== before);
  expect((await slow.answer([0], next.round)).body.asked?.mine).toEqual([0]);
  // To the vote before: it is not counted in this one.
  expect((await other.answer([1], before)).body.asked?.mine).toBeNull();
  await shut.owner({ do: "close" });
  await shut.owner({ do: "show", sure: true });
  await shut.asked((a) => a.state !== null && (a.state as View).phase === "shown");
  expect((await other.answer([1], next.round)).body.asked?.mine).toBeNull();
  await vi.waitFor(async () =>
    expect((await shut.game()).state).toMatchObject({
      now: { n: 1, counts: [1, 0, 0] },
      was: { n: 1, counts: [0, 1, 0] },
    }),
  );
});

// Break: a watcher votes, a phone votes for another one, or in a vote that is not open; or a second choice counts where
// one is asked for.
it("CROWD-12 only a seat answers, for itself, to what is asked, while it is open", async () => {
  const s = await hall(2);
  const [one, two] = s.sits as [Phone, Phone];
  const early = await s.asked(() => true);
  expect(early.state).toMatchObject({ phase: "ready", options: [] });
  expect((await one.answer([1])).body.asked?.mine).toBeNull();
  const { round } = await s.open();
  expect(refusal(await phone(await watcher(s.code)).answer([1], round))).toEqual(WRONG);
  for (const said of [[], [3], [0, 1], [1, 1], "56"])
    expect(refusal(await one.answer(said)), JSON.stringify(said)).toEqual([400, "bad_request"]);
  for (const said of [[-1], [0.5], { 0: 1 }, null, "x".repeat(200)])
    expect(refusal(await one.answer(said, round)), JSON.stringify(said)).toEqual([400, "bad_request"]);
  const sock = await socketOf(one.key);
  sock.send({ t: "act", act: { key: two.key, round, answer: [1] } });
  expect((await sock.waitFor((f) => f.t === "error")).code).toBe("pairing_invalid");
  expect((await one.answer([1], "i3:1.1.1")).body.asked?.mine).toBeNull();
  for (const off of ["modules", "crowd"]) {
    await setRow(off, "off");
    expect((await one.answer([1], round)).body.code, off).toMatch(/^(wrong_state|join_paused)$/);
    await setRow(off, "on");
  }
  expect(await rows(s.crowd)).toEqual([]);
  // Its own question's choice still counts, several where several are asked for.
  await s.owner({ do: "go", to: 1 });
  await s.owner({ do: "open" });
  await s.asked((a) => a.open && a.round !== round);
  expect((await one.answer([2, 0])).body.asked?.mine).toEqual([0, 2]);
});

// Break: a phone that connects again each time its socket is cut writes hundreds of rows a second.
it("CROWD-12 one seat answers twenty times in ten seconds, by however many sockets and requests; the others go on", async () => {
  const s = await hall(2);
  const [one, two] = s.sits as [Phone, Phone];
  const { round } = await s.open();
  for (let sockets = 0; sockets < 2; sockets++) {
    const sock = await socketOf(one.key);
    const before = sock.frames.length;
    for (let i = 0; i < 10; i++) sock.send({ t: "act", act: { key: one.key, round, answer: [i % 2] } });
    await vi.waitFor(() => expect(sock.frames.length).toBeGreaterThanOrEqual(before + 10));
  }
  expect(refusal(await one.answer([2], round))).toEqual([429, "rate_limited"]);
  expect(await one.mine()).toEqual([1]);
  expect((await two.answer([2], round)).status).toBe(200);
  later(10_000);
  expect((await one.answer([2], round)).status).toBe(200);
});

// Break: the rows say who answered what: a key, a mark that stands beside a seat, a time, or the same name in two rounds.
it("CROWD-17 an answer's row holds the round, a hash, the choice and its number, and all rows go with Empty All and with the session", async () => {
  const s = await hall(2);
  const [one, two] = s.sits as [Phone, Phone];
  const { round } = await s.open();
  await one.answer([1]);
  await two.answer([0]);
  await s.owner({ do: "close" });
  await s.owner({ do: "again", vote: 2 });
  await s.asked((a) => a.open && a.round !== round);
  await one.answer([1]);
  const kept = await rows(s.crowd);
  expect(kept.map(([, value]) => JSON.stringify(value)).sort()).toEqual(
    [0, 1, 1].map((i) => JSON.stringify({ seq: 1, choice: [i] })),
  );
  const voters = kept.map(([key]) => /^a:i3:\d+\.1\.[12]:([a-f0-9]{22})$/.exec(key)?.[1]);
  expect(new Set(voters).size).toBe(3);
  const rest = await runInDurableObject(s.crowd, async (_, { storage }) =>
    JSON.stringify([...(await storage.list())].filter(([key]) => !key.startsWith("a:"))),
  );
  for (const voter of voters) expect(rest).not.toContain(voter);
  for (const { key } of s.sits) expect(rest + JSON.stringify(kept)).not.toContain(key.split(".")[1]);

  expect((await s.act("empty")).status).toBe(200);
  expect(await rows(s.crowd)).toEqual([]);
  await s.counted(0);
  const next = phone(await seated((await s.tally()).body.shown.code));
  await next.answer([1]);
  expect(await rows(s.crowd)).toHaveLength(1);
  await api("/api/control/end", { auth: s.pid, body: {} });
  await s.crowd.end();
  expect(await runInDurableObject(s.crowd, async (_, { storage }) => (await storage.list()).size)).toBe(0);
});

// Break: a word nobody read first stands on the wall in front of 300 people, or one taken down is gone from the report too.
it("CROWD-15 CROWD-16 typed words are off by themselves, reach the Screen by the owner's tap alone, and a report names them after Hide", async () => {
  const TOWN = pick("Where are you from?", []);
  const s = await hall(3, [TOWN]);
  const [one, two, three] = s.sits as [Phone, Phone, Phone];
  await s.owner({ do: "open" });
  expect((await s.game()).state.phase).toBe("ready");
  await setRow("crowd_text", "on");
  const { round } = await s.open();
  for (const bad of ["www.example.com", "a".repeat(41), "", "   ", "a<b", "\u202egnp", [0]])
    expect(refusal(await one.answer(bad)), JSON.stringify(bad)).toEqual([400, "bad_request"]);
  expect((await one.answer("  Leeds ")).body.asked?.mine).toBe("Leeds");
  await two.answer("LEEDS");
  await three.answer("Rude");
  // Break: switched off in the middle of a vote, the phones keep the field and are told to try again for ever.
  await setRow("crowd_text", "off");
  const off = await three.answer("Ruder", round);
  expect([off.status, off.body.asked, (await one.see()).asked]).toEqual([200, undefined, undefined]);
  await setRow("crowd_text", "on");
  expect([await three.mine(), await one.mine()]).toEqual(["Rude", "Leeds"]);
  await s.counted(3);
  await s.owner({ do: "close" });
  await s.owner({ do: "show", sure: true });
  await s.sock.stateWhere((v) => v.game?.state.phase === "shown");
  expect((await s.game()).state.words).toEqual([
    ["Leeds", 0],
    ["Rude", 0],
  ]);
  const wall = () => JSON.stringify([s.sock.frames, s.sits.length]);
  expect(wall()).not.toMatch(/Leeds|Rude/);
  await s.owner({ do: "word", word: "Leeds", on: true });
  const on = await s.sock.stateWhere((v) => v.game?.state.now?.words.length === 1);
  expect((on.view as View).game).toMatchObject({ said: true, state: { now: { words: [["Leeds", 2]] } } });
  await s.owner({ do: "word", word: "Leeds", on: false });
  await s.sock.stateWhere((v) => v.game?.state.now?.words.length === 0, 5000, s.sock.frames.indexOf(on));
  expect(wall()).not.toContain("Rude");
  // The next one on the wall does not take the hidden one's place in what a report names.
  await s.owner({ do: "word", word: "Rude", on: true });

  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) =>
    String(input).includes("/siteverify")
      ? Response.json({ success: true, hostname: "localhost", action: "report" })
      : real(input, init),
  );
  const { approvedAt, shown } = (await api<View>("/api/screen/state", { auth: s.scr.sid })).body;
  const pressed = `${approvedAt}.${shown.item}`;
  const body = { s: s.scr.ref, on: pressed, category: "illegal_content", detail: "That word", turnstile: "t" };
  const vars = { TURNSTILE_SITE_KEY: "1x00000000000000000000AA", TURNSTILE_SECRET_KEY: "secret" };
  const reported = async (more = {}) => {
    await d1("DELETE FROM report");
    const sent = await api<View>("/api/reports", { body: { ...body, ...more }, vars });
    expect(sent.status, JSON.stringify(sent.body)).toBeLessThan(300);
    const [row] = await d1("SELECT file_id, detail FROM report");
    expect(row?.file_id).toMatch(/^[\w-]{22}$/);
    return row?.detail;
  };
  const now = "The audience's words on the Screen: Rude.\nThe audience's words shown before this was sent: Leeds.";
  // The owner may have gone on to another question since Report was pressed.
  const poll = "On the Screen: poll. When this was sent: The question:";
  expect(await reported()).toBe(`${poll} Where are you from?\n${now}\nThat word`);
  // Break: a report about another item of the session carries what people wrote in this one.
  const chess = await reported({ on: `${approvedAt}.i1` });
  expect(chess).toBe("On the Screen: chess.\nThat word");
  // Break: just after Vote Again a report says that the words of the vote before are on the Screen.
  const words = "The audience's words shown before this was sent: Leeds / Rude.\nThat word";
  await s.owner({ do: "again", vote: 2 });
  expect(await reported()).toBe(`${poll} Where are you from?\n${words}`);
  // Break: a report says what the room could not read, the answers to choose from before the vote, or lacks what it could.
  await s.owner({ do: "write", id: null, q: SEVEN });
  await s.owner({ do: "go", to: 1 });
  expect(await reported()).toBe(`${poll} What is 7 x 8?\n${words}`);
  await s.owner({ do: "open" });
  expect(await reported()).toBe(`${poll} What is 7 x 8? Answers: 54 / 56 / 63\n${words}`);

  // Break: sixty words were shown and hidden since, and a report lacks the one that still stands on the wall.
  const kv = new Map<string, unknown>();
  const host = new ModuleHost({
    get: (key: string) => kv.get(key),
    put: (key: string, value: unknown) => void kv.set(key, value),
    delete: (key: string) => kv.delete(key),
    list: () => kv.entries(),
  } as never);
  let seq = 0;
  const owner = (act: object) => host.take(POLL, { seq: ++seq, do: "act", act }, OWNER, true);
  host.open(POLL, "poll", { setup: { chart: "column", questions: [pick("Where?", [])] }, saved: null });
  owner({ do: "open" });
  const many = Array.from({ length: 65 }, (_, i): [string, number] => [`w${i}`, 1]);
  host.count(POLL, { round: host.asked(POLL)?.round ?? "", n: 65, counts: [], words: many });
  owner({ do: "close" });
  owner({ do: "show", sure: true });
  for (const [word] of many) {
    owner({ do: "word", word, on: true });
    if (word !== "w0") owner({ do: "word", word, on: false });
  }
  const kept = host.said(POLL);
  expect([kept.now, kept.before.length, kept.before.at(-1)]).toEqual([["w0"], 59, "w64"]);
});
