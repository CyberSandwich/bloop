// A link's film on the big screen (public/js/viewer-link.js over library/steer.js) answers the phone and keeps the server's
// clock (VID-06), and the one rule of which links take commands. Project `node`, with a player of the test's own.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { playerOf, steeredLink } from "../public/js/shared/links.js";

type Tune = import("../public/js/viewer-media.js").Tune;
const T = 1_800_000_000_000;
const YT = "https://www.youtube-nocookie.com";
const LINKS = [
  "https://www.youtube.com/watch?v=CULVBpF5UEQ",
  "https://vimeo.com/76979871",
  "https://www.loom.com/share/0281766fa2d04bb788eaf19e65135184",
  "https://www.ted.com/talks/sir_ken_robinson_do_schools_kill_creativity",
];
class Frame {}
let hear: (e: object) => void;
let frame: Frame & { src: string; isConnected: boolean; contentWindow: { postMessage(said: string): void } };
let sent: string[];

beforeEach(() => {
  vi.useFakeTimers({ now: T });
  sent = [];
  frame = Object.assign(new Frame(), {
    ...{ src: `${YT}/embed/CULVBpF5UEQ`, isConnected: true },
    contentWindow: { postMessage: (said: string) => void sent.push(JSON.parse(said).func) },
  });
  vi.stubGlobal("HTMLIFrameElement", Frame);
  vi.stubGlobal("HTMLVideoElement", class {});
  vi.stubGlobal("addEventListener", (_: string, then: typeof hear) => {
    hear = then;
  });
  vi.stubGlobal("removeEventListener", () => {});
  vi.doMock("../public/js/core/ui.js", () => ({ el: () => ({}) }));
  vi.doMock("../public/js/core/site-player.js", () => ({ sitePlayer: () => [frame] }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.doUnmock("../public/js/core/ui.js");
  vi.doUnmock("../public/js/core/site-player.js");
});

const says = (info: object) => hear({ origin: YT, source: frame.contentWindow, data: JSON.stringify({ info }) });

async function stage() {
  const { playLink } = await import("../public/js/viewer-link.js");
  const shot = playLink({ kind: "link", id: "i1", url: LINKS[0] ?? "", title: "Film" });
  const told: Tune[] = [];
  // As the viewer does: what it tells is what it is set to next.
  const set = (want: Tune) => {
    sent.length = 0;
    shot.tune?.(want, (next) => void (told.push(next), set(next)), Date.now);
  };
  return { shot, told, set };
}

// Break: a link stands on the stage with a remote that works nothing, or one that works is told to press Play there.
it("the links that take commands are those whose player does", async () => {
  const { steer } = await import("../public/js/library/steer.js");
  const worked = LINKS.map((link) => {
    frame.src = playerOf(link) ?? "";
    return steer([frame as unknown as Node], () => {}) !== null;
  });
  expect(worked).toEqual([true, true, true, false]);
  expect(LINKS.map(steeredLink)).toEqual(worked);
});

// Break: a player still loading undoes the phone's Play, or its place of before a drag undoes the drag.
it("nothing it says on its way to a command counts, and a hand on the player does", async () => {
  const { told, set } = await stage();
  set({ play: true, sound: "on", time: 0, since: T });
  for (const playerState of [-1, 3, -1]) says({ playerState, muted: false, duration: 100 });
  expect(told).toEqual([]);
  says({ playerState: 1, currentTime: 0.2 });
  expect(told).toEqual([{ play: true, sound: "on", time: 0.2, length: 100 }]);
  set({ play: true, sound: "on", time: 60, since: Date.now(), length: 100 });
  expect(sent).toContain("seekTo");
  says({ currentTime: 0.4 });
  says({ currentTime: 60.1 });
  expect(told).toHaveLength(1);
  says({ playerState: 2 });
  expect(told.at(-1)).toMatchObject({ play: false, time: 60.1 });
});

// Break: a browser that holds the sound leaves the film still, with nothing said of it.
it("held by the browser, it plays without sound and says so", async () => {
  const { told, set } = await stage();
  says({ playerState: -1, muted: false, duration: 100 });
  set({ play: true, sound: "on", time: 0, since: T, length: 100 });
  await vi.advanceTimersByTimeAsync(4000);
  expect(sent.slice(-2)).toEqual(["mute", "playVideo"]);
  says({ playerState: 1, muted: true, currentTime: 0.2 });
  expect(told).toEqual([{ play: true, sound: "blocked", time: 0.2, length: 100 }]);
});
