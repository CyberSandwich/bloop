// The client upload engine (public/js/core/upload.js) over a fake world: a server that answers the wire contract, XHRs
// the test answers part by part, and a clock the test moves. Project `node`: the engine has no DOM at import.
import { describe, expect, it, vi } from "vitest";
import { createUploader } from "../public/js/core/upload.js";

// The engine imports the name rule on first use, off any queue a flush can watch: loaded here, it is already there.
await import("../public/js/shared/file-name.js");

// biome-ignore lint/suspicious/noExplicitAny: bodies are read by field and differ per route
type Json = any;
type Call = { method: string; path: string; body: Json; headers: Record<string, string> };
type World = ReturnType<typeof makeWorld>;

/** One part on the wire: the test answers it. */
class Put {
  aborted = false;
  finished = false;
  headers: Record<string, string> = {};
  url = "";
  status = 0;
  responseText = "";
  upload = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  private etag: string | null = null;
  constructor(private world: World) {}
  open(_method: string, url: string) {
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  getResponseHeader(name: string) {
    const lower = name.toLowerCase();
    return lower === "etag" ? this.etag : lower === "x-bloop" ? "1" : null;
  }
  send() {
    this.world.puts.push(this);
    this.world.onPut(this);
  }
  abort() {
    this.aborted = this.finished = true;
    this.onabort?.();
  }
  get n() {
    return Number(/(\d+)(?:\?.*)?$/.exec(this.url)?.[1]);
  }
  ok() {
    this.finished = true;
    this.status = 200;
    // A part sent through bloop is recorded by the server as it is stored; a direct one is confirmed by the page.
    if (this.url.startsWith("/api/")) {
      this.world.done.add(this.n);
      this.responseText = JSON.stringify({ n: this.n, etag: `"e${this.n}"` });
    } else this.etag = `"e${this.n}"`;
    this.onload?.();
  }
  fail() {
    this.finished = true;
    this.onerror?.();
  }
}

const isCreate = (c: Call) => c.method === "POST" && /^\/api\/(uploads|stage)$/.test(c.path);

function makeWorld(o: { mode?: "direct" | "proxy"; partBytes?: number; done?: number[]; root?: string } = {}) {
  const { root = "/api/uploads", partBytes = 20, mode = "direct" } = o;
  const done = new Set(o.done ?? []);
  let bytes = 0;
  let now = 0;
  let mints = 0;
  let keys = 0;
  const timers: { at: number; fn: () => void }[] = [];
  const calls: Call[] = [];
  const snaps: Json[] = [];
  const listeners = new Map<string, Set<() => void>>();
  const intercept: ((c: Call) => Response | undefined)[] = [];
  const events = {
    addEventListener: (type: string, fn: () => void) => listeners.set(type, (listeners.get(type) ?? new Set()).add(fn)),
    removeEventListener: (type: string, fn: () => void) => listeners.get(type)?.delete(fn),
  };

  const json = (status: number, body: unknown) =>
    new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "X-Bloop": "1" } });
  const problem = (status: number, code: string) => json(status, { type: "about:blank", status, code });
  const urlsFor = (parts: number[]) =>
    parts.map((n) => ({
      n,
      url:
        mode === "proxy"
          ? `${root}/up1/parts/${n}`
          : `https://acct.eu.r2.cloudflarestorage.com/up1/${n}?sig=${++mints}`,
    }));

  const server = ({ method, path, body }: Call): Response => {
    const total = Math.ceil(bytes / partBytes);
    if (method === "POST" && path === root) {
      const gaps = [...Array(total).keys()].map((i) => i + 1).filter((n) => !done.has(n));
      const answer = { uploadId: "up1", fileId: "f1", partBytes, parts: total, done: [...done], mode, ttlMs: 300000 };
      return json(done.size ? 200 : 201, { ...answer, urls: urlsFor(gaps.slice(0, 8)) });
    }
    if (method === "POST" && path === `${root}/up1/urls`)
      return json(200, { urls: urlsFor(body.parts), ttlMs: 300000 });
    const part = new RegExp(`^${root}/up1/parts/(\\d+)/done$`).exec(path);
    if (method === "POST" && part) {
      done.add(Number(part[1]));
      return json(200, { n: Number(part[1]), confirmed: done.size, total: 0 });
    }
    if (method === "POST" && path === `${root}/up1/complete`) {
      // {} or {n, etag, bytes}, and the one part that rides is the last, with every other part done; onClash may join either.
      const rider = body?.n ? Number(body.n) : 0;
      if (!((rider === 0 || rider === total) && done.size + (rider ? 1 : 0) === total))
        return problem(400, "invalid_body");
      return json(200, { state: "ready", file: { id: "f1", status: "ready" } });
    }
    if (method === "GET" && path === `${root}/up1`) return json(200, { id: "up1", state: "open", done: [...done] });
    if (method === "DELETE" && path === `${root}/up1`) return json(204, null);
    return problem(404, "not_found");
  };

  const world = {
    done,
    calls,
    snaps,
    puts: [] as Put[],
    intercept,
    json,
    problem,
    win: {
      ...events,
      location: { origin: "https://bloop.test" },
      fire: (type: string) => {
        for (const f of listeners.get(type) ?? []) f();
      },
    },
    /** What the page does with a part the moment it is sent. The default answers it. */
    onPut: (p: Put) => p.ok(),
    deps: {
      fetch: async (path: string, init: RequestInit = {}) => {
        const call: Call = {
          method: init.method ?? "GET",
          path,
          body: init.body ? JSON.parse(String(init.body)) : undefined,
          headers: { ...(init.headers as Record<string, string>) },
        };
        calls.push(call);
        if (isCreate(call)) bytes = call.body.bytes;
        for (const handler of intercept) {
          const out = handler(call);
          if (out) return out;
        }
        return server(call);
      },
      xhr: () => new Put(world as unknown as World),
      now: () => now,
      setTimeout: (fn: () => void, ms: number) => {
        const t = { at: now + ms, fn };
        timers.push(t);
        return t;
      },
      clearTimeout: (t: unknown) => {
        const i = timers.indexOf(t as (typeof timers)[number]);
        if (i >= 0) timers.splice(i, 1);
      },
      uuid: () => `key-${++keys}`,
      subtle: { digest: async () => new Uint8Array(32).buffer },
      win: undefined as unknown,
      doc: { ...events, visibilityState: "visible" },
      vibrate: () => 0,
    },
    /** Lets the engine settle: macrotask turns until nothing new has happened for a few in a row, under a deadline. */
    async flush() {
      const deadline = Date.now() + 2000;
      const mark = () => `${calls.length}/${world.puts.length}/${snaps.length}/${timers.length}`;
      for (let last = "", quiet = 0; quiet < 3 && Date.now() < deadline; ) {
        await new Promise((resolve) => setImmediate(resolve));
        const seen = mark();
        quiet = seen === last ? quiet + 1 : 0;
        last = seen;
      }
    },
    /** Moves the engine's clock, running each timer in its turn. */
    async advance(ms: number) {
      const target = now + ms;
      await world.flush();
      for (;;) {
        const next = timers.filter((t) => t.at <= target).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        timers.splice(timers.indexOf(next), 1);
        now = Math.max(now, next.at);
        next.fn();
        await world.flush();
      }
      now = target;
      await world.flush();
    },
    start(guest: { pid: string } | null = null) {
      return createUploader({
        onChange: (batch: unknown) => snaps.push(structuredClone(batch)),
        deps: world.deps as never,
        guest,
      });
    },
  };
  world.deps.win = world.win;
  return world;
}

