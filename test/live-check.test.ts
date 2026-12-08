// live-check names an unreachable origin once and exits non-zero instead of listing every URL as a miss. Project `node`.
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const run = (...args: string[]) =>
  spawnSync(process.execPath, ["tools/live-check.mjs", ...args], {
    encoding: "utf8",
    env: { ...process.env, NODE_USE_ENV_PROXY: "", HTTP_PROXY: "", HTTPS_PROXY: "", http_proxy: "", https_proxy: "" },
  });

describe("live-check network failure", () => {
  it("reports one network error and exits 69 for a refused connection", () => {
    const r = run("http://127.0.0.1:1");
    expect(r.status).toBe(69);
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
    expect(r.stderr).toContain("network error");
  });

  it("reports one network error for a name that does not resolve", () => {
    const r = run("http://no-such-host.invalid");
    expect(r.status).toBe(69);
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
  });

  it("exits non-zero with usage when no origin is given", () => {
    const r = run();
    expect(r.status).toBe(64);
    expect(r.stderr).toContain("usage");
  });
});
