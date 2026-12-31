// What the shared computer still holds once a session has ended, by whoever ended it (residue.js). Project `node`.
import { expect, it, vi } from "vitest";
import { createResidue } from "../public/js/residue.js";

// Break: the next person at the computer finds the last session's credential, file or link.
it("the end takes every key of ours, the credential, the links and the address", () => {
  const kept = new Map([
    ["bloop.sid", "s"],
    ["other", "1"],
    ["bloop.view", "v"],
    ["bloop.last", "l"],
  ]);
  const storage = {
    get length() {
      return kept.size;
    },
    key: (i: number) => [...kept.keys()][i] ?? null,
    removeItem: (key: string) => void kept.delete(key),
  };
  const [remove, reset, cleanUrl] = [vi.fn(), vi.fn(), vi.fn()];
  createResidue({ store: { remove }, launcher: { reset }, storage, cleanUrl }).clear();
  expect([...kept.keys()]).toEqual(["other"]);
  for (const done of [remove, reset, cleanUrl]) expect(done).toHaveBeenCalledOnce();
});
