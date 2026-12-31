// What only an admin does to a public page, over the app's own routes: a file enabled again after a child abuse report, and
// a name put right.
import { env } from "cloudflare:workers";
import { beforeAll, expect, it } from "vitest";
import { atItem, decode, itemKey } from "../../src/shared/public/manifest.ts";
import { newRef } from "../../src/worker/ids.ts";
import { type PublicBucket, settle } from "../../src/worker/public/project.ts";
import { admin, api, cookie, d1, member } from "../harness.ts";
import { ready } from "../library-live.ts";
import { openPublic, putOnPage, setup } from "../public-live.ts";

const bucket = (env as unknown as { PUBLIC_PAGES: PublicBucket }).PUBLIC_PAGES;
let sid: string;
beforeAll(async () => {
  await openPublic();
  sid = (await admin()).sid;
});

const asAdmin = (path: string, body?: object) =>
  // biome-ignore lint/suspicious/noExplicitAny: answers are read by field
  api<any>(`/api/admin/${path}`, { ...cookie(sid), ...(body && { body }) });
const itemAt = async (slug: string) => decode(atItem, await (await bucket.get(itemKey(slug)))?.text())?.is;
const published = async () => {
  const m = await member();
  const { id: file } = await ready(m);
  return { m, file, ...(await putOnPage(m.id, "file", file)) };
};

it("a file enabled after a child abuse report stays closed to visitors, is in the list, and Approve there opens it", async () => {
  const p = await published();
  const report = newRef();
  await d1(
    "INSERT INTO report (id, created_at, channel, category, detail, file_id) VALUES (?1, 1, 'site', 'child_safety', 'x', ?2)",
    ...[report, p.file],
  );
  const stopped = async () =>
    (await asAdmin("public")).body.stopped.filter((row: { page: string }) => row.page === p.page);
  expect((await asAdmin(`reports/${report}/resolve`, { action: "disable", reason: "x" })).status).toBe(200);
  expect(await stopped()).toEqual([]);

  const enabled = await asAdmin(`reports/${report}/enable`, { reason: "x" });
  expect(enabled.body).toMatchObject({ enabled: true, publicWaits: true });
  await settle(setup, p.m.id);
  expect(await itemAt(p.slug)).toBe("gone");
  const [row] = await stopped();
  expect(row).toMatchObject({ by: "enabled", item: { id: p.id } });
  expect((await asAdmin(`public/items/${p.id}/p/1`)).status).toBe(200);

  const approve = { action: "approve", reason: "x", rev: row.rev };
  expect((await asAdmin(`public/items/${p.id}`, approve)).status).toBe(200);
  await settle(setup, p.m.id);
  expect(await itemAt(p.slug)).toBe("file");
  expect(await stopped()).toEqual([]);
});