/** Starts one file of `size` bytes and lets the create and the first parts go out. */
async function begin(world: World, size: number, guest: { pid: string } | null = null) {
  const up = world.start(guest);
  const [id] = up.add([new File([new Uint8Array(size).fill(7)], "Lecture 5.pptx")]);
  await world.flush();
  return { up, id: id as number };
}
const fileOf = (world: World): Json => world.snaps.at(-1).files[0];
const paths = (world: World, method: string) =>
  world.calls.filter((c) => c.method === method).map((c) => `${c.method} ${c.path}`);
const sentAfter = (world: World, from: number) =>
  world.puts
    .slice(from)
    .map((p) => p.n)
    .sort();

describe("the upload engine", () => {
  it("creates, sends each part, confirms all but the last, and completes with the last part riding on it", async () => {
    const world = makeWorld();
    await begin(world, 50);
    expect(world.puts.map((p) => p.url)).toEqual([
      "https://acct.eu.r2.cloudflarestorage.com/up1/1?sig=1",
      "https://acct.eu.r2.cloudflarestorage.com/up1/2?sig=2",
      "https://acct.eu.r2.cloudflarestorage.com/up1/3?sig=3",
    ]);
    expect(world.calls.find(isCreate)?.body).toMatchObject({ name: "Lecture 5.pptx", bytes: 50 });
    expect(world.calls.filter((c) => c.path.endsWith("/done")).map((c) => c.body)).toEqual([
      { etag: '"e1"', bytes: 20 },
      { etag: '"e2"', bytes: 20 },
    ]);
    expect(world.calls.find((c) => c.path.endsWith("/complete"))?.body).toEqual({ n: 3, etag: '"e3"', bytes: 10 });
    expect(fileOf(world)).toMatchObject({ state: "saved", fileId: "f1", fraction: 1 });
  });

  it("UP-09 the same fingerprint resumes: the create answers the parts done and only the gaps are sent", async () => {
    const world = makeWorld({ done: [1, 2] });
    await begin(world, 50);
    expect([world.puts.map((p) => p.n), fileOf(world).state]).toEqual([[3], "saved"]);
  });

  it("UP-09 waiting resumes on online, asks the server which parts it holds, and sends only the gaps", async () => {
    const world = makeWorld({ mode: "proxy", partBytes: 10 });
    let offline = true;
    world.onPut = (p) => (offline && p.n !== 1 ? p.fail() : p.ok());
    await begin(world, 30);
    await world.advance(13_000);
    expect(fileOf(world).state).toBe("waiting");
    world.done.add(2);
    const sent = world.puts.length;
    offline = false;
    world.win.fire("online");
    await world.flush();
    expect(paths(world, "GET")).toContain("GET /api/uploads/up1");
    expect([sentAfter(world, sent), fileOf(world).state]).toEqual([[3], "saved"]);
  });

  it("UP-09 after a reload the open upload is a paused row under its file id, and the same file resumes it in place", async () => {
    const world = makeWorld({ done: [1, 2] });
    world.intercept.push((c) =>
      c.method === "GET" && c.path === "/api/uploads"
        ? world.json(200, { uploads: [{ id: "up1", fileId: "f1", name: "Lecture 5.pptx", bytes: 50 }] })
        : undefined,
    );
    const up = world.start();
    await world.flush();
    expect(fileOf(world)).toMatchObject({ state: "paused", fileId: "f1" });
    const [paused] = world.snaps.at(-1).files;
    void up.resume(paused.id, new File([new Uint8Array(50).fill(7)], "Lecture 5.pptx"));
    await world.flush();
    expect([world.snaps.at(-1).files.length, fileOf(world).state, world.puts.map((p) => p.n)]).toEqual([
      1,
      "saved",
      [3],
    ]);
  });

  it.each([
    ["a file the person chose to Replace says so on complete", true, "replace"],
    ["any other file does not", false, undefined],
  ])("%s", async (_, replace, sent) => {
    const world = makeWorld();
    const file = new File([new Uint8Array(10)], "a.pptx");
    world.start().add([file], undefined, replace ? new Set([file]) : undefined);
    await world.flush();
    const [complete] = world.calls.filter((c) => c.path.endsWith("/complete"));
    expect([complete?.body?.onClash, fileOf(world).state]).toEqual([sent, "saved"]);
  });

  it("UP-09 complete answering parts missing makes the engine forget the rider and send the gaps", async () => {
    const world = makeWorld({ partBytes: 25 });
    let first = true;
    world.intercept.push((c) => {
      if (!c.path.endsWith("/complete") || !first) return undefined;
      first = false;
      return world.problem(400, "bad_request");
    });
    world.onPut = () => {};
    await begin(world, 50);
    world.puts[0]?.ok();
    await world.flush();
    // Part 2 rode on the first complete, which the server did not count: it is sent again.
    world.onPut = (p) => p.ok();
    world.puts[1]?.ok();
    await world.flush();
    expect(world.puts.filter((p) => p.n === 2)).toHaveLength(2);
    expect(fileOf(world).state).toBe("saved");
  });

  it.each([
    ["proxy", "Bearer pid-1"],
    ["direct", undefined],
  ] as const)(
    "DROP-09 guest mode (%s parts) runs create to complete over /api/stage, every bloop request under the phone's Bearer and no storage-host part",
    async (mode, partAuth) => {
      const world = makeWorld({ mode, root: "/api/stage" });
      await begin(world, 50, { pid: "pid-1" });
      expect(paths(world, "POST")[0]).toBe("POST /api/stage");
      expect(world.calls.every((c) => c.path.startsWith("/api/stage"))).toBe(true);
      expect(world.calls.every((c) => c.headers.Authorization === "Bearer pid-1")).toBe(true);
      expect(world.puts.map((p) => p.headers.Authorization)).toEqual([partAuth, partAuth, partAuth]);
      expect(fileOf(world)).toMatchObject({ state: "saved", fileId: "f1" });
    },
  );

  // Break: the engine drops the complete answer's `library`, so the phone never learns the file was kept (no toast).
  it("DROP-09 a guest complete's `library` answer reaches the file's snapshot", async () => {
    const world = makeWorld({ root: "/api/stage" });
    world.intercept.push((c) =>
      c.path.endsWith("/complete")
        ? world.json(200, { state: "ready", file: { id: "f1", status: "ready" }, library: "saved" })
        : undefined,
    );
    await begin(world, 50, { pid: "pid-1" });
    expect(fileOf(world)).toMatchObject({ state: "saved", library: "saved" });
  });

  it("UP-10 a file's time left is its own: the file near its end reads seconds while the batch behind it reads hours", async () => {
    const world = makeWorld({ mode: "proxy" });
    world.onPut = () => {};
    world.start().add([new File([new Uint8Array(200)], "Near.pptx"), new File([new Uint8Array(600_000)], "Far.pptx")]);
    await world.flush();
    for (let i = 0; i < 8; i++) {
      world.puts.find((p) => !p.finished)?.ok();
      await world.advance(1000);
    }
    const batch = world.snaps.at(-1);
    expect(batch.files[0].state).toBe("uploading");
    expect(batch.files[0].etaMs).toBeLessThan(5000);
    expect(batch.etaMs).toBeGreaterThan(3_600_000);
  });

  it("UP-16 Pause cuts what is on the wire and holds the file, the upload stays open, and Resume sends only the gaps", async () => {
    const world = makeWorld({ mode: "proxy", partBytes: 20 });
    world.onPut = () => {};
    const { up, id } = await begin(world, 100);
    world.puts[0]?.ok();
    await world.flush();
    up.pauseUpload(id);
    await world.flush();
    const sent = world.puts.length;
    expect(world.puts.slice(1).every((p) => p.aborted)).toBe(true);
    expect(fileOf(world).state).toBe("user-paused");
    await world.advance(60_000);
    expect([world.puts.length, paths(world, "DELETE")]).toEqual([sent, []]);
    world.onPut = (p) => p.ok();
    up.resumeUpload(id);
    await world.flush();
    expect([sentAfter(world, sent), fileOf(world).state]).toEqual([[2, 3, 4, 5], "saved"]);
  });

  describe("UP-17 a file the owner already has saved", () => {
    const duplicateFirst = async () => {
      const world = makeWorld();
      world.intercept.push((c) =>
        isCreate(c) && !c.body.allowDuplicate
          ? world.json(200, { duplicate: { fileId: "f0", name: "Lecture 5.pptx" } })
          : undefined,
      );
      return { world, ...(await begin(world, 50)) };
    };

    it("is told as a duplicate with nothing sent, and Keep Both asks for a second file and saves it", async () => {
      const { world, up, id } = await duplicateFirst();
      expect(fileOf(world)).toMatchObject({ state: "duplicate", fileId: "f0" });
      expect([world.puts, world.snaps.at(-1).active]).toEqual([[], false]);
      up.keepBoth(id);
      await world.flush();
      expect(world.calls.filter(isCreate).map((c) => c.body.allowDuplicate)).toEqual([undefined, true]);
      expect(fileOf(world)).toMatchObject({ state: "saved", fileId: "f1" });
    });

    it("Skip ends the file as skipped and sends nothing", async () => {
      const { world, up, id } = await duplicateFirst();
      up.skip(id);
      await world.flush();
      expect([fileOf(world).state, world.puts]).toEqual(["skipped", []]);
    });
  });

  it("UP-09 the fingerprint is the resume key: the same for the same bytes, different for a same-size edit at a part boundary", async () => {
    const MIB = 1024 * 1024;
    /** The fingerprint the create carries for a 12 MiB file with one byte changed at `edit`, if any. */
    const fingerprintOf = async (edit?: number) => {
      const world = makeWorld({ partBytes: 5 * MIB });
      world.deps.subtle = globalThis.crypto.subtle as never;
      const bytes = new Uint8Array(12 * MIB);
      if (edit !== undefined) bytes[edit] = 1;
      world.start().add([new File([bytes], "Lecture 5.pptx")]);
      // Reading and hashing 12 MiB takes as long as the machine takes, not a count of flushes.
      await vi.waitFor(() => expect(world.calls.some(isCreate)).toBe(true), { timeout: 20_000, interval: 20 });
      return world.calls.find(isCreate)?.body.fingerprint as string;
    };
    const [plain, again, edited] = [await fingerprintOf(), await fingerprintOf(), await fingerprintOf(5 * MIB + 100)];
    expect(plain).toMatch(/^[0-9a-f]{64}$/);
    expect(again).toBe(plain);
    expect(edited).not.toBe(plain);
  });

  describe("a create answer the engine does not trust", () => {
    const answer = (world: World, body: Json) =>
      world.intercept.push((c) =>
        isCreate(c) ? world.json(201, { uploadId: "up1", done: [], urls: [], ...body }) : undefined,
      );

    it.each([
      ["the part size makes a huge plan", 450_000_000, { partBytes: 1, parts: 450_000_000 }],
      ["the parts do not match the size", 50, { partBytes: 20, parts: 7 }],
    ])("is refused, with nothing sent, when %s", async (_name, size, plan) => {
      const world = makeWorld();
      answer(world, { ...plan, mode: "direct" });
      await begin(world, size);
      expect([fileOf(world).state, fileOf(world).error, world.puts]).toEqual(["refused", "service_down", []]);
    });

    it("never sends a part to a URL that is not https: the part mints its own", async () => {
      const world = makeWorld({ partBytes: 100 });
      answer(world, { partBytes: 100, parts: 1, mode: "direct", urls: [{ n: 1, url: "http://r2.test/up1/1" }] });
      await begin(world, 50);
      expect(world.puts.map((p) => p.url)).toEqual(["https://acct.eu.r2.cloudflarestorage.com/up1/1?sig=1"]);
    });

    it("never sends a proxy part anywhere but its own path", async () => {
      const world = makeWorld({ mode: "proxy", partBytes: 100 });
      const evil = [{ n: 1, url: "https://evil.test/steal" }];
      world.intercept.push((c) => (c.path === "/api/uploads/up1/urls" ? world.json(200, { urls: evil }) : undefined));
      answer(world, { partBytes: 100, parts: 1, mode: "proxy", urls: evil });
      await begin(world, 50);
      expect(world.puts.every((p) => !p.url.includes("evil"))).toBe(true);
      expect(fileOf(world).state).toBe("refused");
    });
  });

  describe("cancel", () => {
    it("cuts the part on the wire and closes the upload on the server", async () => {
      const world = makeWorld({ mode: "proxy", partBytes: 100 });
      world.onPut = () => {};
      const { up, id } = await begin(world, 50);
      up.cancel(id);
      await world.flush();
      expect(world.puts[0]?.aborted).toBe(true);
      expect([paths(world, "DELETE"), fileOf(world).state]).toEqual([["DELETE /api/uploads/up1"], "canceled"]);
    });

    it("closes an upload whose create was still on the wire", async () => {
      const world = makeWorld();
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const real = world.deps.fetch;
      world.deps.fetch = async (path: string, init: RequestInit = {}) => {
        if (path === "/api/uploads" && init.method === "POST") await held;
        return real(path, init);
      };
      const { up, id } = await begin(world, 50);
      expect(fileOf(world).state).toBe("starting");
      up.cancel(id);
      release();
      await world.flush();
      expect([paths(world, "DELETE"), world.puts]).toEqual([["DELETE /api/uploads/up1"], []]);
    });

    it("retries the close once when the server could not take it", async () => {
      const world = makeWorld({ mode: "proxy", partBytes: 100 });
      world.onPut = () => {};
      let tries = 0;
      world.intercept.push((c) =>
        c.method === "DELETE" && tries++ === 0 ? world.problem(503, "service_busy") : undefined,
      );
      const { up, id } = await begin(world, 50);
      up.cancel(id);
      await world.flush();
      expect(paths(world, "DELETE")).toHaveLength(1);
      await world.advance(1000);
      expect(paths(world, "DELETE")).toHaveLength(2);
    });
  });
});
