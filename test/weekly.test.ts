// The weekly workflow's alerts script, run by bash as GitHub runs it, with a stand-in for `gh`. Project `node`.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { load } from "js-yaml";
import { expect, it } from "vitest";

type Workflow = { jobs: { alerts: { steps: { run: string }[] } } };
const { jobs } = load(readFileSync(".github/workflows/weekly.yml", "utf8")) as Workflow;
const script = jobs.alerts.steps[0]?.run ?? "";

it.each([
  ["nothing open", "", "", 0, "0 open"],
  ["two of one kind and one of the other", "40\n39", "7", 1, "3 open"],
  ["an API that refuses", "fail", "", 1, ""],
])("weekly alerts: %s", (_name, code, deps, status, says) => {
  const bin = mkdtempSync(join(tmpdir(), "bloop-weekly-"));
  try {
    const gh = join(bin, "gh");
    writeFileSync(
      gh,
      '#!/bin/sh\ncase "$*" in *code-scanning*) out=$CODE ;; *) out=$DEPS ;; esac\n[ "$out" != fail ] || exit 1\nprintf "%s" "$out"\n',
    );
    chmodSync(gh, 0o755);
    const env = { PATH: `${bin}:${process.env.PATH}`, GITHUB_REPOSITORY: "o/r", CODE: code, DEPS: deps };
    const run = spawnSync("bash", ["-e", "-c", script], { env, encoding: "utf8" });
    expect(run.status).toBe(status);
    expect(run.stdout).toContain(says);
    expect(run.stdout).not.toMatch(/40|39|7/);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});
