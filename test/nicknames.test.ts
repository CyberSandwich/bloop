// The nicknames of a room, without one: which may not stand, and the icon a title gives. Project `node`.
import { expect, it } from "vitest";
import { moduleIcon } from "../public/js/core/module-icons.js";
import { nickname } from "../src/worker/auth/names.ts";
import { Names } from "../src/worker/do/crowd-names.ts";
import { joinStageOf } from "../src/worker/do/crowd-seam.ts";
import { blocked } from "../src/worker/do/name-words.ts";
import type { RecordKv } from "../src/worker/do/records.ts";

function room() {
  const kept = new Map<string, unknown>();
  const kv = {
    get: (key: string) => kept.get(key),
    put: (key: string, value: unknown) => void kept.set(key, value),
    delete: (key: string) => kept.delete(key),
    list: ({ prefix = "" } = {}) => [...kept].filter(([key]) => key.startsWith(prefix)),
  } as unknown as RecordKv;
  return { kept, names: new Names(kv) };
}

// Break: a letter swapped for its lookalike puts the word before a class.
it("a slur, its lookalike or its digit spelling may not, nor more than 20 characters, a link or a hidden mark", () => {
  for (const name of ["fuck", "fu\u0441k", "sh1t"]) {
    expect([nickname(name), blocked(name)], name).toEqual([name, true]);
  }
  const { names, kept } = room();
  expect(nickname("é".repeat(20))).toBe("é".repeat(20));
  for (const bad of ["a".repeat(21), "bloop.here", "a/b", "a\u202Eb", "\u200B", "\u3164", "-'-", "a\nb"]) {
    expect(names.give("m", bad), JSON.stringify(bad)).toBeNull();
  }
  expect(kept.size).toBe(0);
});

// Break: the icon on joining changes the moment the big screen hides the title.
it.each([["poll", "Cell Biology Quiz", "quiz"]])(
  "a %s named %s wears one icon with its title and without",
  (module, title, kind) => {
    const [printed, hidden] = [true, false].map((on) => joinStageOf({ module, title }, on));
    expect(printed).toEqual({ module, title, ...(kind && { kind }) });
    expect(hidden).toEqual({ module, title: "", ...(kind && { kind }) });
    expect(moduleIcon(module, hidden?.title || hidden?.kind)).toBe(moduleIcon(module, title));
  },
);
