// The client's shared UI parts that hold logic: the menu's keys and placement, and the toast's life and focus return.
// Project `node`: the toast runs against a small stand-in for the document.
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { place, placeAtPoint, step, typeahead } from "../public/js/core/menu-keys.js";

describe("menu keys (APG Menu)", () => {
  it.each([
    ["ArrowDown", 0, 3, 1],
    ["ArrowDown", 2, 3, 0],
    ["ArrowUp", 0, 3, 2],
    ["ArrowUp", 2, 3, 1],
    ["Home", 2, 3, 0],
    ["End", 0, 3, 2],
    ["a", 0, 3, null],
  ])("%s from item %i of %i goes to %s", (key, at, count, to) => {
    expect(step(key, at, count)).toBe(to);
  });

  it("a typed letter jumps to the next item starting with it, wrapping, and ignores letters nothing starts with", () => {
    const labels = ["Rename", "Move", "Move to Trash", "Download"];
    expect(typeahead("m", 0, labels)).toBe(1);
    expect(typeahead("m", 1, labels)).toBe(2);
    expect(typeahead("M", 2, labels)).toBe(1);
    expect(typeahead("d", 3, labels)).toBe(3);
    expect(typeahead("z", 0, labels)).toBe(-1);
  });
});

describe("menu placement", () => {
  const slot = { w: 400, h: 600 };
  const size = { w: 200, h: 150 };
  it.each([
    ["under the opener from its start edge", { left: 20, right: 64, top: 100, bottom: 144 }, { left: 20, top: 148 }],
    [
      "ending at the opener's end when it would leave the slot",
      { left: 340, right: 384, top: 100, bottom: 144 },
      { left: 184, top: 148 },
    ],
    [
      "above the opener when there is no room below",
      { left: 20, right: 64, top: 500, bottom: 544 },
      { left: 20, top: 346 },
    ],
    [
      "against the slot's foot when neither side has room",
      { left: 20, right: 64, top: 100, bottom: 500 },
      { left: 20, top: 442 },
    ],
  ])("opens %s", (_, anchor, at) => {
    expect(place(anchor, size, slot)).toMatchObject(at);
  });

  it("holds a menu taller than the slot inside it and scrolls it", () => {
    const at = place({ left: 20, right: 64, top: 100, bottom: 144 }, { w: 200, h: 900 }, slot);
    expect(at).toEqual({ left: 20, top: 8, maxHeight: 584 });
  });

  describe("at a point", () => {
    it("puts its corner on the point when it fits", () => {
      expect(placeAtPoint({ x: 100, y: 120 }, size, slot)).toMatchObject({
        left: 100,
        top: 120,
      });
    });

    it("keeps 8 px inside the slot at its right and foot, and at its start", () => {
      expect(placeAtPoint({ x: 390, y: 590 }, size, slot)).toMatchObject({
        left: 192,
        top: 442,
      });
      expect(placeAtPoint({ x: -5, y: -5 }, size, slot)).toMatchObject({
        left: 8,
        top: 8,
      });
    });

    it("ends above the point when asked, as a folded path's menu rises from its button", () => {
      expect(placeAtPoint({ x: 100, y: 500, up: true }, size, slot).top).toBe(500 - 150 - 8);
    });

    it("holds a menu taller than the slot to the room it has", () => {
      expect(placeAtPoint({ x: 0, y: 0 }, { w: 200, h: 900 }, slot).maxHeight).toBe(584);
    });
  });
});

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
  querySelector: () => null,
};

const stackOf = () => page.body.children.find((n) => n.className === "toast-stack");
const toasts = () => stackOf()?.children.filter((n) => n.className.split(" ")[0] === "toast") ?? [];
const shown = () => toasts()[0];
/** A toast is [face [tile, words], action button]. */
const wordsOf = (t: Node | undefined) => t?.children[0]?.children[1];
/** Lets every toast go, so the module's stack is gone for the next test. */
const drain = () => {
  if (vi.isFakeTimers()) vi.advanceTimersByTime(10_000);
  vi.useRealTimers();
};

