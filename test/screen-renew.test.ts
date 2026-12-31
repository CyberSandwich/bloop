// A waiting room screen renews itself after a release: when it reloads, and above all when it does not. Project `node`.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renewAfterRelease } from "../public/js/screen-renew.js";

const HOUR = 3_600_000;
/** From one hourly look to its second. */
const AGAIN = 5 * 60_000;
const pageOf = (build: string) =>
  `<link rel="stylesheet" href="/v/${build}/css/screen.css"><link rel="modulepreload" href="/v/${build}/js/screen-boot.js">
<link rel="modulepreload" href="/js/vendor/uqr-1/uqr.js"><script type="module" src="/v/${build}/js/screen.js"></script>
<a href="/about">About</a>`;
/** Every file answers but this one, which does as told. */
const but = (file: string, does: () => Promise<boolean>) => ({
  loads: (path: string) => (path.endsWith(file) ? does() : Promise.resolve(true)),
});
type Loads = (path: string) => Promise<boolean>;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** One tab: its storage outlives its pages. Each reload starts the next page, of the build the server names then. */
function tab(o: { served: () => string | null; keeps?: "all" | "nothing" | "throws"; loads?: Loads; dev?: boolean }) {
  const held = new Map<string, string>();
  const area = {
    getItem: (k: string) => held.get(k) ?? null,
    setItem: (k: string, v: string) => void (o.keeps === "nothing" || held.set(k, v)),
  } as unknown as Storage;
  const load = vi.fn<Loads>(o.loads ?? (async () => true));
  const t = { reloads: [] as string[], state: "waiting", server: "waiting", answers: true, asked: vi.fn(), load };
  const open = (build: string) => {
    vi.clearAllTimers();
    renewAfterRelease({
      url: o.dev ? "http://127.0.0.1:8787/js/screen-renew.js" : `https://x.test/v/${build}/js/screen-renew.js`,
      api: {
        call: async (method: string, path: string) => {
          t.asked(`${method} ${path}`);
          const now = o.served();
          return now === null ? { ok: false, error: "offline" } : { ok: true, value: new Blob([pageOf(now)]) };
        },
      } as never,
      load,
      waiting: () => t.state === "waiting",
      refresh: async () => {
        if (t.answers) t.state = t.server;
        return t.answers;
      },
      storage: () => {
        if (o.keeps === "throws") throw new DOMException("denied", "SecurityError");
        return area;
      },
      reload: () => {
        const next = o.served() ?? "";
        t.reloads.push(next);
        open(next);
      },
    });
  };
  open("aaaa");
  return t;
}

it("reloads within the hour after a release, once, and not before one", async () => {
  let live = "aaaa";
  const t = tab({ served: () => live });
  await vi.advanceTimersByTimeAsync(5 * HOUR);
  expect(t.reloads).toEqual([]);
  live = "bbbb";
  await vi.advanceTimersByTimeAsync(HOUR + AGAIN - 1);
  expect(t.reloads).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(t.reloads).toEqual(["bbbb"]);
  await vi.advanceTimersByTimeAsync(24 * HOUR);
  expect(t.reloads).toEqual(["bbbb"]);
});

// Break: a reload takes the screen from under a phone that has paired.
it.each(["claimed", "open"])("never in %s", async (state) => {
  const t = tab({ served: () => "bbbb" });
  t.state = t.server = state;
  await vi.advanceTimersByTimeAsync(24 * HOUR);
  expect([t.reloads, t.asked.mock.calls]).toEqual([[], []]);
  t.state = t.server = "waiting";
  await vi.advanceTimersByTimeAsync(HOUR + AGAIN);
  expect(t.reloads).toEqual(["bbbb"]);
});

it("not when a phone pairs between the two looks", async () => {
  const t = tab({ served: () => "bbbb" });
  await vi.advanceTimersByTimeAsync(HOUR + 1);
  expect(t.load).toHaveBeenCalled();
  t.state = t.server = "claimed";
  await vi.advanceTimersByTimeAsync(24 * HOUR);
  expect(t.reloads).toEqual([]);
});

// Break: the line died, the page still shows "waiting", and a phone has paired meanwhile.
it("asks the server last of all: neither a phone it had not heard of nor silence lets it reload", async () => {
  const t = tab({ served: () => "bbbb" });
  t.server = "claimed";
  await vi.advanceTimersByTimeAsync(HOUR + AGAIN);
  expect(t.state).toBe("claimed");
  t.state = t.server = "waiting";
  t.answers = false;
  await vi.advanceTimersByTimeAsync(5 * HOUR);
  expect(t.reloads).toEqual([]);
  // A build passed over is not one tried.
  t.answers = true;
  await vi.advanceTimersByTimeAsync(HOUR + AGAIN);
  expect(t.reloads).toEqual(["bbbb"]);
});

// Break: during a release the old and the new version answer in turn, and the page reloads into the old one's 404s.
it("a release under way, where the two builds answer in turn, is waited out", async () => {
  let n = 0;
  let done = false;
  const t = tab({ served: () => (done || n++ % 2 === 0 ? "bbbb" : "aaaa") });
  await vi.advanceTimersByTimeAsync(200 * HOUR);
  expect(t.reloads).toEqual([]);
  done = true;
  await vi.advanceTimersByTimeAsync(HOUR + AGAIN);
  expect(t.reloads).toEqual(["bbbb"]);

  // Two builds that take turns, long enough for both looks, cause one reload each.
  const start = Date.now();
  const turns = tab({ served: () => (Math.floor((Date.now() - start) / (10 * HOUR)) % 2 ? "aaaa" : "bbbb") });
  await vi.advanceTimersByTimeAsync(200 * HOUR);
  expect(turns.reloads).toEqual(["bbbb", "aaaa"]);
});

/** Each file answers the first look and is gone at the second. */
const goneAtTheSecondLook = () => {
  const asked = new Set<string>();
  return { loads: async (path: string) => !asked.has(path) && !!asked.add(path) };
};

const FILES = [
  "/v/bbbb/css/screen.css",
  "/v/bbbb/js/screen-boot.js",
  "/js/vendor/uqr-1/uqr.js",
  "/v/bbbb/js/screen.js",
];

// Break: the network goes between the two pages, and the wall is dead until someone comes. `held`: the server is silent at
// the last ask, and every file the new page starts with has been asked for at both looks by then.
it.each<[string, Partial<Parameters<typeof tab>[0]>, string[]?]>([
  ["a tab that keeps nothing", { keeps: "nothing" }],
  ["a build with one file not there yet", but("screen-boot.js", async () => false)],
  ["a network that fails half way", but("uqr.js", () => Promise.reject(new TypeError("Failed to fetch")))],
  ["a file gone at the second look", goneAtTheSecondLook()],
  ["a network that is away", { served: () => null }],
  ["a page that is not bloop's", { served: () => "not a build" }],
  ["a server silent at the last ask", {}, FILES],
])("%s does not reload", async (_name, more, held) => {
  const t = tab({ served: () => "bbbb", ...more });
  t.answers = !held;
  await vi.advanceTimersByTimeAsync(held ? HOUR + AGAIN : 24 * HOUR);
  if (held) expect(t.load.mock.calls.flat()).toEqual([...held, ...held]);
  expect(t.reloads).toEqual([]);
});
