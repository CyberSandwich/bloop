import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { tickGuard } from "../src/worker/library/restore-guard.ts";
import { directoryStub } from "../src/worker/stubs.ts";

// Idempotent, so it is safe under the shared storage of the `sockets` project.
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
// The five-minute cron's first run: until it, no job deletes a file.
await tickGuard(env, directoryStub(env), Date.now());
