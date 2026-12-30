// A signed-out phone's way through sign-in and back to the screen it scanned (public/js/phone/claim.js, core/early.js),
// and what every way to a new account says first, with the browser stubbed and each page load a fresh set of modules.
// Project `node`.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { safeNext } from "../src/worker/auth/signin.ts";

/** A browser module, loaded by URL: this project is type-checked without the DOM library. */
// biome-ignore lint/suspicious/noExplicitAny: the page modules are untyped here
const browser = (file: string): Promise<any> =>
  import(/* @vite-ignore */ new URL(`../public/js/${file}`, import.meta.url).href);

const kept = new Map<string, string>();
let sent: { path: string; key: string | null; body: string }[] = [];
let went: string[] = [];
let tap: (e: unknown) => void = () => {};
let source = "library";
let launchMode = "open";

class Element {
  constructor(private readonly action: string) {}
  closest() {
    return { getAttribute: () => this.action };
  }
}

const answer = (status: number, body: object) =>
  new Response(JSON.stringify(body), { status, headers: { "X-Bloop": "1", "Content-Type": "application/json" } });

/** One load of /a: what the page shows once its first move is done. */
async function load(search: string) {
  vi.resetModules();
  vi.stubGlobal("location", { search, pathname: "/a", assign: (to: string) => went.push(to) });
  const { createClaim } = await browser("phone/claim.js");
  const { c } = await browser("phone/page.js");
  const shown: string[] = [];
  const claim = createClaim(
    {
      render: () => shown.push(c.words?.(c.error)?.title ?? c.error),
      fail: (code: string) => shown.push(code),
      setView() {},
    },
    { list: { listOwn() {} }, link() {} },
  );
  claim.begin();
  await vi.waitFor(() => expect(shown.length).toBeGreaterThan(0));
  return shown;
}

beforeEach(() => {
  kept.clear();
  sent = [];
  went = [];
  source = "library";
  launchMode = "open";
  vi.stubGlobal("Element", Element);
  vi.stubGlobal("addEventListener", () => {});
  vi.stubGlobal("history", { replaceState() {} });
  vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => kept.set(k, v),
    removeItem: (k: string) => kept.delete(k),
  });
  vi.stubGlobal("document", {
    getElementById: () => ({ addEventListener: (_: string, listener: typeof tap) => (tap = listener) }),
  });
  vi.stubGlobal("fetch", async (path: string, init: { headers?: Record<string, string>; body?: string } = {}) => {
    sent.push({ path, key: init.headers?.["Idempotency-Key"] ?? null, body: init.body ?? "" });
    if (path === "/api/me") return answer(200, { source, signedIn: false, launchMode });
    return answer(401, { type: "about:blank", status: 401, code: "auth_required" });
  });
});
afterEach(() => vi.unstubAllGlobals());

const claims = () => sent.filter((s) => s.path === "/api/claim");
const logIn = () => tap({ target: new Element("signin") });

describe("a signed-out owner who scanned a code", () => {
  it.each([
    ["open", "Early Access Only"],
    ["preview", "You're Not Logged In"],
  ])("in %s, logs in on bloop's own page and claims the same code again on the way back", async (mode, title) => {
    launchMode = mode;
    expect(await load("?c=ABCD")).toContain(title);
    logIn();
    expect(went).toEqual(["/signin?next=/a"]);
    // Where the sign-in then lands the tab.
    expect(safeNext("/a")).toBe("/a");
    const [first] = claims();
    await load("");
    expect(claims()[1]).toEqual(first);
  });

  // Break: the phone claims as a guest before its owner chose to.
  it("in preview, is a guest only after Send One File", async () => {
    launchMode = "preview";
    await load("?c=ABCD");
    const kinds = () => claims().map((s) => JSON.parse(s.body).kind);
    expect(kinds()).toEqual(["owner"]);
    tap({ target: new Element("guest") });
    expect(kinds()).toEqual(["owner", "guest"]);
  });

  it("with the OneDrive source, connects the drive instead", async () => {
    source = "graph";
    await load("?c=ABCD");
    logIn();
    expect(went).toEqual(["/auth/start"]);
  });

  it("who took over five minutes is told to scan again, and nothing is claimed", async () => {
    await load("?c=ABCD");
    logIn();
    vi.useFakeTimers({ now: Date.now() + 300_001, toFake: ["Date"] });
    const shown = await load("");
    vi.useRealTimers();
    expect(shown).toContain("Scan the Screen Again");
    // It is the expired code's dead end, face and way on.
    const { c } = await browser("phone/page.js");
    expect(c.words("rescan")).toMatchObject({ face: ["clock", "warning"], actions: [{ id: "code" }] });
    expect(claims()).toHaveLength(1);
  });
});

