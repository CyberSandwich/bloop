// The full stop rehearsed: every switch at its strictest while a room shows a file. Nothing new starts, the room goes on
// until its person ends it, Revoke still clears it, and with the switches back all of it works again. L4 and L5 are
// planned only, never sent. Project `worker`.
import { env } from "cloudflare:workers";
import { afterEach, expect, it } from "vitest";
import { mailerFor } from "../src/worker/auth/email.ts";
import { configFor } from "../src/worker/config.ts";
import { convertDepsFor } from "../src/worker/convert/deps.ts";
import { startConversion } from "../src/worker/convert/start.ts";
import { SWITCHES } from "../src/worker/spend/switches.ts";
import table from "../tools/lockdown-rungs.json";
import {
  admin,
  api,
  call,
  claim,
  cookie,
  d1,
  fetchLink,
  hex,
  member,
  pair,
  problemOf,
  screen,
  screenSocket,
  setLaunchMode,
} from "./harness.ts";
import { approveAs, as, fetchOnLibrary, libraryFile, linkUrl, listed, pairedMember } from "./library-live.ts";

const strictest = Object.entries(SWITCHES).map(([name, s]) => [name, s.values.at(-1) as string] as const);
const stopAll = async () => {
  for (const [name, value] of strictest)
    await d1("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES (?, ?, 0)", name, value);
};
const goAgain = async () => {
  for (const [name] of strictest) await d1("DELETE FROM setting WHERE key = ?", name);
};
afterEach(goAgain);

/** One try of everything a switch stops, as a word each: `ok`, or how it was refused. `guest`: a phone already paired. */
async function tries(guest: string) {
  const config = configFor(env);
  if (!config.ok) throw new Error("config");
  const m = await member();
  const deck = await libraryFile(m.id, { crc32: 907_060_870 });
  const created = async (path: string, auth: object) => {
    const res = await api<{ code?: string }>(path, {
      body: { name: "a.pdf", bytes: 5, fingerprint: await hex(`${m.id}${path}`) },
      ...auth,
    });
    return res.status < 300 ? "ok" : res.body.code;
  };
  const word = (r: { status: number; body: unknown }) => (r.status < 300 ? "ok" : (r.body as { code?: string }).code);
  const zip = await call(
    new Request(`http://localhost:8787/api/me/export.zip?k=key-${m.id}`, {
      headers: { ...cookie(m.sid).headers, "Sec-Fetch-Site": "same-origin" },
    }),
  );
  const exported = await zip.text();
  const converted = await startConversion(convertDepsFor(env), {
    ...{ ownerKind: "library", fileId: deck.id, version: 1, profile: "full", scope: m.id },
    target: { kind: "library", userId: m.id },
  });
  const preview = await api<{ code?: string }>(`/api/library/${deck.id}/preview`, {
    body: { asset: "original" },
    ...cookie(m.sid),
  });
  const mailer = await mailerFor(env, config.config, { waitUntil: () => undefined });
  return {
    upload: await created("/api/uploads", cookie(m.sid)),
    guestPhone: word(await claim((await screen("live")).code, "guest")),
    guestFile: await created("/api/stage", { auth: guest }),
    demo: word(await api("/api/screens", { body: { mode: "demo" } })),
    export: zip.status === 200 ? "ok" : (JSON.parse(exported) as { code?: string }).code,
    convert: converted.state === "skipped" ? converted.code : "ok",
    preview: preview.status < 300 ? "ok" : preview.body.code,
    mail: (await mailer({ to: m.email, subject: "s", text: "t", html: "h" })) ? "ok" : "refused",
  };
}

