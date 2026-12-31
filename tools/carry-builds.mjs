// Takes the page files of the releases before this one along, so that a page opened before it still finds what it has
// not loaded yet (SITE-11): each release's scripts and sheets lie in a folder of its own, /v/<build>/
// (build-prefix.mjs), and the host serves the files of the newest release alone.
//   node tools/carry-builds.mjs https://bloop.here     run by the deploy job on the built dist/, before it ships
// Each release publishes a list of its files, /v/builds.json; the next one reads that list and the files from the live
// site, checks each against its hash and writes its own list. It never stops a release: what it cannot get whole stays
// behind, with a warning, and pages of that build say "Didn't Load" with Reload.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { ROOT } from "./lib.mjs";

/** The list, under dist/ and on the site. */
export const LIST = "v/builds.json";
/**
 * Set to false for a release that mends a security fault in a page script or cleans up after a break-in, and back to true
 * in the next: that one then finds the mended build alone. The step in ci.yml stays as it is.
 */
const CARRY = true;
/**
 * Counted from the release that replaced a build: twice the longest session, 12 hours. Judged at a release, so a build
 * stays reachable until the first one after that.
 */
const KEEP_MS = 24 * 3_600_000;
/** A build is some 390 files and 0.8 MB: with these a release stays far below the host's 20,000 files. */
const MAX_BUILDS = 10;
const MAX_FILES = 6000;
const MAX_BYTES = 20_000_000;
const MAX_FILE_BYTES = 2_000_000;
const MAX_LIST_BYTES = 2_000_000;
const AT_ONCE = 20;
/** For all of it: a hotfix waits no longer. */
const PATIENCE_MS = 45_000;

const BUILD = /^[0-9a-f]{12}$/;
/** What a build publishes: no source map, and nothing a browser would open as a page. No segment starts with a dot, so none leads out of the folder. */
const FILE = /^(?:js|css)(?:\/[\w-][\w.-]*)+\.(?:js|css|txt)$/;
/** How far the clocks of two releases may differ. */
const CLOCKS_MS = 5 * 60_000;
const HASH = /^[0-9a-f]{64}$/;

/** `left`: when a release replaced it, null while it is the newest. @typedef {{build: string, left: string | null, files: Record<string, string>}} Build */

/** @param {Buffer | string} bytes */
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const said = (/** @type {unknown} */ error) => (error instanceof Error ? error.message : String(error));

/** The one build in dist/. @param {string} dist @returns {Build} */
function ownBuild(dist) {
  const names = readdirSync(join(dist, "v")).filter((name) => BUILD.test(name));
  const [build] = names;
  if (!build || names.length > 1) throw new Error(`dist/v holds ${names.length} builds, not one`);
  const root = join(dist, "v", build);
  /** @type {Record<string, string>} */
  const files = {};
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const rel = relative(root, path).split(sep).join("/");
    if (entry.isFile() && FILE.test(rel)) files[rel] = sha256(readFileSync(path));
  }
  return { build, left: null, files };
}

/** Whole or not at all: a reader never meets half a list. @param {string} dist @param {Build[]} builds */
function writeList(dist, builds) {
  const path = join(dist, LIST);
  writeFileSync(`${path}.tmp`, `${JSON.stringify({ builds })}\n`);
  renameSync(`${path}.tmp`, path);
}

/** @param {string} text @param {number} now @returns {Build[]} */
function readList(text, now) {
  const { builds } = JSON.parse(text);
  for (const { build, left, files } of builds) {
    const fits =
      BUILD.test(build) &&
      (left === null || Date.parse(left) <= now + CLOCKS_MS) &&
      Object.entries(files).every(([rel, hash]) => FILE.test(rel) && HASH.test(String(hash)));
    if (!fits) throw new Error("not a list of builds");
  }
  return builds;
}

