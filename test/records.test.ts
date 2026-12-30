// The audit and metric records a Screen keeps until D1 has them (src/worker/do/records.ts). Project `sockets`.
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_ITEMS } from "../src/shared/demo-catalog.ts";
import { D1AuditLog } from "../src/worker/audit-d1.ts";
import {
  api,
  approve,
  approveDemo,
  claim,
  d1,
  fetchLink,
  files,
  later,
  logs,
  pick,
  recorded,
  recordsKept,
  screen,
  screenDb,
  screenObject,
  screenSocket,
} from "./harness.ts";
import { approveAs, libraryFile, listed, pairedMember } from "./library-live.ts";

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** The audit types of a screen's sessions, in the order they were written. */
const audited = async (ref: string) =>
  (
    await d1(
      "SELECT a.type FROM audit_event a JOIN session s ON s.id = a.session_id WHERE s.screen_ref = ? ORDER BY a.id",
      ref,
    )
  ).map((r) => r.type);
/** The metrics of one moment. They name no session, and the alarms of other tests' screens write to this table too. */
const metricsAt = async (at: unknown) =>
  (await d1("SELECT name FROM metric_event WHERE at = ? ORDER BY id", at)).map((r) => r.name);
/** When a screen's session ended, which its last metrics share. */
const endedAt = async (ref: string) =>
  (
    await d1(
      "SELECT a.at FROM audit_event a JOIN session s ON s.id = a.session_id WHERE s.screen_ref = ? AND a.type = 'ended'",
      ref,
    )
  )[0]?.at;
const keys = (ref: string) =>
  runInDurableObject(screenObject(ref), (_, state) => [...state.storage.kv.list()].map(([key]) => key));
const armed = (ref: string) => runInDurableObject(screenObject(ref), (_, state) => state.storage.getAlarm());
const END = ["claimed", "approved", "link.minted", "ended"];

// Break: a sign-out, a purge or a report right after the answer looks the room up in D1 and does not find it.
it("a claim and an approval answer once D1 has their session row; the screen does not wait for it", async () => {
  const { record } = D1AuditLog.prototype;
  let held = true;
  vi.spyOn(D1AuditLog.prototype, "record").mockImplementation(async function (this: D1AuditLog, ...args) {
    while (held) await new Promise((r) => setTimeout(r, 5));
    return record.apply(this, args);
  });
  const scr = await screen("demo");
  const sock = await screenSocket(scr.sid);
  const row = () => d1("SELECT approved_at IS NOT NULL AS approved FROM session WHERE screen_ref = ?", scr.ref);
  /** What the call finds in D1 as it answers, with the writes let go only after the screen heard. */
  const answered = async (call: Promise<unknown>, heard: () => Promise<unknown>) => {
    const found = call.then(row);
    await heard();
    held = false;
    return found;
  };
  const claimed = claim(scr.code);
  expect(await answered(claimed, () => sock.stateWhere((v) => v.state === "claimed"))).toEqual([{ approved: 0 }]);
  const { pid } = (await claimed).body;
  await pick(pid);
  await files(pid);
  held = true;
  const approval = approve(pid, [DEMO_ITEMS.deck.id]);
  expect(await answered(approval, () => sock.waitFor((f) => f.t === "open"))).toEqual([{ approved: 1 }]);
  sock.close();
});

