// What the presenting phone has of its member's library in a session that runs: a saved link's picture, by the sign-in
// alone (routes/session-library.ts), which file an item is, and the name the library gives it now. Project `worker`.
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { newRef } from "../src/worker/ids.ts";
import {
  api,
  approve,
  approveDemo,
  call,
  cookie,
  d1,
  member,
  pair,
  phoneSocket,
  type Reply,
  request,
  screen,
  screenObject,
  screenSocket,
  session,
  stagePut,
  type View,
} from "./harness.ts";
import { approveAs, as, asMember, LIBRARY, libraryFile, listed, pairedMember, type Who } from "./library-live.ts";
import { validPdf } from "./zip-builder.ts";

const PICTURE = "the picture";

/** A saved link's row; `picture`: with one in the bucket. */
async function saved(m: { id: string }, name: string, picture = true): Promise<string> {
  const id = newRef();
  const key = picture ? `u/${m.id}/l/${id}/pic.png` : null;
  if (key) await env.LIBRARY.put(key, PICTURE);
  await d1(
    "INSERT INTO library_link (id, user_id, url, name, pic_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, 1)",
    ...[id, m.id, `https://talks.example/${name}`, name, key],
  );
  return id;
}

/** A member's phone driving a live session of these, by the ids the phone's list names them with. */
async function running(ids: (m: Who) => Promise<string[]>) {
  const { m, scr, pid } = await pairedMember(await member());
  const chosen = await ids(m as Who);
  await listed(pid, m.sid);
  const approved = await approveAs(pid, m.sid, chosen);
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  const phone = async () => (await api<View>("/api/pair/state", { auth: pid })).body as View;
  const onScreen = async () => (await api<View>("/api/screen/state", { auth: scr.sid })).body as View;
  return { m: m as Who, scr, pid, chosen, phone, onScreen };
}

const code = async (res: Response) => ((await res.json()) as { code: string }).code;

it("PREVIEW-01 a saved link's picture is the presenting sign-in's alone, while its session holds the link", async () => {
  const { m, scr, pid, chosen, phone, onScreen } = await running(async (who) => [
    (await libraryFile(who.id)).ref,
    await saved(who, "A"),
    await saved(who, "B", false),
  ]);
  const at = (item: string, ref = scr.ref) => `/api/session/picture/${ref}/${item}`;
  const get = (path: string, sid?: string) =>
    call(request(path, sid === undefined ? {} : { headers: cookie(sid).headers }), LIBRARY);
  const previews = (view: View) => view.items.map((i: View) => i.preview);

  expect(previews(await phone())).toEqual([undefined, at("i2"), undefined]);
  expect(previews(await onScreen()), "a screen has no sign-in to read it by").toEqual([
    undefined,
    undefined,
    undefined,
  ]);
  const res = await get(at("i2"), m.sid);
  expect([res.status, await res.text()]).toEqual([200, PICTURE]);
  const headers = ["Content-Type", "X-Content-Type-Options", "Cache-Control", "Cross-Origin-Resource-Policy"];
  expect(headers.map((h) => res.headers.get(h))).toEqual(["image/png", "nosniff", "no-store", "same-origin"]);

  const other = await running(async (who) => [await saved(who, "C")]);
  const refused: [string, string, string | undefined, string][] = [
    ["nobody", at("i2"), undefined, "auth_required"],
    ["another member", at("i2"), other.m.sid, "not_found"],
    ["another sign-in of the member", at("i2"), await session(m.id), "not_found"],
    ["another's session", at("i1", other.scr.ref), m.sid, "not_found"],
    ["a file", at("i1"), m.sid, "not_found"],
    ["a link without one", at("i3"), m.sid, "not_found"],
    ["no item", at("constructor"), m.sid, "not_found"],
    ["no ref", at("i2", "x"), m.sid, "not_found"],
  ];
  for (const [who, path, sid, why] of refused) expect(await code(await get(path, sid)), who).toBe(why);

  const out = (undo: boolean): Promise<Reply> =>
    api("/api/session/remove", as(m.sid, { auth: pid, body: { items: ["i2"], undo } }));
  expect((await out(false)).status).toBe(200);
  expect((await get(at("i2"), m.sid)).status, "taken out of the session").toBe(404);
  expect((await out(true)).status).toBe(200);
  expect((await get(at("i2"), m.sid)).status).toBe(200);
  await asMember(m, "/api/library/trash", { links: [chosen[1]] });
  expect((await get(at("i2"), m.sid)).status, "in the trash").toBe(404);
  await asMember(m, "/api/library/restore", { links: [chosen[1]] });
  expect((await get(at("i2"), m.sid)).status).toBe(200);
  await api("/api/end", { auth: pid, body: {} });
  expect((await get(at("i2"), m.sid)).status, "after End").toBe(404);
});

