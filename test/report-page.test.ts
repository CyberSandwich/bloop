// /report as the page runs it: what leaves it is what was checked, under the right key. Project `node`.
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { COPY } from "../public/js/core/copy-report.js";

/** A stand-in element: what the report page touches. */
class Part {
  id = "";
  hidden = false;
  disabled = false;
  inert = false;
  value = "";
  checked = false;
  textContent = "";
  children: unknown[] = [];
  attributes = new Map<string, string>();
  dataset: Record<string, string> = {};
  style = {};
  heard: Record<string, (e: unknown) => unknown> = {};
  classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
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
  append(...parts: unknown[]) {
    this.children.push(...parts);
  }
  replaceChildren(...parts: unknown[]) {
    this.children = parts;
  }
  hasChildNodes() {
    return this.children.length > 0;
  }
  querySelector() {
    return null;
  }
  focus() {}
  remove() {}
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

type Sent = { body: Record<string, unknown>; headers: Record<string, string> };

/** One load of the page; `answer` ends the request in flight, as offline. */
async function open(search = "") {
  const html = readFileSync("public/report.html", "utf8");
  const parts = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(([, id = ""]) => [id, new Part()]));
  const part = (id: string) => parts.get(id) as Part;
  part("send").disabled = true;
  const sent: Sent[] = [];
  const waiting: ((ok?: boolean) => void)[] = [];
  vi.doMock("../public/js/auth/net.js", () => ({
    lazyTurnstile: () => ({ warm() {}, token: async () => "t" }),
    api: {
      call: (_: string, __: string, request: Sent) => {
        sent.push(request);
        return new Promise((done) => waiting.push((ok) => done(ok ? { ok } : { ok: false, error: "offline" })));
      },
    },
  }));
  const told: unknown[] = [];
  vi.doMock("../public/js/auth/notify.js", () => ({ failed: (res: unknown) => told.push(res) }));
  vi.doMock("../public/js/report-fit.js", () => ({ arrange() {} }));
  vi.doMock("../public/js/core/toast-place.js", () => ({ keepClear() {} }));
  vi.doMock("../public/js/core/toast.js", () => ({ toast() {}, untoast() {}, solved() {} }));
  vi.stubGlobal("location", { search, pathname: "/report" });
  vi.stubGlobal("window", {});
  vi.stubGlobal("addEventListener", () => {});
  vi.stubGlobal("document", {
    getElementById: (id: string) => parts.get(id) ?? null,
    createElement: () => new Part(),
    createElementNS: () => new Part(),
    body: new Part(),
    activeElement: null,
  });
  // By a path made as it runs, so the page's own types are not read under the tests' config.
  await import(/* @vite-ignore */ new URL("../public/js/report.js", import.meta.url).href);
  await vi.waitFor(() => expect(part("send").disabled).toBe(false));
  const form = part("report-form");
  const write = (id: string, value: string) => {
    part(id).value = value;
    form.heard.input?.({ target: part(id) });
  };
  const press = () => void form.heard.submit?.({ preventDefault() {} });
  const answer = async () => {
    waiting.shift()?.();
    await vi.waitFor(() => expect(part("send").disabled).toBe(false));
  };
  const accept = () => waiting.shift()?.(true);
  return { part, write, press, answer, accept, sent, told };
}

// Break: a corrected report goes under the last try's key, and the server keeps the old one.
it("a report keeps its key while it says the same, and takes another once it is changed", async () => {
  const { write, press, answer, sent } = await open();
  write("category", "other");
  for (const detail of ["first", "first", "second", "first"]) {
    write("detail", detail);
    press();
    await vi.waitFor(() => expect(sent.length).toBeGreaterThan(0));
    await answer();
  }
  const [a, again, b, back] = sent.map((request) => request.headers["Idempotency-Key"]);
  expect([again, back]).toEqual([a, a]);
  expect(b).not.toBe(a);
});

// Break: a link cut short in a message makes the server refuse every report sent from it.
it("leaves a damaged Screen address out of the report, and says when it was not sent", async () => {
  const { write, press, answer, sent, told } = await open("?s=cut-short&on=1.i2x");
  write("category", "other");
  write("detail", "words");
  press();
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  expect(Object.keys(sent[0]?.body ?? {})).toEqual(["category", "detail", "turnstile"]);
  await answer();
  await vi.waitFor(() => expect(told).toHaveLength(1));
});

// Break: someone who is not in the image is promised the 48 hours that only the person in it, or who acts for them, is given.
it("promises 48 hours only where the server counts them", async () => {
  for (const [standing, words] of [
    ["self", COPY.sentIntimate],
    ["neither", COPY.sent],
  ] as const) {
    const { part, write, press, accept, sent } = await open();
    write("category", "intimate_image");
    write("standing", standing);
    write("detail", "words");
    part("declared").checked = true;
    write("email", "someone@example.test");
    // The head of the page as it is: its tile, its title, its line.
    part("head").children = [part("top"), part("title"), part("line")];
    press();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    accept();
    await vi.waitFor(() => expect(part("line").textContent).toBe(words));
    vi.resetModules();
  }
});

// Break: the menus written into the page and the reasons the server takes drift apart.
it("the menus in the page offer exactly the reasons and persons the words list", () => {
  const html = readFileSync("public/report.html", "utf8");
  const menu = (id: string) =>
    [...(html.split(`id="${id}"`)[1]?.split("</select>")[0] ?? "").matchAll(/value="([^"]*)">([^<]*)</g)].map(
      ([, value, label]) => [value, label],
    );
  expect(menu("category")).toEqual([["", COPY.category], ...COPY.categories]);
  expect(menu("standing")).toEqual([["", COPY.standing], ...COPY.standings]);
});
