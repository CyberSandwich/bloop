// What helps someone who writes in: the support mail names the room, and tools/timeline.mjs finds that room's day by it.
// Project `sockets`.
import { runDurableObjectAlarm } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";
import { refOf } from "../public/js/core/store.js";
import { supportMail } from "../public/js/shared/support.js";
import { api, approveDemo, d1, later, recorded, screenDb, screenObject, screenSocket } from "./harness.ts";
import { approveAs, as, libraryFile, listed, pairedMember } from "./library-live.ts";

type Tool = { timelineSql(id: string, day: string): string; timelineLines(rows: Record<string, unknown>[]): string[] };
// A glob, not an import: the test project's Worker types cannot check a tool's node code.
type Glob = { glob: (p: string, o: object) => object };
const files = (import.meta as unknown as Glob).glob("../tools/timeline.mjs", { eager: true });
const tool = Object.values(files)[0] as Tool;

/** The day the room was claimed, which a run over midnight UTC, or a clock moved past it, leaves behind. */
const dayOf = async (id: string) => {
  const [row] = await d1("SELECT claimed_at FROM session WHERE screen_ref = ?1 OR user_id = ?1", id);
  return new Date(Number(row?.claimed_at)).toISOString().slice(0, 10);
};
const timeline = async (id: string, day?: string) =>
  tool.timelineLines(await d1(tool.timelineSql(id, day ?? (await dayOf(id))))).join("\n");

/** A member's live session with one named file on the screen. */
async function presented() {
  const { m, scr, pid } = await pairedMember();
  const file = await libraryFile(m.id, { ext: "pdf", name: "Plan.pdf" });
  await listed(pid, m.sid);
  expect((await approveAs(pid, m.sid, [file.ref])).status).toBe(200);
  return { m, scr, pid };
}

afterEach(() => {
  vi.useRealTimers();
});

it("a room's day is found by its reference and by its member's id, with no file name and no credential", async () => {
  const { m, scr, pid } = await presented();
  expect((await api("/api/end", { body: {}, auth: pid })).status).toBe(200);
  await recorded(scr.ref);
  // The name is in the rows the tool reads, so its absence below is the tool's doing.
  expect(JSON.stringify(await d1("SELECT file_name FROM session WHERE screen_ref = ?", scr.ref))).toContain("Plan");
  for (const id of [scr.ref, m.id]) {
    const out = await timeline(id);
    for (const type of ["claimed", "approved", "ended"]) expect(out).toContain(type);
    expect(out).toContain(`room ${scr.ref}`);
    for (const secret of ["Plan", scr.sid, pid, m.sid]) expect(out).not.toContain(secret);
  }
  expect(await timeline(scr.ref, "2020-01-01")).toBe("");
});

it("REL-16 a live start that failed is found by its reference with its cause, in the member's own records too; a demo's is not", async () => {
  const { m, scr } = await presented();
  const demo = await approveDemo();
  later(16_000);
  for (const ref of [scr.ref, demo.scr.ref]) {
    await runDurableObjectAlarm(screenObject(ref));
    await recorded(ref);
  }
  expect(await timeline(scr.ref)).toMatch(/UTC start\.failed by system timeout$/m);
  expect(await timeline(demo.scr.ref)).not.toContain("start.failed");
  const own = await api<{ rows: Record<string, unknown>[] }>("/api/me/audit", as(m.sid));
  const row = own.body.rows.find((r) => r.type === "start.failed");
  expect(row).toMatchObject({ actor: "system", cause: "timeout", file_name: null });
  demo.screenSock.close();
});

it("REL-16 Revoke clears the screen while D1 takes no record; the failed start is written once it does", async () => {
  const { scr, pid } = await presented();
  const sock = await screenSocket(scr.sid);
  await recorded(scr.ref);
  const db = await screenDb(scr.ref, "slow");
  expect((await api("/api/end", { body: {}, auth: pid })).status).toBe(200);
  await sock.stateWhere((v) => v.state === "ended");
  expect(await timeline(scr.ref)).not.toContain("start.failed");
  db.mode = "up";
  await recorded(scr.ref);
  expect((await timeline(scr.ref)).match(/start\.failed by system ended_early/g)).toHaveLength(1);
  sock.close();
});

it.each([
  ["a whole credential", "abcdefghijklmnopqrstuv.secret", "2026-12-22"],
  ["a quote", "abcdefgh' OR '1'='1", "2026-12-22"],
])("the timeline refuses %s, and does not repeat it", (_, id, day) => {
  expect(() => tool.timelineSql(id, day)).toThrow(/^(?!.*secret).*(reference|day)/);
});

it("the support mail names the room by the public part of the phone's credential, and has no Room line without one", () => {
  const facts = { Page: "/a", State: "unreachable", Error: null, Time: "2026-12-22T10:05:00.000Z" };
  const body = (pid: string | null) =>
    decodeURIComponent(supportMail("Help", { ...facts, Room: refOf(pid ?? "") }).split("&body=")[1] ?? "");
  expect(body("room-ref.the-secret")).toMatch(/^Room: room-ref$/m);
  expect(body("room-ref.the-secret")).not.toContain("the-secret");
  expect(body(null)).not.toContain("Room");
});
