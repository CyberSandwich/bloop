// What a running session does by itself: the last minutes' toast (phone/soon.js). Project `node`.
import { expect, it, onTestFinished, vi } from "vitest";

// Break: the time runs out over a game nobody was told of; the toast still names one that is saved; or it is built anew
// each second, and read out each time.
it("the last minutes' toast names what is not saved, and is drawn anew only when that or the end changes", async () => {
  const shown: { body: string; replaces?: object }[] = [];
  vi.doMock("../public/js/core/toast.js", () => ({ toast: (t: { body: string }) => shown.push(t), untoast() {} }));
  vi.doMock("../public/js/phone/page.js", () => ({ api: {} }));
  const store = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  });
  onTestFinished(() => {
    for (const file of ["core/toast", "phone/page"]) vi.doUnmock(`../public/js/${file}.js`);
    vi.unstubAllGlobals();
  });
  const { createSoon } = await import("../public/js/phone/soon.js" as string);
  const { landed } = await import("../public/js/core/unsaved.js" as string);
  const at = Date.now() + 200_000;
  const items = [{ kind: "module", id: "i1", module: "chess", title: "Chess 3+2" }];
  const view = { state: "open", endsAt: at, latestEnd: at, items, changed: {} };
  const tell = createSoon({ skew: 0, view }, () => {});
  const seconds = () => {
    for (let i = 0; i < 3; i++) tell(at);
    return shown.map(({ body }) => body);
  };
  const longest = "This is the longest a session runs";
  expect(seconds()).toEqual([longest]);
  view.changed = { i1: 7 };
  expect(seconds()).toEqual([longest, `Chess 3+2 isn't saved. ${longest}`]);
  expect(shown[1]?.replaces).toBe(shown[0]);
  landed("/api/control/module/file?item=i1", 7);
  expect(seconds()).toEqual([longest, `Chess 3+2 isn't saved. ${longest}`, longest]);
});
