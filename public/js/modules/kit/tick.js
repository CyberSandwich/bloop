// What redraws a running time, for every view that shows one: nothing runs while no time does.

/** How often it draws, ms: enough for tenths. */
const EVERY_MS = 100;

/** @param {() => boolean} draw answers whether time still runs */
export function ticking(draw) {
  /** @type {ReturnType<typeof setInterval> | undefined} */
  let timer;
  const stop = () => {
    clearInterval(timer);
    timer = undefined;
  };
  return {
    /** Draws now, then again while `draw` answers true. */
    run() {
      if (!draw()) return stop();
      timer ??= setInterval(() => {
        if (!draw()) stop();
      }, EVERY_MS);
    },
    stop,
  };
}
