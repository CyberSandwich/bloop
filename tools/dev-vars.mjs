// `npm run dev` runs this first: warns when `.dev.vars` lacks a key `.dev.vars.example` now has (a copy made before the
// example grew), since wrangler starts without it and the failure shows later as a 403 or a 404.
import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const ROOT = `${import.meta.dirname}/../`;

/** The assigned names in a dotenv file, commented-out lines excluded.
 * @param {string} text */
export const keysOf = (text) => [...text.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1] ?? "");

/** Keys the example sets that the local file does not.
 * @param {string} example @param {string} local */
export const missingKeys = (example, local) => {
  const have = new Set(keysOf(local));
  return keysOf(example).filter((k) => !have.has(k));
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const local = `${ROOT}.dev.vars`;
  if (!existsSync(local))
    console.warn("dev: no .dev.vars; run `cp .dev.vars.example .dev.vars` (else sign-in and /dev fail)");
  else {
    const missing = missingKeys(readFileSync(`${ROOT}.dev.vars.example`, "utf8"), readFileSync(local, "utf8"));
    if (missing.length > 0) console.warn(`dev: .dev.vars lacks ${missing.join(", ")} (see .dev.vars.example)`);
  }
}
