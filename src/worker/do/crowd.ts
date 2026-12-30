// Crowd: a Durable Object class that nothing calls yet. It exists on its own so that a return to this version, from one
// that keeps objects here, still ends them: their alarms arrive here.
import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env.ts";

export class Crowd extends DurableObject<Env> {
  override async alarm(): Promise<void> {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }
}
