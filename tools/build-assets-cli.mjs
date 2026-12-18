// `node tools/build-assets-cli.mjs [root]` builds the pages (tools/build-pages.mjs writes the gitignored parts of
// public/) and then `<root>/dist` (default: this repo), with the `_headers` written from src/worker/headers.ts. Its own
// file, so it always builds: a "run as main" check in the module fails when the path is reached through a symlink.
// PREBUILT_DIST=1 skips the build: the deploy job holds a token and ships the check job's dist/ artifact as it is.
import { build } from "./build-assets.mjs";

// DEV_BUILD=1 (set by `npm run dev` only) adds public/dev/ and public/proto/ to dist/; CI and deploys never set it.
const dev = process.env.DEV_BUILD === "1";
// A dev build keeps earlier builds' v/ files for pages still open; DEV_PRUNE=1 (walk round) deletes them.
const keepOld = dev && process.env.DEV_PRUNE !== "1";

/** @param {{ written: string[], deleted: string[] }} result */
const report = ({ written, deleted }) => console.log(`dist: ${written.length} written, ${deleted.length} deleted`);

if (process.env.PREBUILT_DIST) {
  console.log("dist: prebuilt, not rebuilt");
} else if (process.argv[2]) {
  // A copy of the repo (tests): its pages are whatever its public/ holds, and it has no headers policy to write.
  report(build(process.argv[2], [], new Map(), dev, keepOld));
} else {
  const { sync } = await import("./build-pages.mjs");
  const { staticHeadersFile } = await import("./static-headers.mjs");
  report(
    build(
      undefined,
      sync().paths.map((rel) => rel.replace(/^public\//, "")),
      new Map([["_headers", staticHeadersFile]]),
      dev,
      keepOld,
    ),
  );
}
