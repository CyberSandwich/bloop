// The page's own framing check (public/js/core/framing.js): the one exception to "framed is blocked". Project `node`.
import { describe, expect, it } from "vitest";
import { framedByLoopbackOnly, isFramed } from "../public/js/core/framing.js";

/** isFramed in a made-up window: `top` is another window when framed. */
function framedIn(hostname: string, framed: boolean, ancestorOrigins?: string[]) {
  const self = {};
  return isFramed({ self, top: framed ? {} : self, location: { hostname, ancestorOrigins } });
}

describe("SITE-01 isFramed", () => {
  it.each([
    ["not framed on the deployed host", "bloop.here", false, undefined, false],
    ["not framed on loopback", "127.0.0.1", false, undefined, false],
    ["framed on the deployed host by a loopback page", "bloop.here", true, ["http://127.0.0.1:8790"], true],
    ["framed on loopback by a foreign page", "127.0.0.1", true, ["https://evil.example"], true],
    ["framed on loopback with no ancestorOrigins", "127.0.0.1", true, undefined, true],
    ["framed on loopback by loopback", "127.0.0.1", true, ["http://127.0.0.1:8790"], false],
  ])("%s", (_name, hostname, framed, ancestors, blocked) => {
    expect(framedIn(hostname, framed, ancestors)).toBe(blocked);
  });

  it("a top window of another origin (reading `top` throws) is framed, on loopback only if every ancestor is too", () => {
    const crossOrigin = (hostname: string, ancestorOrigins: string[]) => ({
      self: {},
      get top(): unknown {
        throw new DOMException("blocked a frame", "SecurityError");
      },
      location: { hostname, ancestorOrigins },
    });
    expect(isFramed(crossOrigin("bloop.here", ["https://evil.example"]))).toBe(true);
    expect(isFramed(crossOrigin("127.0.0.1", ["https://evil.example"]))).toBe(true);
    expect(isFramed(crossOrigin("127.0.0.1", ["http://localhost:8790"]))).toBe(false);
  });
});

describe("SITE-01 a framed page stops, except a loopback page framed only by loopback pages", () => {
  it.each([
    ["the deployed host framed by the deployed host", "bloop.here", ["https://bloop.here"], false],
    ["the deployed host framed by a loopback page", "bloop.here", ["http://127.0.0.1:8790"], false],
    ["a loopback host framed by a foreign page", "127.0.0.1", ["https://evil.example"], false],
    [
      "a loopback host with a foreign page above a loopback one",
      "127.0.0.1",
      ["http://localhost:8790", "https://evil.example"],
      false,
    ],
    [
      "a loopback host with a foreign page below a loopback one",
      "localhost",
      ["https://evil.example", "http://127.0.0.1:1"],
      false,
    ],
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
