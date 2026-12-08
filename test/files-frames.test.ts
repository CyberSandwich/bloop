// LINK-05 (seam: library): the frames a video link plays in. Only /files may frame the four players, by their exact
// addresses; no other page frames anything of the sort, and /library keeps the library policy. Project `node`.
import { describe, expect, it } from "vitest";
import { headersFor, pageCsp } from "../src/worker/headers.ts";

const SOURCES = { fileOrigin: "https://files.example.test", r2Endpoint: "https://r2.example.test" };
const FRAMES =
  "frame-src https://www.youtube-nocookie.com https://player.vimeo.com https://www.loom.com/embed/ https://embed.ted.com";
const directive = (csp: string, name: string) => csp.split("; ").find((d) => d.startsWith(`${name} `));

describe("LINK-05 the players /files frames", () => {
  it("names exactly the four players, with no wildcard and no scheme-only source", () => {
    const csp = pageCsp("/files", SOURCES) ?? "";
    expect(directive(csp, "frame-src")).toBe(FRAMES);
    expect(directive(csp, "frame-src")).not.toMatch(/\*|\shttps?:(\s|$)|'self'|data:|blob:/);
  });

  it("leaves every other directive of the library policy as it is", () => {
    const files = (pageCsp("/files", SOURCES) ?? "").split("; ").filter((d) => !d.startsWith("frame-src "));
    expect(files).toEqual((pageCsp("/library", SOURCES) ?? "").split("; "));
  });

  it("lets only those four origins go fullscreen in a /files frame, autoplay stays off", () => {
    const feature = (policy: "files" | "library", name: string) =>
      headersFor(policy)
        ["Permissions-Policy"]?.split(", ")
        .find((f) => f.startsWith(`${name}=`));
    expect(feature("files", "fullscreen")).toBe(
      'fullscreen=(self "https://www.youtube-nocookie.com" "https://player.vimeo.com" "https://www.loom.com" "https://embed.ted.com")',
    );
    expect(feature("files", "autoplay")).toBe("autoplay=()");
    expect(feature("files", "screen-wake-lock")).toBe("screen-wake-lock=(self)");
    expect(feature("library", "fullscreen")).toBe("fullscreen=()");
  });

  it("does not let /library or any other page frame them", () => {
    for (const page of ["/library", "/a", "/s"]) {
      const csp = pageCsp(page, SOURCES) ?? "";
      expect(csp, page).not.toMatch(/youtube|vimeo|loom|ted\.com/);
    }
    const library = pageCsp("/library", SOURCES) ?? "";
    expect(directive(library, "frame-src"), "/library has no frame-src of its own").toBeUndefined();
    expect(library).toContain("default-src 'none'");
  });
});
