// The numbers the articles state by hand, tied to the files that own them (tools/build-pages.mjs). A
// number the Worker's config owns is a `{{a.b}}` placeholder in content/ (tools/build-pages-facts.mjs), so it cannot
// drift; what is left here is a number no config module holds.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ALPHABET } from "../../public/js/shared/codes.js";
import { MISS_LIMIT, MISS_WINDOW_MS } from "../../src/worker/do/directory-rules.ts";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), "utf8");
const article = (slug: string) => read(`content/articles/${slug}.md`).replace(/\s+/g, " ");
const wrangler = read("wrangler.jsonc");
const privacy = read("content/privacy.md");
const config = (name: string) => Number(new RegExp(`"${name}": "(\\d+)"`).exec(wrangler)?.[1]);
const limit = (binding: string) => Number(new RegExp(`"${binding}"[^}]*"limit": (\\d+)`).exec(wrangler)?.[1]);

describe("Threat Model for IT Teams states the limits the Worker owns", () => {
  const text = article("threat-model-for-it-teams");

  it("codes: CODE_LENGTH characters from the 30-symbol alphabet", () => {
    expect(text).toContain(`A code is ${config("CODE_LENGTH")} characters from an alphabet of ${ALPHABET.length}`);
    const millions = Math.round(ALPHABET.length ** config("CODE_LENGTH") / 1e7) * 10;
    expect(text).toContain(`about ${millions} million possibilities`);
  });

  it("guessing: MISS_LIMIT misses per window, and RL_CLAIM claims a minute", () => {
    expect(text).toContain(`${MISS_LIMIT} misses per ${MISS_WINDOW_MS / 60_000} minutes`);
    expect(text).toContain(`${limit("RL_CLAIM")} claims per minute`);
    expect(wrangler).toMatch(/"RL_CLAIM"[^}]*"period": 60/);
  });

  it("links: at most 1 plus LINK_MINTS_PER_ITEM links per file", () => {
    expect(text).toContain(`at most ${1 + config("LINK_MINTS_PER_ITEM")} links per file`);
  });

  it("sessions: the grant's idle days", () => {
    expect(text).toContain(`access unused for ${config("GRANT_IDLE_DAYS")} days is deleted`);
  });

  it("tokens: the 1 hour access token", () => {
    expect(text).toContain("No access token lasts more than 1 hour");
  });
});

describe("Data and Retention states the periods the Worker runs ", () => {
  const text = article("data-and-retention");

  it("a guest file: gone at session end, 1 day in storage", () => {
    expect(text).toContain("A storage rule deletes any guest file after 1 day");
    expect(read("tools/r2-lifecycle.json")).toMatch(/"id": "guest-files-1-day"[\s\S]*"maxAge": 86400/);
    expect(text).toContain("30 days after the file is deleted");
  });

  it("failed code attempts, request logs and email keep what the notice says", () => {
    expect(text).toMatch(/Failed code attempts[^|]*\| [^|]*\| 10 minutes/);
    expect(text).toContain(
      "Off on the live site. If they are turned on, they record each request's details, including your IP address",
    );
    expect(text).toContain("2 years after the last message in a thread");
    expect(privacy).toContain("2 years after the last message in a thread");
  });
});
