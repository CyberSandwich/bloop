// The pairing screens' words: the room screen after a scan shows the number alone; the phone's Approve names no
// number; the expired line is a label. Project `node`.
import { expect, it } from "vitest";
import { phoneCopy } from "../public/js/core/copy-phone.js";
import { screenCopy } from "../public/js/core/copy-screen.js";
import { callbackErrorPage } from "../src/worker/auth/error-page.ts";

const screenFacts = { room: "Demo Room", match: "42", mine: true, inSession: false } as never;

it("a scanned screen keeps no title, no Continue and no instruction: the number and Back only", () => {
  for (const key of ["scanned", "choosing"] as const) {
    const c = screenCopy(key, screenFacts);
    expect(c.heading).toBe("");
    expect(c.controls).toEqual(["start_over"]);
    expect(c.line).toBe("Waiting for Approval. Your phone shows 42.");
  }
});

it("the phone's Approve is plain, with and without a demo match", () => {
  const demo = phoneCopy("approve_demo", { demo: true, match: "42", room: "Demo Room" } as never);
  const approve = demo.actions.find((a) => a.id === "approve");
  expect(approve?.label).toBe("Approve");
  expect(approve).not.toHaveProperty("aria");
});

it("the expired and taken lines are labels with no final period", () => {
  expect(phoneCopy("expired", {} as never).body).toBe("Scan the new code on the screen");
  expect(phoneCopy("taken", {} as never).body).toBe("Scan the new code on the screen");
});

it("the way to type a code is Enter Code, not Enter the Code", () => {
  expect(phoneCopy("typed_wrong", {} as never).actions.map((a) => a.label)).toEqual(["Enter Code"]);
});

it("the Worker's sign-in failure page offers the same Enter Code", async () => {
  const html = await callbackErrorPage("exchange").text();
  expect(html).toContain(">Enter Code</a>");
});
