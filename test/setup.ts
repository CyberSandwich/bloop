import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// Idempotent, so it is safe under the shared storage of the `sockets` project.
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
