// The page's own framing check (public/js/core/framing.js): the one exception to "framed is blocked". Project `node`.
import { expect, it } from "vitest";
import { isFramed } from "../public/js/core/framing.js";

const LOOPBACK = ["http://127.0.0.1:8790"];
// `top` is the window itself when not framed, another window when framed.
// A framed page stops, except a loopback page framed only by loopback pages.
it.each([
  ["not framed", "bloop.here", "self", undefined, false],
  ["framed on the deployed host by a loopback page", "bloop.here", "other", LOOPBACK, true],

  ["a loopback host framed by a foreign page", "127.0.0.1", "other", ["https://evil.example"], true],

  ["a loopback host with a lookalike ancestor", "127.0.0.1", "other", ["http://127.0.0.1.evil.example"], true],
] as const)("SITE-01 isFramed: %s", (_name, hostname, top, ancestorOrigins, blocked) => {
  const self = {};
  const win = {
    self,
    top: top === "self" ? self : {},
    location: { hostname, ancestorOrigins },
  };
  expect(isFramed(win)).toBe(blocked);
});
