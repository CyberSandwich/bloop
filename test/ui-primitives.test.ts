// The client's shared UI parts that hold logic: the menu's keys and placement, and the toast's life and focus return.
// Project `node`: the toast runs against a small stand-in for the document.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A stand-in for the page: just what core/toast.js touches.
class Node {
  parentNode: Node | null = null;
  children: Node[] = [];
  listeners: Record<string, ((e: object) => void)[]> = {};
  classes = new Set<string>();
  className = "";
  textContent = "";
  classList = { add: (c: string) => this.classes.add(c) };
  append(...nodes: Node[]) {
    for (const n of nodes) {
      n.remove();
      n.parentNode = this;
      this.children.push(n);
    }
  }
  remove() {
    this.parentNode?.children.splice(this.parentNode.children.indexOf(this), 1);
    this.parentNode = null;
  }
  get isConnected(): boolean {
    return this === page.body || !!this.parentNode?.isConnected;
  }
  contains(n: Node | null): boolean {
    return n === this || this.children.some((c) => c.contains(n));
  }
  addEventListener(type: string, fn: (e: object) => void) {
    this.listeners[type] = [...(this.listeners[type] ?? []), fn];
  }
  fire(type: string, e: object = {}) {
    for (const fn of this.listeners[type] ?? []) fn(e);
  }
  setAttribute() {}
  showPopover() {}
  focus() {
    page.activeElement = this;
  }
}
const page = {
  body: new Node(),
  activeElement: null as Node | null,
  createElement: () => new Node(),
  createElementNS: () => new Node(),
  querySelectorAll: () => [],
};

const stackOf = () => page.body.children.find((n) => n.className === "toast-stack");
const toasts = () => stackOf()?.children.filter((n) => n.className.split(" ")[0] === "toast") ?? [];
/** A toast is [face [tile, words], action button]. */
const wordsOf = (t: Node | undefined) => t?.children[0]?.children[1];
/** Lets every toast go, so the module's stack is gone for the next test. */
const drain = () => {
  if (vi.isFakeTimers()) vi.advanceTimersByTime(10_000);
  vi.useRealTimers();
};

describe("toast", async () => {
  vi.stubGlobal("document", page);
  const { solved, toast } = await import("../public/js/core/toast.js");

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    solved();
    drain();
    for (const n of [...page.body.children]) n.remove();
  });
  const titles = () => {
    vi.advanceTimersByTime(200);
    return toasts().map((n) => wordsOf(n)?.children[0]?.textContent);
  };
  const LOST = { title: "Not Saved", body: "Try again", tone: "error" } as const;

  it.each([
    ["a line that says what to do", LOST, true],
    ["an action", { title: "Files Didn't Load", body: "", tone: "error", action: { label: "Reload", run() {} } }, true],
    ["nothing to do", { title: "Couldn't Copy", body: "", tone: "error" }, false],
    ["a file's name for a line", { title: "Still Failed", body: "a.pptx", named: true, tone: "error" }, false],
  ] as const)("a failure with %s stays: %#", (_, options, stays) => {
    toast(options);
    vi.advanceTimersByTime(60_000);
    expect(titles()).toEqual(stays ? [options.title] : []);
  });

  // Break: a change that worked closed "Confirm It's You", and the action waiting on it was lost without a word.
  it("a question its caller holds open outlives what was solved, asked again in red too", () => {
    const left = vi.fn();
    const question = { title: "Confirm It's You", ms: 0, action: { label: "Email Me a Code", run() {} }, left };
    toast({ ...question, body: "" });
    toast({ ...question, body: "Couldn't Send", tone: "error" });
    solved();
    expect(titles()).toEqual(["Confirm It's You", "Confirm It's You"]);
    expect(left).not.toHaveBeenCalled();
    solved("Confirm It's You");
    expect(titles()).toEqual([]);
  });
});

// Break: a passkey is made from options the server has dropped, and the device keeps one that opens nothing.
it("passkey options asked for ahead are asked for again once they are old", async () => {
  const { ahead, OPTIONS_FRESH_MS } = await import("../public/js/auth/ahead.js");
  vi.useFakeTimers();
  let asked = 0;
  const options = ahead(async () => ++asked);
  options.warm();
  vi.advanceTimersByTime(OPTIONS_FRESH_MS - 1);
  expect(await options.take()).toBe(1);
  options.warm();
  vi.advanceTimersByTime(OPTIONS_FRESH_MS);
  expect(await options.take()).toBe(3);
  vi.useRealTimers();
});

// Break: a digit corrected in the middle of a code throws the caret to the end, and the next one lands there.
it("a regrouped code field keeps the caret after the same sign", async () => {
  const { regroup } = await import("../public/js/core/regroup.js");
  const field = { value: "1293456", selectionStart: 3, setSelectionRange: vi.fn() };
  vi.stubGlobal("document", { activeElement: field });
  regroup(field as never, (raw) => raw.replace(/^(\d{3})(?=\d)/, "$1 "));
  expect([field.value, field.setSelectionRange.mock.calls]).toEqual(["129 3456", [[3, 3]]]);
});
