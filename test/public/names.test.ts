// The public names: one owner for names that look alike, and no name that is a path of the app. Run by
// vitest.public.config.ts.
import { expect, it } from "vitest";
import { visitorEntries } from "../../src/shared/contract/public.ts";
import { nameRefusal, skeleton } from "../../src/shared/public/names.ts";
import { AUTH_SHELLS, MEMBER_PAGES, VARIANTS } from "../../src/worker/page-registry.ts";
import { routes } from "../../src/worker/routes/all.ts";

type Glob = { glob: (p: string | string[], o?: object) => Record<string, unknown> };
/** Keys only: every file of the asset trees, none of them loaded. */
const assets = Object.keys((import.meta as unknown as Glob).glob("../../public/**/*"));
const redirects = Object.values(
  (import.meta as unknown as Glob).glob("../../public/_redirect*", { query: "?raw", import: "default", eager: true }),
).join("\n");

/** The first path segment, as a name would have to be written to meet it: a page also answers without its `.html`. */
const first = (path: string): string => (path.split("/")[1] ?? "").replace(/\.html$/, "").toLowerCase();

it("no first path of the app or the public host can be a name", () => {
  const paths = [
    ...routes.map((r) => r.pattern.pathname),
    ...VARIANTS.map((v) => v.path),
    ...AUTH_SHELLS,
    ...MEMBER_PAGES,
    ...assets.map((file) => file.replace("../../public", "")),
    ...redirects.split("\n").filter((line) => line.startsWith("/")),
    ...visitorEntries.map((e) => e.path).filter((path) => path !== "/:name"),
  ].map((path) => first(path.split(" ")[0] as string));
  for (const known of ["api", "signin", "privacy", "library", "css", "demo", "i"]) expect(paths).toContain(known);
  expect([...new Set(paths)].filter((path) => nameRefusal(path) === null)).toEqual([]);
});

it("names that look alike are one name", () => {
  expect(new Set(["bloop", "b1oop", "b-loop", "BL00P"].map(skeleton)).size).toBe(1);
  expect(skeleton("rnary-vvood")).toBe(skeleton("mary-wood"));
  expect(skeleton("ada")).not.toBe(skeleton("adam"));
});

it.each([
  ["ada-lovelace", null],
  ["year9-maths", null],
  ["ab", "form"],
  ["a".repeat(31), "form"],
  ["2024-25", "form"],
  ["-ada", "form"],
  ["ada--l", "form"],
  ["Ada", "form"],
  ["ada.l", "form"],
  ["s1gn-in", "reserved"],
  ["b1oop-support", "reserved"],
])("the name %j is refused as %s", (name, why) => {
  expect(nameRefusal(name)).toBe(why);
});
