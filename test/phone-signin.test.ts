// A phone's claim and the screen it scanned (public/js/phone/claim.js), what every way to a new account says first, and
// what a log-out takes along, with the browser stubbed and each page load a fresh set of modules.
// Project `node`.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { SCREEN_STATE } from "../public/js/shared/session.js";

/** A browser module, loaded by URL: this project is type-checked without the DOM library. */
// biome-ignore lint/suspicious/noExplicitAny: the page modules are untyped here
const browser = (file: string): Promise<any> =>
  import(/* @vite-ignore */ new URL(`../public/js/${file}`, import.meta.url).href);

const kept = new Map<string, string>();
let sent: { path: string; key: string | null; body: string }[] = [];

const answer = (status: number, body: object) =>
  new Response(JSON.stringify(body), { status, headers: { "X-Bloop": "1", "Content-Type": "application/json" } });

beforeEach(() => {
  kept.clear();
  sent = [];
  vi.stubGlobal("addEventListener", () => {});
  vi.stubGlobal("history", { replaceState() {} });
  vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => kept.set(k, v),
    removeItem: (k: string) => kept.delete(k),
  });
});
afterEach(async () => {
  // The page's own lazy parts land while it still stands: one that came later would draw on a page that is gone.
  await vi.dynamicImportSettled();
  vi.unstubAllGlobals();
});

// Break: a phone's pick of the number is made for it.
it.each([
  ["demo claim on another device waits for the tap", "demo", "other.screen"],
  ["live claim on its own screen's tab waits for the tap", "live", "room.screen"],
])("PAIR-14 a %s", async (_name, mode, sid) => {
  kept.set("bloop.sid", sid);
  vi.stubGlobal("localStorage", globalThis.sessionStorage);
  const pairing = {
    room: { registered: false },
    match: null,
    choices: ["17", "42", "85"],
    mode,
    kind: "owner",
    dropMaxBytes: 1,
  };
  const answers: Record<string, object> = {
    "/api/claim": { ...pairing, pid: "room.phone" },
    "/api/pair/state": { ...pairing, state: "claimed", confirmed: false },
    [SCREEN_STATE]: { match: "42" },
    "/api/match": { view: {} },
  };
  vi.stubGlobal(
    "WebSocket",
    class {
      close() {}
    },
  );
  vi.stubGlobal("document", { addEventListener() {} });
  vi.stubGlobal("location", { search: "?c=ABCD", pathname: "/a" });
  const marks: unknown[] = [];
  vi.stubGlobal("fetch", async (path: string, init: { body?: string; headers?: Record<string, string> }) => {
    if (path === "/api/claim") marks.push(kept.get("bloop.claim"));
    sent.push({ path, key: init.headers?.Authorization ?? null, body: init.body ?? "" });
    return answer(200, answers[path] ?? {});
  });
  vi.resetModules();
  const { createClaim } = await browser("phone/claim.js");
  const { c } = await browser("phone/page.js");
  const listed: string[] = [];
  const failed: string[] = [];
  const page = { render() {}, fail: (code: string) => failed.push(code), setView() {} };
  await createClaim(page, { list: { listOwn: () => listed.push("asked") }, link() {} }).begin();
  await vi.waitFor(() => expect(listed).toEqual([]));
  c.channel.stop();
  // The tab's own claim is known from before it is sent, so Back before the answer finds it.
  expect([...marks, kept.get("bloop.claim")]).toEqual([sid.split(".")[0], "room.phone"]);
  const [, ...after] = sent;
  expect([after.map((s) => s.path), failed]).toEqual([[], []]);
});

/** Loads `file` with every element of the page a blank one, and the modules in `mocks` stood in for. */
async function blank(file: string, mocks: Record<string, object>) {
  const part = (): unknown =>
    new Proxy(() => {}, {
      get: (own, key) => (key in own ? Reflect.get(own, key) : key === Symbol.toPrimitive ? () => "" : part()),
      apply: () => undefined,
      set: () => true,
    });
  const document = {
    getElementById: part,
    createElement: part,
    createElementNS: part,
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const fonts = { ready: new Promise(() => {}) };
  vi.stubGlobal("document", { ...document, body: part(), documentElement: part(), fonts });
  vi.stubGlobal("window", { self: 1, top: 1 });
  // Nothing late: a timer that fired after the test would draw on a page that is gone.
  for (const timer of ["setInterval", "setTimeout"]) vi.stubGlobal(timer, () => 0);
  vi.stubGlobal("localStorage", globalThis.sessionStorage);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
    },
  );
  vi.resetModules();
  // The page asks for this by itself, and it may come after the test: it stays stood in for.
  vi.doMock("../public/js/core/remote-ui.js", () => ({ mount: () => () => {} }));
  for (const [path, stand] of Object.entries(mocks)) vi.doMock(`../public/js/${path}`, () => stand);
  try {
    return await browser(file);
  } finally {
    for (const path of Object.keys(mocks)) vi.doUnmock(`../public/js/${path}`);
  }
}

