// The typed codes and the join link as drawn, and what their sizes and limits promise (CROWD-01, CROWD-02, PAIR-07).
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { ALPHABET, CODE_LENGTH, codePath, JOIN_FIRST, PAIR_FIRST, pairCode } from "../public/js/shared/codes.js";
import { joinCode, joinLink, joinPath } from "../public/js/shared/join.js";
import { DAY_MS } from "../public/js/shared/units.js";
import {
  JOIN_MISS_LIMIT,
  MISS_WINDOW_MS,
  NET_PAIR_MISS_LIMIT,
  PAIR_MISS_LIMIT,
} from "../src/worker/do/directory-rules.ts";
import { drawCode, drawLinkKey, newRef } from "../src/worker/ids.ts";

it("CROWD-01 300 draws of each kind stay in their own set, and a link's tail is neither", () => {
  for (let i = 0; i < 300; i++) {
    const [join, pair] = [drawCode(CODE_LENGTH, JOIN_FIRST), drawCode(CODE_LENGTH, PAIR_FIRST)];
    const link = newRef() + drawLinkKey();
    expect([joinCode(join), pairCode(join), joinLink(join)]).toEqual([join, null, null]);
    expect([pairCode(pair), joinCode(pair), joinLink(pair)]).toEqual([pair, null, null]);
    expect([joinLink(link), joinCode(link), pairCode(link)]).toEqual([link, null, null]);
  }
});

// Break: a shorter code, a smaller alphabet or a higher limit makes a code easier to guess than was promised.
it("CROWD-02 PAIR-07 the length of a code and the limit on misses keep their promise together", () => {
  /** Windows to go through all of a kind's codes. */
  const windows = (first: string, limit: number) => (first.length * ALPHABET.length ** (CODE_LENGTH - 1)) / limit;
  const inDays = (days: number) => (days * DAY_MS) / MISS_WINDOW_MS;
  expect(windows(JOIN_FIRST, JOIN_MISS_LIMIT)).toBeGreaterThanOrEqual(inDays(6000));
  expect(windows(PAIR_FIRST, PAIR_MISS_LIMIT)).toBeGreaterThanOrEqual(inDays(290_000));
  // A network's count is a whole building's: with 100 screens waiting, still about one hit in 500 days of guessing.
  expect(windows(PAIR_FIRST, NET_PAIR_MISS_LIMIT)).toBeGreaterThanOrEqual(inDays(50_000));
});

// Break: a code changes size between refreshes, a small one is drawn finely, or a phone reads something else from it.
it("the live address gives a pairing code 33 squares and a join link 41, and both read back", async () => {
  const load = (name: string) => import(/* @vite-ignore */ new URL(`../public/js/${name}`, import.meta.url).href);
  const { qrMatrix } = (await load("core/qr.js")) as { qrMatrix: (text: string) => boolean[][] };
  const { decodeQR } = await load("vendor/qr-2a16f699/qr.js");
  const origin = String(/"PUBLIC_ORIGIN": "([^"]+)"/.exec(String(readFileSync("wrangler.jsonc", "utf8")))?.[1]);
  for (const [text, across] of [
    [`${origin}${codePath(drawCode(CODE_LENGTH, PAIR_FIRST))}`.toUpperCase(), 33],
    [`${origin}${joinPath(newRef() + drawLinkKey())}`, 41],
  ] as const) {
    const matrix = qrMatrix(text);
    expect(matrix).toHaveLength(across);
    const side = across * 4;
    const data = new Uint8ClampedArray(side * side * 4).map((_, i) => {
      const [x, y] = [(i >> 2) % side, Math.floor((i >> 2) / side)];
      return i % 4 === 3 || !matrix[y >> 2]?.[x >> 2] ? 255 : 0;
    });
    expect(decodeQR({ width: side, height: side, data })).toBe(text);
  }
});
