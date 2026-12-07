// LINK-03: the add-time fetch refuses what it must, through bloop's own guards (the test's fetch is a fake that records
// every address it is asked for, so a refusal is proved by the address never being requested). Pure module, no Worker:
// project `node`.
import { describe, expect, it } from "vitest";
import { ownHostsOf } from "../src/worker/library/link-guard.ts";
import { describeLink, IMAGE_BYTES, imageOf } from "../src/worker/library/links.ts";

const OWN = ownHostsOf(["https://app.bloop.example", "https://files.bloop.example"]);
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const NOTHING = { name: null, title: null, site: null, icon: null, pic: null };
const page = (head: string) =>
  new Response(`<html><head>${head}</head></html>`, { headers: { "Content-Type": "text/html" } });
const png = () => new Response(PNG, { headers: { "Content-Type": "image/png" } });
const redirect = (to: string, status = 302) => new Response(null, { status, headers: { Location: to } });
const withCredentials = (): string => {
  const u = new URL("https://site.example/");
  u.username = "someone";
  u.password = "hunter2";
  return u.href;
};

type Reply = Response | (() => Response);
/** A fetch that answers from `routes` (an unknown address is a 404) and keeps every address asked for. */
function fake(routes: Record<string, Reply>) {
  const asked: string[] = [];
  return {
    asked,
    deps: {
      own: OWN,
      fetch: async (url: string) => {
        asked.push(url);
        const reply = routes[url];
        return typeof reply === "function" ? reply() : (reply ?? new Response("", { status: 404 }));
      },
    },
  };
}

const SITE = "https://site.example/a";
const HEAD =
  '<title>Plain</title><meta property="og:title" content="A &amp; B"><meta property="og:site_name" content="Site"><meta property="og:image" content="/p.png"><link rel="apple-touch-icon" href="/i.png">';

describe("what a link's site says", () => {
  it("takes the title, site, picture and home-screen icon of a page, resolved against its address", async () => {
    const f = fake({ [SITE]: page(HEAD), "https://site.example/p.png": png(), "https://site.example/i.png": png() });
    const got = await describeLink(f.deps, SITE);
    expect([got.name, got.title, got.site, got.pic?.ext, got.icon?.ext]).toEqual([
      "A & B - Site",
      "A & B",
      "Site",
      "png",
      "png",
    ]);
  });

  it("asks only the fixed oEmbed endpoint for a video site, never the page or a discovered oEmbed address", async () => {
    const yt = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
    const f = fake({
      "https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DdQw4w9WgXcQ":
        new Response(
          JSON.stringify({
            title: "Song",
            author_name: "Band",
            provider_name: "YouTube",
            thumbnail_url: "https://elsewhere.example/t.png",
          }),
        ),
      "https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg": png(),
    });
    const got = await describeLink(f.deps, yt);
    expect([got.name, got.pic?.ext]).toEqual(["Song - Band", "png"]);
    expect(f.asked).not.toContain(yt);
    expect(f.asked.some((u) => u.includes("elsewhere.example"))).toBe(false);

    const found = fake({
      [SITE]: page(
        '<title>T</title><link rel="alternate" type="application/json+oembed" href="https://elsewhere.example/oembed">',
      ),
    });
    await describeLink(found.deps, SITE);
    expect(found.asked.some((u) => u.includes("elsewhere.example"))).toBe(false);
  });

  it("a page that fails leaves nothing and throws nothing", async () => {
    const f = fake({ [SITE]: new Response("no", { status: 500 }) });
    expect(await describeLink(f.deps, SITE)).toEqual(NOTHING);
  });
});

