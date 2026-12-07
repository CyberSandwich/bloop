// The converter image's package pins are one edit (the ARG block in Dockerfile) plus apt.lock; this catches a half
// edit in seconds instead of after a full image build.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const dockerfile = read("container/Dockerfile");
const arg = (name) => new RegExp(`^ARG ${name}=(\\S+)$`, "m").exec(dockerfile)?.[1];
const lock = read("container/apt.lock").trim().split("\n");

test("both snapshot dates are timestamps and the sources are the dated archives", () => {
  for (const name of ["DEBIAN_SNAPSHOT", "DEBIAN_SECURITY_SNAPSHOT"]) assert.match(arg(name) ?? "", /^\d{8}T\d{6}Z$/);
  assert.match(dockerfile, /snapshot\.debian\.org\/archive\/debian\/\$\{DEBIAN_SNAPSHOT\}\//);
  assert.match(dockerfile, /snapshot\.debian\.org\/archive\/debian-security\/\$\{DEBIAN_SECURITY_SNAPSHOT\}\//);
});

test("every LibreOffice package the image installs names the one pinned version", () => {
  assert.match(arg("LO_VERSION") ?? "", /^\d+:\d+\.\d+\.\d+\.\d+-\S+$/);
  assert.equal(dockerfile.match(/libreoffice-(impress|writer|calc)=\$\{LO_VERSION\}/g)?.length, 3);
  assert.doesNotMatch(dockerfile, /libreoffice-(impress|writer|calc)(?!=\$\{LO_VERSION\})/);
});

test("apt.lock is sorted, one name and version per line, and holds the pinned LibreOffice", () => {
  assert.deepEqual(
    lock,
    [...lock].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  for (const line of lock) assert.match(line, /^[a-z0-9][a-z0-9+.-]*(:[a-z0-9]+)? \S+$/, line);
  const version = arg("LO_VERSION");
  for (const pkg of ["libreoffice-core", "libreoffice-impress", "libreoffice-writer", "libreoffice-calc"])
    assert.ok(lock.includes(`${pkg} ${version}`), `${pkg} ${version} missing from apt.lock`);
});

test("the publish and corpus builds take the Dockerfile's pins, with no override", () => {
  for (const file of [".github/workflows/container.yml", ".github/workflows/weekly.yml"])
    assert.doesNotMatch(read(file), /--build-arg\s+"?(DEBIAN_|LO_VERSION|APT_LOCK)/, file);
});