// Break: Approve's answer lands after End's and the running session comes back over Session Ended; or the answer to the
// right number is lost, and the push that says so leaves the phone on an empty list.
it("an answer older than the view on the page changes nothing, an equal or newer one draws", async () => {
  let setView: (view: object) => void = () => {};
  const listed: string[] = [];
  const none = () => {};
  await blank("phone.js", {
    "phone/claim.js": {
      createClaim: (page: { setView: typeof setView }) => {
        setView = page.setView;
        return { typed: () => false, scanned: () => false, begin: none };
      },
    },
    "phone/actions.js": {
      createActions: () => ({ renderActions: none, countDown: none, closeEnd: none, link: none, ending: () => false }),
    },
    "phone/drop.js": { createDrop: () => ({ allow: none }) },
    "phone/list.js": { createList: () => ({ holding: () => 0, listOwn: () => listed.push("asked") }) },
    // Never in, so the parts that load with a sheet never draw: this is about the view alone.
    "core/sheet.js": { styled: () => new Promise(none) },
  });
  const { c } = await browser("phone/page.js");
  const states = [
    ["claimed", 0, false],
    ["claimed", 1, true],
    ["choosing", 2, true],
    ["approved", 4, true],
    ["ended", 6, true],
    ["approved", 4, true],
    ["ended", 6, true],
  ].map(([state, v, confirmed]) => {
    const view = { state, v, confirmed, kind: "owner", mode: "live", items: [], staged: [], now: 0 };
    setView(view);
    return [c.view.state, c.view === view];
  });
  expect(listed).toEqual(["asked"]);
  expect(states).toEqual([
    ["claimed", true],
    ["claimed", true],
    ["choosing", true],
    ["approved", true],
    ["ended", true],
    ["ended", false],
    ["ended", true],
  ]);
});

