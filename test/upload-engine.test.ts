// The client upload engine (public/js/core/upload.js) over a fake world: a server that answers the wire contract, XHRs
// the test answers part by part, and a clock the test moves. Project `node`: the engine has no DOM at import.
import { describe, expect, it, vi } from "vitest";
import { createUploader } from "../public/js/core/upload.js";

/** The file reads on their way, for the fingerprint: they run off the event loop, so no count of its turns sees them. */
const reads = new Set<Promise<ArrayBuffer>>();
const { arrayBuffer } = Blob.prototype;
Blob.prototype.arrayBuffer = function () {
  const read = arrayBuffer.call(this).finally(() => reads.delete(read));
  reads.add(read);
  return read;
};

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
  constructor(private world: World) {}
  open(_method: string, url: string) {
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  getResponseHeader(name: string) {
    return name.toLowerCase() === "x-bloop" ? "1" : null;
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
    // The server records a part as it is stored.
    this.world.done.add(this.n);
    this.responseText = JSON.stringify({ n: this.n, etag: `"e${this.n}"` });
    this.onload?.();
  }
  fail() {
    this.finished = true;
    this.onerror?.();
  }
}

const isCreate = (c: Call) => c.method === "POST" && /^\/api\/(uploads|stage)$/.test(c.path);

function makeWorld(o: { partBytes?: number; done?: number[]; root?: string } = {}) {
  const { root = "/api/uploads", partBytes = 20 } = o;
  const done = new Set(o.done ?? []);
  let bytes = 0;
  let now = 0;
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
  const urlsFor = (parts: number[]) => parts.map((n) => ({ n, url: `${root}/up1/parts/${n}` }));

  const server = ({ method, path, body }: Call): Response => {
    const total = Math.ceil(bytes / partBytes);
    if (method === "POST" && path === root) {
      const gaps = [...Array(total).keys()].map((i) => i + 1).filter((n) => !done.has(n));
      const answer = { uploadId: "up1", fileId: "f1", partBytes, parts: total, done: [...done], mode: "proxy" };
      return json(done.size ? 200 : 201, { ...answer, urls: urlsFor(gaps.slice(0, 8)) });
    }
    if (method === "POST" && path === `${root}/up1/urls`) return json(200, { urls: urlsFor(body.parts) });
    if (method === "POST" && path === `${root}/up1/complete`) {
      if (done.size !== total) return problem(400, "bad_request");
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
    /**
     * Lets the engine settle: macrotask turns until no file is being read, no module it asks for on first use (the name
     * rule, the error table) is loading and nothing new has happened for a few in a row, under a deadline.
     */
    async flush() {
      const deadline = Date.now() + 10_000;
      const mark = () => `${calls.length}/${world.puts.length}/${snaps.length}/${timers.length}`;
      for (let last = "", quiet = 0; (reads.size || quiet < 3) && Date.now() < deadline; ) {
        await Promise.all(reads);
        await vi.dynamicImportSettled();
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
async function begin(world: World, size: number, guest: { pid: string } | null = null, folder?: string) {
  const up = world.start(guest);
  const [id] = up.add([new File([new Uint8Array(size).fill(7)], "Lecture 5.pptx")], folder);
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
  it("creates, sends each part to its own path, and completes with no word of the parts", async () => {
    const world = makeWorld();
    await begin(world, 50);
    expect(world.puts.map((p) => p.url)).toEqual([
      "/api/uploads/up1/parts/1",
      "/api/uploads/up1/parts/2",
      "/api/uploads/up1/parts/3",
    ]);
    expect(world.calls.find(isCreate)?.body).toMatchObject({ name: "Lecture 5.pptx", bytes: 50 });
    expect(world.calls.find((c) => c.path.endsWith("/complete"))?.body).toEqual({});
    expect(fileOf(world)).toMatchObject({ state: "saved", fileId: "f1", fraction: 1 });
  });

  it("UP-09 waiting resumes on online, asks the server which parts it holds, and sends only the gaps", async () => {
    const world = makeWorld({ partBytes: 10 });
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

    // The same fingerprint resumes: the create answers the parts done and only the gaps are sent.
    const resumed = makeWorld({ done: [1, 2] });
    await begin(resumed, 50);
    expect([resumed.puts.map((p) => p.n), fileOf(resumed).state]).toEqual([[3], "saved"]);

    // Complete answering parts missing: the engine asks what the server holds and sends the gaps.
    const short = makeWorld({ partBytes: 25 });
    let first = true;
    short.intercept.push((c) => {
      if (!c.path.endsWith("/complete") || !first) return undefined;
      first = false;
      // The page counts part 2 as stored; the server does not hold it.
      short.done.delete(2);
      return undefined;
    });
    await begin(short, 50);
    expect(short.puts.filter((p) => p.n === 2)).toHaveLength(2);
    expect(fileOf(short).state).toBe("saved");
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

  it("DROP-09 guest mode runs create to complete over /api/stage, every request under the phone's Bearer", async () => {
    const partAuth = "Bearer pid-1";
    const world = makeWorld({ root: "/api/stage" });
    await begin(world, 50, { pid: "pid-1" });
    expect(paths(world, "POST")[0]).toBe("POST /api/stage");
    expect(world.calls.every((c) => c.path.startsWith("/api/stage"))).toBe(true);
    expect(world.calls.every((c) => c.headers.Authorization === "Bearer pid-1")).toBe(true);
    expect(world.puts.map((p) => p.headers.Authorization)).toEqual([partAuth, partAuth, partAuth]);
    expect(fileOf(world)).toMatchObject({ state: "saved", fileId: "f1" });
  });

  describe("UP-17 a file the owner already has saved", () => {
    const duplicateFirst = async () => {
      const world = makeWorld();
      world.intercept.push((c) =>
        isCreate(c) && !c.body.allowDuplicate
          ? world.json(200, { duplicate: { fileId: "f0", name: "Lecture 5.pptx" } })
          : undefined,
      );
      return { world, ...(await begin(world, 50, null, "fo1")) };
    };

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

    it("never sends a part anywhere but its own path", async () => {
      const world = makeWorld({ partBytes: 100 });
      const evil = [{ n: 1, url: "https://evil.test/steal" }];
      world.intercept.push((c) => (c.path === "/api/uploads/up1/urls" ? world.json(200, { urls: evil }) : undefined));
      answer(world, { partBytes: 100, parts: 1, urls: evil });
      await begin(world, 50);
      expect(world.puts.every((p) => !p.url.includes("evil"))).toBe(true);
      expect(fileOf(world).state).toBe("refused");
    });
  });

  describe("cancel", () => {
    it("cuts the part on the wire and closes the upload on the server", async () => {
      const world = makeWorld({ partBytes: 100 });
      world.onPut = () => {};
      const { up, id } = await begin(world, 50);
      up.cancel(id);
      await world.flush();
      expect(world.puts[0]?.aborted).toBe(true);
      expect([paths(world, "DELETE"), fileOf(world).state]).toEqual([["DELETE /api/uploads/up1"], "canceled"]);

      // A create that was still on the wire is closed too.
      const late = makeWorld();
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const real = late.deps.fetch;
      late.deps.fetch = async (path: string, init: RequestInit = {}) => {
        if (path === "/api/uploads" && init.method === "POST") await held;
        return real(path, init);
      };
      const second = await begin(late, 50);
      expect(fileOf(late).state).toBe("starting");
      second.up.cancel(second.id);
      release();
      await late.flush();
      expect([paths(late, "DELETE"), late.puts]).toEqual([["DELETE /api/uploads/up1"], []]);
    });
  });
});