describe("toast", async () => {
  vi.stubGlobal("document", page);
  const { toast } = await import("../public/js/core/toast.js");

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    drain();
    for (const n of [...page.body.children]) n.remove();
  });

  it("an action toast lives 8 s, then leaves; it never stays until tapped", () => {
    toast({
      title: "Moved",
      body: "One file",
      action: { label: "Undo", run: () => {} },
    });
    vi.advanceTimersByTime(7999);
    expect(shown()?.classes.has("out")).toBe(false);
    vi.advanceTimersByTime(1);
    expect(shown()?.classes.has("out")).toBe(true);
    vi.advanceTimersByTime(200);
    expect(shown()).toBeUndefined();
  });

  it("a plain toast leaves at 5 s", () => {
    toast({ title: "Saved", body: "" });
    vi.advanceTimersByTime(4999);
    expect(shown()?.classes.has("out")).toBe(false);
    vi.advanceTimersByTime(1);
    expect(shown()?.classes.has("out")).toBe(true);
  });

  it("the pointer or focus resting on it pauses the clock, and leaving starts a whole life again", () => {
    toast({
      title: "Moved",
      body: "One file",
      action: { label: "Undo", run: () => {} },
    });
    const t = shown() as Node;
    vi.advanceTimersByTime(5000);
    t.fire("pointerenter", { pointerType: "mouse" });
    t.fire("focusin", { relatedTarget: null });
    vi.advanceTimersByTime(60_000);
    expect(t.classes.has("out")).toBe(false);
    t.fire("pointerleave", { pointerType: "mouse" });
    vi.advanceTimersByTime(60_000);
    expect(t.classes.has("out")).toBe(false);
    t.fire("focusout", { relatedTarget: null });
    vi.advanceTimersByTime(7999);
    expect(t.classes.has("out")).toBe(false);
    vi.advanceTimersByTime(1);
    expect(t.classes.has("out")).toBe(true);
  });

  it("focus goes back to where it was once an action toast leaves with focus inside it", () => {
    const opener = new Node();
    page.body.append(opener);
    toast({
      title: "Moved",
      body: "One file",
      action: { label: "Undo", run: () => {} },
    });
    const t = shown() as Node;
    const undo = t.children[1] as Node;
    undo.focus();
    t.fire("focusin", { relatedTarget: opener });
    undo.fire("click");
    t.fire("click");
    expect(page.activeElement).toBe(opener);
  });

  it("toasts stack, newest last and nearest the edge, three at most: the oldest gives way", () => {
    for (const title of ["a", "b", "c", "d"]) toast({ title, body: "" });
    vi.advanceTimersByTime(200);
    expect(toasts().map((n) => wordsOf(n)?.children[0]?.textContent)).toEqual(["b", "c", "d"]);
  });

  it("a toast matching one showing in title, line, tone and action label is not stacked again: its action is swapped in and its clock restarts", () => {
    const ran: string[] = [];
    toast({ title: "Copied", body: "2 items" });
    toast({ title: "Copied", body: "2 items", tone: "success" });
    toast({
      title: "Copied",
      body: "2 items",
      action: { label: "Undo", run: () => ran.push("first") },
    });
    expect(toasts()).toHaveLength(3);
    vi.advanceTimersByTime(6000);
    toast({
      title: "Copied",
      body: "2 items",
      action: { label: "Undo", run: () => ran.push("second") },
    });
    expect(toasts()).toHaveLength(1);
    vi.advanceTimersByTime(7000);
    expect(toasts()).toHaveLength(1);
    ((toasts()[0] as Node).children[1] as Node).fire("click");
    expect(ran).toEqual(["second"]);
  });

  it("each toast keeps its own clock", () => {
    toast({ title: "a", body: "" });
    vi.advanceTimersByTime(3000);
    toast({ title: "b", body: "" });
    vi.advanceTimersByTime(2200);
    expect(toasts().map((n) => wordsOf(n)?.children[0]?.textContent)).toEqual(["b"]);
  });

  it("focus that was never inside the toast is left where it is", () => {
    const field = new Node();
    page.body.append(field);
    field.focus();
    toast({
      title: "Moved",
      body: "One file",
      action: { label: "Undo", run: () => {} },
    });
    vi.advanceTimersByTime(8200);
    expect(page.activeElement).toBe(field);
  });
});

