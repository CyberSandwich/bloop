// The page's own framing check (public/js/core/framing.js): the one exception to "framed is blocked". Project `node`.
import { describe, expect, it } from "vitest";
import { framedByLoopbackOnly, isFramed } from "../public/js/core/framing.js";

describe("SITE-01 isFramed", () => {
  const LOOPBACK = ["http://127.0.0.1:8790"];
  // `top` is the window itself when not framed, another window when framed, and throws for another origin's top.
  it.each([
    ["not framed", "bloop.here", "self", undefined, false],
    ["framed on the deployed host by a loopback page", "bloop.here", "other", LOOPBACK, true],
    ["framed on loopback by loopback", "127.0.0.1", "other", LOOPBACK, false],
    ["under another origin's top", "bloop.here", "throws", ["https://evil.example"], true],
    ["on loopback under another origin's top that is loopback", "127.0.0.1", "throws", LOOPBACK, false],
  ] as const)("%s", (_name, hostname, top, ancestorOrigins, blocked) => {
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
});

describe("SITE-01 a framed page stops, except a loopback page framed only by loopback pages", () => {
  it.each([
    ["the deployed host framed by a loopback page", "bloop.here", ["http://127.0.0.1:8790"], false],
    ["a loopback host framed by a foreign page", "127.0.0.1", ["https://evil.example"], false],
    ["a foreign page above a loopback one", "127.0.0.1", ["http://localhost:8790", "https://evil.example"], false],
    ["a foreign page below a loopback one", "localhost", ["https://evil.example", "http://127.0.0.1:1"], false],
    ["a loopback host with a lookalike ancestor", "127.0.0.1", ["http://127.0.0.1.evil.example"], false],
    ["a loopback host with an opaque ancestor", "127.0.0.1", ["null"], false],
    ["a browser without ancestorOrigins", "127.0.0.1", undefined, false],
    ["an empty ancestor list", "127.0.0.1", [], false],
    ["127.0.0.1 framed by 127.0.0.1", "127.0.0.1", ["http://127.0.0.1:8790"], true],
    ["localhost framed by 127.0.0.1", "localhost", ["http://127.0.0.1:8790"], true],
    ["[::1] framed by localhost twice", "[::1]", ["http://localhost:8790", "http://localhost:8791"], true],
    ["[::1] framed by [::1]", "[::1]", ["http://[::1]:8787"], true],
    ["[::1] framed by a foreign page", "[::1]", ["http://[::1]:8787", "https://evil.example"], false],
  ])("%s", (_name, hostname, ancestors, allowed) => {
    expect(framedByLoopbackOnly(hostname, ancestors)).toBe(allowed);
  });
});
