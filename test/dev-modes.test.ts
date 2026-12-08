// The gallery's Mode menu (public/dev/modes.js): its entries, the chords that switch state, and that only a state loads it.
// No page. Project `node`. Each case names the break that must turn it red.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addressOf, CHORDS, chordOf, entries, modeBeside, mount, resetLayout } from "../public/dev/modes.js";
import { commandFor } from "../public/js/library/commands.js";
import { initialState } from "../public/js/library/files-state.js";
import "../public/js/library/keys.js";

type Entry = { label: string; key?: string; checked?: boolean; run: () => void } | "-";
const list = (id = "l-list", extra = {}) => entries({ id, go: () => {}, reset: () => {}, ...extra }) as Entry[];
const labels = (items: Entry[]) => items.map((it) => (it === "-" ? "-" : it.label));
const key = (name: string, extra: Partial<KeyboardEvent> = {}) =>
  ({ code: name, key: "", altKey: true, shiftKey: true, ctrlKey: false, metaKey: false, ...extra }) as KeyboardEvent;

describe("the Mode menu's entries", () => {
  it("groups the states in sections with a rule between, then the tools", () => {
    expect(labels(list())).toEqual([
      ...["List", "Folders Open", "Recents", "Deep Folder", "Search", "Empty", "Loading", "-"],
      ...["One Selected", "Several Ticked", "Phone Select Mode", "-"],
      ...["Large View", "Large Portrait", "Large Text", "Wide Pane", "Long List", "-"],
      ...["Move Mode", "Undo Toast", "Inline Rename", "Rename Refused", "Name Clash", "Name Clash, Several"],
      ...["Folder Clash, Merge", "Folder Clash, Replace", "-"],
      ...["Item Menu", "Keyboard Shortcuts", "-"],
      ...["Previous Mode", "Next Mode", "Reset Saved Layout"],
    ]);
  });

  it("only names states the gallery has, each drawn by the port", async () => {
    vi.stubGlobal("location", { href: "http://x.test/library" });
    const { STATES } = await import("../public/dev/fixtures.js");
    vi.unstubAllGlobals();
    const went: string[] = [];
    for (const it of entries({ id: "", go: (id) => went.push(id), reset: () => {} }) as Entry[])
      if (it !== "-" && !/^(Previous|Next) Mode$|^Reset /.test(it.label)) it.run();
    expect(went).toHaveLength(25);
    const gone = went.filter((id) => {
      const state = STATES.find((s: { id: string }) => s.id === id) as { missing?: boolean } | undefined;
      return !state || state.missing;
    });
    expect(gone).toEqual([]);
  });

  it("marks the current state and no other", () => {
    const marked = (id: string) => list(id).flatMap((it) => (it !== "-" && it.checked ? [it.label] : []));
    expect(marked("l-list")).toEqual(["List"]);
    expect(marked("l-large-text")).toEqual(["Large Text"]);
    expect(marked("l-unknown")).toEqual([]);
  });

  it("shows the chords at the right of the tools, and none on the phone", () => {
    const keyed = (phone: boolean) =>
      Object.fromEntries(list("l-list", { phone }).flatMap((it) => (it !== "-" && it.key ? [[it.label, it.key]] : [])));
    expect(Object.keys(keyed(false))).toEqual(["Previous Mode", "Next Mode"]);
    expect(keyed(false)["Next Mode"]).toMatch(/\]$/);
    expect(keyed(true)).toEqual({});
  });

  it("an entry switches to its state, and Reset runs the reset", () => {
    const went: string[] = [];
    const reset = vi.fn();
    const items = entries({ id: "l-list", go: (id) => went.push(id), reset }) as Entry[];
    for (const label of ["Recents", "Phone Select Mode", "Previous Mode", "Next Mode", "Reset Saved Layout"])
      (items.find((it) => it !== "-" && it.label === label) as Exclude<Entry, "-">).run();
    expect(went).toEqual(["l-recents", "l-select", "l-keys", "l-open"]);
    expect(reset).toHaveBeenCalledOnce();
  });
});

