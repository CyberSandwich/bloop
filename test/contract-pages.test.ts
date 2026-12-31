// The pages against the contract (src/shared/contract/): every API path they name is in it, the gallery's answers fit
// its schemas, and the remote sends what it says. Project `node`.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { ENTRIES, LATER } from "../src/shared/contract/index.ts";
import type { RouteEntry } from "../src/shared/contract/route.ts";

/** A browser module, loaded by URL: this project is type-checked without the DOM library. */
// biome-ignore lint/suspicious/noExplicitAny: the gallery's states are untyped data
const browser = (file: string): Promise<any> =>
  import(/* @vite-ignore */ new URL(`../public/${file}`, import.meta.url).href);

const matches = (path: string, pattern: string) => new URLPattern({ pathname: pattern }).test({ pathname: path });
/** A path a page builds, where `x` stands for whatever it puts there: an id, or the name of an action. */
const builds = (path: string, entry: RouteEntry) => {
  const [named, told] = [path.split("/"), entry.path.split("/")];
  return named.length === told.length && named.every((part, i) => part === "x" || matches(part, told[i] as string));
};
/** Paths a page is drawn to call and no server has: the page loads none of it until the config names it. */
const AHEAD = { paths: ["/api/auth/password", "/api/auth/second"] };

describe("the pages' paths", () => {
  it("every API path named under public/js has an entry, or is still to come", () => {
    const root = "public/js";
    const files = readdirSync(root, { recursive: true })
      .map(String)
      .filter((f) => f.endsWith(".js") && !f.startsWith("vendor"));
    const named = files.flatMap((f) =>
      [...String(readFileSync(`${root}/${f}`, "utf8")).matchAll(/["'`](\/api\/(?:\$\{[^}]*\}|[\w./-])*)/g)].map((m) =>
        (m[1] as string).replace(/\$\{[^}]*\}/g, "x"),
      ),
    );
    expect(named.length).toBeGreaterThan(50);
    const unknown = named.filter(
      (p) =>
        !ENTRIES.some((e) => matches(p, e.path) || builds(p, e)) &&
        !LATER.some((l) => l.test(p)) &&
        !AHEAD.paths.includes(p),
    );
    expect([...new Set(unknown)]).toEqual([]);
  });
});

describe("the gallery", () => {
  /** The page's own fetch wrapper over the gallery's stub, which answers `view` to whatever it admits. */
  async function stubbed(route: string, view: unknown) {
    const { installStubs, ok } = await browser("dev/stubs.js");
    const sent: unknown[] = [];
    const area = { clear() {}, setItem() {} };
    const win = {
      setTimeout,
      location: new URL("http://localhost:8787/a"),
      sessionStorage: area,
      localStorage: area,
      WebSocket: null,
      fetch: null as unknown as typeof fetch,
    };
    const wiring = {
      api: {
        [route]: (body: unknown) => {
          sent.push(body);
          return ok(view);
        },
      },
    };
    installStubs(win, wiring, () => Promise.reject(new Error("no network")));
    const { createApi } = await browser("js/core/api.js");
    return { api: createApi({ fetch: win.fetch }), sent };
  }

  it("takes what the remote sends, each command as the contract says", async () => {
    const deck = { kind: "file", id: "demo-deck", name: "Deck.pptx", type: "pptx", size: null, show: "deck" };
    const view = {
      mode: "demo",
      kind: "owner",
      items: [deck],
      shown: { item: deck.id, page: 1, present: false, steps: 2 },
      seq: 0,
      v: 1,
    };
    const { api, sent } = await stubbed("POST /api/control", { ...view, v: 2 });
    const { createRemote } = await browser("js/core/remote.js");
    const answers: { ok: boolean }[] = [];
    const remote = createRemote({
      view: () => view,
      post: async (command: unknown) => {
        const answer = await api.call("POST", "/api/control", { body: command });
        answers.push(answer);
        return answer;
      },
      adopt() {},
      refused() {},
      paint() {},
      now: Date.now,
    });
    const taps = [{ step: 1 }, { slide: 1 }, { present: true }, { item: deck.id }];
    for (const tap of taps) await remote.tap(tap);
    expect(answers.map((a) => a.ok)).toEqual(answers.map(() => true));
    expect(sent.length).toBeGreaterThan(2);
    const body = ENTRIES.find((e) => e.path === "/api/control")?.body as z.ZodType;
    for (const command of sent) expect(body.safeParse(command).error?.message).toBeUndefined();
  });
});
