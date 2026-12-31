// Scan Code: a scanned text is a stranger's, so only an address of ours leads anywhere; and the camera is off whenever
// nobody sees that it is on.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Io = { video: object; texts: (texts: string[]) => void; failed: (why: string) => void };
const load = (name: string) => import(/* @vite-ignore */ `${import.meta.dirname}/../public/js/phone/${name}.js`);
// The card's own parts listen for keys as they load.
vi.stubGlobal("addEventListener", () => {});
const { openCamera } = (await load("camera")) as { openCamera: (io: Io) => { stop: () => void } };
const { scannedCode } = (await load("scan")) as { scannedCode: (text: string, origin: string) => string | null };

// Break: a text that only holds, starts or ends with our address is taken for one.
it.each([
  ["https://bloop.here/a?c=K7MQ9X", "K7MQ9X"],
  ["https://bloop.here/a?c=k7mq9x", "K7MQ9X"],
  ["HTTPS://BLOOP.HERE/A/K7MQ9X", "K7MQ9X"],
  ["https://test.bloop.here/A/K7MQ9X", "K7MQ9X"],
  ["K7MQ9X", null],
  ["https://bloop.here/K7MQ9X", null],
  ["https://bloop.here/MARTHA", null],
  ["https://bloop.here/A/K7MQ9", null],
  ["https://bloop.here/A/K7MQ9X/", null],
  ["https://bloop.here/A/K7MQ9X\n", null],
  [" https://bloop.here/A/K7MQ9X", null],
  ["https://bloop.here/a?c=K7MQ9X&next=//evil.example", null],
  ["https://bloop.here/a?c=K7MQ9X#c=ACDEFH", null],
  ["https://bloop.here/a?x=1&c=K7MQ9X", null],
  // A join code, and a letter no code has.
  ["https://bloop.here/A/4K7Q9X", null],
  ["https://bloop.here/A/K7MQ0X", null],
  ["https://bloop.here/A/\u212A7MQ9X", null],
  ["http://bloop.here/A/K7MQ9X", null],
  ["https://bloop.here:8443/A/K7MQ9X", null],
  ["https://bloop.here.evil.example/A/K7MQ9X", null],
  ["https://bloop.here@evil.example/A/K7MQ9X", null],
  ["https://evil.example/https://bloop.here/A/K7MQ9X", null],
  ["https://evil.example/a?c=K7MQ9X", null],
  ["javascript:alert(1)//https://bloop.here/A/K7MQ9X", null],
  ["https://bloop.here/A/".repeat(400), null],
  ["", null],
])("scanned, %j holds %s", (text, code) => {
  expect(scannedCode(text, "https://test.bloop.here")).toBe(code);
});

describe("the camera", () => {
  /** What the page and the browser say, and every track ever given out. */
  let page: EventTarget & { hidden: boolean };
  let win: EventTarget;
  let tracks: (EventTarget & { live: boolean })[];
  let allow: ((ok: boolean) => void)[];
  let sees: string[];
  const said: string[] = [];
  const settle = () => vi.advanceTimersByTimeAsync(1);
  const on = () => tracks.filter((t) => t.live).length;

  beforeEach(() => {
    vi.useFakeTimers();
    [tracks, allow, sees, said.length] = [[], [], [], 0];
    page = Object.assign(new EventTarget(), {
      hidden: false,
      createElement: () => ({ getContext: () => ({ drawImage() {}, fillRect() {} }) }),
    });
    win = new EventTarget();
    vi.stubGlobal("document", page);
    vi.stubGlobal("addEventListener", win.addEventListener.bind(win));
    vi.stubGlobal(
      "BarcodeDetector",
      class {
        static getSupportedFormats = async () => ["qr_code"];
        // Its trial is a small square picture, which reads as BLOOP.
        detect = async ({ width }: { width: number }) =>
          (width === 145 ? ["BLOOP"] : sees).map((rawValue) => ({ rawValue }));
      },
    );
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: () =>
          new Promise((yes, no) => {
            allow.push((ok) => {
              if (!ok) return no(new DOMException("", "NotAllowedError"));
              const track = Object.assign(new EventTarget(), {
                live: true,
                stop() {
                  track.live = false;
                },
              });
              tracks.push(track);
              yes({ getTracks: () => [track] });
            });
          }),
      },
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const open = () => {
    const video = {
      play: async () => {},
      readyState: 4,
      videoWidth: 1280,
      videoHeight: 720,
      clientWidth: 1,
      clientHeight: 1,
    };
    const camera = openCamera({
      video: video as never,
      texts: (texts) => {
        said.push(...texts);
        camera.stop();
      },
      failed: (why) => void said.push(why),
    });
    return camera;
  };
  const turn = (hidden: boolean) => {
    page.hidden = hidden;
    page.dispatchEvent(new Event("visibilitychange"));
  };

  // Break: the picture is gone and the camera's light stays on.
  it("is off after Cancel, after a read, and after the page is left", async () => {
    const camera = open();
    allow[0]?.(true);
    await settle();
    expect(on()).toBe(1);
    camera.stop();
    expect(on()).toBe(0);

    open();
    allow[1]?.(true);
    await settle();
    sees = ["https://bloop.here/A/K7MQ9X"];
    await vi.advanceTimersByTimeAsync(1000);
    expect([on(), said]).toEqual([0, sees]);

    open();
    allow[2]?.(true);
    await settle();
    win.dispatchEvent(new Event("pagehide"));
    expect(on()).toBe(0);
  });

  // Break: the phone asks, the person has moved on, and the late yes turns the camera on for nobody.
  it("never comes on for a yes that comes too late", async () => {
    open().stop();
    allow[0]?.(true);
    await settle();
    expect([tracks.length, on()]).toEqual([1, 0]);

    open();
    turn(true);
    allow[1]?.(true);
    await settle();
    expect(on()).toBe(0);
  });

  it("is off while the page is hidden and one camera is on as it is back", async () => {
    open();
    allow[0]?.(true);
    await settle();
    turn(true);
    expect(on()).toBe(0);
    turn(false);
    turn(false);
    expect(allow).toHaveLength(2);
    allow[1]?.(true);
    await settle();
    expect(on()).toBe(1);
  });

  it("refused, it says so once and asks no more", async () => {
    open();
    allow[0]?.(false);
    await settle();
    turn(true);
    turn(false);
    expect([said, allow.length]).toEqual([["refused"], 1]);
  });
});
