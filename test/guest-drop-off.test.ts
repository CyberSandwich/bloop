// The GUEST_DROP off switch. Runs in `strict`, the one project that sets it (vitest.config.ts).
import { expect, it } from "vitest";
import { claim, screen, stagePut } from "./harness.ts";
import { validPdf } from "./zip-builder.ts";

it("DROP-06 policy off: a guest claim is drop_disabled, an unconfirmed owner cannot stage, a demo screen takes a guest's file", async () => {
  const live = await screen("live");
  expect((await claim(live.code, "guest")).body).toMatchObject({ code: "drop_disabled" });
  const owner = await claim(live.code, "owner");
  expect(owner.status).toBe(200);
  const refused = await stagePut(owner.body.pid, validPdf());
  expect([refused.status, refused.body.code]).toEqual([409, "match_required"]);
  const phone = await claim((await screen("demo")).code, "guest");
  const ok = await stagePut(phone.body.pid, validPdf());
  expect([ok.status, ok.body.state]).toEqual([200, "ready"]);
});
