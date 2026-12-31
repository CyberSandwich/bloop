// With the switches `modules` and `crowd` off: no page fetches the code behind them or names it. Project `node`.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");
const JS = `${ROOT}/public/js`;
const NAMES = /\b(modules?|chess|quiz|polls?|scoreboard|wheel of names|join codes?)\b/i;
const CODE =
  /\/js\/(modules\/|core\/(module-(icons|glyphs|menu)|board-room|open-game)|library\/(new-module|module-play))/;

/** Every module an entry reaches by static imports and re-exports, the entry included, into `seen`. */
function walk(file: string, seen: Set<string>) {
  if (seen.has(file)) return;
  seen.add(file);
  const imports = /^(?:import|export)\b[^;]*?\bfrom\s+"(\.[^"]+)"|^import\s+"(\.[^"]+)"/gm;
  for (const m of readFileSync(file, "utf8").matchAll(imports)) walk(resolve(dirname(file), m[1] ?? m[2] ?? ""), seen);
}

// Break: one plain import brings module code to every visit, and nothing on screen shows it.
it("no module code comes with the Library, one of its regions or a visitor's page", () => {
  const regions = [...readFileSync(`${JS}/library/regions.js`, "utf8").matchAll(/import\("(\.\/[^"]+)"\)/g)].map((m) =>
    resolve(JS, "library", m[1] ?? ""),
  );
  expect(regions.length).toBeGreaterThan(10);
  const reached = new Set<string>();
  for (const entry of [`${JS}/library.js`, `${JS}/visit.js`, ...regions]) walk(entry, reached);
  expect([...reached].filter((f) => CODE.test(f))).toEqual([]);
});

// Break: a text, written before the switch or beside it, offers what nobody can reach.
it("no page names a module", () => {
  const pages = [
    ...readdirSync(`${ROOT}/public`)
      .filter((f) => f.endsWith(".html"))
      .map((f) => `public/${f}`),
    ...readdirSync(`${ROOT}/content`, { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".md"))
      .map((f) => `content/${f}`),
  ];
  expect(pages.length).toBeGreaterThan(10);
  const named = pages.filter((page) =>
    // A script's `type="module"` is no word on a page.
    NAMES.test(readFileSync(`${ROOT}/${page}`, "utf8").replace(/type="module"|rel="modulepreload"/g, "")),
  );
  expect(named).toEqual([]);
});
