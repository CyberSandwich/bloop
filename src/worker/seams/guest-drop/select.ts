// The one place the Worker picks its GuestDrop. Swapping the storage (ADR 0005 fallback) is a change here.
import { dbOf } from "../../auth/db.ts";
import type { Config } from "../../config.ts";
import type { Env } from "../../env.ts";
import { shared } from "../../spend/client.ts";
import { spendFor } from "../../spend/guard.ts";
import { type GuestDrop, sweepAgeMs } from "./index.ts";
import { bucketOf, R2GuestDrop } from "./r2.ts";

/** `network`: the work is for someone with no account, so it counts on the guests' share and that network's. */
export const guestDropFor = (env: Env, network?: string): GuestDrop => {
  const spend = spendFor(env, () => ({}));
  return new R2GuestDrop(
    bucketOf(env.GUEST_FILES),
    dbOf(env.DB),
    Date.now,
    network === undefined ? spend : shared(spend, null, network),
  );
};

/** The hourly backstop. */
export async function sweepGuestFiles(env: Env, config: Config): Promise<number> {
  return guestDropFor(env).sweep(sweepAgeMs(config));
}