// Break: the next code scanned on the page keeps what the one before it left: its files are never listed, its views are
// dropped as older than the old screen's, and what is added goes to the pairing that is over.
it("a code scanned after one that ran out starts afresh", async () => {
  const heard: [string, (e: object) => void][] = [];
  vi.stubGlobal("addEventListener", (type: string, run: (e: object) => void) => heard.push([type, run]));
  const reload = vi.fn();
  vi.stubGlobal("location", { search: "?c=ABC234", pathname: "/a", host: "x", origin: "https://x", reload });
  let push = (_view: object) => {};
  vi.stubGlobal(
    "WebSocket",
    class {
      onmessage = (_: { data: string }) => {};
      constructor() {
        const claimed = { state: "claimed", confirmed: true, kind: "owner", mode: "demo", now: 0 };
        push = (view) =>
          this.onmessage({
            data: JSON.stringify({ v: 1, t: "state", view: { ...claimed, items: [], staged: [], ...view } }),
          });
      }
      close() {}
    },
  );
  const asked: string[] = [];
  let claims = 0;
  let late = () => {};
  vi.stubGlobal("fetch", async (path: string, init: { headers?: Record<string, string> }) => {
    if (path === "/api/claim") {
      claims += 1;
      const room = { registered: false };
      return answer(200, { pid: `room.${claims}`, room, mode: "demo", kind: "owner", choices: null, dropMaxBytes: 1 });
    }
    const of = init.headers?.Authorization?.split(" ")[1] ?? "";
    asked.push(of);
    // The second pairing's list is still on its way when the third code is scanned.
    if (of === "room.2") await new Promise<void>((go) => (late = go));
    return answer(200, { items: [{ id: of, kind: "file", name: "a.pdf", type: "pdf" }] });
  });
  const none = () => {};
  let scan: (code: string) => void = none;
  const uploads: string[] = [];
  const drop = () => {
    const dataTransfer = { types: ["Files"], files: [{}] };
    for (const [type, run] of heard) if (type === "drop") run({ type, dataTransfer, preventDefault: none });
  };
  // The page asks for these as soon as it runs, which may be before blank() is back: they are stood in for by then.
  const lazy = {
    "phone/choose.js": { mount: async () => none },
    "phone/items.js": { mount: () => none },
    "core/drag.js": { hint: none },
    "core/add.js": { mount: ({ pid }: { pid: string }) => ({ choose: () => uploads.push(pid), stop: none }) },
  };
  for (const [path, stand] of Object.entries(lazy)) vi.doMock(`../public/js/${path}`, () => stand);
  onTestFinished(() => {
    for (const path of Object.keys(lazy)) vi.doUnmock(`../public/js/${path}`);
  });
  await blank("phone.js", {
    "phone/actions.js": {
      createActions: () => ({ renderActions: none, countDown: none, closeEnd: none, link: none, ending: () => false }),
    },
    "phone/ends.js": {
      draw: none,
      endCopy: () => null,
      offerScan: (_c: object, page: { scanned: typeof scan }) => {
        scan = page.scanned;
      },
    },
    "core/sheet.js": { styled: async () => {} },
  });
  const { c } = await browser("phone/page.js");

  await vi.waitFor(() => expect([c.files?.[0].id, scan === none]).toEqual(["room.1", false]));
  push({ v: 9 });
  drop();
  await vi.waitFor(() => expect(uploads).toEqual(["room.1"]));
  c.selected = ["room.1"];
  push({ v: 10, state: "waiting" });

  scan("DEF567");
  await vi.waitFor(() => expect(asked).toEqual(["room.1", "room.2"]));
  scan("GHJ234");
  await vi.waitFor(() => expect(c.files?.[0].id).toBe("room.3"));
  late();
  push({ v: 1 });
  drop();
  await vi.waitFor(() => expect(uploads).toEqual(["room.1", "room.3"]));
  await new Promise(setImmediate);
  expect([c.view?.v, c.selected, c.files?.[0].id]).toEqual([1, [], "room.3"]);
  // The network is back: one question to the one socket, however many codes this page has read.
  expect(heard.filter(([type]) => type === "online")).toHaveLength(1);

  // A demo's code where a member's library stands: the page starts over with the new pairing, or it lists that library.
  expect(reload).not.toHaveBeenCalled();
  c.reload = async () => {};
  scan("KLM567");
  await vi.waitFor(() => expect([reload.mock.calls.length, kept.get("bloop.pid")]).toEqual([1, "room.4"]));

  // What a guest's phone kept for its session is there while that runs, and goes with its end or with the next code.
  const end = vi.fn();
  Object.assign(c, { reload: undefined, sessionLibrary: { end } });
  kept.set("bloop.library", "{}");
  push({ v: 1 });
  expect([kept.has("bloop.library"), end.mock.calls.length]).toEqual([true, 0]);
  push({ v: 2, state: "ended" });
  expect([kept.has("bloop.library"), end.mock.calls.length]).toEqual([false, 1]);
  kept.set("bloop.library", "{}");
  scan("NPQ234");
  await vi.waitFor(() => expect([reload.mock.calls.length, kept.get("bloop.pid")]).toEqual([2, "room.5"]));
  expect(kept.has("bloop.library")).toBe(false);
});

// Break: Back from Approve Here leaves a number nobody can answer, or a reload cancels another tab's claim.
it.each([
  ["back from its own claim cancels it", "?mode=demo", "claimed", "room.phone", "/api/cancel"],
  ["back before the claim's answer opens a new screen", "?mode=demo", "claimed", "room", "/api/screen/end"],
  ["whose own claim is over keeps another phone's", "?mode=demo", "claimed", "room.old", null],
])("a screen's tab %s", async (_name, search, before, mark, by) => {
  let state = before;
  kept.set("bloop.sid", "room.screen");
  kept.set("bloop.pid", "room.phone");
  if (mark) kept.set("bloop.claim", mark);
  vi.stubGlobal("location", { search, pathname: "/s", host: "x" });
  vi.stubGlobal("getComputedStyle", () => ({ display: "block" }));
  const view = { mode: search ? "demo" : "live", items: [], now: 0 };
  const done: string[] = [];
  // The server's own rule: a pid cancels its own pairing alone, a sid's end whichever there is.
  vi.stubGlobal("fetch", async (path: string, init: { headers?: Record<string, string> }) => {
    if (path === "/api/cancel" && init.headers?.Authorization !== "Bearer room.phone")
      return answer(401, { type: "about:blank", status: 401, code: "pairing_invalid" });
    if (path === "/api/screens") return answer(201, { sid: "new.screen", view: { ...view, state: "waiting" } });
    if (path === SCREEN_STATE) return answer(200, { ...view, state });
    done.push(path);
    state = path === "/api/cancel" ? "waiting" : "ended";
    return answer(200, { ...view, state });
  });
  const none = () => {};
  const { createBoot } = await blank("screen-boot.js", {
    "core/channel.js": { openChannel: () => ({}), refusal: none },
    "screen-code.js": { wireCopy: none },
    "screen-paint.js": { keyNow: none },
    "screen-qr.js": { fitQr: none, watchRoom: none },
  });
  const { s } = await browser("screen-state.js");
  const stand = { warm: none, onView: none, render: none, forget: () => kept.clear() };
  createBoot({ viewer: stand, launcher: stand, residue: stand, paint: stand }).start();
  await vi.waitFor(() => expect(s.view).not.toBeNull());
  const fresh = by === "/api/screen/end";
  expect([done, s.view.state, s.sid]).toEqual([
    by ? [by] : [],
    by ? "waiting" : before,
    fresh ? "new.screen" : "room.screen",
  ]);
});

