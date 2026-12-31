// The tests of the public pages (test/public/), in workerd with the app's bindings, the public bucket among them:
// npx vitest run --config vitest.public.config.ts
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { dataModules } from "./test/data-modules.ts";

const KEY = "k".repeat(40);

export default defineConfig({
  plugins: [
    dataModules(),
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        r2Buckets: ["PUBLIC_PAGES"],
        // visit.test.ts puts the real Worker behind the forward.
        serviceBindings: { PUBLIC_SITE: () => new Response(null, { status: 503 }) as never },
        bindings: {
          PUBLIC_ORIGIN: "http://localhost:8787",
          FILE_ORIGIN: "",
          PUBLIC_PAGES_ORIGIN: "https://pages.test",
          FILE_SOURCE: "mock",
          TEST_TIMING: "1",
          HASH_PEPPER: "fake-test-pepper-fake-test-pepper-0000",
          DEV_MAILBOX: "1",
          DEV_LOCAL: "0",
          UPLOAD_MODE: "proxy",
          CONVERT_MODE: "stub",
          FILE_TOKEN_KEY: KEY,
          CODE_PEPPER: KEY,
          ADMIN_EMAILS: "admin@example.test",
          TEST_EMAILS: "test@example.test",
          // One file mails more members than an hour allows, and its clock hardly moves.
          CAP_EMAIL_MEMBER_HOUR: "100000",
          CAP_EMAIL_MEMBER_DAY: "100000",
          // A longer run of test/public/walk.property.test.ts, which says how.
          PUBLIC_WALK: process.env.PUBLIC_WALK ?? "",
          TEST_MIGRATIONS: await readD1Migrations("migrations"),
        },
      },
    }),
  ],
  test: {
    name: "public",
    include: ["test/public/*.test.ts"],
    setupFiles: ["test/patience.ts", "test/setup.ts"],
    maxWorkers: 4,
    // As every project of vitest.config.ts: a hung test still fails, a slow Mac does not.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
