// The page's own framing check (public/js/core/framing.js): the one exception to "framed is blocked". Project `node`.
import { expect, it } from "vitest";
import { isFramed } from "../public/js/core/framing.js";

const LOOPBACK = ["http://127.0.0.1:8790"];
// `top` is the window itself when not framed, another window when framed, and throws for another origin's top.
// A framed page stops, except a loopback page framed only by loopback pages.
it.each([
  ["not framed", "bloop.here", "self", undefined, false],
  ["framed on the deployed host by a loopback page", "bloop.here", "other", LOOPBACK, true],
  ["framed on loopback by loopback", "127.0.0.1", "other", LOOPBACK, false],
  ["under another origin's top", "bloop.here", "throws", ["https://evil.example"], true],
  ["on loopback under another origin's top that is loopback", "127.0.0.1", "throws", LOOPBACK, false],
  ["a loopback host framed by a foreign page", "127.0.0.1", "other", ["https://evil.example"], true],
  [
    "a foreign page above a loopback one",
    "127.0.0.1",
    "other",
    ["http://localhost:8790", "https://evil.example"],
    true,
  ],
  ["a foreign page below a loopback one", "localhost", "other", ["https://evil.example", "http://127.0.0.1:1"], true],
  ["a loopback host with a lookalike ancestor", "127.0.0.1", "other", ["http://127.0.0.1.evil.example"], true],
  ["a loopback host with an opaque ancestor", "127.0.0.1", "other", ["null"], true],
  ["a browser without ancestorOrigins", "127.0.0.1", "other", undefined, true],
  ["an empty ancestor list", "127.0.0.1", "other", [], true],
  ["localhost framed by 127.0.0.1", "localhost", "other", LOOPBACK, false],
  ["[::1] framed by localhost twice", "[::1]", "other", ["http://localhost:8790", "http://localhost:8791"], false],
  ["[::1] framed by [::1]", "[::1]", "other", ["http://[::1]:8787"], false],
  ["[::1] framed by a foreign page", "[::1]", "other", ["http://[::1]:8787", "https://evil.example"], true],
] as const)("SITE-01 isFramed: %s", (_name, hostname, top, ancestorOrigins, blocked) => {
  const self = {};
  const win = {
    self,
    get top(): unknown {
      if (top === "throws") throw new DOMException("blocked a frame", "SecurityError");
      return top === "self" ? self : {};
    },
    location: { hostname, ancestorOrigins },
  };
  expect(isFramed(win)).toBe(blocked);
});