/** A stand-in element: what the sign-in pages touch. */
class Part {
  hidden = false;
  disabled = false;
  value = "";
  textContent = "";
  children: (Part | string)[] = [];
  attributes = new Map<string, string>();
  dataset: Record<string, string> = {};
  heard: Record<string, (e: unknown) => unknown> = {};
  classList = { add() {}, remove() {}, toggle() {} };
  addEventListener(type: string, listener: (e: unknown) => unknown) {
    const before = this.heard[type];
    this.heard[type] = before
      ? (e) => {
          before(e);
          return listener(e);
        }
      : listener;
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  append(...parts: (Part | string)[]) {
    this.children.push(...parts);
    for (const part of parts)
      if (part instanceof Part)
        part.remove = () => {
          this.children = this.children.filter((c) => c !== part);
        };
  }
  prepend(...parts: (Part | string)[]) {
    this.children.unshift(...parts);
  }
  replaceChildren(...parts: (Part | string)[]) {
    this.children = parts;
  }
  querySelector() {
    return null;
  }
  focus() {}
  remove() {}
  after() {}
  get id() {
    return this.attributes.get("id") ?? "";
  }
  get words(): string {
    return this.textContent + this.children.map((c) => (typeof c === "string" ? c : c.words)).join("");
  }
}

describe("the Terms line on every way to a new account", () => {
  /** A page of public/ with its own ids, and the ways off it answered; `code` is what the code step was given. */
  async function open(page: string, hash = "") {
    const html = readFileSync(`public/${page}.html`, "utf8");
    const parts = new Map<string, Part>();
    for (const [tag, id = ""] of html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*>/g)) {
      const part = Object.assign(new Part(), { hidden: / hidden[ >]/.test(tag) });
      parts.set(id, part);
    }
    // The later steps' head holds its icon, its title and its line.
    parts.get("head")?.append(...["mark", "title", "line"].map((id) => parts.get(id) as Part));
    const made: string[] = [];
    const code: { before?: Part; submit(digits: string): Promise<unknown> }[] = [];
    const cleared: string[] = [];
    const yes = (value: object) => async () => ({ ok: true, value });
    const makes = (way: string) => async () => {
      made.push(way);
      return { ok: true, value: {} };
    };
    vi.resetModules();
    vi.doMock("../public/js/auth/net.js", () => ({
      authConfig: yes({ signup: "open" }),
      lazyTurnstile: () => ({ warm() {}, token: async () => "t" }),
      requestCode: yes({ challengeId: "c", codes: "usual" }),
      peekInvite: yes({ hint: "a***@example.test" }),
      acceptInvite: yes({ challengeId: "c" }),
      me: async () => ({ ok: false }),
      verifyCode: makes("code"),
      verifyOidc: makes("provider"),
      verifyInvite: makes("invite"),
    }));
    vi.doMock("../public/js/auth/code-entry.js", () => ({
      codeStep: (given: (typeof code)[number]) => {
        code.push(given);
        return { node: new Part(), focus() {}, destroy() {} };
      },
    }));
    vi.doMock("../public/js/auth/offer.js", () => ({ offerPasskey() {} }));
    vi.doMock("../public/js/core/toast-place.js", () => ({ keepClear() {} }));
    vi.doMock("../public/js/auth/card.js", () => ({
      ready: undefined,
      settle() {},
      plates() {},
      keepClear() {},
      notice() {},
      swap() {},
      hold: (_: unknown, change: () => void) => change(),
    }));
    vi.doMock("../public/js/auth/arrange.js", () => ({ arrange() {} }));
    vi.doMock("../public/js/core/card-fit.js", () => ({ cardFit: () => () => {} }));
    vi.doMock("../public/js/core/mark.js", () => ({ floatMark() {} }));
    vi.doMock("../public/js/core/sheet.js", () => ({ styled: async () => {} }));
    vi.doMock("../public/js/core/message.js", () => ({ message() {} }));
    vi.doMock("../public/js/core/toast.js", () => ({ toast() {}, solved() {}, liftToast() {} }));
    vi.stubGlobal("navigator", { cookieEnabled: true });
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    vi.stubGlobal("location", { hash, search: "", pathname: `/${page}`, assign() {} });
    vi.stubGlobal("history", { replaceState: (_: unknown, __: string, to: string) => cleared.push(to) });
    vi.stubGlobal("document", {
      getElementById: (id: string) => parts.get(id) ?? null,
      createElement: () => new Part(),
      createElementNS: () => new Part(),
      body: new Part(),
    });
    await browser(`${page}.js`);
    const part = (id: string) => parts.get(id) as Part;
    const press = (id: string, type = "click") => part(id).heard[type]?.({ preventDefault() {} });
    const typed = async () => {
      await vi.waitFor(() => expect(code).toHaveLength(1));
      return code[0] as (typeof code)[number];
    };
    return { part, press, typed, made, cleared };
  }
  const LINE = /^By continuing you confirm you are 18 or over and accept the Terms and Privacy Notice$/;

  // Break: the line leaves the form, and the code step after it does not say it either.
  it("Sign Up says it on the form its code is asked from", async () => {
    const { part, press, typed, made } = await open("signin");
    press("email", "focus");
    press("tab-up");
    await vi.waitFor(() => expect(part("go").hidden).toBe(false), 10_000);
    expect([part("email-form").hidden, part("legal").hidden]).toEqual([false, false]);
    part("email").value = "someone@example.test";
    press("email-form", "submit");
    await (await typed()).submit("123456");
    expect(made).toEqual(["code"]);
  });

  // Break: the owner's key of a game on two phones outlives the log-out, whose way ends here.
  it("after a log-out the owner's own key goes", async () => {
    vi.stubGlobal("localStorage", (globalThis as unknown as { sessionStorage: object }).sessionStorage);
    kept.set("bloop.seat", JSON.stringify({ key: "game.key", code: "4K7Q9X", own: true }));
    // This page comes after a log-in that ran out too, and the game must outlive that.
    kept.set("bloop.module.f1", "{}");
    const { press } = await open("signin");
    press("email", "focus");
    press("tab-up");
    await vi.waitFor(() => expect(kept.has("bloop.seat")).toBe(false), 10_000);
    await browser("auth/login.js");
    expect([kept.has("bloop.seat"), kept.has("bloop.module.f1")]).toEqual([false, true]);
  });

  // Break: a new address that came by Log In becomes a member without having seen it.
  it("Log In, which may make an account too, says it over the code", async () => {
    const { part, press, typed, made } = await open("signin");
    expect(part("legal").hidden).toBe(true);
    part("email").value = "someone@example.test";
    press("email-form", "submit");
    const code = await typed();
    expect([code.before?.words, made]).toEqual([expect.stringMatching(LINE), []]);
    await code.submit("123456");
    expect(made).toEqual(["code"]);
  });

  // Break: the code step that needs no form before it, by a provider's way back or its address opened by hand, says nothing.
  it("the code after a provider says it, and a reload is the form again", async () => {
    const { typed, made, cleared } = await open("signin", "#oidc=google");
    const code = await typed();
    expect([code.before?.words, made]).toEqual([expect.stringMatching(LINE), []]);
    expect(cleared).toEqual(["/signin"]);
    await code.submit("123456");
    expect(made).toEqual(["provider"]);
  });

  // Break: an invite is accepted under no line. It stands under the card, so the button must say it too, or a screen reader
  // reaches Accept first and hears no terms.
  it("an invite says it before Accept is pressed", async () => {
    const { part, typed, made } = await open("invite", "#t=token");
    await vi.waitFor(() => expect(part("ground").children).toHaveLength(1));
    const [line] = part("ground").children as [Part];
    expect(line.words).toMatch(LINE);
    const [actions] = part("step").children as [Part];
    const accept = actions.children[0] as Part;
    expect([accept.getAttribute("aria-describedby"), line.id]).toEqual(["terms-line", "terms-line"]);
    accept.heard.click?.({});
    await (await typed()).submit("123456");
    expect(made).toEqual(["invite"]);
  });
});

