// `node tools/build-pages-cli.mjs` writes the generated pages; `--launch` writes nothing and exits 1 while an open
// document is still marked `datePending`.
import { placeholderDates, sync } from "./build-pages.mjs";

if (process.argv.includes("--launch")) {
  const left = placeholderDates();
  if (left.length === 0) process.exit(0);
  console.error(`Open documents still marked datePending (the date is not final):\n  ${left.join("\n  ")}`);
  process.exit(1);
}

const { written, deleted } = sync();
const lines = [...written.map((f) => `${f} (written)`), ...deleted.map((f) => `${f} (no content file builds it)`)];
if (lines.length > 0) console.log(`updated ${lines.length} file(s):\n  ${lines.join("\n  ")}`);
