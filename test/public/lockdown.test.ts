// The lockdown tool turns public pages off with one object in their bucket, with no help from the app. Nothing is sent:
// `fetch` and wrangler are stand-ins. Run by vitest.public.config.ts.
import { expect, it } from "vitest";
import { atControl, CONTROL_KEY, decode, encode } from "../../src/shared/public/manifest.ts";
import table from "../../tools/lockdown-rungs.json";
import { wranglerConfig } from "../../tools/wrangler-config.mjs";

type Sent = { method: string; url: string; key: string | null; body: string | undefined };
type Lockdown = {
  buildPlan(
    t: object,
    options: { level: string; meter?: string; undo: boolean },
  ): { writes: object[]; calls: { op: string }[] };
  renderPlan(t: object, plan: object, applying: boolean): string;
  execute(t: object, plan: object, deps: object): Promise<{ lines: string[]; failed: boolean }>;
  assertSafeCall(method: string, path: string): void;
  s3Headers(key: object, method: string, url: string, body: string, now: number): Record<string, string>;
};
// Globs, not imports: the test project's Worker types cannot check the tool's node code.
type Glob = { glob: (p: string, o: object) => Record<string, unknown> };
const { buildPlan, renderPlan, execute, assertSafeCall, s3Headers } = Object.values(
  (import.meta as unknown as Glob).glob("../../tools/lockdown.mjs", { eager: true }),
)[0] as Lockdown;
const [config] = Object.values(
  (import.meta as unknown as Glob).glob("../../wrangler.public.jsonc", {
    query: "?raw",
    import: "default",
    eager: true,
  }),
);
const [bucket] = wranglerConfig(config as string).r2_buckets;
const PATH = `/${bucket.bucket_name}/${CONTROL_KEY}`;
const FILE = `https://a1.${bucket.jurisdiction}.r2.cloudflarestorage.com${PATH}`;

const plan = (undo = false) => buildPlan(table, { level: "L1", meter: "public", undo });
const KEY = { LOCKDOWN_R2_KEY_ID: "made-up-id", LOCKDOWN_R2_SECRET: "made-up-secret" };

/** The plan applied to a bucket that holds `held` (null: no object, or no bucket yet), or that cannot be reached. */
async function apply(
  held: string | null | Error,
  steps = plan(),
  key: Record<string, string> = KEY,
  publicClosed?: boolean,
) {
  const sent: Sent[] = [];
  const answer = async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const auth = new Headers(init.headers).get("Authorization");
    if (method !== "GET") sent.push({ method, url, key: auth, body: init.body as string });
    if (url === FILE && !auth?.includes(`Credential=${KEY.LOCKDOWN_R2_KEY_ID}/`))
      return new Response(null, { status: 403 });
    if (url === FILE && held instanceof Error) throw held;
    if (url === FILE && method === "GET")
      return new Response(held as string | null, { status: held === null ? 404 : 200 });
    return Response.json({ success: true, status: "ok", result: {} });
  };
  const { lines, failed } = await execute(table, steps, {
    env: { LOCKDOWN_CF_TOKEN: "token-1", CLOUDFLARE_ACCOUNT_ID: "a1", ...key },
    fetch: answer,
    run: () => ({ status: 0, stdout: "[]" }),
    now: () => 1,
    wrangler: () => ({ crons: [], previews: false, publicClosed }),
  });
  return { out: lines.join("\n"), sent, failed };
}
const [on, off] = [encode(atControl, { state: "on" }), encode(atControl, { state: "off" })];

it("the plan names the write; applied, it is one object, which the public Worker reads as off", async () => {
  expect(renderPlan(table, plan(), false)).toContain(`PUT ${PATH}`);
  // The files' switch goes off in the same call as the pages'.
  expect(plan().writes).toEqual(["public", "public_files"].map((name) => ({ switch: name, value: "off" })));
  const { sent, failed } = await apply(on);
  expect(failed).toBe(false);
  expect(sent.map((s) => [s.method, s.url])).toEqual([["PUT", FILE]]);
  expect(sent[0]?.key).toContain("AWS4-HMAC-SHA256 Credential=made-up-id/");
  expect(decode(atControl, sent[0]?.body)?.state).toBe("off");
});

