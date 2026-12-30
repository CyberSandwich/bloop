// The checks of public files and links: nothing is clear without a whole answer about what is shown now. Run by
// vitest.public.config.ts.
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { thriftOf } from "../../src/worker/public/check-links.ts";
import { checkFiles, type FileChecks, type Notice } from "../../src/worker/public/checks.ts";
import { checkLinks } from "../../src/worker/public/link-checks.ts";
import { arachnidShield, hashList, type ImageProvider, match } from "../../src/worker/seams/image-match/index.ts";
import { type LinkRisk, webRisk } from "../../src/worker/seams/link-risk/index.ts";
import { CAPS } from "../../src/worker/spend/caps.ts";
import { spendStub } from "../../src/worker/spend/guard.ts";
import { d1, member } from "../harness.ts";
import { libraryFile } from "../library-live.ts";

const DAY = 86_400_000;
const id = () => crypto.randomUUID().replaceAll("-", "").slice(0, 22);
const HASH = "0f".repeat(32);
/** A provider that says what it is told. */
const standIn = (
  need: ImageProvider["need"],
  answer: (hashes: readonly string[]) => Awaited<ReturnType<ImageProvider["ask"]>>,
): ImageProvider => ({
  name: `stand-in ${need}`,
  need,
  ask: async (hashes) => answer(hashes),
  prove: async () => true,
});
const abuse = standIn("abuse", () => "clear");
const intimate = standIn("intimate", () => "clear");
const failing: ImageProvider = {
  ...intimate,
  ask: () => Promise.reject(new Error("down")),
};
/** A service that answers every request with this. */
const answers = (body: unknown, status = 200) => (async () => Response.json(body, { status })) as typeof fetch;
const TEST = "5a".repeat(32);
const AGREED = { testHash: TEST, maxAgeMs: DAY };
const list = (hashes: string[], complete = true, at = 0) => hashList(async () => ({ hashes, complete, at }), AGREED);

it.each([
  ["no provider at all", []],
  ["one need has no provider", [abuse]],
  ["one is unsure", [abuse, standIn("intimate", () => "unknown")]],
  ["one fails", [abuse, failing]],
  ["a second list for a need is unsure", [abuse, intimate, standIn("abuse", () => "unknown")]],
  ["the list was cut", [abuse, list(["f0".repeat(32)], false)]],
  ["the list is empty", [abuse, list([])]],
  ["the list holds what is no hash", [abuse, list(["f0".repeat(32), "x"])]],
  ["there is no list", [abuse, hashList(async () => null, AGREED)]],
])("not clear: %s", async (_why, providers) => {
  expect(await match(providers, [HASH])).toEqual({ answer: "unknown" });
});

it("not clear: a file whose hashes are not all there; clear: every need answered clear", async () => {
  for (const hashes of ["unknown", [], ["short"]] as const)
    expect(await match([abuse, intimate], hashes)).toEqual({
      answer: "unknown",
    });
  expect(await match([abuse, intimate], [HASH])).toEqual({ answer: "clear" });
});

it("a listed picture is a hit though another provider fails, within PDQ's distance and not beyond it", async () => {
  const flip = (bits: number) => (BigInt(`0x${HASH}`) ^ ((1n << BigInt(bits)) - 1n)).toString(16).padStart(64, "0");
  expect(await match([failing, abuse, list([flip(31)], false)], [HASH])).toEqual({
    answer: "hit",
    needs: ["intimate"],
    others: "unknown",
  });
  expect(await match([abuse, list([flip(32)])], [HASH])).toEqual({
    answer: "clear",
  });
});

