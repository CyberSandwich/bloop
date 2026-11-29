// `node tools/build-assets-cli.mjs [root]` builds `<root>/dist` (default: this repo). Its own file, so it always
// builds: a "run as main" check in the module fails when the path is reached through a symlink.
// PREBUILT_DIST=1 skips the build: the deploy job holds a token and ships the check job's dist/ artifact as it is.
import { build } from "./build-assets.mjs";

if (process.env.PREBUILT_DIST) {
  console.log("dist: prebuilt, not rebuilt");
} else {
  const { written, deleted } = process.argv[2] ? build(process.argv[2]) : build();
  console.log(`dist: ${written.length} written, ${deleted.length} deleted`);
}
