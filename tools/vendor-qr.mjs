// Vendors the decoder of `qr` (the phone's Scan Code where the browser reads no codes itself) into public/js/vendor/qr-<hash>/.
// The npm tarball is hashed before it is read; its two files are taken as text, none of its scripts runs, and the repo's own
// esbuild bundles decodeQR alone, so the encoder's drawing, the batch reader and the detector stand-in stay out.
// usage: node tools/vendor-qr.mjs <tarball> <version>, which runs tools/rehash-immutable.mjs too.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { ROOT } from "./lib.mjs";
import { rehash } from "./rehash-immutable.mjs";

/** version to the `dist.integrity` of its tarball on registry.npmjs.org */
const PINNED = {
  "0.7.2": "sha512-yovYRuacJBJkG9fWSwcB2bKZhr58c04DpOXguDU+rAAoJZdi6/J3DtlomkKqdd1MutIptIK+kigWmT7LKz8y7A==",
};

const [tarball, version] = process.argv.slice(2);
if (!tarball || !version) throw new Error("usage: node tools/vendor-qr.mjs <tarball> <version>");
const actual = `sha512-${createHash("sha512").update(readFileSync(tarball)).digest("base64")}`;
if (actual !== PINNED[/** @type {keyof typeof PINNED} */ (version)])
  throw new Error(`the tarball's ${actual} is not pinned for ${version}: read its diff first`);

/** @param {string} name one file of the package, as text */
const member = (name) => {
  const r = spawnSync("tar", ["-xzOf", tarball, `package/${name}`], { encoding: "utf8", maxBuffer: 1 << 26 });
  if (r.status !== 0 || !r.stdout) throw new Error(`the tarball has no ${name}`);
  return r.stdout;
};
const work = mkdtempSync(join(tmpdir(), "qr-"));
try {
  for (const name of ["decode.js", "index.js"]) writeFileSync(join(work, name), member(name));
  // Its two files are free of side effects, as its package.json says, which stays behind.
  writeFileSync(join(work, "package.json"), '{"type":"module","sideEffects":false}');
  const made = await build({
    stdin: { contents: 'export { decodeQR } from "./decode.js";', resolveDir: work },
    absWorkingDir: work,
    bundle: true,
    minify: true,
    format: "esm",
    target: ["safari15.4", "chrome108", "firefox121"],
    write: false,
    legalComments: "none",
    banner: { js: `/*! qr ${version} (https://github.com/paulmillr/qr, MIT), its decoder, by tools/vendor-qr.mjs */` },
  });
  const vendor = `${ROOT}public/js/vendor/`;
  const dir = `${vendor}${readdirSync(vendor).find((name) => name.startsWith("qr-")) ?? "qr-2a16f699"}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/qr.js`, made.outputFiles[0]?.text ?? "");
  writeFileSync(`${dir}/LICENSE`, member("LICENSE-MIT"));
  writeFileSync(
    `${dir}/qr.d.ts`,
    `// Types for the vendored qr.js, which exports only decodeQR (tools/vendor-qr.mjs).
/** The text of the first QR code in a picture of RGBA pixels; throws where it finds none. */
export function decodeQR(image: { width: number; height: number; data: Uint8ClampedArray }): string;
`,
  );
  if (spawnSync(process.execPath, ["--check", `${dir}/qr.js`]).status !== 0) throw new Error("qr.js does not parse");
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log([...rehash()].map(([from, to]) => `${from} -> ${to}`).join("\n") || "unit name unchanged");