describe("a record D1 did not take", () => {
  it("is written once by the alarm, in order, after the object slept on it", async () => {
    const { scr, screenSock, pid } = await approveDemo();
    await recorded(scr.ref);
    await screenDb(scr.ref, "down");
    expect((await api("/api/end", { body: {}, auth: pid })).status).toBe(200);
    expect(await recordsKept(scr.ref)).toBe(3);
    expect(await audited(scr.ref)).toEqual(END.slice(0, 3));
    expect((await armed(scr.ref)) as number).toBeLessThanOrEqual(Date.now() + 10_000);

    // The next instance has the working D1 again.
    screenSock.close();
    await evictDurableObject(screenObject(scr.ref));
    expect(await runDurableObjectAlarm(screenObject(scr.ref))).toBe(true);
    await recorded(scr.ref);
    expect(await audited(scr.ref)).toEqual(END);
    expect(await metricsAt(await endedAt(scr.ref))).toEqual(["session_minutes", "start_failed"]);
    expect(await d1("SELECT end_reason FROM session WHERE screen_ref = ?", scr.ref)).toEqual([{ end_reason: "phone" }]);
  });

  it("is not written twice when D1 took it and only the answer was lost", async () => {
    const { scr, screenSock, pid } = await approveDemo();
    await recorded(scr.ref);
    const db = await screenDb(scr.ref, "deaf");
    expect((await api("/api/end", { body: {}, auth: pid })).status).toBe(200);
    await vi.waitFor(async () => expect(await audited(scr.ref)).toEqual(END));
    expect(await recordsKept(scr.ref)).toBe(3);
    // One more lost answer per record, then the working D1.
    await runDurableObjectAlarm(screenObject(scr.ref));
    db.mode = "up";
    await runDurableObjectAlarm(screenObject(scr.ref));
    await recorded(scr.ref);
    expect(await audited(scr.ref)).toEqual(END);
    expect(await metricsAt(await endedAt(scr.ref))).toEqual(["session_minutes", "start_failed"]);
    screenSock.close();
  });

  it("outlives the close of its screen, alone in the storage, which empties once D1 has it", async () => {
    const { scr, screenSock, pid } = await approveDemo();
    await recorded(scr.ref);
    const db = await screenDb(scr.ref, "down");
    expect((await api("/api/end", { body: {}, auth: pid })).status).toBe(200);
    // The 10 minutes run from the last socket.
    screenSock.close();
    const sockets = () =>
      runInDurableObject(
        screenObject(scr.ref),
        (_, state) => state.storage.kv.get<{ sockets: number }>("machine")?.sockets,
      );
    await vi.waitFor(async () => expect(await sockets()).toBe(0), { timeout: 5000 });
    later(11 * 60_000);
    await vi.waitFor(
      async () => {
        await runDurableObjectAlarm(screenObject(scr.ref));
        expect((await keys(scr.ref)).every((key) => key.startsWith("record:"))).toBe(true);
      },
      { timeout: 5000 },
    );
    expect(await recordsKept(scr.ref)).toBe(3);
    expect((await api("/api/screen/state", { auth: scr.sid })).status).toBe(410);
    db.mode = "up";
    expect(await runDurableObjectAlarm(screenObject(scr.ref))).toBe(true);
    await vi.waitFor(async () => expect([await keys(scr.ref), await armed(scr.ref)]).toEqual([[], null]));
    expect(await audited(scr.ref)).toEqual(END);
  });

  it("brings no file name back once its member's account is being erased", async () => {
    const { m, scr, pid } = await pairedMember();
    const file = await libraryFile(m.id, { ext: "pdf", name: "Plan.pdf" });
    await listed(pid, m.sid);
    await recorded(scr.ref);
    const db = await screenDb(scr.ref, "down");
    expect((await approveAs(pid, m.sid, [file.ref])).status).toBe(200);
    expect((await api("/api/screen/end", { body: {}, auth: scr.sid })).status).toBe(200);
    await d1("UPDATE app_user SET status = 'purging' WHERE id = ?", m.id);
    db.mode = "up";
    await runDurableObjectAlarm(screenObject(scr.ref));
    await recorded(scr.ref);
    expect(await audited(scr.ref)).toEqual(expect.arrayContaining(["approved", "ended"]));
    const rows = await d1(
      "SELECT s.file_name, a.detail FROM audit_event a JOIN session s ON s.id = a.session_id WHERE s.screen_ref = ?",
      scr.ref,
    );
    expect(JSON.stringify(rows)).not.toContain("Plan.pdf");
  });

  it("is dropped and logged when D1 can never take it, and the one behind it is written", async () => {
    const { scr, screenSock } = await approveDemo();
    await recorded(scr.ref);
    const out = logs();
    const at = Date.now();
    await runInDurableObject(screenObject(scr.ref), (instance) => {
      const { keep } = instance as unknown as { keep(record: unknown): void };
      // The table's CHECK knows no such actor.
      const audit = { sessionId: "s-refused", at, actor: "nobody", type: "ended", detail: {} };
      keep.call(instance, { audit });
      keep.call(instance, {
        metric: { at, mode: "demo", kind: "owner", roomId: null, name: "failure" },
      });
    });
    await recorded(scr.ref);
    expect(await metricsAt(at)).toEqual(["failure"]);
    expect(out.lines).toContain(JSON.stringify({ evt: "record_refused", effect: "audit" }));
    screenSock.close();
  });

  it("does not hold back a session's own deadline while D1 is slow", async () => {
    const { scr, screenSock, url } = await approveDemo();
    await recorded(scr.ref);
    const db = await screenDb(scr.ref, "down");
    expect((await fetchLink(url)).status).toBe(200);
    expect(await recordsKept(scr.ref)).toBeGreaterThan(0);
    // The alarm that ends the session is also the one that tries D1 again.
    db.mode = "slow";
    later(3 * 3_600_000);
    await runDurableObjectAlarm(screenObject(scr.ref));
    await screenSock.stateWhere((v) => v.state === "ended");
    db.mode = "up";
    await recorded(scr.ref);
    screenSock.close();
  });
});
