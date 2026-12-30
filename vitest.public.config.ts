// The tests of the public pages (test/public/), in workerd with the app's bindings, the public bucket among them:
// npx vitest run --config vitest.public.config.ts
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const KEY = "k".repeat(40);

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        r2Buckets: ["PUBLIC_PAGES"],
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
          TEST_MIGRATIONS: await readD1Migrations("migrations"),
        },
      },
    }),
  ],
  test: { name: "public", include: ["test/public/*.test.ts"], setupFiles: ["test/setup.ts"], maxWorkers: 4 },
});