it("Arachnid Shield is clear only where it says so of every hash, and never on an answer this code cannot read", async () => {
  const hashes = [HASH, "a1".repeat(32)];
  const sent = hashes.map((h) => btoa(String.fromCharCode(...(h.match(/../g) ?? []).map((b) => Number(`0x${b}`)))));
  const said = (...classes: string[]) => ({
    scanned_hashes: Object.fromEntries(classes.map((classification, i) => [sent[i] as string, { classification }])),
  });
  const ask = (send: typeof fetch) =>
    arachnidShield({ username: "u", password: "p", testHash: TEST }, send).ask(hashes);
  expect(await ask(answers(said("no-known-match", "no-known-match")))).toBe("clear");
  for (const hit of ["csam", "harmful-abusive-material"])
    expect(await ask(answers(said("no-known-match", hit)))).toBe("hit");
  for (const send of [
    answers(said("no-known-match")),
    answers(said("no-known-match", "new-class")),
    answers(said("no-known-match", "no-known-match"), 500),
    answers({}),
    (async () => new Response("<html>")) as typeof fetch,
    (() => Promise.reject(new Error("offline"))) as typeof fetch,
  ])
    expect(await ask(send)).toBe("unknown");
});

it("Web Risk says listed or clear only by its two published answers", async () => {
  const ask = (body: unknown, status?: number) => webRisk("k", answers(body, status))("https://a.example/");
  expect(await ask({})).toBe("clear");
  expect(
    await ask({
      threat: { threatTypes: ["MALWARE"], expireTime: "2027-01-01T00:00:00Z" },
    }),
  ).toBe("listed");
  for (const [body, status] of [[{}, 429], [{ error: { code: 403 } }], [[]], ["ok"]] as const)
    expect(await ask(body, status)).toBe("unknown");
});

/** A page whose first publication was looked at, with one item of a file or a link, shown on it. */
async function shown(
  of: "file" | "link",
  set: Record<string, string | number | null> = {},
  url = "https://a.example/",
) {
  const { id: user } = await member();
  await d1("INSERT INTO public_page (user_id, id, on_at, reviewed_at, created_at) VALUES (?, ?, 1, 1, 1)", user, id());
  const source = of === "file" ? (await libraryFile(user)).id : id();
  if (of === "link")
    await d1(
      "INSERT INTO library_link (id, user_id, url, name, created_at, updated_at) VALUES (?, ?, ?, 'L', 1, 1)",
      source,
      user,
      url,
    );
  const item = id();
  const row = {
    id: item,
    user_id: user,
    slug: id(),
    visibility: "page",
    title: "T",
    created_at: 1,
    ...set,
  };
  const columns = { ...row, [`${of}_id`]: source };
  await d1(
    `INSERT INTO public_item (${Object.keys(columns).join(", ")}) VALUES (${Object.keys(columns).fill("?").join(", ")})`,
    ...Object.values(columns),
  );
  const read = async () =>
    (
      await d1(
        `SELECT i.check_state AS state, i.check_key AS key, i.hidden_why AS why, i.hidden_at AS hidden, p.publishing, p.rev
         FROM public_item i JOIN public_page p USING (user_id) WHERE i.id = ?`,
        item,
      )
    )[0];
  return { user, source, item, read };
}

const told: Notice[] = [];
const files = (over: Partial<FileChecks> = {}): FileChecks => ({
  kinds: ["link", "deck"],
  providers: [abuse, intimate],
  hashes: async () => [{ hash: HASH, quality: 100 }],
  askForHashes: async () => {},
  tell: async (notice) => void told.push(notice),
  ...over,
});

it("a new file is not clear until answered for, and a replaced one is closed again though its row said clear", async () => {
  const p = await shown("file");
  const asked: string[] = [];
  const none = files({
    hashes: async () => "unknown",
    askForHashes: async (f) => void asked.push(f.fileId),
  });
  // The account's first publication too: an admin cannot open a file that is unanswered, so it is never 'review'.
  await d1("UPDATE public_page SET reviewed_at = NULL WHERE user_id = ?", p.user);
  await checkFiles(env, none, DAY);
  expect(await p.read()).toMatchObject({ state: "waiting" });
  expect(asked).toContain(p.source);

  expect((await checkFiles(env, files(), 2 * DAY)).changed).toContain(p.user);
  expect(await p.read()).toMatchObject({
    state: "clear",
    key: `${p.source}.1`,
    rev: 2 * DAY,
  });

  const next = (await libraryFile(p.user)).id;
  await d1("UPDATE public_item SET file_id = ? WHERE id = ?", next, p.item);
  expect((await checkFiles(env, none, 3 * DAY)).changed).toContain(p.user);
  expect(await p.read()).toMatchObject({ state: "waiting", rev: 3 * DAY });
});

