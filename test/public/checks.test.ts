// The checks of public files and links: nothing is clear without a whole answer about what is shown now. Run by
// vitest.public.config.ts.
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { readDevMailbox } from "../../src/worker/auth/email.ts";
import { configFor } from "../../src/worker/config.ts";
import { tellUntoldReports } from "../../src/worker/moderation/untold.ts";
import { thriftOf } from "../../src/worker/public/check-links.ts";
import { checkFiles, type FileChecks, type Notice } from "../../src/worker/public/checks.ts";
import { checkLinks } from "../../src/worker/public/link-checks.ts";
import {
  arachnidShield,
  hashList,
  type ImageProvider,
  match,
  NO_PICTURE,
} from "../../src/worker/seams/image-match/index.ts";
import { type LinkRisk, webRisk } from "../../src/worker/seams/link-risk/index.ts";
import { CAPS } from "../../src/worker/spend/caps.ts";
import { spendStub } from "../../src/worker/spend/guard.ts";
import { d1, member } from "../harness.ts";
import { libraryFile } from "../library-live.ts";

const DAY = 86_400_000;
const id = () => crypto.randomUUID().replaceAll("-", "").slice(0, 22);
const HASH = "0f".repeat(32);
/** A provider that can prove itself, and says what it is told of a file. */
const standIn = (
  need: ImageProvider["need"],
  answer: (hashes: readonly string[]) => Awaited<ReturnType<ImageProvider["ask"]>>,
): ImageProvider => ({
  name: `stand-in ${need}`,
  need,
  ask: async (hashes) => (hashes.includes(NO_PICTURE) ? "clear" : answer(hashes)),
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
  ["one fails", [abuse, failing]],
  ["the list was cut", [abuse, list(["f0".repeat(32)], false)]],
  ["the list is empty", [abuse, list([])]],
])("not clear: %s", async (_why, providers) => {
  expect(await match(providers, [HASH])).toEqual({ answer: "unknown" });
  // A file whose hashes are not all there is not clear, whoever answers.
  for (const hashes of ["unknown", [], ["short"]] as const)
    expect(await match([abuse, intimate], hashes)).toEqual({ answer: "unknown" });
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
  const source = of === "file" ? (await libraryFile(user, { space: "page" })).id : id();
  if (of === "link")
    await d1(
      "INSERT INTO library_link (id, user_id, url, name, space, created_at, updated_at) VALUES (?, ?, ?, 'L', 'page', 1, 1)",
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

// Break: call a report mailed before its mail has left, or let a copy that fails keep the mail back.
it("a hit refuses the file, stops the page, opens a case, tells the admins once and holds a copy, also when the mail or the copy fails at first", async () => {
  const p = await shown("file");
  const hit = files({ providers: [standIn("abuse", () => "hit"), intimate] });
  const broken = {
    ...env,
    LIBRARY: {
      head: () => Promise.reject(new Error("R2")),
      get: env.LIBRARY.get,
    },
  };
  const mailed = async () =>
    (await d1("SELECT mailed_at AS at FROM report WHERE public_user_id = ?", p.user)).map((r) => r.at);
  await checkFiles(broken, { ...hit, tell: () => Promise.reject(new Error("mail")) }, DAY);
  expect(await mailed()).toEqual([null]);
  expect(await p.read()).toMatchObject({
    state: "refused",
    why: "hash_abuse",
    publishing: "off",
    hidden: DAY,
    key: null,
  });
  await checkFiles(broken, hit, DAY + 1);
  expect(await mailed()).toEqual([DAY + 1]);
  expect(told.filter((n) => "userId" in n && n.userId === p.user)).toHaveLength(1);

  // Replaced since the hit: what is held is still the file that matched.
  const next = (await libraryFile(p.user, { space: "page" })).id;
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

  // A finding whose own mail did not leave is named by the daily mail for untold reports, and told once.
  const q = await shown("file");
  await checkFiles(env, { ...hit, tell: () => Promise.reject(new Error("mail")) }, 3 * DAY);
  // The files of the cases before this one are found too.
  await d1("UPDATE report SET mailed_at = 1 WHERE mailed_at IS NULL AND public_user_id <> ?", q.user);
  const parsed = configFor(env);
  if (!parsed.ok) throw new Error("config");
  await tellUntoldReports(env as never, parsed.config, 3 * DAY + 1);
  expect(readDevMailbox().map((m) => m.subject)).toContain("Bloop Reports Waiting: 1 Child Safety, 0 Other");
  expect(await d1("SELECT mailed_at FROM report WHERE public_user_id = ?", q.user)).toEqual([
    { mailed_at: 3 * DAY + 1 },
  ]);
  await checkFiles(env, hit, 3 * DAY + 2);
  expect(told.filter((n) => "userId" in n && n.userId === q.user)).toEqual([]);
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

  // A recheck with no answer for 7 days is told to the admin once.
  const down = files({ providers: [abuse, failing] });
  const stale = () => told.filter((n) => n.kind === "recheck_unanswered").length;
  told.length = 0;
  for (const day of [91, 92, 97]) await checkFiles(env, down, day * DAY);
  expect(stale()).toBe(0);
  for (const day of [98, 99]) await checkFiles(env, down, day * DAY);
  expect(stale()).toBe(1);
  expect(await p.read()).toMatchObject({ state: "clear" });
});

// Break: let one clear answer do for both, or keep what a provider that matches everything says.
it("whatever the second provider does but answer, a file stays closed, blames nobody and opens once both say clear", async () => {
  const p = await shown("file");
  const never = () => new Promise<never>(() => {});
  const refuses = (async () => new Response("no", { status: 403 })) as typeof fetch;
  const provider = (over: Partial<ImageProvider>): ImageProvider => ({ ...intimate, ...over });
  const second: [string, ImageProvider[]][] = [
    ["missing", []],
    ["not connected", [provider({ ask: async () => "unknown", prove: async () => false })]],
    ["slow to prove itself", [provider({ prove: never })]],
    ["slow to answer", [provider({ ask: never })]],
    ["refusing", [{ ...arachnidShield({ username: "u", password: "p", testHash: TEST }, refuses), need: "intimate" }]],
    ["wrong: it matches everything", [provider({ ask: async () => "hit" })]],
    ["wrong: it knows not even its own hash", [provider({ prove: async () => false })]],
    ["wrong: no answer this code knows", [provider({ ask: async () => "ok" as "clear" })]],
  ];
  let day = 0;
  const run = (providers: ImageProvider[]) => checkFiles(env, files({ providers, fileMs: 50 }), ++day * DAY);
  for (const [why, others] of second) {
    await run([abuse, ...others]);
    expect(await p.read(), why).toMatchObject({ state: "waiting", hidden: null, publishing: "on" });
  }
  expect(await d1("SELECT id FROM report WHERE public_user_id = ?", p.user)).toEqual([]);
  await run([abuse, intimate]);
  expect(await p.read()).toMatchObject({ state: "clear" });

  // A replaced file is closed again though its row said clear.
  const next = (await libraryFile(p.user, { space: "page" })).id;
  await d1("UPDATE public_item SET file_id = ? WHERE id = ?", next, p.item);
  const at = ++day * DAY;
  expect((await checkFiles(env, files({ hashes: async () => "unknown" }), at)).changed).toContain(p.user);
  expect(await p.read()).toMatchObject({ state: "waiting", rev: at });
});

/** A provider that finds the blank slide of every file, and of the fair hashes says this. */
const BLANK = "00".repeat(32);
const finds = (ofFair: "clear" | "unknown" | "hit") =>
  standIn("abuse", (hashes) => (hashes.includes(BLANK) ? "hit" : ofFair));
const mixed = async () => [
  { hash: HASH, quality: 50 },
  { hash: BLANK, quality: 49 },
];

it("a file a person put back after a weak match opens only once every provider has answered clearly", async () => {
  const p = await shown("file");
  const run = (providers: ImageProvider[], day: number, hashes = mixed) =>
    checkFiles(env, files({ providers, hashes }), day * DAY);
  await run([abuse, intimate], 1);
  expect(await p.read()).toMatchObject({ state: "clear" });
  // A public file with a weak match closes though the second question, about the fair hashes, gets no answer.
  let seen: unknown;
  const halfway = { ...finds("unknown") };
  halfway.ask = async (hashes) => {
    if (hashes.includes(NO_PICTURE)) return "clear";
    if (hashes.includes(BLANK)) return "hit";
    seen ??= (await p.read())?.state;
    return "unknown";
  };
  // No other test's file is asked about first: `seen` is this file's state.
  await d1("UPDATE public_item SET visibility = 'me' WHERE id != ?", p.item);
  await run([halfway, intimate], 100);
  // Written down before the second question was asked.
  expect(seen).toBe("refused");
  expect(await p.read()).toMatchObject({ state: "refused", why: "hash_low", publishing: "on", hidden: null });
  // Blames nobody, and the admins hear of it.
  expect(await d1("SELECT id FROM report WHERE public_user_id = ?", p.user)).toEqual([]);
  expect(told.filter((n) => "userId" in n && n.userId === p.user)).toEqual([
    { kind: "hash_unconfirmed", itemId: p.item, userId: p.user },
  ]);
  // The admin's put back, as decide.ts writes it.
  const putBack = () =>
    d1(
      "UPDATE public_item SET hidden_why = NULL, check_state = 'waiting', checked_at = NULL, kept_at = 1, passed_id = file_id WHERE id = ?",
      p.item,
    );
  await putBack();
  told.length = 0;
  await run([finds("clear"), failing], 102);
  await run([finds("unknown"), intimate], 103);
  const unproven = { ...finds("clear"), prove: async () => false };
  const blank = async () => [{ hash: BLANK, quality: 0 }];
  await run([unproven, intimate], 104, blank);
  await run([finds("clear"), failing], 104.5, blank);
  expect(await p.read()).toMatchObject({ state: "waiting", why: null });
  // Nobody is asked to look a second time.
  expect(told.filter((n) => n.kind === "hash_unconfirmed")).toEqual([]);
  await run([finds("clear"), intimate], 105);
  expect(await p.read()).toMatchObject({ state: "clear", key: `${p.source}.1` });
  // Asked again after 90 days the same answers leave it up.
  await run([finds("clear"), intimate], 200);
  expect(await p.read()).toMatchObject({ state: "clear", why: null });
  // Another file under the same item does not stay.
  const next = (await libraryFile(p.user, { space: "page" })).id;
  await d1("UPDATE public_item SET file_id = ? WHERE id = ?", next, p.item);
  await run([finds("clear"), intimate], 201);
  expect(await p.read()).toMatchObject({ state: "refused", why: "hash_low" });
  await putBack();
  await run([finds("clear"), intimate], 202);
  expect(await p.read()).toMatchObject({ state: "clear" });
  // The person's word was about the weak match, not about one on a fair hash.
  await run([finds("hit"), intimate], 300);
  expect(await p.read()).toMatchObject({ state: "refused", why: "hash_abuse", publishing: "off" });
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
  await d1("DELETE FROM setting WHERE key LIKE 'public_webrisk:%'");

  // An account's new links are asked about so often a day.
  let thrifty = 0;
  const counted = links(async (url) => {
    if (url.includes("thrift")) thrifty++;
    return "clear";
  });
  const spent = await shown("link", {}, "https://thrift.example/b");
  await spendStub(env as never).record("link_check_user", CAPS.link_check_user_day.default, spent.user);
  await checkLinks(env, { ...counted, thrift: thriftOf(env as never) }, 6 * DAY);
  expect([(await spent.read())?.state, thrifty]).toEqual(["waiting", 0]);

  // Shown links are asked about again out of a share of the day, and a new one always.
  const [up, unasked] = [
    await shown("link", {}, "https://share.example/a"),
    await shown("link", {}, "https://share.example/b"),
  ];
  const [at, shares] = [40 * DAY, [] as string[]];
  await d1("UPDATE public_item SET check_state = 'clear', check_key = link_id, checked_at = 1 WHERE id = ?", up.item);
  const sharing = links(async (url) => {
    if (url.includes("share")) shares.push(url.slice(-1));
    return "clear";
  });
  await d1("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('public_webrisk_again', '2129', ?)", at);
  await checkLinks(env, sharing, at + 1);
  expect([shares, (await up.read())?.state, (await unasked.read())?.state]).toEqual([["b"], "clear", "clear"]);
  await d1("UPDATE setting SET updated_at = ? WHERE key = 'public_webrisk_again'", at - 1);
  await checkLinks(env, sharing, at + 2);
  expect(shares).toEqual(["b", "a"]);
});

it("a clear answer never undoes what a person has taken down or still has to decide", async () => {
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
