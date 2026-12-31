// Every project's setup. `vi.waitFor` gives up after one second, which page code still loading on a busy machine outlasts:
// a wait that names no time of its own gets ten. What it waits for must still come true, and a hung test still fails.
import { vi } from "vitest";

const { waitFor } = vi;
vi.waitFor = (callback, options = {}) =>
  waitFor(callback, typeof options === "number" ? options : { timeout: 10_000, ...options });