describe("a refused sign-in request", async () => {
  vi.stubGlobal("document", page);
  const { failed } = await import("../public/js/auth/notify.js");
  const { isTransport } = await import("../public/js/auth/rules.js");

  afterEach(() => {
    drain();
    for (const n of [...page.body.children]) n.remove();
  });

  it.each([
    ["offline", "You're Offline", ""],
    ["rate_limited", "Too Many Tries", "Wait a minute"],
    ["service_down", "bloop Is Unavailable", "Try again in a moment"],
    ["email_invalid", "Invalid Email", ""],
    ["network_blocked", "This Network Blocks bloop", ""],
    ["something_else", "Didn't Work", "Try again"],
  ])("a %s failure is a toast titled by its cause, not a line under the field", (error, title, body) => {
    vi.useFakeTimers();
    failed({ error }, error === "network_blocked" ? ["This Network Blocks bloop", ""] : undefined);
    const t = shown() as Node;
    expect(wordsOf(t)?.children.map((n) => n.textContent)).toEqual([title, body]);
  });

  it("only the network, the limit and the service are transport; a wrong code is not", () => {
    expect(["offline", "rate_limited", "service_down"].map(isTransport)).toEqual([true, true, true]);
    expect(["code_invalid", "email_invalid", "network_blocked", ""].map(isTransport)).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });
});

describe("the code step's Paste", async () => {
  const { clipboardText, digitsOf } = await import("../public/js/auth/rules.js");

  it("reads the clipboard's text, which the field then reduces to its digits", async () => {
    const text = await clipboardText({
      readText: async () => "Your code: 123 456",
    });
    expect(text).toBe("Your code: 123 456");
    expect(digitsOf(text ?? "")).toBe("123456");
  });

  it("is null where the clipboard is missing, has no reader or refuses, so the button hides", async () => {
    expect(await clipboardText(undefined)).toBeNull();
    expect(await clipboardText({})).toBeNull();
    expect(
      await clipboardText({
        readText: async () => {
          throw new Error("NotAllowedError");
        },
      }),
    ).toBeNull();
  });
});

/** A core module that uses the DOM, loaded by URL: this project is type-checked without the DOM library, so its import must not be followed. */
const browserModule = (file: string): Promise<any> =>
  import(/* @vite-ignore */ new URL(`../public/js/core/${file}`, import.meta.url).href);

describe("a lazy sheet's address", () => {
  it("is the site-root path beside this module's own tree, and a path not from the root throws", async () => {
    const links: { href: string; onload?: () => void }[] = [];
    vi.stubGlobal("document", {
      createElement: () => ({ remove() {} }),
      head: {
        append: (link: { href: string; onload: () => void }) => {
          links.push(link);
          link.onload();
        },
      },
    });
    const { styled } = await browserModule("lazy.js");
    await styled("/css/x.css");
    expect(links[0]?.href).toMatch(/\/public\/css\/x\.css$/);
    await expect(styled("css/x.css")).rejects.toThrow(/site root/);
    vi.unstubAllGlobals();
  });
});

describe("linger", () => {
  it("removes an element with no animation in the same tick, and one with animations after they end", async () => {
    vi.stubGlobal("addEventListener", () => {});
    const { linger } = await browserModule("ui.js");
    vi.unstubAllGlobals();
    const still = vi.fn();
    linger({ getAnimations: () => [] } as unknown as Element, still);
    expect(still).toHaveBeenCalledOnce();
    const moving = vi.fn();
    linger(
      {
        getAnimations: () => [{ finished: Promise.resolve() }],
      } as unknown as Element,
      moving,
    );
    expect(moving).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(moving).toHaveBeenCalledOnce());
  });
});

describe("the modal scroll lock", () => {
  const CSS = "public/css";
  const RULE = /:root:has\(dialog:modal\)\s*\{\s*overflow:\s*hidden;\s*\}/g;

  it("is one rule, in the sheet every page with a dialog loads", () => {
    const found = readdirSync(CSS)
      .filter((f) => f.endsWith(".css"))
      .map((f) => [f, readFileSync(`${CSS}/${f}`, "utf8").match(RULE)?.length ?? 0] as const)
      .filter(([, n]) => n > 0);
    expect(found).toEqual([["components.css", 1]]);
  });
});