// Break: the tab that is its own demo screen waits at three numbers it cannot compare, or a phone's pick is made for it.
const PICKS = ["/api/screen/state", "/api/match"];
it.each([
  ["demo claim on its own screen's tab picks the number read there", "demo", "room.screen", "?c=ABCD", PICKS],
  ["demo claim on another device waits for the tap", "demo", "other.screen", "?c=ABCD", []],
  ["demo tab reloaded before the pick picks it", "demo", "room.screen", "", PICKS],
  ["demo pairing in a second tab waits for the tap", "demo", null, "", []],
  ["live claim on its own screen's tab waits for the tap", "live", "room.screen", "?c=ABCD", []],
])("PAIR-14 a %s", async (_name, mode, sid, search, calls) => {
  if (sid) kept.set("bloop.sid", sid);
  if (!search) kept.set("bloop.pid", "room.phone");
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
    "/api/screen/state": { match: "42" },
    "/api/match": { view: {} },
  };
  vi.stubGlobal(
    "WebSocket",
    class {
      close() {}
    },
  );
  vi.stubGlobal("document", { addEventListener() {} });
  vi.stubGlobal("location", { search, pathname: "/a" });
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
  await createClaim(page, { list: { listOwn: (kind: string) => listed.push(kind) }, link() {} }).begin();
  await vi.waitFor(() => expect(listed).toEqual(calls.length ? ["owner"] : []));
  c.channel.stop();
  // The tab's own claim is known from before it is sent, so Back before the answer finds it.
  if (search) expect([...marks, kept.get("bloop.claim")]).toEqual([sid?.split(".")[0], "room.phone"]);
  const [, ...after] = sent;
  expect([after.map((s) => s.path), failed]).toEqual([calls, []]);
  if (calls.length)
    expect(after).toMatchObject([
      { key: `Bearer ${sid}` },
      { key: "Bearer room.phone", body: JSON.stringify({ choice: "42" }) },
    ]);
});

// Break: a claim that landed unheard, then a Try Again that is refused: Back leaves its number on the tab's screen.
it.each([
  ["refused", [429], undefined],
  ["unanswered, then refused", [0, 429], "room"],
])("a claim %s: the tab's screen knows whose claim may stand", async (_name, statuses, mark) => {
  kept.set("bloop.sid", "room.screen");
  vi.stubGlobal("location", { search: "?c=ABCD", pathname: "/a" });
  const left = [...statuses];
  vi.stubGlobal("fetch", async () => {
    const status = left.shift();
    if (!status) throw new TypeError("offline");
    return answer(status, { type: "about:blank", status, code: "rate_limited" });
  });
  vi.resetModules();
  const { createClaim } = await browser("phone/claim.js");
  const failed: string[] = [];
  const page = {
    render() {},
    setView() {},
    fail(code: string, retry: () => void) {
      failed.push(code);
      if (left.length) retry();
    },
  };
  void createClaim(page, { list: { listOwn() {} }, link() {} }).begin();
  await vi.waitFor(() => expect(failed).toHaveLength(statuses.length));
  expect(kept.get("bloop.claim")).toBe(mark);
});

