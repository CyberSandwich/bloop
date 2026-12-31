// The test suite: five projects, the Worker run in workerd by @cloudflare/vitest-plugin.
// Vars a Durable Object reads (src/worker/do/screen.ts config()) cannot change per call, hence one project per set.
import { readdirSync, readFileSync } from "node:fs";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { load } from "js-yaml";
import { defineConfig } from "vitest/config";
import type { Reporter } from "vitest/node";
import { ENTRIES } from "./src/shared/contract/index.ts";
import { dataModules } from "./test/data-modules.ts";

const PEPPER = "fake-test-pepper-fake-test-pepper-0000";
const KEY = "k".repeat(40);
const TOKEN32 = "t".repeat(40);
/** 32 bytes as base64: a throwaway key for the token KEK and the cookie seal. */
const KEK = Buffer.alloc(32, 7).toString("base64");

const migrations = await readD1Migrations("migrations");
const workflows = Object.fromEntries(
  readdirSync(".github/workflows")
    .filter((f) => f.endsWith(".yml"))
    .map((f) => [f, load(readFileSync(`.github/workflows/${f}`, "utf8"))]),
);
const pin = {
  digest: readFileSync("container/digest.txt", "utf8").trim(),
  wrangler: readFileSync("wrangler.jsonc", "utf8"),
};

const BASE = {
  PUBLIC_ORIGIN: "http://localhost:8787",
  FILE_ORIGIN: "",
  // Named, and off like every default: no switch row, and only the project `worker` has the bucket.
  PUBLIC_PAGES_ORIGIN: "https://pages.test",
  // wrangler.jsonc ships `library`; the suite's own screens stay on the demo account and a case that presents from the
  // library pins it per call (test/library-live.ts).
  FILE_SOURCE: "mock",
  TEST_TIMING: "1",
  HASH_PEPPER: PEPPER,
  DEMO_MAX_PER_IP: "1000",
  // The cases' demo screens all stay alive, and one alone opens a minute's worth.
  DEMO_MAX_CONCURRENT: "1000",
  DEV_MAILBOX: "1",
  // A local .dev.vars turns it on; the suite pins it off and each case that needs it sets it.
  DEV_LOCAL: "0",
  CONVERT_MODE: "stub",
  FILE_TOKEN_KEY: KEY,
  ADMIN_EMAILS: "admin@example.test",
  TEST_EMAILS: "test@example.test",
  IT_EXPORT_TOKEN: TOKEN32,
  TEST_MIGRATIONS: migrations,
  // js-yaml returns unknown; the binding is structured-cloned JSON.
  TEST_WORKFLOWS: workflows as never,
  TEST_PIN: pin,
};

const GRAPH_VARS = {
  FILE_SOURCE: "graph",
  ENTRA_AUTHORITY: "http://127.0.0.1:9/organizations/v2.0",
  ENTRA_CLIENT_ID: "client-id-1",
  ENTRA_CLIENT_SECRET: `app-${"c".repeat(12)}`,
  TOKEN_KEKS: JSON.stringify({ k1: KEK }),
  COOKIE_KEY: KEK,
  // The sign-in suite sends more mail than the hourly and daily caps allow, and the guard's ledger cannot be reset
  // between tests; the guard reads its own env.
  CAP_EMAIL_HOUR: "100000",
  CAP_EMAIL_DAY: "100000",
  CAP_EMAIL_MEMBER_HOUR: "100000",
  CAP_EMAIL_MEMBER_DAY: "100000",
};

/** The files each workerd project runs. Every other test file runs in `node`, so none can be left out of all projects. */
const WORKERD = {
  worker:
    "test/{deletion,uploads,spend,edge,migrations,reports,stage,library-folders,library-convert,library-links,formats,route-access,restore,db-copy,full-stop,join,join-room,seats,duel,answers,session-use,session-library,usage}.test.ts",
  graph: "test/{auth,oidc}.test.ts",
  sockets: "test/{flow,pairing-abuse,animated-serve,records,support,module-session,session-add}.test.ts",
  strict: "test/guest-drop-off.test.ts",
};

/**
 * On a full run, every success answer of a `used` contract entry must have been seen by some test (test/harness.ts
 * notes them on the test): an answer no test sees is one the contract merely claims. A run of some files says nothing.
 */
const answersSeen: Reporter = {
  onTestRunEnd(modules) {
    const files = ["test", "test/modules"].flatMap((dir) => readdirSync(dir)).filter((f) => f.endsWith(".test.ts"));
    const tests = modules.flatMap((m) => [...m.children.allTests()]);
    if (modules.length < files.length || tests.some((t) => t.result().state !== "passed")) return;
    const seen = new Set(tests.flatMap((t) => (t.meta() as { contract?: string[] }).contract ?? []));
    const unseen = ENTRIES.filter((e) => e.status === "used")
      .flatMap((e) => Object.keys(e.answers).map((status) => ({ e, status })))
      // A refusal that carries a body of its own is declared with the answers.
      .filter(({ status }) => Number(status) < 400)
      // A link's redirect to the source and a range it cannot meet carry nothing the contract describes.
      .filter(({ e, status }) => !(/^\/[fb]\//.test(e.path) && (status === "302" || status === "416")))
      .map(({ e, status }) => `${e.methods[0]} ${e.path} ${status}`)
      .filter((key) => !seen.has(key));
    if (unseen.length === 0) return;
    console.error(`contract: answers no test saw (mark the entry offered, or test it):\n  ${unseen.join("\n  ")}`);
    process.exitCode = 1;
  },
};

// A hung test still fails, a slow Mac does not. Each project spreads it: an inline project inherits no root option.
const PATIENCE = { testTimeout: 30_000, hookTimeout: 30_000 };

const worker = (
  name: string,
  include: string[],
  vars: Record<string, unknown> = {},
  test: object = {},
  r2Buckets: string[] = [],
) => ({
  plugins: [
    dataModules(),
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // The public pages' Worker does not run here; test/public/visit.test.ts puts the real one behind the forward.
      miniflare: {
        bindings: { ...BASE, ...vars },
        r2Buckets,
        serviceBindings: { PUBLIC_SITE: () => new Response(null, { status: 503 }) as never },
      },
    }),
  ],
  test: { name, include, setupFiles: ["test/patience.ts", "test/setup.ts"], ...PATIENCE, ...test },
});

export default defineConfig({
  test: {
    // Each file starts a workerd; past a few at once, a loaded machine misses the pool's 10 s connect timeout.
    maxWorkers: 4,
    reporters: ["default", answersSeen],
    projects: [
      {
        test: {
          name: "node",
          environment: "node",
          setupFiles: ["test/patience.ts"],
          ...PATIENCE,
          include: ["test/*.test.ts", "test/modules/*.test.ts"],
          exclude: Object.values(WORKERD),
        },
      },
      worker("worker", [WORKERD.worker], {}, {}, ["PUBLIC_PAGES"]),
      worker("graph", [WORKERD.graph], GRAPH_VARS),
      worker(
        "sockets",
        [WORKERD.sockets],
        { LINK_BINDING_DEFAULT: "enforce", FILE_ORIGIN: "https://files.example.test" },
        { isolate: false, maxWorkers: 1, fileParallelism: false, sequence: { groupOrder: 1 } },
      ),
      worker("strict", [WORKERD.strict], { GUEST_DROP: "off" }),
    ],
  },
});