it("every rung from L2 on turns pages off once, and no undo turns a switch of theirs on", () => {
  for (const level of ["L2", "L3", "L4", "L5"]) {
    const steps = (undo: boolean) => buildPlan(table, { level, undo });
    expect(steps(false).calls.filter((c) => c.op === "publicOff")).toHaveLength(1);
    expect(renderPlan(table, steps(true), false)).toContain("Public pages stay off");
  }
  for (const meter of ["public", "public_files"]) {
    const undo = buildPlan(table, { level: "L1", meter, undo: true });
    expect(undo.writes).toEqual([]);
    expect(renderPlan(table, undo, false)).toContain("Off until an admin turns them on");
  }
});

it("off already, or no bucket yet, it writes nothing; an undo never turns pages on", async () => {
  for (const held of [off, null]) {
    const { out, sent, failed } = await apply(held);
    expect([sent, failed]).toEqual([[], false]);
    expect(out).toContain("public-off: unchanged");
  }
  const undone = await apply(off, plan(true));
  expect(undone.sent).toEqual([]);
  expect(undone.out).toContain("Public pages stay off");
});

it("no other object, bucket or method passes with it", () => {
  expect(() => assertSafeCall("PUT", PATH)).not.toThrow();
  for (const [method, path] of [
    ["DELETE", PATH],
    ["PUT", PATH.replace(CONTROL_KEY, "page/ada.json")],
    ["PUT", `/accounts/a1/r2/buckets/${bucket.bucket_name}/objects/${CONTROL_KEY}`],
    ["PUT", `${PATH}/x`],
    ["PUT", PATH.replace(bucket.bucket_name, "bloop-library")],
    ["PUT", `/${bucket.bucket_name}`],
  ] as const)
    expect(() => assertSafeCall(method, path), `${method} ${path}`).toThrow(/refused/);
});

it("without the bucket's key, or with one that is refused, it says so above the rest, fails, and the other steps still run", async () => {
  for (const key of [{}, { ...KEY, LOCKDOWN_R2_KEY_ID: "another-id" }] as Record<string, string>[]) {
    const { out, sent, failed } = await apply(on, buildPlan(table, { level: "L5", undo: false }), key);
    expect(failed).toBe(true);
    expect(out).toMatch(/PUBLIC PAGES MAY STILL BE ON.*public-off: FAILED.*clear-schedules: /s);
    expect(sent.filter((s) => s.url === FILE)).toEqual([]);
  }
  // Before the pages have an address nothing is public, so no key is needed; half a key is still a fault.
  const closed = await apply(on, plan(), {}, true);
  expect(closed.failed).toBe(false);
  expect(closed.out).toContain("public-off: unchanged: public pages have no address yet");
  expect((await apply(on, plan(), { LOCKDOWN_R2_KEY_ID: "made-up-id" }, true)).failed).toBe(true);
});

it("what is printed never holds the bucket's key, also when a failure carries it", async () => {
  const { out, failed } = await apply(new Error(`refused: ${KEY.LOCKDOWN_R2_KEY_ID} ${KEY.LOCKDOWN_R2_SECRET}`));
  expect(failed).toBe(true);
  expect(out).toContain("refused: *** ***");
  for (const value of Object.values(KEY)) expect(out).not.toContain(value);
});

it("a request is signed as another implementation signs it", () => {
  // What `curl --aws-sigv4 aws:amz:auto:s3` sends for the same key, address, body and time.
  const at = Date.UTC(2027, 0, 1);
  const key = { id: KEY.LOCKDOWN_R2_KEY_ID, secret: KEY.LOCKDOWN_R2_SECRET };
  expect(s3Headers(key, "GET", FILE, "", at).Authorization).toBe(
    "AWS4-HMAC-SHA256 Credential=made-up-id/20270101/auto/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=ad7db1ff839a91781127a439ebe57df39f9cf07ada31633d016638767c8c66b6",
  );
  expect(s3Headers(key, "PUT", FILE, '{"state":"off"}', at).Authorization).toContain(
    "Signature=cfe533777284c13a798805e2c9064971686c7b354e7193669d8cf839cafbedbd",
  );
});