it("a clear file is asked about again after 90 days, and no answer then neither closes it nor counts", async () => {
  const p = await shown("file");
  await checkFiles(env, files(), DAY);
  const asked: string[] = [];
  const down = files({
    providers: [abuse, failing],
    hashes: async (f) => {
      asked.push(f.fileId);
      return [{ hash: HASH, quality: 100 }];
    },
  });
  const of = () => asked.filter((f) => f === p.source).length;
  await checkFiles(env, down, 90 * DAY);
  expect(of()).toBe(0);
  await checkFiles(env, down, 91 * DAY);
  await checkFiles(env, down, 92 * DAY);
  expect(of()).toBe(2);
  expect(await p.read()).toMatchObject({ state: "clear" });
  // Gone back to private: the round reads nothing of it, though it is due.
  await d1("UPDATE public_item SET visibility = 'me' WHERE id = ?", p.item);
  await checkFiles(env, down, 200 * DAY);
  expect(of()).toBe(2);
});

it("a hit refuses the file, stops the page, opens a case and holds a copy, also when the first run stops half way", async () => {
  const p = await shown("file");
  const hit = files({ providers: [standIn("abuse", () => "hit"), intimate] });
  const broken = {
    ...env,
    LIBRARY: {
      head: () => Promise.reject(new Error("R2")),
      get: env.LIBRARY.get,
    },
  };
  await checkFiles(broken, hit, DAY);
  expect(await p.read()).toMatchObject({
    state: "refused",
    why: "hash_abuse",
    publishing: "off",
    hidden: DAY,
    key: null,
  });
  expect(told.filter((n) => "userId" in n && n.userId === p.user)).toEqual([]);

  // Replaced since the hit: what is held is still the file that matched.
  const next = (await libraryFile(p.user)).id;
  await d1("UPDATE public_item SET file_id = ? WHERE id = ?", next, p.item);
  await checkFiles(env, hit, 2 * DAY);
  const reports = await d1("SELECT id, category, public_item_id AS item FROM report WHERE public_user_id = ?", p.user);
  expect(reports).toEqual([{ id: expect.any(String), category: "child_safety", item: p.item }]);
  const holds = await d1("SELECT file_id, r2_key, copied_at FROM hold WHERE report_id = ?", reports[0]?.id);
  expect(holds).toEqual([{ file_id: p.source, r2_key: expect.any(String), copied_at: 2 * DAY }]);
  expect(await env.LIBRARY.head(holds[0]?.r2_key as string)).not.toBeNull();
  expect(told.filter((n) => "userId" in n && n.userId === p.user)).toEqual([
    {
      kind: "hash_hit",
      need: "abuse",
      reportId: reports[0]?.id,
      userId: p.user,
    },
  ]);
  expect(await p.read()).toMatchObject({ state: "refused", key: `${next}.1` });
});

const links = (risk: LinkRisk) => ({
  kinds: ["link"] as const,
  risk,
  tell: async (notice: Notice) => void told.push(notice),
});

it("a listed link is hidden and its owner told", async () => {
  const p = await shown("link", { check_state: "clear" });
  await checkLinks(
    env,
    links(async () => "listed"),
    DAY,
  );
  expect(await p.read()).toMatchObject({
    state: "refused",
    why: "link_listed",
    hidden: DAY,
    publishing: "on",
  });
  expect(told.filter((n) => "userId" in n && n.userId === p.user)).toEqual([
    { kind: "link_listed", itemId: p.item, userId: p.user },
  ]);
});

