// The uptime, jobs and public-page workflows' own scripts, run by bash as GitHub runs them, against a stand-in for the site and `gh`.
// Project `node`.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { load } from "js-yaml";
import { expect, it } from "vitest";

type Workflow = { jobs: { health: { env: { HEALTH_URL: string }; steps: { run: string }[] } } };
const health = (file: string) => (load(readFileSync(`.github/workflows/${file}`, "utf8")) as Workflow).jobs.health;
const script = health("uptime.yml").steps[0]?.run ?? "";

it.each([
  ["a good answer", [200], 0, 1],
  ["one bad answer, then a good one", [503, 200], 0, 2],
  ["two bad answers", [503, 503], 1, 2],
  ["a redirect to somewhere else", [302, 302], 1, 2],
  ["silence", [null, null], 1, 2],
])("REL-16 uptime: %s", async (_name, answers, code, tries) => {
  let asked = 0;
  const server = createServer((_req, res) => {
    const status = answers[asked++];
    // Silence is a closed connection: curl reports it as it does a timeout, without the ten seconds.
    if (status) res.writeHead(status, { Location: "/" }).end("body");
    else res.destroy();
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const env = { PATH: process.env.PATH, HEALTH_URL: url, WAIT_SECONDS: "0" };
  const run = spawn("bash", ["-e", "-c", script], { env });
  let out = "";
  run.stdout.on("data", (chunk) => {
    out += chunk;
  });
  const [exit] = await once(run, "close");
  server.close();
  expect([exit, asked]).toEqual([code, tries]);
  expect(out).not.toContain("body");
});

it("REL-16 uptime asks whether rooms work, so a late job never reads as an outage", () => {
  expect(health("uptime.yml").env.HEALTH_URL).toBe("https://bloop.here/api/health?of=rooms");
});

it.each([
  ["jobs", "all good", 200, 200, "0", 0, "all: 200"],
  ["jobs", "a late job, the first time today", 503, 200, "0", 1, "::error::"],
  ["jobs", "a late job, told earlier today", 503, 200, "1", 0, "already mailed today"],
  ["jobs", "an outage, which the uptime check tells", 503, 503, "0", 0, "rooms do not work"],
  ["jobs", "a late job, and GitHub does not say whether it was told", 503, 200, "fail", 1, "all: 503"],
  ["public-page", "open", 200, 200, "0", 0, "page: 200"],
  ["public-page", "not open, the first time today", 404, 200, "0", 1, "::error::"],
  ["public-page", "not open, told earlier today", 404, 200, "1", 0, "already mailed today"],
  ["public-page", "not open, and GitHub does not say whether it was told", 404, 200, "fail", 1, "page: 404"],
])("REL-16 %s: %s", async (file, _name, all, rooms, told, code, says) => {
  const server = createServer((req, res) => {
    res.writeHead(req.url === "/?of=rooms" ? rooms : all).end("body");
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const bin = mkdtempSync(join(tmpdir(), "bloop-jobs-"));
  try {
    writeFileSync(join(bin, "gh"), '#!/bin/sh\n[ "$TOLD" != fail ] || exit 1\necho "$TOLD"\n');
    chmodSync(join(bin, "gh"), 0o755);
    const env = {
      PATH: `${bin}:${process.env.PATH}`,
      HEALTH_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
      WAIT_SECONDS: "0",
      GITHUB_REPOSITORY: "o/r",
      TOLD: told,
    };
    const run = spawn("bash", ["-e", "-c", health(`${file}.yml`).steps[0]?.run ?? ""], { env });
    let out = "";
    run.stdout.on("data", (chunk) => {
      out += chunk;
    });
    const [exit] = await once(run, "close");
    expect(exit).toBe(code);
    expect(out).toContain(says);
    expect(out).not.toContain("body");
  } finally {
    server.close();
    rmSync(bin, { recursive: true, force: true });
  }
});
