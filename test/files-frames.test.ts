// LINK-05 (seam: library): the frames a video link plays in. Only /library may frame the four players, by their exact
// addresses; no other page frames anything of the sort. Project `node`.
import { describe, expect, it } from "vitest";
import { headersFor, pageCsp } from "../src/worker/headers.ts";

const SOURCES = { fileOrigin: "https://files.example.test", r2Endpoint: "https://r2.example.test" };
const FRAMES =
  "frame-src https://www.youtube-nocookie.com https://player.vimeo.com https://www.loom.com/embed/ https://embed.ted.com";
const directive = (csp: string, name: string) => csp.split("; ").find((d) => d.startsWith(`${name} `));

describe("LINK-05 the players /library frames", () => {
  it("names exactly the four players, with no wildcard and no scheme-only source", () => {
    const csp = pageCsp("/library", SOURCES) ?? "";
    expect(directive(csp, "frame-src")).toBe(FRAMES);
    expect(directive(csp, "frame-src")).not.toMatch(/\*|\shttps?:(\s|$)|'self'|data:|blob:/);
  });

  it("lets only those four origins go fullscreen in a /library frame, autoplay stays off", () => {
    const feature = (name: string) =>
      headersFor("library")
        ["Permissions-Policy"]?.split(", ")
        .find((f) => f.startsWith(`${name}=`));
    expect(feature("fullscreen")).toBe(
      'fullscreen=(self "https://www.youtube-nocookie.com" "https://player.vimeo.com" "https://www.loom.com" "https://embed.ted.com")',
    );
    expect(feature("autoplay")).toBe("autoplay=()");
    expect(feature("screen-wake-lock")).toBe("screen-wake-lock=(self)");
  });

  it("does not let any other page frame them, and the old /files address has no policy", () => {
    for (const page of ["/a", "/s"]) {
      const csp = pageCsp(page, SOURCES) ?? "";
      expect(csp, page).not.toMatch(/youtube|vimeo|loom|ted\.com/);
    }
    expect(pageCsp("/files", SOURCES)).toBeNull();
  });
});