// Break: the names on a wheel played in the library stay in a shared PC's browser for whoever opens it next.
it.each([
  ["account-session-out", "deleting"],
  ["account-signout-all", "active"],
])("%s takes the games kept in this browser along", async (button, status) => {
  const { presses, left } = await accountPage(status);
  await vi.waitFor(() => expect(presses.has(button)).toBe(true));
  const store = keptGames();
  await presses.get(button)?.();
  expect([Object.keys(store), left]).toEqual([["fm.sizes"], ["/signin"]]);
});

// Break: a Log Out the server never did takes a member's unsaved games and shows Log In, while they are still logged in.
it("a Log Out that failed leaves the page and the games, and says why; one that was out already goes on", async () => {
  const answers = [
    { ok: false, error: "service_down", status: 503 },
    { ok: false, error: "offline" },
  ];
  const { presses, left, said } = await accountPage("deleting", async () =>
    answers.length ? answers.shift() : { ok: false, error: "auth_required", status: 401 },
  );
  await vi.waitFor(() => expect(presses.has("account-session-out")).toBe(true));
  const store = keptGames();
  const press = () => presses.get("account-session-out")?.();
  await press();
  await press();
  expect([Object.keys(store).length, left, said.length]).toEqual([3, [], 2]);
  await press();
  expect([Object.keys(store), left, said.length]).toEqual([["fm.sizes"], ["/signin"], 2]);
});