it("SWITCH full stop: with every switch off nothing new starts, a room showing a file goes on, Revoke clears it, and all works again after", async () => {
  const running = {
    ...{ upload: "ok", guestPhone: "ok", guestFile: "ok", demo: "ok" },
    ...{ convert: "ok", preview: "ok", export: "ok", mail: "ok" },
  };
  const guest = (await pair((await screen("live")).code, "guest")).pid;
  expect(await tries(guest)).toEqual(running);

  const { m, scr, pid } = await pairedMember();
  const file = await libraryFile(m.id);
  const sock = await screenSocket(scr.sid);
  expect((await listed(pid, m.sid)).body.items.map((i) => i.id)).toEqual([file.ref]);
  expect((await approveAs(pid, m.sid, [file.ref])).status).toBe(200);
  const url = await linkUrl(scr.sid, 0);
  expect(await (await fetchOnLibrary(url)).text()).toBe("hello");

  await stopAll();
  expect(await tries(guest)).toEqual({
    upload: "service_busy",
    guestPhone: "drop_disabled",
    demo: "not_found",
    export: "export_paused",
    guestFile: "drop_disabled",
    convert: "off",
    preview: "service_busy",
    mail: "refused",
  });
  expect(await (await fetchOnLibrary(url)).text()).toBe("hello");
  expect((await api("/api/end", as(m.sid, { body: {}, auth: pid }))).status).toBe(200);
  await sock.stateWhere((v) => v.state === "ended");
  const gone = await fetchLink(url);
  expect([gone.status, (await problemOf(gone)).code]).toEqual([410, "link_revoked"]);
  sock.close();

  await goAgain();
  expect(await tries(guest)).toEqual(running);
});

it("SWITCH an admin sets one switch and resets the breakers from the console", async () => {
  const boss = cookie((await admin()).sid);
  const [name, value] = strictest[0] as (typeof strictest)[number];
  const body = { value, reason: "drill" };
  const set = await api(`/api/admin/settings/${name}`, { method: "PUT", body, ...boss });
  expect([set.status, set.body]).toEqual([200, { key: name, value }]);
  expect((await api("/api/admin/breakers/reset", { body: { reason: "drill" }, ...boss })).status).toBe(200);
});

// Break: a lockout from before the opening waits in the table, and Back to Preview shuts every member out without a word.
it("MODE-01 opening the site takes a stored lockout away, and one that is refused leaves it", async () => {
  const boss = cookie((await admin()).sid);
  const ASSETS = { fetch: async () => Response.json({ launchReady: true }) };
  const vars = { ASSETS } as unknown as Record<string, string>;
  const mode = (value: string) =>
    api("/api/admin/settings/launch_mode", { method: "PUT", body: { value, reason: "drill" }, vars, ...boss });
  const lockout = async () => (await api("/api/admin/status", boss)).body.lockout;
  const gates = ["gate.ico", "gate.osa", "gate.legal"];
  await setLaunchMode("preview", true);
  try {
    expect([(await mode("open")).status, await lockout()]).toEqual([409, true]);
    for (const gate of gates) await d1("INSERT INTO setting (key, value, updated_at) VALUES (?, '1', 0)", gate);
    expect([(await mode("open")).status, (await mode("preview")).status, await lockout()]).toEqual([200, 200, false]);
  } finally {
    for (const key of ["launch_mode", "preview_lockout", ...gates]) await d1("DELETE FROM setting WHERE key = ?", key);
  }
});

it("L4 and L5 as a dry run: they block the routes, then clear the schedules, write no switch, and their undo names every step again", () => {
  type Plan = { writes: unknown[]; calls: { id: string; op: string }[]; manual: string[]; freeze: { action: string } };
  type Lockdown = { buildPlan(table: unknown, o: { level: string; undo: boolean }): Plan };
  // A glob, not an import: the test project's Worker types cannot check lockdown.mjs's node code.
  type Glob = { glob: (p: string, o: object) => object };
  const files = (import.meta as unknown as Glob).glob("../tools/lockdown.mjs", { eager: true });
  const { buildPlan } = Object.values(files)[0] as Lockdown;
  const plan = (level: string, undo = false) => buildPlan(table, { level, undo });
  const L4 = ["waf-block", "workers-dev-off", "public-off"];
  expect(plan("L4").calls.map((c) => c.id)).toEqual(L4);
  expect(plan("L5").calls.map((c) => c.id)).toEqual([...L4, "clear-schedules"]);
  for (const level of ["L4", "L5"]) {
    expect([plan(level).writes, plan(level, true).writes, plan(level).freeze.action]).toEqual([[], [], "disable"]);
    const ids = (undo: boolean) =>
      plan(level, undo)
        .calls.map((c) => c.id.replace(/-undo$/, ""))
        .sort();
    // Only an admin turns public pages on again.
    expect(ids(true)).toEqual(ids(false).filter((id) => id !== "public-off"));
    expect(plan(level, true).manual.join()).toContain("Public pages stay off");
  }
});