/**
 * @param {string} dist the built folder, with this release's one build
 * @param {string} origin the live site
 * @param {{now?: number, patience?: number, older?: boolean}} [options] `older` false: this release's build alone
 * @returns {Promise<{carried: string[], warnings: string[]}>}
 */
export async function carry(dist, origin, { now = Date.now(), patience = PATIENCE_MS, older = true } = {}) {
  const own = ownBuild(dist);
  // First of all, so that the next release can take this one along whatever becomes of the older ones.
  writeList(dist, [own]);
  if (!older) return { carried: [], warnings: [] };
  const signal = AbortSignal.timeout(patience);
  /** @type {string[]} */
  const warnings = [];

  /** The bytes at a path of the site, null when there is nothing. An answer that leads elsewhere is a failure. @param {string} path @param {number} most */
  async function get(path, most, until = signal) {
    const res = await fetch(`${origin}/${path}`, { redirect: "error", signal: until });
    if (res.status === 404) return null;
    if (!res.ok || !res.body) throw new Error(`/${path} answered ${res.status}`);
    const parts = [];
    let size = 0;
    for await (const part of res.body) {
      size += part.length;
      if (size > most) throw new Error(`/${path} is too large`);
      parts.push(part);
    }
    return Buffer.concat(parts);
  }

  /** @type {Build[]} */
  let old = [];
  try {
    const list = await get(LIST, MAX_LIST_BYTES);
    if (list) old = readList(list.toString("utf8"), now);
  } catch (error) {
    warnings.push(`no older build goes along: ${said(error)}`);
  }
  const wanted = old
    .map((b) => ({ ...b, left: b.left ?? new Date(now).toISOString() }))
    .filter((b) => b.build !== own.build && now - Date.parse(b.left) <= KEEP_MS)
    .sort((a, b) => Date.parse(b.left) - Date.parse(a.left))
    .slice(0, MAX_BUILDS);

  /** @type {Build[]} */
  const carried = [];
  let room = { files: MAX_FILES, bytes: MAX_BYTES };
  for (const one of wanted) {
    // The first file that fails ends the asking for the rest of its build.
    const stop = new AbortController();
    const until = AbortSignal.any([signal, stop.signal]);
    try {
      const names = Object.keys(one.files);
      const left = { files: room.files - names.length, bytes: room.bytes };
      if (left.files < 0) throw new Error("too many files");
      /** @type {Map<string, Buffer>} */
      const got = new Map();
      const work = names.values();
      const worker = async () => {
        for (const rel of work) {
          const bytes = await get(`v/${one.build}/${rel}`, MAX_FILE_BYTES, until);
          if (!bytes || sha256(bytes) !== one.files[rel]) throw new Error(`${rel} is not the file its list names`);
          left.bytes -= bytes.length;
          if (left.bytes < 0) throw new Error("too many bytes");
          got.set(rel, bytes);
        }
      };
      await Promise.all(Array.from({ length: AT_ONCE }, worker));
      for (const [rel, bytes] of got) {
        const path = join(dist, "v", one.build, rel);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, bytes);
      }
      room = left;
      carried.push(one);
      writeList(dist, [own, ...carried]);
    } catch (error) {
      stop.abort();
      warnings.push(`build ${one.build} stays behind: ${said(error)}`);
    }
  }
  return { carried: carried.map((b) => b.build), warnings };
}

if (process.argv[1]?.endsWith("carry-builds.mjs")) {
  const warn = (/** @type {string} */ what) => console.log(`::warning::carry-builds: ${what.replace(/\s+/g, " ")}`);
  try {
    const { protocol, origin } = new URL(process.argv[2] ?? "");
    if (protocol !== "https:") throw new Error("usage: node tools/carry-builds.mjs https://<the live site>");
    const { carried, warnings } = await carry(join(ROOT, "dist"), origin, { older: CARRY });
    for (const one of warnings) warn(one);
    console.log(`carry-builds: older builds that go along: ${carried.join(", ") || "none"}`);
  } catch (error) {
    warn(said(error));
  }
}