describe("LINK-03 refusals", () => {
  it.each([
    ["an own host", "https://app.bloop.example/x"],
    ["a host in the own zone", "https://other.bloop.example/x"],
    ["the file origin", "https://files.bloop.example/x"],
    ["an own host with extra trailing dots", "https://app.bloop.example../x"],
    ["localhost with extra trailing dots", "https://localhost../"],
    ["a platform suffix with extra trailing dots", "https://anything.workers.dev../x"],
    ["a workers.dev host", "https://anything.workers.dev/x"],
    ["the R2 endpoint", "https://abc.eu.r2.cloudflarestorage.com/x"],
    ["a private IPv4 literal", "https://10.0.0.1/"],
    ["a loopback literal", "https://127.0.0.1/"],
    ["the cloud metadata address", "https://169.254.169.254/latest/meta-data/"],
    ["a decimal IPv4 literal", "https://2130706433/"],
    ["a hex IPv4 literal", "https://0x7f.1/"],
    ["an IPv6 loopback literal", "https://[::1]/"],
    ["an IPv6 ULA literal", "https://[fd00::1]/"],
    ["an IPv4-mapped IPv6 literal", "https://[::ffff:127.0.0.1]/"],
    ["localhost", "https://localhost/"],
    ["a private-network name", "https://printer.internal/"],
    ["a single-label name", "https://intranet/"],
    ["port 8443", "https://site.example:8443/"],
    ["plain http", "http://site.example/"],
    ["credentials", withCredentials()],
  ])("%s is never requested", async (_why, url) => {
    const f = fake({});
    expect(await describeLink(f.deps, url)).toEqual(NOTHING);
    expect(f.asked).toEqual([]);
  });

  it.each([
    ["an own host", "https://app.bloop.example/secret"],
    ["a private literal", "https://192.168.1.1/admin"],
    ["port 8443", "https://site.example:8443/x"],
    ["plain http", "http://site.example/x"],
  ])("a redirect to %s is not followed", async (_why, target) => {
    const f = fake({ [SITE]: redirect(target), [target]: page(HEAD) });
    const got = await describeLink(f.deps, SITE);
    expect(got.title).toBeNull();
    expect(f.asked.filter((u) => u === target)).toEqual([]);
  });

  it("a discovered picture or icon address is judged like any other", async () => {
    const f = fake({
      [SITE]: page(
        '<title>T</title><meta property="og:image" content="https://10.0.0.5/p.png"><link rel="icon" href="https://app.bloop.example/i.png">',
      ),
    });
    const got = await describeLink(f.deps, SITE);
    expect([got.pic, got.icon]).toEqual([null, null]);
    expect(f.asked.some((u) => u.includes("10.0.0.5") || u.includes("app.bloop.example"))).toBe(false);
  });

  it("an SVG served as a PNG is refused by its bytes", async () => {
    const svg = () =>
      new Response('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>', {
        headers: { "Content-Type": "image/png" },
      });
    const f = fake({ [SITE]: page(HEAD), "https://site.example/p.png": svg, "https://site.example/i.png": svg });
    const got = await describeLink(f.deps, SITE);
    expect([got.title, got.pic, got.icon]).toEqual(["A & B", null, null]);
  });

  it("a picture over the cap is refused, whether its length is declared or not", async () => {
    const big = new Uint8Array(IMAGE_BYTES + 1);
    big.set(PNG);
    const declared = () => new Response(big, { headers: { "Content-Length": String(big.length) } });
    const hidden = () =>
      new Response(
        new ReadableStream({
          pull: (c) => {
            c.enqueue(big);
            c.close();
          },
        }),
      );
    for (const reply of [declared, hidden]) {
      const f = fake({ [SITE]: page(HEAD), "https://site.example/p.png": reply, "https://site.example/i.png": png() });
      const got = await describeLink(f.deps, SITE);
      expect([got.pic, got.icon?.ext]).toEqual([null, "png"]);
    }
  });

  it("a 10 MB body is cut at the cap and never read on", async () => {
    const CHUNK = 64 * 1024;
    const pulled = { bytes: 0 };
    const stream = (head: Uint8Array) =>
      new Response(
        new ReadableStream({
          pull(c) {
            const chunk = new Uint8Array(CHUNK);
            if (pulled.bytes === 0) chunk.set(head);
            pulled.bytes += CHUNK;
            if (pulled.bytes > 10 * 1024 * 1024) c.close();
            else c.enqueue(chunk);
          },
        }),
      );
    const image = fake({
      [SITE]: page(HEAD),
      "https://site.example/p.png": () => stream(PNG),
      "https://site.example/i.png": png(),
    });
    expect((await describeLink(image.deps, SITE)).pic).toBeNull();
    expect(pulled.bytes).toBeLessThan(2 * 1024 * 1024);

    pulled.bytes = 0;
    const html = fake({ [SITE]: () => stream(new TextEncoder().encode("<title>Early</title>")) });
    expect((await describeLink(html.deps, SITE)).title).toBe("Early");
    expect(pulled.bytes).toBeLessThanOrEqual(4 * CHUNK);
  });

  it("a redirect loop stops within the hop cap", async () => {
    const f = fake({ [SITE]: () => redirect(SITE) });
    await describeLink(f.deps, SITE);
    expect(f.asked.filter((u) => u === SITE).length).toBe(6);
  });

  it("one link costs at most 8 requests, redirects included", async () => {
    const chain = Object.fromEntries(
      [SITE, "https://site.example/h1", "https://site.example/h2", "https://site.example/h3"].map((from, i) => [
        from,
        redirect(`https://site.example/h${i + 1}`),
      ]),
    );
    const f = fake({
      ...chain,
      "https://site.example/h4": page(HEAD),
      "https://site.example/p.png": () => redirect("https://site.example/p.png"),
    });
    await describeLink(f.deps, SITE);
    expect(f.asked.length).toBe(8);
  });
});

describe("what an image is, by its bytes", () => {
  it.each([
    ["png", [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
    ["jpg", [0xff, 0xd8, 0xff, 0xe0]],
    ["gif", [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]],
    ["webp", [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]],
    ["ico", [0, 0, 1, 0, 1, 0]],
  ])("%s is raster", (ext, bytes) => {
    expect(imageOf(Uint8Array.from(bytes))?.ext).toBe(ext);
  });

  it.each([
    ["an SVG", "<svg xmlns='http://www.w3.org/2000/svg'/>"],
    ["an SVG with a prolog", "<?xml version='1.0'?><svg/>"],
    ["HTML", "<!doctype html><script>1</script>"],
    ["nothing", ""],
  ])("%s is not", (_name, text) => {
    expect(imageOf(new TextEncoder().encode(text))).toBeNull();
  });
});
