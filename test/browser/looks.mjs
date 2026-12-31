// The look of each screen at every size: public/dev/sizes.js (the sizes) by public/dev/looks.js (the states) by
// public/dev/rules.js (what is wrong anywhere). Beside the gate, not in it: it needs a browser.
//   npm run test:looks                        every list; exit 0 is no red and nothing unsettled
//   npm run test:looks -- demo waiting        those lists
//   npm run test:looks -- demo --sheets DIR   and one picture a state, all sizes side by side, in DIR
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { parseArgs } from "node:util";
import { LOOKS, SHAPES } from "../../public/dev/looks.js";
import { startChrome, startWorker, stop } from "./launch.mjs";

/** One list of states, or one sheet, from the first frame to its result. */
const RUN_MS = 180_000;

const { values, positionals } = parseArgs({ allowPositionals: true, options: { sheets: { type: "string" } } });
const asked = positionals.length ? positionals : Object.keys(LOOKS);

const began = Date.now();
let bad = 0;
try {
  const origin = await startWorker({ DEV_BUILD: "1" });
  // Log-in states run Cloudflare's test check, the one thing here from outside.
  const chrome = await startChrome(undefined, ["challenges.cloudflare.com"]);
  const { targetId } = await chrome.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await chrome.send("Target.attachToTarget", { targetId, flatten: true });
  const send = (/** @type {string} */ method, /** @type {object} */ params = {}) =>
    chrome.send(method, params, sessionId);
  await send("Emulation.setDeviceMetricsOverride", { width: 1896, height: 1400, deviceScaleFactor: 2, mobile: false });

  /** What fit.js found at this query. @param {string} query */
  async function sweep(query) {
    await send("Page.navigate", { url: `${origin}/dev/fit?${query}` });
    for (const end = Date.now() + RUN_MS; Date.now() < end; await pause(200)) {
      // A navigation under way destroys the context: ask again.
      const answer = await send("Runtime.evaluate", {
        expression: `location.search === ${JSON.stringify(`?${query}`)} && window.fitResult`,
        returnByValue: true,
      }).catch(() => null);
      if (answer?.result?.value) return answer.result.value;
    }
    throw new Error(`${query}: no result in ${RUN_MS / 1000} s`);
  }

  for (const look of asked) {
    const sizes = SHAPES[look] ? `&sizes=${SHAPES[look].join()}` : "";
    const { results = [], unknown = [], broken } = await sweep(`look=${look}${sizes}`);
    if (broken) throw new Error(`${look}: nothing swept, a planted case failed: ${broken}`);
    if (!results.length) throw new Error(`${look}: nothing ran; unknown: ${unknown.join(", ")}`);
    for (const { state, size, settled, fails } of results) {
      if (!settled) fails.unsettled = ["never held still, so not judged"];
      const found = Object.entries(fails);
      if (found.length) bad += 1;
      for (const [rule, what] of found) console.log(`${state} at ${size}, ${rule}: ${what.join("; ")}`);
    }
    if (!values.sheets) continue;
    mkdirSync(values.sheets, { recursive: true });
    for (const state of LOOKS[look] ?? [look]) {
      await sweep(`look=${state}${sizes}&sheet`);
      // The last frames are measured before they are painted.
      await pause(1000);
      const { data } = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
      writeFileSync(join(values.sheets, `${state}.png`), Buffer.from(data, "base64"));
    }
    console.log(`${look}: sheets in ${resolve(values.sheets)}`);
  }
  console.log(`looks: ${bad ? `${bad} red` : "passed"} in ${Math.round((Date.now() - began) / 1000)} s`);
  if (bad) process.exitCode = 1;
} catch (e) {
  console.error(`looks: ${e instanceof Error ? e.message : e}`);
  process.exitCode = 1;
} finally {
  stop();
}
