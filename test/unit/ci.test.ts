import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BASE_HEADERS, CSP } from "../../src/worker/headers.ts";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

describe("SITE-01 frame: no page can be framed", () => {
  it("SITE-01 frame: X-Frame-Options DENY on every response and frame-ancestors 'none' in every page policy", () => {
    expect(BASE_HEADERS["X-Frame-Options"]).toBe("DENY");
    for (const [policy, csp] of Object.entries(CSP)) {
      if (/^(api|api-revalidate|thumb|worker|file-)/.test(policy)) continue;
      expect(csp, policy).toContain("frame-ancestors 'none'");
    }
  });
});

describe("SITE-05 token scope: the deploy token is on one step", () => {
  const ci = read(".github/workflows/ci.yml");
  const deploy = ci.slice(ci.indexOf("\n  deploy:"));

  it("SITE-05 token: only the deploy job names a Cloudflare secret, in one env block", () => {
    expect(ci.slice(0, ci.indexOf("\n  deploy:"))).not.toMatch(/CLOUDFLARE|secrets\./);
    expect(deploy.match(/secrets\.CLOUDFLARE_API_TOKEN/g)).toHaveLength(1);
    expect(deploy).toMatch(/^ {4}environment: production$/m);
  });

  it("SITE-05 token: the token step installs nothing and builds nothing", () => {
    const step = deploy.slice(deploy.indexOf("tools/container-pin.mjs"), deploy.indexOf("CLOUDFLARE_ACCOUNT_ID"));
    expect(step).toContain("PREBUILT_DIST");
    expect(step).not.toMatch(/npm (ci|install|run)|npx/);
    expect(deploy).toContain("npm ci --ignore-scripts");
    expect(deploy).toContain("package-manager-cache: false");
  });

  it("SITE-05 token: the workflow runs on push only, so no fork or pull request reaches the secret", () => {
    expect(ci).not.toMatch(/pull_request|workflow_run/);
    expect(deploy).toMatch(/github\.event_name == 'push'/);
  });
});
