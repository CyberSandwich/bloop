// A module in a session as the phone has it: Save with what the view has not sent yet (core/remote-module.js), and which
// file Save replaces (core/save-game.js). The server's half is module-session.test.ts. No page, no network. Project `node`.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.stubGlobal("addEventListener", () => {});
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.doMock("../public/js/core/sheet.js", () => ({ styled: async () => {} }));
  // What a box's room asks of the screen's size; no page here, so none has any.
  vi.doMock("../public/js/core/board-room.js", () => ({ boardRoom: () => () => {} }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const file of ["core/api", "core/upload", "core/sheet"]) vi.doUnmock(`../public/js/${file}.js`);
});

// Break: Save on the phone says "Saved" for a file without what the view had not sent yet; or the last parts of a long list
// are thrown away because the owner went on to another item.
it("Save waits for what the view has not sent, Present asks for it, and what was sent goes when the item leaves the stage", async () => {
  const toast = vi.fn();
  vi.doMock("../public/js/core/toast.js", () => ({ toast }));
  const posted: unknown[] = [];
  const seqs: number[] = [];
  const post = async (_path: string, { act, seq }: { act: unknown; seq: number }) => {
    posted.push(act);
    seqs.push(seq);
    return { ok: true, value: {} };
  };
  vi.doMock("../public/js/core/api.js", () => ({ createApi: () => ({ post }) }));
  type Made = { label: unknown; run: () => void };
  const made: Made[] = [];
  vi.doMock("../public/js/core/ui.js", async (actual) => ({
    ...(await actual<object>()),
    el: (_tag: string, _attrs: object, [label]: unknown[] = []) => {
      const node = {
        label,
        run() {},
        querySelectorAll: () => [],
        setAttribute() {},
        addEventListener: (_: string, run: () => void) => (node.run = run),
      };
      made.push(node);
      return node;
    },
  }));
  let send = (_act: unknown) => {};
  let settle = (_ok: boolean) => {};
  let asks = 0;
  vi.doMock("../public/js/core/open-game.js", () => ({
    openGame: (_item: object, _side: string, _host: object, page: { act: typeof send }) => {
      send = page.act;
      return {
        ready: true,
        failed: false,
        draw() {},
        stop() {},
        settle: () =>
          new Promise((done) => {
            settle = done;
            asks += 1;
          }),
      };
    },
  }));
  const openSheetMenu = vi.fn((_o: { items: { label: string; run: () => void }[] }) => ({ close() {} }));
  vi.doMock("../public/js/core/menu-sheet.js", () => ({ openSheetMenu }));
  const saveGame = vi.fn(async () => "saved");
  vi.doMock("../public/js/core/save-game.js", () => ({ saveGame }));
  const { mount } = await import("../public/js/core/remote-module.js");
  const none = () => {};
  const skew = -25 * 3_600_000;
  const c = { view: { state: "approved", shown: { present: false } }, skew, pid: "p" };
  const item = { kind: "module", id: "i1", title: "Board", module: "board" };
  const remote = mount(c as never, none, none);
  remote.show(item as never);
  c.view.shown = { present: true };
  for (let views = 0; views < 2; views += 1) remote.show(item as never);
  expect(asks).toBe(1);
  made.find((n) => n.label === "More")?.run();
  await vi.waitFor(() => expect(openSheetMenu).toHaveBeenCalled());
  const save = () => openSheetMenu.mock.calls[0]?.[0].items.find((i) => i.label === "Save")?.run();
  for (const ok of [false, true]) {
    save();
    await vi.advanceTimersByTimeAsync(0);
    expect(saveGame).not.toHaveBeenCalled();
    settle(ok);
    await vi.waitFor(() => expect(toast).toHaveBeenCalledTimes(ok ? 2 : 1));
  }
  expect(toast.mock.calls.map(([t]) => t.title)).toEqual(["Couldn't Save", "Saved"]);
  for (const act of [1, 2, 3]) send(act);
  remote.stop();
  await vi.advanceTimersByTimeAsync(0);
  expect(posted).toEqual([1, 2, 3]);
  // Break: a phone whose clock is a day ahead numbers its acts by it, and each is refused.
  expect(Math.max(...seqs)).toBeLessThan(Date.now() + skew + 1000);
  for (const file of ["toast", "ui", "open-game", "menu-sheet", "save-game"])
    vi.doUnmock(`../public/js/core/${file}.js`);
});
// Break: a game between two phones never hears of its new file; a second Save stands beside the first, Save with nothing new says it failed, or one whose own file is gone puts
// another file of that name in the Trash.
it("Save replaces the file that now stands for the module, and stands beside when there is none", async () => {
  type Row = { id: string; name: string; folderId?: string };
  let files: Row[] = [{ id: "f1", name: "Board.bloop", folderId: "talks" }];
  vi.doMock("../public/js/core/api.js", () => ({
    createApi: () => ({
      get: async () => ({ ok: true, value: { fileId: "f1", text: "{}" } }),
      call: async () => ({ ok: true, value: { files } }),
    }),
  }));
  const sent: unknown[] = [];
  const followed: string[] = [];
  let answer = {};
  vi.doMock("../public/js/core/upload.js", () => ({
    createUploader: ({ onChange }: { onChange: (batch: object) => void }) => ({
      add([file]: File[], folder?: string, replacing?: Set<File>) {
        sent.push([file?.name, folder, !!replacing]);
        queueMicrotask(() => onChange({ files: [{ id: 1, ...answer }] }));
        return [1];
      },
      keepBoth: () => {
        sent.push("both");
        onChange({ files: [{ id: 1, state: "saved", fileId: "f9" }] });
      },
      dispose() {},
    }),
  }));
  const { saveGame } = await import("../public/js/core/save-game.js");
  const save = (state: string, fileId?: string) => {
    answer = { state, fileId };
    return saveGame("i1", "Board", "pid", async (id) => ({ ok: followed.push(id) !== 5 }));
  };
  expect(await save("saved", "f2")).toBe("saved");
  files = [{ id: "f2", name: "Final.bloop", folderId: "talks" }];
  expect(await save("duplicate", "f2")).toBe("saved");
  expect(await save("refused")).toBe(null);
  expect(await save("duplicate", "f7")).toBe("saved");
  files = [{ id: "f8", name: "Board.bloop" }];
  expect(await save("saved", "f10")).toBe("beside");
  expect(sent).toEqual([
    ["Board.bloop", "talks", true],
    ["Final.bloop", "talks", true],
    ["Final.bloop", "talks", true],
    ["Final.bloop", "talks", true],
    "both",
    ["Board.bloop", undefined, false],
  ]);
  expect(followed).toEqual(["f2", "f2", "f9", "f10"]);
  // The game did not hear of its file: no "Saved", so that a second tap tells it.
  expect(await save("saved", "f11")).toBe(null);
});