describe("the chords", () => {
  it("name three Alt+Shift keys and answer to nothing else", () => {
    expect(chordOf(key("KeyM"))).toBe("open");
    expect(chordOf(key("BracketLeft"))).toBe("prev");
    expect(chordOf(key("BracketRight"))).toBe("next");
    expect(chordOf(key("KeyM", { shiftKey: false }))).toBeUndefined();
    expect(chordOf(key("KeyM", { altKey: false }))).toBeUndefined();
    expect(chordOf(key("KeyM", { ctrlKey: true }))).toBeUndefined();
    expect(chordOf(key("KeyM", { metaKey: true }))).toBeUndefined();
    expect(chordOf(key("KeyN"))).toBeUndefined();
  });

  it("clash with no command of the file manager, on either platform", () => {
    for (const mac of [true, false])
      for (const chord of Object.values(CHORDS)) {
        const e = { key: chord.key, code: chord.code, altKey: true, shiftKey: true, ctrlKey: false, metaKey: false };
        expect(commandFor(e as KeyboardEvent, initialState(), mac), `${chord.key} mac=${mac}`).toBeUndefined();
      }
  });

  it("step through the modes and wrap at either end", () => {
    expect(modeBeside("l-list", 1)).toBe("l-open");
    expect(modeBeside("l-list", -1)).toBe("l-keys");
    expect(modeBeside("l-keys", 1)).toBe("l-list");
    expect(modeBeside("l-nowhere", 1)).toBe("l-list");
    expect(modeBeside("l-nowhere", -1)).toBe("l-keys");
  });
});

describe("switching", () => {
  it("keeps the other query and drops what the current state's own address put there", () => {
    const href = "http://x.test/library?state=l-deep&mode=deep&f=ar2&now=1&motion=reduce";
    expect(addressOf(href, "l-list", "mode=deep&f=ar2")).toBe("/library?state=l-list&now=1&motion=reduce");
    expect(addressOf("http://x.test/library?state=l-list", "l-open")).toBe("/library?state=l-open");
  });

  it("clears the saved layout keys and nothing else", () => {
    const area = { "fm.shut": "[]", "fm:x": "1", other: "2", fmx: "3" } as Record<string, string> & Storage;
    (area as unknown as { removeItem: (k: string) => void }).removeItem = (k) => {
      delete (area as Record<string, unknown>)[k];
    };
    resetLayout(area);
    expect(Object.keys(area).filter((k) => k !== "removeItem")).toEqual(["other", "fmx"]);
  });
});

describe("the page", () => {
  const globals = globalThis as Record<string, unknown>;
  afterEach(() => {
    for (const name of ["document", "location", "addEventListener", "localStorage"]) delete globals[name];
  });

  /** A header with a Help link, and the document's key listeners. */
  function page() {
    const help = { replaceWith: vi.fn() };
    const keydown: ((e: unknown) => void)[] = [];
    const assign = vi.fn();
    globals.document = {
      readyState: "complete",
      getElementById: (id: string) => (id === "fm-help" ? help : null),
      createElement: () => ({ setAttribute() {}, addEventListener() {} }),
      addEventListener: (_: string, fn: (e: unknown) => void) => keydown.push(fn),
    };
    globals.location = { href: "http://x.test/library?state=l-list&mode=list", assign };
    return { help, keydown, assign };
  }

  it("swaps Help for the Mode button, and the chords switch state", async () => {
    const { help, keydown, assign } = page();
    await mount({ id: "l-list", search: "mode=list" });
    const [button] = help.replaceWith.mock.calls[0] as [{ textContent: string; id: string }];
    expect([button.textContent, button.id]).toEqual(["Mode", "fm-help"]);
    keydown[0]?.({ ...key("BracketRight"), preventDefault() {} });
    expect(assign).toHaveBeenCalledWith("/library?state=l-open");
    keydown[0]?.({ ...key("BracketLeft"), preventDefault() {} });
    expect(assign).toHaveBeenLastCalledWith("/library?state=l-keys");
  });

  it("leaves a page with no Help link alone", async () => {
    const { keydown } = page();
    (globals.document as { getElementById: () => null }).getElementById = () => null;
    await mount({ id: "l-list" });
    expect(keydown).toEqual([]);
  });
});

describe("what the page loads", () => {
  it("stage.js loads the menu only for a library state, and no product file names dev code", () => {
    expect(readFileSync("public/dev/stage.js", "utf8")).toMatch(
      /if \(state\.surface === "library"\) import\("\.\/modes\.js"\)/,
    );
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(js|html)$/.test(name) && /dev\/(modes|stage)/.test(readFileSync(path, "utf8"))) found.push(path);
      }
    };
    walk("public/js");
    expect(found).toEqual([]);
    expect(readFileSync("public/library.html", "utf8")).toContain(
      '<a class="framed" id="fm-help" href="/articles">Help</a>',
    );
  });
});
