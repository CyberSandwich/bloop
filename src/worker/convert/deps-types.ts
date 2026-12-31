// What start, cancel and the sweep need, as an interface: the Workers wiring is deps.ts, tests pass fakes.
import type { Db } from "../auth/db.ts";
import type { EnqueueSpec } from "../do/converter-schema.ts";
import type { Spend } from "../spend/client.ts";
import type { CheckResult, EnqueueResult } from "./runner.ts";

interface ConverterHandle {
  enqueue(spec: EnqueueSpec): Promise<EnqueueResult>;
  cancel(runId: string): Promise<"wrong_run" | "cancelled" | "done">;
  check(runId: string): Promise<CheckResult>;
}

export interface ConvertDeps {
  db: Db;
  spend: Spend;
  converter(fileId: string, version: number): ConverterHandle;
  gates(): Promise<{ mode: "off" | "stub" | "on"; convert: string; convertVideo: string }>;
  /** Whether this account holds the admin role (ADMIN_EMAILS): it converts under its own daily cap. */
  isAdmin(userId: string): Promise<boolean>;
  /** Tells a guest's screen that a run of its file ended with no result (convert/notify.ts); never throws. */
  guestEnded(screenRef: string, fileId: string, version: number, code: string): Promise<void>;
  /** Tells a guest's screen that its held file runs again (convert/notify.ts); never throws. */
  guestQueued(screenRef: string, fileId: string): Promise<void>;
  leaseMaxSeconds: number;
  /** LIBRARY_QUOTA_BYTES: the storage limit of an account with no limit of its own. */
  quotaBytes: number;
  now(): number;
  newRunId(): string;
  log(line: string): void;
}