// Break: count a shown link too, or ask again for an address that was clear a moment ago.
it("an account's new links are asked about so often a day, and one address once; what is shown is asked about always", async () => {
  let asked = 0;
  const risk = async (url: string) => {
    if (url.includes("thrift")) asked++;
    return "clear" as const;
  };
  const checks = { ...links(risk), thrift: thriftOf(env as never) };
  const [first, again] = [
    await shown("link", {}, "https://thrift.example/a"),
    await shown("link", {}, "https://thrift.example/a"),
  ];
  await checkLinks(env, checks, DAY);
  expect([(await first.read())?.state, (await again.read())?.state, asked]).toEqual(["clear", "clear", 1]);
  const spent = await shown("link", {}, "https://thrift.example/b");
  for (const p of [spent, first])
    await spendStub(env as never).record("link_check_user", CAPS.link_check_user_day.default, p.user);
  await checkLinks(env, checks, DAY + 1);
  expect([(await spent.read())?.state, asked]).toEqual(["waiting", 1]);
  // The one that took an answer of before is asked about itself within hours, the other a day after its own.
  await checkLinks(env, checks, DAY + DAY / 4);
  expect(asked).toBe(2);
  await checkLinks(env, checks, 2 * DAY);
  expect(asked).toBe(3);
  await checkLinks(env, { ...checks, risk: async () => "listed" as const }, 3 * DAY + 1);
  const later = await shown("link", {}, "https://thrift.example/a");
  await checkLinks(env, { ...checks, risk: async () => "listed" as const }, 3 * DAY + 2);
  expect((await later.read())?.state).toBe("refused");
});

// Break: count rechecks with new links, or take down what is late.
it("links that are shown are asked about again out of a share of the day, and a new one always", async () => {
  const [up, fresh] = [
    await shown("link", {}, "https://share.example/a"),
    await shown("link", {}, "https://share.example/b"),
  ];
  const [at, asked] = [40 * DAY, [] as string[]];
  await d1("UPDATE public_item SET check_state = 'clear', check_key = link_id, checked_at = 1 WHERE id = ?", up.item);
  const checks = links(async (url) => {
    if (url.includes("share")) asked.push(url.slice(-1));
    return "clear";
  });
  const used = "INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('public_webrisk_again', '2129', ?)";
  await d1(used, at);
  await checkLinks(env, checks, at + 1);
  expect([asked, (await up.read())?.state, (await fresh.read())?.state]).toEqual([["b"], "clear", "clear"]);
  await d1("UPDATE setting SET updated_at = ? WHERE key = 'public_webrisk_again'", at - 1);
  await checkLinks(env, checks, at + 2);
  expect(asked).toEqual(["b", "a"]);
});

// Break: write an answer on whatever the item has once it comes.
it("an answer about a link that is replaced while the service is asked says nothing of the new one", async () => {
  const p = await shown("link", {}, "https://listed.example/a");
  const fresh = await shown("link", {}, "https://listed.example/b");
  await d1(
    "UPDATE public_item SET check_state = 'refused', check_key = link_id, checked_at = 1, hidden_at = 1, hidden_why = 'link_listed' WHERE id = ?",
    p.item,
  );
  const checks = links(async (url) => {
    if (url.includes("listed.example"))
      for (const item of [p.item, fresh.item])
        await d1("UPDATE public_item SET link_id = 'next-' || id WHERE id = ?", item);
    return "clear";
  });
  await checkLinks(env, checks, 3 * DAY);
  expect(await p.read()).toMatchObject({ state: "refused", key: p.source, hidden: 1, why: "link_listed" });
  expect(await fresh.read()).toMatchObject({ state: "waiting", key: null });
});

it("an address no page may show is refused without asking the service", async () => {
  const p = await shown("link", {}, "ftp://a.example/");
  await checkLinks(
    env,
    links(async () => "clear"),
    DAY,
  );
  expect(await p.read()).toMatchObject({ state: "refused" });
});