/** Loads `file` with every element of the page a blank one, and the modules in `mocks` stood in for. */
async function blank(file: string, mocks: Record<string, object>) {
  const part = (): unknown =>
    new Proxy(() => {}, {
      get: (own, key) => (key in own ? Reflect.get(own, key) : key === Symbol.toPrimitive ? () => "" : part()),
      apply: () => undefined,
      set: () => true,
    });
  const document = { getElementById: part, createElement: part, querySelectorAll: () => [], addEventListener() {} };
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
        return { typed: () => false, begin: none };
      },
    },
    "phone/actions.js": { createActions: () => ({ renderActions: none, countDown: none, closeEnd: none, link: none }) },
    "phone/drop.js": { createDrop: () => ({ allow: none }) },
    "phone/list.js": { createList: () => ({ holding: () => 0, listOwn: (kind: string) => listed.push(kind) }) },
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
  expect(listed).toEqual(["owner"]);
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

// Break: Back from Approve Here leaves a number nobody can answer, or a reload cancels another tab's claim.
it.each([
  ["back from its own claim cancels it", "?mode=demo", "claimed", "room.phone", "/api/cancel"],
  ["back before the claim's answer opens a new screen", "?mode=demo", "claimed", "room", "/api/screen/end"],
  ["back before the claim lands opens a new screen", "?mode=demo", "waiting", "room", "/api/screen/end"],
  ["with the claim in another tab keeps it", "?mode=demo", "claimed", null, null],
  ["back from the approval keeps the session", "?mode=demo", "approved", "room.phone", null],
  ["that is live keeps the claim", "", "claimed", "room", null],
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
    if (path === "/api/screen/state") return answer(200, { ...view, state });
    done.push(path);
    state = path === "/api/cancel" ? "waiting" : "ended";
    return answer(200, { ...view, state });
  });
  const none = () => {};
  const { createBoot } = await blank("screen-boot.js", {
    "core/channel.js": { openChannel: () => ({}), refusal: none },
    "screen-code.js": { updateCount: none, wireCopy: none },
    "screen-paint.js": { keyNow: none },
    "screen-qr.js": { fitQr: none },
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

describe("a signed-out owner who typed a code", () => {
  it("goes on to /a as a scan does, which offers Log In and keeps the code", async () => {
    const heard: Record<string, (e: unknown) => unknown> = {};
    const element = () => ({
      value: "",
      textContent: "",
      hidden: false,
      disabled: false,
      classList: { add() {}, remove() {}, toggle() {} },
      parentElement: { classList: { toggle() {} } },
      addEventListener: (type: string, listener: (e: unknown) => unknown) => (heard[type] = listener),
      setAttribute() {},
      removeAttribute() {},
      focus() {},
    });
    const byId = new Map<string, ReturnType<typeof element>>();
    const get = (id: string) => byId.get(id) ?? byId.set(id, element()).get(id);
    vi.stubGlobal("document", { getElementById: get });
    vi.stubGlobal("window", { self: 1, top: 1 });
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("location", { assign: (to: string) => went.push(to) });
    vi.resetModules();
    await browser("code.js");
    (get("code") as { value: string }).value = "K7MQ9X";
    await heard.submit?.({ preventDefault() {} });
    expect(went).toEqual(["/a?c=K7MQ9X"]);
  });
});

/** A stand-in element: what the sign-in pages touch. */
class Part {
  hidden = false;
  disabled = false;
  value = "";
  textContent = "";
  children: (Part | string)[] = [];
  attributes = new Map<string, string>();
  heard: Record<string, (e: unknown) => unknown> = {};
  classList = { add() {}, remove() {}, toggle() {} };
  addEventListener(type: string, listener: (e: unknown) => unknown) {
    this.heard[type] = listener;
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
  get words(): string {
    return this.textContent + this.children.map((c) => (typeof c === "string" ? c : c.words)).join("");
  }
}

describe("the Terms line on every way to a new account", () => {
  /** A page of public/ with its own ids, and the ways off it answered; `code` is what the code step was given, unless it is the real one. */
  async function open(page: string, hash = "", { realCode = false } = {}) {
    const html = readFileSync(`public/${page}.html`, "utf8");
    const parts = new Map<string, Part>();
    for (const [tag, id = ""] of html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*>/g)) {
      const part = Object.assign(new Part(), { hidden: / hidden[ >]/.test(tag) });
      parts.set(id, part);
    }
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
      requestCode: yes({ challengeId: "c" }),
      peekInvite: yes({ hint: "a***@example.test" }),
      acceptInvite: yes({ challengeId: "c" }),
      me: async () => ({ ok: false }),
      verifyCode: makes("code"),
      verifyOidc: makes("provider"),
      verifyInvite: makes("invite"),
    }));
    if (realCode) vi.doUnmock("../public/js/auth/code-entry.js");
    else
      vi.doMock("../public/js/auth/code-entry.js", () => ({
        codeStep: (given: (typeof code)[number]) => {
          code.push(given);
          return { node: new Part(), focus() {}, destroy() {} };
        },
      }));
    vi.doMock("../public/js/auth/offer.js", () => ({ offerPasskey() {} }));
    vi.doMock("../public/js/auth/toast-room.js", () => ({ keepClear() {} }));
    vi.doMock("../public/js/auth/card.js", () => ({
      ready: undefined,
      dress() {},
      keepClear() {},
      notice() {},
      swap() {},
      hold: (_: unknown, change: () => void) => change(),
    }));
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
    await vi.waitFor(() => expect(part("go").hidden).toBe(false));
    expect([part("email-form").hidden, part("legal").hidden]).toEqual([false, false]);
    part("email").value = "someone@example.test";
    press("email-form", "submit");
    await (await typed()).submit("123456");
    expect(made).toEqual(["code"]);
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
  it.each(["google", "microsoft"])("the code after %s says it, and a reload is the form again", async (provider) => {
    const { typed, made, cleared } = await open("signin", `#oidc=${provider}`);
    const code = await typed();
    expect([code.before?.words, made]).toEqual([expect.stringMatching(LINE), []]);
    expect(cleared).toEqual(["/signin"]);
    await code.submit("123456");
    expect(made).toEqual(["provider"]);
  });

  // Break: a mistyped address can't be seen, or the way back to it waits for the new code.
  it("the code step names the address as typed and offers Another Email at once, which goes back to it", async () => {
    const { part, press } = await open("signin", "", { realCode: true });
    part("email").value = " Someone@example.test ";
    press("email-form", "submit");
    await vi.waitFor(() => expect(part("step").children).toHaveLength(1));
    expect(part("line").words).toBe("If Someone@example.test can log in, a code is on its way");
    const row = (part("step").children[0] as Part).children.at(-1) as Part;
    const [wait, again, other] = row.children as [Part, Part, Part];
    expect([wait.words, again.hidden]).toEqual([expect.stringMatching(/^New code in 0:/), true]);
    expect([other.words, other.hidden]).toEqual(["Another Email", false]);
    other.heard.click?.({});
    expect([part("step").hidden, part("email-form").hidden]).toEqual([true, false]);
  });

  // Break: an invite is accepted under no line.
  it("an invite says it over Accept", async () => {
    const { part, typed, made } = await open("invite", "#t=token");
    await vi.waitFor(() => expect(part("step").children).toHaveLength(2));
    const [line, actions] = part("step").children as [Part, Part];
    expect(line.words).toMatch(LINE);
    (actions.children[0] as Part).heard.click?.({});
    await (await typed()).submit("123456");
    expect(made).toEqual(["invite"]);
  });
});

