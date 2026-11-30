// `:::open` / `:::preview` blocks and the `{{a.b}}` facts of the page build (tools/build-pages.mjs, build-pages-facts.mjs).
import { describe, expect, it } from "vitest";
import { blocks, docsFor, fill, loadDocs } from "../../tools/build-pages.mjs";
import { bytesText, contentFacts, duration, factPaths } from "../../tools/build-pages-facts.mjs";

const text = "a\n:::open\nonly open\n:::\nb\n:::preview\nonly preview\n:::\nc\n";

describe("blocks", () => {
  it("keeps an open block in open and a preview block in preview, and drops every marker line", () => {
    expect(blocks(text, "open", "x")).toBe("a\nonly open\nb\nc\n");
    expect(blocks(text, "preview", "x")).toBe("a\nb\nonly preview\nc\n");
  });

  it("works inside a table and a list, where the markers are removed before markdown reads the lines", () => {
    const table = "| A |\n| - |\n| 1 |\n:::open\n| 2 |\n:::\n| 3 |\n";
    expect(blocks(table, "open", "x")).toBe("| A |\n| - |\n| 1 |\n| 2 |\n| 3 |\n");
    expect(blocks(table, "preview", "x")).toBe("| A |\n| - |\n| 1 |\n| 3 |\n");
  });

  it("an unterminated or nested block is an error, never page text", () => {
    expect(() => blocks("a\n:::open\nb\n", "open", "x.md")).toThrow(/x\.md: unterminated or nested block/);
    expect(() => blocks(":::open\n:::preview\nb\n:::\n:::\n", "open", "x.md")).toThrow(/unterminated or nested/);
    expect(() => blocks("a\n:::\n", "open", "x.md")).toThrow(/unterminated or nested/);
  });

  it("a file wholly inside an open block has an open page and no preview page", () => {
    expect(docsFor("open").some((d) => d.slug === "features")).toBe(true);
    expect(loadDocs("preview").some((d) => d.slug === "features")).toBe(false);
  });
});

describe("{{a.b}} facts", () => {
  const vars = { email: "x@y.z", retention: { trash: "30 days" } };

  it("fills a dotted path, and a flat one beside it", () => {
    expect(fill("{{email}} keeps {{retention.trash}}", vars)).toBe("x@y.z keeps 30 days");
  });

  it("an unknown or non-text path is an error", () => {
    expect(() => fill("{{retention.nope}}", vars)).toThrow("no value for {{retention.nope}}");
    expect(() => fill("{{retention}}", vars)).toThrow("no value for {{retention}}");
    expect(() => fill("{{nope.x}}", vars)).toThrow("no value for {{nope.x}}");
  });

  it("states each unit the way a page says it", () => {
    expect(duration(60)).toBe("1 minute");
    expect(duration(600)).toBe("10 minutes");
    expect(duration(3600)).toBe("1 hour");
    expect(duration(43_200)).toBe("12 hours");
    expect(duration(7 * 86_400)).toBe("7 days");
    expect(duration(90)).toBe("90 seconds");
    expect(bytesText(5 * 1024 ** 3)).toBe("5 GB");
    expect(bytesText(500 * 1024 ** 2)).toBe("500 MB");
    expect(() => bytesText(1000)).toThrow(/not a whole MB/);
  });

  it("reads the Worker's own config: the values the pages used to state by hand", () => {
    const facts = contentFacts();
    expect(facts.retention).toMatchObject({ audit: "180 days", demo: "7 days", metrics: "90 days", trash: "30 days" });
    expect(facts.session).toMatchObject({ default: "1 hour", max: "12 hours", demoMax: "2 hours" });
    expect(facts.link).toMatchObject({ firstFetch: "10 minutes", window: "2 minutes", maxFetches: "10" });
    expect(facts.limits).toMatchObject({ quota: "5 GB", file: "500 MB" });
    expect(facts.code?.ttl).toBe("60 seconds");
    expect(factPaths(facts)).toContain("retention.trash");
  });
});