it("a failing link service hides nothing shown, clears nothing new, and sends a first publication to a person", async () => {
  const live = await shown("link");
  await checkLinks(
    env,
    links(async () => "clear"),
    DAY,
  );
  const fresh = await shown("link");
  const first = await shown("link");
  await d1("UPDATE public_page SET reviewed_at = NULL WHERE user_id = ?", first.user);
  const down = links(() => Promise.reject(new Error("down")));
  await checkLinks(env, down, 3 * DAY);
  expect(await live.read()).toMatchObject({
    state: "clear",
    hidden: null,
    rev: DAY,
  });
  expect(await fresh.read()).toMatchObject({ state: "waiting" });
  expect(await first.read()).toMatchObject({ state: "review" });
  // The service answering again does not end a person's look.
  await checkLinks(
    env,
    links(async () => "clear"),
    5 * DAY,
  );
  expect(await first.read()).toMatchObject({ state: "review" });
});

it("a provider whose test hash does not match counts as missing, and the admin is told once", async () => {
  const p = await shown("file");
  const clean = async () => ({ hashes: ["f0".repeat(32)], complete: true, at: 0 });
  const holding = async () => ({ hashes: [TEST], complete: true, at: 0 });
  // Answers "no known match" to whatever it is asked, as a wrong encoding would.
  const deaf = (async (_url, init) => {
    const { hashes } = JSON.parse(init?.body as string) as { hashes: string[] };
    const none = hashes.map((h) => [h, { classification: "no-known-match" }]);
    return Response.json({ scanned_hashes: Object.fromEntries(none) });
  }) as typeof fetch;
  const login = { username: "u", password: "p" };
  for (const [name, provider] of [
    ["Arachnid Shield", arachnidShield({ ...login, testHash: TEST }, deaf)],
    ["Arachnid Shield", arachnidShield({ ...login, testHash: undefined }, deaf)],
    ["hash list", hashList(clean, AGREED)],
    ["hash list", hashList(holding, { ...AGREED, testHash: undefined })],
    ["hash list", hashList(holding, { ...AGREED, maxAgeMs: undefined })],
    ["hash list", hashList(holding, { ...AGREED, maxAgeMs: 1 })],
  ] as const) {
    told.length = 0;
    await d1("DELETE FROM setting WHERE key LIKE 'public_told:%'");
    const with_ = files({ providers: [abuse, intimate, provider] });
    await checkFiles(env, with_, DAY);
    await checkFiles(env, with_, DAY + 1);
    expect(await p.read()).toMatchObject({ state: "waiting" });
    expect(told.filter((n) => n.kind === "provider_missing")).toEqual([{ kind: "provider_missing", provider: name }]);
  }
  await checkFiles(
    env,
    files({ providers: [abuse, hashList(holding, { ...AGREED, maxAgeMs: 2 * DAY + 2 })] }),
    DAY + 2,
  );
  expect(await p.read()).toMatchObject({ state: "clear" });
});

it("a match on a hash of low quality alone hides the file and blames nobody", async () => {
  const p = await shown("file");
  const blank = "00".repeat(32);
  const listed = standIn("abuse", (hashes) => (hashes.includes(blank) ? "hit" : "clear"));
  const slides = files({
    providers: [listed, intimate],
    hashes: async () => [
      { hash: HASH, quality: 50 },
      { hash: blank, quality: 49 },
    ],
  });
  await checkFiles(env, slides, DAY);
  expect(await p.read()).toMatchObject({ state: "refused", why: "hash_low", publishing: "on", hidden: null });
  expect(await d1("SELECT id FROM report WHERE public_user_id = ?", p.user)).toEqual([]);
  expect(told.filter((n) => "userId" in n && n.userId === p.user)).toEqual([
    { kind: "hash_unconfirmed", itemId: p.item, userId: p.user },
  ]);
});

/** A provider that finds the blank slide of every file, and of the fair hashes says this. */
const BLANK = "00".repeat(32);
const finds = (ofFair: "clear" | "unknown" | "hit") =>
  standIn("abuse", (hashes) => (hashes.includes(BLANK) ? "hit" : ofFair));