describe("the passkey offer after a code", () => {
  const OFFER = "Log in with your face, fingerprint or PINSave PasskeyNot Now";
  // Break: someone the server lets add no passkey is offered one, or a slow or failing answer takes the offer from everyone else.
  it.each([
    ["ready", { ok: true, value: { options: {}, challengeId: "c" } }, OFFER, 0],
    ["refused, as their deletion is scheduled", { ok: false, error: "auth_required" }, "", 1],
    ["down", { ok: false, error: "service_down" }, OFFER, 0],
    ["slow", null, OFFER, 0],
  ])("when the server is %s", async (_name, options, shown, gone) => {
    vi.useFakeTimers();
    vi.resetModules();
    vi.doUnmock("../public/js/auth/offer.js");
    vi.doMock("../public/js/auth/net.js", () => ({
      registerOptions: () => (options ? Promise.resolve(options) : new Promise(() => {})),
    }));
    vi.doMock("../public/js/core/webauthn.js", () => ({ available: async () => true }));
    vi.stubGlobal("document", { getElementById: () => new Part(), createElement: () => new Part() });
    const { offerPasskey } = await browser("auth/offer.js");
    const host = new Part();
    const go = vi.fn();
    const done = offerPasskey(host, go);
    await vi.advanceTimersByTimeAsync(2000);
    await done;
    vi.useRealTimers();
    expect([host.words, go.mock.calls.length]).toEqual([shown, gone]);
  });
});

