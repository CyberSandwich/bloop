// The test suite: five projects, the Worker run in workerd by @cloudflare/vitest-plugin.
// Vars a Durable Object reads (src/worker/do/screen.ts config()) cannot change per call, hence one project per set.
import { readdirSync, readFileSync } from "node:fs";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { load } from "js-yaml";
import { defineConfig } from "vitest/config";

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
  // wrangler.jsonc ships `library`; the suite's own screens stay on the demo account and a case that presents from the
  // library pins it per call (test/library-live.ts).
  FILE_SOURCE: "mock",
  TEST_TIMING: "1",
  HASH_PEPPER: PEPPER,
  DEMO_MAX_PER_IP: "1000",
  DEV_MAILBOX: "1",
  // A local .dev.vars turns it on; the suite pins it off and each case that needs it sets it.
  DEV_LOCAL: "0",
  UPLOAD_MODE: "proxy",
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
};

const worker = (name: string, include: string[], vars: Record<string, unknown> = {}, test: object = {}) => ({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: { bindings: { ...BASE, ...vars } },
    }),
  ],
  test: { name, include, setupFiles: ["test/setup.ts"], ...test },
});

export default defineConfig({
  test: {
    // Each file starts a workerd; past a few at once, a loaded machine misses the pool's 10 s connect timeout.
    maxWorkers: 4,
    projects: [
      {
        test: {
          name: "node",
          environment: "node",
          include: [
            "test/upload-engine.test.ts",
            "test/library-upload.test.ts",
            "test/machine.property.test.ts",
            "test/dev-build.test.ts",
            "test/build-prefix.test.ts",
            "test/gate-citations.test.ts",
            "test/ci-wait.test.ts",
            "test/live-check.test.ts",
            "test/gate-refs.test.ts",
            "test/pdf-scan.test.ts",
            "test/dev-vars.test.ts",
            "test/framed.test.ts",
            "test/viewer-client.test.ts",
            "test/copy-pair.test.ts",
            "test/remote-command.test.ts",
            "test/client-data.test.ts",
            "test/library-client.test.ts",
            "test/library-lazy.test.ts",
            "test/library-present.test.ts",
            "test/library-handover.test.ts",
            "test/library-stuck.test.ts",
            "test/library-menus.test.ts",
            "test/dev-modes.test.ts",
            "test/library-pane.test.ts",
            "test/motion.test.ts",
            "test/animated-client.test.ts",
            "test/animated-screen.test.ts",
            "test/builds.test.ts",
            "test/library-search.test.ts",
            "test/library-gestures.test.ts",
            "test/library-writes.test.ts",
            "test/library-fold.test.ts",
            "test/library-read.test.ts",
            "test/library-rows.test.ts",
            "test/names-rule.test.ts",
            "test/link-fetch.test.ts",
            "test/ui-primitives.test.ts",
            "test/pptx2html-vendor.test.ts",
          ],
        },
      },
      worker("worker", [
        "test/{deletion,uploads,spend,edge,migrations,reports,stage,library-folders,library-tree,library-batch,library-duplicate,library-convert,library-frames,library-links,formats}.test.ts",
      ]),
      worker("graph", ["test/{auth,oidc}.test.ts"], GRAPH_VARS),
      worker(
        "sockets",
        ["test/{flow,pairing-abuse,animated-serve}.test.ts"],
        { LINK_BINDING_DEFAULT: "enforce", FILE_ORIGIN: "https://files.example.test" },
        { isolate: false, maxWorkers: 1, fileParallelism: false, sequence: { groupOrder: 1 } },
      ),
      worker("strict", ["test/guest-drop-off.test.ts"], { GUEST_DROP: "off" }),
    ],
  },
});
