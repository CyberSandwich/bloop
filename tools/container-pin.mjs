// The converter image reference in wrangler.jsonc is all zeros in the shape wrangler checks (it loads the config in dev
// and in tests). The deploy step runs this first: it writes the digest from container/digest.txt (the one place a pin
// is written, CONV-06) and the account id from CLOUDFLARE_ACCOUNT_ID, which the repo never holds.
//   node tools/container-pin.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { ROOT } from "./lib.mjs";

const NO_ACCOUNT = "0".repeat(32);
const NO_DIGEST = `sha256:${"0".repeat(64)}`;
const IMAGE = (/** @type {string} */ account, /** @type {string} */ digest) =>
  `registry.cloudflare.com/${account}/bloop-converter@${digest}`;

/** wrangler.jsonc with the image's digest filled in; the account stays the zeros.
 * @param {string} config @param {string} digest "sha256:<64 hex>" */
export function withDigest(config, digest) {
  if (!/^sha256:[0-9a-f]{64}$/.test(digest) || digest === NO_DIGEST)
    throw new Error("container/digest.txt is not a sha256 digest");
  if (!config.includes(IMAGE(NO_ACCOUNT, NO_DIGEST))) throw new Error("wrangler.jsonc has no image placeholder to pin");
  return config.replaceAll(IMAGE(NO_ACCOUNT, NO_DIGEST), IMAGE(NO_ACCOUNT, digest));
}

/** wrangler.jsonc with the account id filled in. Refuses anything but 32 lowercase hex that is not all zeros: the zeros
 * are the placeholder, and a deploy must not ship them.
 * @param {string} config @param {string | undefined} accountId */
export function withAccount(config, accountId) {
  if (!accountId || !/^[0-9a-f]{32}$/.test(accountId) || accountId === NO_ACCOUNT)
    throw new Error("CLOUDFLARE_ACCOUNT_ID is unset or not a 32-character hex account id");
  if (!config.includes(`registry.cloudflare.com/${NO_ACCOUNT}/`))
    throw new Error("wrangler.jsonc has no account placeholder to fill");
  return config.replaceAll(`registry.cloudflare.com/${NO_ACCOUNT}/`, `registry.cloudflare.com/${accountId}/`);
}

/** Only a CI job may fill the account: a local run would write the real id into the tracked wrangler.jsonc of a public
 * repo.
 * @param {string} config @param {Record<string, string | undefined>} env */
export function fillAccount(config, env) {
  if (env.GITHUB_ACTIONS !== "true")
    throw new Error("container-pin runs only in GitHub Actions: it writes the account id into wrangler.jsonc");
  return withAccount(config, env.CLOUDFLARE_ACCOUNT_ID);
}

if (process.argv[1]?.endsWith("container-pin.mjs")) {
  const config = `${ROOT}wrangler.jsonc`;
  const pinned = withDigest(readFileSync(config, "utf8"), readFileSync(`${ROOT}container/digest.txt`, "utf8").trim());
  writeFileSync(config, fillAccount(pinned, process.env));
}