const mixed = async () => [
  { hash: HASH, quality: 50 },
  { hash: BLANK, quality: 49 },
];

it("a public file with a weak match closes though the second question gets no answer, and the admins hear of it", async () => {
  const p = await shown("file");
  await checkFiles(env, files(), DAY);
  expect(await p.read()).toMatchObject({ state: "clear" });
  let seen: unknown;
  const halfway = { ...finds("unknown") };
  halfway.ask = async (hashes) => {
    if (hashes.includes(BLANK)) return "hit";
    seen ??= (await p.read())?.state;
    return "unknown";
  };
  await checkFiles(env, files({ providers: [halfway, intimate], hashes: mixed }), 100 * DAY);
  // Written down before the second question was asked.
  expect(seen).toBe("refused");
  expect(await p.read()).toMatchObject({ state: "refused", why: "hash_low", publishing: "on" });
  expect(told.filter((n) => "userId" in n && n.userId === p.user)).toEqual([
    { kind: "hash_unconfirmed", itemId: p.item, userId: p.user },
  ]);
});

it("a file a person put back after a weak match opens only once every provider has answered clearly", async () => {
  const p = await shown("file");
  const run = (providers: ImageProvider[], day: number, hashes = mixed) =>
    checkFiles(env, files({ providers, hashes }), day * DAY);
  await run([finds("clear"), failing], 1);
  expect(await p.read()).toMatchObject({ state: "refused", why: "hash_low" });
  // The admin's put back, as decide.ts writes it.
  await d1(
    "UPDATE public_item SET hidden_why = NULL, check_state = 'waiting', checked_at = NULL, kept_at = 1, passed_id = file_id WHERE id = ?",
    p.item,
  );
  told.length = 0;
  await run([finds("clear"), failing], 2);
  await run([finds("unknown"), intimate], 3);
  const unproven = { ...finds("clear"), prove: async () => false };
  const blank = async () => [{ hash: BLANK, quality: 0 }];
  await run([unproven, intimate], 4, blank);
  await run([finds("clear"), failing], 4.5, blank);
  expect(await p.read()).toMatchObject({ state: "waiting", why: null });
  // Nobody is asked to look a second time.
  expect(told.filter((n) => n.kind === "hash_unconfirmed")).toEqual([]);
  await run([finds("clear"), intimate], 5);
  expect(await p.read()).toMatchObject({ state: "clear", key: `${p.source}.1` });
  // Asked again after 90 days the same answers leave it up.
  await run([finds("clear"), intimate], 100);
  expect(await p.read()).toMatchObject({ state: "clear", why: null });
  // The person's word was about the weak match, not about one on a fair hash.
  await run([finds("hit"), intimate], 200);
  expect(await p.read()).toMatchObject({ state: "refused", why: "hash_abuse", publishing: "off" });
});

it("a provider that does not answer in time has not answered", async () => {
  const silent: ImageProvider = { ...abuse, ask: () => new Promise(() => {}) };
  expect(await match([silent, intimate], [HASH], AbortSignal.timeout(20))).toEqual({ answer: "unknown" });
  let sent = 0;
  const slow = (async () => {
    sent++;
    return Response.json({});
  }) as typeof fetch;
  const shield = arachnidShield({ username: "u", password: "p", testHash: TEST }, slow);
  expect([await shield.ask([HASH], AbortSignal.abort()), sent]).toEqual(["unknown", 0]);
});