/** A browser that holds two games of the library and something else. */
function keptGames() {
  const store = { "bloop.module.f1": "{}", "bloop.module.f2": "{}", "fm.sizes": "[]" };
  vi.stubGlobal(
    "localStorage",
    Object.defineProperty(store, "removeItem", { value: (key: never) => delete store[key] }),
  );
  return store;
}

/** The account page of a member in `status`: its parts, its buttons by name, where it went and what it said. */
async function accountPage(status: string, signOut: () => Promise<unknown> = async () => ({ ok: true, value: {} })) {
  const said: unknown[] = [];
  const parts = new Map(["view", "side", "back", "title"].map((id) => [id, new Part()]));
  const presses = new Map<string, () => Promise<unknown>>();
  const left: string[] = [];
  const yes = (value: unknown) => async () => ({ ok: true, value });
  vi.resetModules();
  vi.doMock("../public/js/auth/net.js", () => ({
    connections: yes({ connections: [], available: [] }),
    signOut,
    api: {
      get: async (path: string) => ({
        ok: true,
        value: path.startsWith("/api/me?")
          ? { signedIn: true, email: "someone@example.test", status, deleteAfter: 1 }
          : path === "/api/me/screens"
            ? { screens: [] }
            : path.endsWith("/sessions")
              ? [{}, {}]
              : [],
      }),
      post: yes({}),
    },
  }));
  vi.doMock("../public/js/auth/cards.js", () => ({
    action: (_label: string, feature: string, run: () => Promise<unknown>) => {
      presses.set(feature, run);
      return new Part();
    },
    listRow: (_label: string, feature: string, run: () => Promise<unknown>) => {
      presses.set(feature, run);
      return new Part();
    },
    card: () => new Part(),
    chip: () => new Part(),
    fault() {},
    gauge: () => new Part(),
    message() {},
    row: () => new Part(),
  }));
  vi.doMock("../public/js/auth/sections.js", () => ({ mountSections: () => ({ draw() {} }) }));
  vi.doMock("../public/js/core/toast.js", () => ({
    toast: (words: unknown) => said.push(words),
    solved() {},
    liftToast() {},
  }));
  vi.doMock("../public/js/core/webauthn.js", () => ({ available: async () => false }));
  vi.doMock("../public/js/core/ask.js", () => ({ ask: async () => ({}) }));
  vi.stubGlobal("location", { hash: "", pathname: "/account", search: "", replace: (to: string) => left.push(to) });
  vi.stubGlobal("document", {
    getElementById: (id: string) => parts.get(id) ?? null,
    createElement: () => new Part(),
    addEventListener() {},
  });
  await browser("account.js");
  return { parts, presses, left, said };
}