// Break: Deletion Scheduled shows a way to the library that is shut, Cancel Deletion does not bring it back, or no way to
// write to Bloop stands there.
it("Account has no Library button while a deletion is scheduled, and has it again after Cancel Deletion; Email Bloop stands under both", async () => {
  const parts = new Map(["live", "view", "line", "library", "title", "foot"].map((id) => [id, new Part()]));
  const presses = new Map<string, () => Promise<unknown>>();
  let status = "deleting";
  const yes = (value: unknown) => async () => ({ ok: true, value });
  vi.resetModules();
  vi.doMock("../public/js/auth/net.js", () => ({
    me: async () => ({ ok: true, value: { signedIn: true, email: "someone@example.test", status, deleteAfter: 1 } }),
    connections: yes({ connections: [], available: [] }),
    api: {
      get: async (path: string) => ({ ok: true, value: path === "/api/me/screens" ? { screens: [] } : [] }),
      post: async () => {
        status = "active";
        return { ok: true, value: {} };
      },
    },
  }));
  vi.doMock("../public/js/auth/cards.js", () => ({
    action: (_label: string, feature: string, run: () => Promise<unknown>) => {
      presses.set(feature, run);
      return new Part();
    },
    card: () => new Part(),
    chip: () => new Part(),
    fault() {},
    note: () => new Part(),
    redraw() {},
    row: () => new Part(),
  }));
  vi.doMock("../public/js/core/toast.js", () => ({ toast() {}, solved() {}, liftToast() {} }));
  vi.doMock("../public/js/core/webauthn.js", () => ({ available: async () => false }));
  vi.stubGlobal("location", { hash: "", pathname: "/account", search: "", replace() {} });
  vi.stubGlobal("document", {
    getElementById: (id: string) => parts.get(id) ?? null,
    createElement: () => new Part(),
    addEventListener() {},
  });
  await browser("account.js");
  await vi.waitFor(() => expect(presses.has("account-restore")).toBe(true));
  const library = parts.get("library") as Part;
  expect(library.hidden).toBe(true);
  const foot = parts.get("foot") as Part;
  const mail = () => (foot.children as Part[]).map((a) => [a.words, a.getAttribute("href")]);
  await vi.waitFor(() => expect(mail()).toEqual([["Email Bloop", "mailto:hi@bloop.here"]]));
  await presses.get("account-restore")?.();
  expect([library.hidden, mail().length]).toEqual([false, 1]);
});