it("a file the providers do not get through three times says so, and is tried again a day later", async () => {
  const p = await shown("file");
  const silent: ImageProvider = { ...abuse, ask: () => new Promise(() => {}) };
  let asked = 0;
  const run = (provider: ImageProvider, at: number) => {
    const hashes = async (f: { fileId: string }) => {
      if (f.fileId === p.source) asked++;
      return [{ hash: HASH, quality: 100 }];
    };
    // No other test's file takes this one's time.
    return checkFiles(env, files({ providers: [provider, intimate], hashes, fileMs: 20 }), at);
  };
  await d1("UPDATE public_item SET visibility = 'me' WHERE id != ?", p.item);
  // While a provider is away the file is not to blame.
  const away = { ...silent, prove: async () => false };
  for (const n of [1, 2, 3, 4]) await run(away, DAY + n);
  for (const n of [5, 6]) await run(silent, DAY + n);
  expect(await p.read()).toMatchObject({ state: "waiting", why: null });
  await run(silent, DAY + 7);
  expect(await p.read()).toMatchObject({ state: "waiting", why: "hash_slow" });
  asked = 0;
  await run(abuse, DAY + 8);
  expect(asked).toBe(0);
  await run(silent, 2 * DAY + 7);
  expect(await p.read()).toMatchObject({ state: "waiting", why: "hash_slow" });
  await run(abuse, 3 * DAY + 7);
  expect(await p.read()).toMatchObject({ state: "clear", why: null });
});

it("a provider that comes and goes is told once a day at most: that it is gone, and that it is back", async () => {
  await d1("DELETE FROM setting WHERE key LIKE 'public_told:%' OR key = 'public_proven'");
  const HOUR = DAY / 24;
  const mails: string[] = [];
  const run = async (up: boolean, at: number) => {
    await d1("DELETE FROM setting WHERE key = 'public_proven'");
    const turning = { ...abuse, name: "turning", prove: async () => up };
    const tell = async (n: Notice) => void ("provider" in n && mails.push(n.kind));
    await checkFiles(env, files({ kinds: [], providers: [turning, intimate], tell }), at);
  };
  await run(true, 400 * DAY);
  for (let n = 0; n < 12; n++) await run(n % 2 === 1, 400 * DAY + n * HOUR);
  expect(mails).toEqual(["provider_missing"]);
  for (const hours of [25, 26, 60]) await run(true, 400 * DAY + hours * HOUR);
  expect(mails).toEqual(["provider_missing", "provider_back"]);
});

it("a file whose hashes will never all be there says so, asks for no job and is left until the next round", async () => {
  const p = await shown("file");
  let reads = 0;
  const asked: string[] = [];
  const over = files({
    hashes: async (f) => {
      if (f.fileId === p.source) reads++;
      return "incomplete";
    },
    askForHashes: async (f) => void asked.push(f.fileId),
  });
  await checkFiles(env, over, DAY);
  await checkFiles(env, over, 2 * DAY);
  expect(await p.read()).toMatchObject({ state: "waiting", why: "hash_incomplete" });
  expect([reads, asked.includes(p.source)]).toEqual([1, false]);
  const next = (await libraryFile(p.user)).id;
  await d1("UPDATE public_item SET file_id = ? WHERE id = ?", next, p.item);
  await checkFiles(env, files(), 3 * DAY);
  expect(await p.read()).toMatchObject({ state: "clear" });
});

it("a recheck with no answer for 7 days is told to the admin once", async () => {
  const p = await shown("file");
  await checkFiles(env, files(), DAY);
  const down = files({ providers: [abuse, failing] });
  const stale = () => told.filter((n) => n.kind === "recheck_unanswered").length;
  told.length = 0;
  for (const day of [91, 92, 97]) await checkFiles(env, down, day * DAY);
  expect(stale()).toBe(0);
  for (const day of [98, 99]) await checkFiles(env, down, day * DAY);
  expect(stale()).toBe(1);
  expect(await p.read()).toMatchObject({ state: "clear" });
});

it("Web Risk is not asked past the month's count: what is shown stays and a new link waits", async () => {
  const shownOne = await shown("link");
  await checkLinks(
    env,
    links(async () => "clear"),
    DAY,
  );
  const fresh = await shown("link");
  await d1("UPDATE public_page SET reviewed_at = NULL WHERE user_id = ?", fresh.user);
  await d1("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('public_webrisk:1970-01', '98999', 1)");
  let asked = 0;
  const risk = links(async () => {
    asked++;
    return "clear";
  });
  // Both are due: one gets the month's last call.
  await checkLinks(env, risk, 3 * DAY);
  expect(asked).toBe(1);
  expect(await shownOne.read()).toMatchObject({ state: "clear" });
  expect(await fresh.read()).toMatchObject({ state: "clear" });
  const late = await shown("link");
  await d1("UPDATE public_page SET reviewed_at = NULL WHERE user_id = ?", late.user);
  await checkLinks(env, risk, 5 * DAY);
  expect(asked).toBe(1);
  expect(await late.read()).toMatchObject({ state: "waiting" });
  expect(await shownOne.read()).toMatchObject({ state: "clear", hidden: null });
});

