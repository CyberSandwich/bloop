// The one owner of free names and refused names (LIB-06, LIB-15): the page's own module and the Worker's wrappers.
import { describe, expect, it } from "vitest";
import { nameRefusal } from "../public/js/shared/file-name.js";
import { folderName, numbered } from "../src/worker/library/names.ts";

describe("the names the file manager and the Worker share", () => {
  it.each([
    ["a<b", "chars"],
    ["a\u202Eb", "control"],
    [".hidden", "period"],
    ["CON", "reserved"],
    ["é".repeat(128), "long"],
    ["Console.txt", null],
  ])("LIB-06 the typed name %j is refused as %s", (name, why) => {
    expect(nameRefusal(name)).toBe(why);
  });

  it("LIB-15 a folder is numbered whole, its dot no extension", () => {
    expect(numbered("Week 1.5", new Set(["week 1.5"]))).toBe("Week 1.5 2");
  });

  it.each([
    ["Photos", "Photos"],
    ["a/b", null],
  ])("LIB-06 a folder named %j is stored as %j", (raw, name) => {
    expect(folderName(raw)).toBe(name);
  });
});
