// Crowd's one duty: its alarm leaves nothing behind. Without it, what a later version stored would stay for good.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";

const TABLES = "SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 3) <> '_cf'";

it("a filled Crowd object is empty after its alarm", async () => {
  const stub = env.CROWD.get(env.CROWD.idFromName("filled"));
  const held = () =>
    runInDurableObject(stub, async (_instance, state) => ({
      keys: [...(await state.storage.list()).keys()],
      tables: state.storage.sql
        .exec<{ name: string }>(TABLES)
        .toArray()
        .map((row) => row.name),
      alarm: await state.storage.getAlarm(),
    }));
  await runInDurableObject(stub, async (_instance, state) => {
    await state.storage.put("key", "value");
    state.storage.sql.exec("CREATE TABLE seat (id TEXT)");
    await state.storage.setAlarm(Date.now() + 60_000);
  });
  expect((await held()).tables).toEqual(["seat"]);

  expect(await runDurableObjectAlarm(stub)).toBe(true);

  expect(await held()).toEqual({ keys: [], tables: [], alarm: null });
});