it("a listed link comes back once the answer is clear, by itself or asked again, and is mailed about once", async () => {
  // The month's count is full from the test before.
  await d1("DELETE FROM setting WHERE key LIKE 'public_webrisk:%'");
  const daily = await shown("link");
  const asked = await shown("link");
  await checkLinks(
    env,
    links(async () => "listed"),
    DAY,
  );
  told.length = 0;
  await checkLinks(
    env,
    links(async () => "listed"),
    2 * DAY,
  );
  await checkLinks(
    env,
    links(() => Promise.reject(new Error("down"))),
    3 * DAY,
  );
  expect(await daily.read()).toMatchObject({ state: "refused", why: "link_listed", hidden: DAY });
  expect(told).toEqual([]);
  // An admin's "check again".
  await d1("UPDATE public_item SET check_state = 'waiting', check_key = NULL WHERE id = ?", asked.item);
  const clear = await checkLinks(
    env,
    links(async () => "clear"),
    3 * DAY + 1,
  );
  expect(clear.changed).toContain(asked.user);
  expect(await asked.read()).toMatchObject({ state: "clear", why: null, hidden: null, rev: 3 * DAY + 1 });
  await checkLinks(
    env,
    links(async () => "clear"),
    5 * DAY,
  );
  expect(await daily.read()).toMatchObject({ state: "clear", why: null, hidden: null });
});

it("a clear answer never undoes what a person has taken down or still has to decide", async () => {
  // The month's count is full from the test before.
  await d1("DELETE FROM setting WHERE key LIKE 'public_webrisk:%'");
  const hiddenOne = await shown("link");
  const reported = await shown("link");
  await checkLinks(
    env,
    links(async () => "listed"),
    DAY,
  );
  await d1(
    `INSERT INTO admin_action (at, admin_user_id, action, target_kind, target_id, reason)
     VALUES (1, 'a', 'public.hide', 'public_item', ?, 'r')`,
    `${hiddenOne.user}/${hiddenOne.item}`,
  );
  await d1(
    `INSERT INTO report (id, created_at, channel, category, detail, public_item_id, public_user_id)
     VALUES (?, 1, 'site', 'scam', 'd', ?, ?)`,
    id(),
    reported.item,
    reported.user,
  );
  await checkLinks(
    env,
    links(async () => "clear"),
    3 * DAY,
  );
  for (const p of [hiddenOne, reported]) expect(await p.read()).toMatchObject({ state: "refused", hidden: DAY });
});

it("a file a person put back stays through a low match, and another file under the same item does not", async () => {
  const p = await shown("file");
  const low = files({
    providers: [standIn("abuse", () => "hit"), intimate],
    hashes: async () => [{ hash: HASH, quality: 0 }],
  });
  await checkFiles(env, low, DAY);
  // The admin's put back, as decide.ts writes it.
  await d1(
    `UPDATE public_item SET hidden_why = NULL, check_state = 'clear', check_key = file_id || '.1', kept_at = 1,
       passed_id = file_id WHERE id = ?`,
    p.item,
  );
  await checkFiles(env, low, 100 * DAY);
  expect(await p.read()).toMatchObject({ state: "clear" });
  const next = (await libraryFile(p.user)).id;
  await d1("UPDATE public_item SET file_id = ? WHERE id = ?", next, p.item);
  await checkFiles(env, low, 101 * DAY);
  expect(await p.read()).toMatchObject({ state: "refused", why: "hash_low" });
});
