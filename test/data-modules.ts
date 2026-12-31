import { readFileSync } from "node:fs";

/**
 * The files wrangler.jsonc's rule `Data` names, as a module Vite can load too: the ArrayBuffer a Worker gets.
 *
 * The Workers pool answers a worker's own request for one by that rule. `vitest related` and `--changed` first send
 * every import through Vite, though, and vitest hands the worker those results without the pool's rule: a picture was
 * then its path, and a deck, which Vite cannot parse, made every test that reaches one count as affected.
 */
export const dataModules = () => ({
  name: "data-modules",
  enforce: "pre" as const,
  load(id: string) {
    if (!/\.(pptx|pdf|jpg)$/.test(id)) return;
    const bytes = JSON.stringify(readFileSync(id, "base64"));
    return { code: `export default Uint8Array.from(atob(${bytes}), (c) => c.charCodeAt(0)).buffer;`, map: null };
  },
});
