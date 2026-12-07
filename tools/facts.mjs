// `node tools/facts.mjs` writes .facts/ (gitignored, one per worktree): what the code says, for an agent to read
// instead of a doc that could be stale. config.txt, errors.txt, routes.txt, schema.txt, tokens.txt, headers.txt.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { ERRORS } from "../public/js/shared/errors.js";
import { CONFIG_VARS } from "../src/worker/config.ts";
import { CSP, DYNAMIC_PAGES } from "../src/worker/headers.ts";
import { ADMIN_ONLY_PAGES, AUTH_SHELLS, MEMBER_PAGES, VARIANTS } from "../src/worker/page-registry.ts";
import { ROOT } from "./lib.mjs";
import { wranglerConfig } from "./wrangler-config.mjs";

const OUT = `${ROOT}.facts/`;
/** @param {string} rel */
const read = (rel) => readFileSync(`${ROOT}${rel}`, "utf8");

const deployed = wranglerConfig(read("wrangler.jsonc")).vars;
const config = Object.entries(CONFIG_VARS).map(([name, type]) => {
  const parsed = type.safeParse(undefined);
  const value =
    name in deployed
      ? `${deployed[name]}`
      : parsed.success && parsed.data !== undefined
        ? `${parsed.data} (default)`
        : "(unset)";
  return `${name} = ${value}  # ${type.description ?? ""}`;
});

const errors = Object.entries(ERRORS).map(([code, e]) => `${code} ${e.status} phone=${e.phone} screen=${e.screen}`);

const routes = [
  ...VARIANTS.map((v) => `${v.path} variant:${v.kind}${v.to ? ` -> ${v.to}` : ""}`),
  ...AUTH_SHELLS.map((p) => `${p} auth shell`),
  ...MEMBER_PAGES.map((p) => `${p} member page`),
  ...ADMIN_ONLY_PAGES.map((p) => `${p} admin-only page`),
  ...Object.entries(DYNAMIC_PAGES).map(
    ([p, s]) => `${p} csp:${s.policy}${s.file ? " +file origin" : ""}${s.r2 ? " +r2" : ""}`,
  ),
];

const schema = readdirSync(`${ROOT}migrations`)
  .sort()
  .flatMap((file) =>
    [...read(`migrations/${file}`).matchAll(/CREATE (?:UNIQUE )?(TABLE|INDEX) (?:IF NOT EXISTS )?(\w+)/g)].map(
      (m) => `${file} ${m[1]?.toLowerCase()} ${m[2]}`,
    ),
  );

const tokens = [...read("public/css/base.css").matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gm)].map((m) => `${m[1]}: ${m[2]}`);

const headers = Object.entries(CSP).map(([policy, csp]) => `${policy}: ${csp}`);

mkdirSync(OUT, { recursive: true });
for (const [name, lines] of Object.entries({ config, errors, routes, schema, tokens, headers })) {
  writeFileSync(`${OUT}${name}.txt`, `${lines.join("\n")}\n`);
}
console.log(
  `.facts: ${config.length} vars, ${errors.length} errors, ${routes.length} routes, ${schema.length} tables and indexes, ${tokens.length} tokens`,
);
