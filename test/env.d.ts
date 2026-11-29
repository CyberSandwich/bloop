// The bindings vitest.new.config.ts adds to wrangler.jsonc's own, as the tests read them from `env`, and the Worker as
// `exports.default`.
import type { D1Migration } from "cloudflare:test";
import type { Env as WorkerEnv } from "../src/worker/env.ts";

declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof import("../src/worker/index.ts");
    }
    interface Env extends WorkerEnv {
      TEST_MIGRATIONS: D1Migration[];
      TEST_WORKFLOWS: Record<string, unknown>;
      TEST_PIN: { digest: string; wrangler: string };
      GUEST_DROP?: string;
    }
  }
}