type Own = { own?: Record<string, string>; code?: string };
/** The library's ids of the items, or why not. */
async function own(pid: string, sid?: string) {
  const { status, body } = await api<Own>(
    "/api/session/own",
    sid === undefined ? { auth: pid, vars: LIBRARY } : as(sid, { auth: pid }),
  );
  return status === 200 ? body.own : body.code;
}
const clock = (m: Who) => {
  const text = { bloop: 1, module: "clock", version: 1, saved: null, setup: { face: "stopwatch" } };
  return libraryFile(m.id, { name: "Time.bloop", ext: "bloop", module: "clock" }, JSON.stringify(text));
};

it("PAIR-21 the presenting sign-in alone learns which file of its library an item is, no view says it, a guest hears of its own added files alone, and a demo has nothing", async () => {
  await d1("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('modules', 'on', 0)");
  const { m, scr, pid } = await pairedMember(await member());
  const file = await libraryFile(m.id, { name: "Talk.pptx" });
  const [module, link] = [await clock(m as Who), await saved(m, "A")];
  await api("/api/screen/state?modules=1", { auth: scr.sid });
  await listed(pid, m.sid);
  expect(await own(pid, m.sid), "before approval").toBe("wrong_state");
  const sock = await phoneSocket(pid);
  expect((await approveAs(pid, m.sid, [file.ref, module.ref, link])).status).toBe(200);
  const all = { i1: file.id, i2: module.id, i3: link };
  expect(await own(pid, m.sid)).toEqual(all);

  await sock.stateWhere((v) => v.state === "approved");
  const said = JSON.stringify([
    sock.frames,
    (await api("/api/pair/state", { auth: pid })).body,
    (await api("/api/screen/state", { auth: scr.sid })).body,
  ]);
  expect(Object.values(all).filter((id) => said.includes(id))).toEqual([]);

  const other = await pairedMember(await member());
  expect(await own(pid), "signed out").toBe("auth_required");
  expect(await own(pid, other.m.sid), "another member").toBe("pairing_invalid");
  expect(await own(pid, await session(m.id)), "another sign-in of the member").toBe("pairing_invalid");
  expect(await own(other.pid, m.sid), "another's pairing").toBe("pairing_invalid");

  const out = (undo: boolean) =>
    api("/api/session/remove", as(m.sid, { auth: pid, body: { items: ["i1", "i3"], undo } }));
  await out(false);
  expect(await own(pid, m.sid), "of what is out nothing is said").toEqual({ i2: module.id });
  await out(true);
  expect(await own(pid, m.sid)).toEqual(all);
  // The Screen asks whose rename it is, whatever object calls it: another member's changes nothing.
  const names = async () =>
    (await api<View>("/api/pair/state", { auth: pid })).body.items.map((i: View) => i.name ?? i.title);
  const before = await names();
  const told = await screenObject(scr.ref).renamed((await member()).id, file.id, "Mine.pptx");
  expect([told.ok, await names()]).toEqual([true, before]);
  await api("/api/end", { auth: pid, body: {} });
  expect(await own(pid, m.sid), "after End").toBe("session_ended");

  const live = await screen("live");
  const guest = await pair(live.code, "guest");
  const { fileId } = await stagePut(guest.pid, validPdf(), { name: "Sent.pdf" });
  expect(await own(guest.pid), "before Present").toBe("wrong_state");
  expect((await approve(guest.pid, [], [fileId as string])).status).toBe(200);
  const stranger = await member();
  const sent = { i1: fileId };
  expect(await own(guest.pid)).toEqual(sent);
  expect(await own(guest.pid, stranger.sid), "a member's cookie does not make a guest an owner").toEqual(sent);
  const demo = await approveDemo();
  expect(await own(demo.pid)).toBe("wrong_state");
  expect(await own(demo.pid, stranger.sid)).toBe("wrong_state");
});
