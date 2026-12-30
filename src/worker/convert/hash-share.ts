// What a hash job holds at the spend guard while it runs, and gives back: the pool's one slot, one of the member's runs
// for the day, and its seconds, on the job's own share and on the containers' day that conversions use too.
import { z } from "zod";
import type { Spend } from "../spend/client.ts";
import type { HashShare } from "./hash-job.ts";

const heldSchema = z.strictObject({
  leaseId: z.string(),
  tickets: z.array(
    z.strictObject({
      id: z.string(),
      meter: z.enum(["hash_user", "hash_container_seconds", "container_seconds"]),
      n: z.number().int().positive(),
    }),
  ),
});
type Held = z.infer<typeof heldSchema>;

export function hashShare(spend: Pick<Spend, "acquire" | "release" | "take" | "refund">): HashShare {
  /** The slot goes last, so that the next run finds the day's count without this one's hold. */
  async function giveBack(raw: Record<string, unknown>, usedSeconds: number): Promise<void> {
    const { leaseId, tickets } = heldSchema.parse(raw);
    for (const ticket of tickets) {
      const used = ticket.meter === "hash_user" ? Math.min(1, usedSeconds) : usedSeconds;
      if (used < ticket.n) await spend.refund(ticket, ticket.n - used);
    }
    await spend.release(leaseId);
  }

  return {
    /** The slot first: the share admits by what is used, which is right for one holder at a time. */
    async hold(userId, seconds) {
      const slot = await spend.acquire("hash", seconds);
      if (!slot.ok) return { ok: false, until: "soon" };
      const held: Held = { leaseId: slot.leaseId, tickets: [] };
      for (const [meter, n, scope] of [
        ["hash_user", 1, userId],
        ["hash_container_seconds", seconds, undefined],
        ["container_seconds", seconds, undefined],
      ] as const) {
        const taken = await spend.take(meter, n, scope);
        if (!taken.ok) {
          await giveBack(held, 0);
          return { ok: false, until: taken.reason === "cap_hit" ? "tomorrow" : "soon" };
        }
        held.tickets.push({ ...taken.ticket, meter });
      }
      return { ok: true, held };
    },
    giveBack,
  };
}
