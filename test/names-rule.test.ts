// The one owner of free names and refused names (LIB-06, LIB-15): the page's own module and the Worker's wrappers.
import { describe, expect, it } from "vitest";
import { copyName, freeName, nameRefusal } from "../public/js/shared/file-name.js";
import { copied, folderName, numbered, renamed, suffixed } from "../src/worker/library/names.ts";

describe("the names the file manager and the Worker share", () => {
  it.each([
    ["a<b", "chars"],
    ["what?", "chars"],
    ["a\u0007b", "control"],
    ["a‮b", "control"],
    [".hidden", "period"],
    ["name.", "end"],
    ["name ", "end"],
    ["CON", "reserved"],
    ["nul.txt", "reserved"],
    ["Lpt9.tar.gz", "reserved"],
    ["é".repeat(128), "long"],
    ["a".repeat(201), "long"],
    ["Console.txt", null],
    ["Week 4 – notes.pptx", null],
    ["👩‍💻 plan", null],
  ])("LIB-06 the typed name %j is refused as %s", (name, why) => {
    expect(nameRefusal(name)).toBe(why);
  });

  it.each([
    ["Deck.pptx", [], "Deck.pptx"],
    ["Deck.pptx", ["Deck.pptx"], "Deck 2.pptx"],
    ["Deck.pptx", ["Deck.pptx", "Deck 2.pptx", "Deck 3.pptx"], "Deck 4.pptx"],
    ["Notes", ["Notes"], "Notes 2"],
    ["a.tar.gz", ["a.tar.gz"], "a.tar 2.gz"],
    [".env", [".env"], ".env 2"],
  ])("LIB-15 %s beside %j is named %s", (name, held, next) => {
    expect(freeName(name, (n: string) => held.includes(n))).toBe(next);
  });

  it("LIB-15 a name at the limit is cut on a code point to fit its suffix, never past the limit", () => {
    const long = `${"😀".repeat(8)}.md`;
    const next = freeName(long, (n: string) => n === long, { max: 10 });
    expect(next).toBe("😀😀😀😀😀 2.md");
    expect(Array.from(next)).toHaveLength(10);
  });

  it.each([
    ["Deck.pptx", ["Deck.pptx"], false, "Deck copy.pptx"],
    ["Deck.pptx", ["Deck copy.pptx"], false, "Deck copy 2.pptx"],
    ["Week 1.5", [], true, "Week 1.5 copy"],
    ["Week 1.5", ["Week 1.5 copy"], true, "Week 1.5 copy 2"],
  ])("LIB-15 the copy of %s beside %j is %s", (name, held, folder, next) => {
    expect(copyName(name, (n: string) => held.includes(n), { folder, max: 200 })).toBe(next);
  });

  it.each([
    ["Deck.pptx", [], "Deck.pptx"],
    ["Deck.pptx", ["deck.pptx"], "Deck copy.pptx"],
    ["Deck.pptx", ["deck.pptx", "deck copy.pptx"], "Deck copy 2.pptx"],
    ["Été.pptx", ["été.pptx"], "Été copy.pptx"],
  ])("LIB-15 the Worker names the copy of %s beside %j as %s, compared without case", (name, held, next) => {
    expect(copied(name, new Set(held))).toBe(next);
  });

  it.each([
    ["Deck.pptx", ["deck.pptx"], "Deck 2.pptx"],
    ["Été.pptx", ["été.pptx"], "Été 2.pptx"],
  ])("LIB-15 the Worker numbers a file %s beside %j as %s", (name, held, next) => {
    expect(suffixed(name, new Set(held))).toBe(next);
  });

  it("LIB-15 a folder is numbered whole, its dot no extension", () => {
    expect(numbered("Week 1.5", new Set(["week 1.5"]))).toBe("Week 1.5 2");
  });

  it.each([
    ["talk", "pptx", "talk.pptx"],
    ["  talk  ", "pptx", "talk.pptx"],
    ["a:b", "pptx", null],
    ["CON", "pptx", null],
    ["", "pptx", null],
  ])("LIB-06 renaming to %j keeps the extension: %s", (base, ext, name) => {
    expect(renamed(base, ext)).toBe(name);
  });

  it.each([
    ["Photos", "Photos"],
    ["  Photos ", "Photos"],
    ["a/b", null],
    ["Photos.", null],
    ["", null],
  ])("LIB-06 a folder named %j is stored as %j", (raw, name) => {
    expect(folderName(raw)).toBe(name);
  });
});
