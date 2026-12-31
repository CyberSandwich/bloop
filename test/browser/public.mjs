// Public pages end to end in a real browser, on this machine alone: `npm run build`, then `node test/browser/public.mjs`.
// Start it from a terminal, in this folder: it needs a Chrome that can start. It stops what it started.
// The app and the public Worker run side by side over one new, empty state folder, and a Chrome with an empty profile of its
// own does what a member, a visitor and an admin do: claim a name, share a link and a deck, look, open signed out, replace,
// trash, report, hide, appeal. Exits 0 when all of it held. `--apart` gives the app a bucket the public Worker never reads,
// which is how it stands when nothing is projected: the run must then fail.
// Not part of the suite: it needs Chrome (CHROME names another one), and the report form loads Cloudflare's widget there.
// Nothing else goes out: the Workers reach this machine alone (`NEAR`).
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { missingFor } from "../../src/worker/public/gate.ts";
import { ROOT } from "../../tools/lib.mjs";
import { wranglerConfig } from "../../tools/wrangler-config.mjs";
import { createTrail } from "./trail.mjs";

const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const WRANGLER = join(ROOT, "node_modules/wrangler/bin/wrangler.js");
const NAME = "ada-okafor";
const DECK = join(ROOT, "src/worker/seams/file-source/demo-files/demo-deck.pptx");
/** Off the public address at most this long after a change (the promise is 60 seconds). */
const GONE_MS = 60_000;

/**
 * Runs before a Worker's own code: its requests stay on this machine. The answer to the form's token is stood in for, as
 * Cloudflare's test secret would give it; anything else fails as it does offline.
 */
const NEAR = `const real = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const { href, hostname } = new URL(input instanceof Request ? input.url : input);
  if (hostname === "localhost" || hostname === "127.0.0.1") return real(input, init);
  if (href === "https://challenges.cloudflare.com/turnstile/v0/siteverify")
    return Response.json({ success: true, hostname: "example.com" });
  console.log(JSON.stringify({ evt: "kept_near", hostname }));
  throw new TypeError("not from the local pair");
};
`;

/** @type {(() => void)[]} */
const ends = [];
const trail = createTrail();
const token = (bytes = 16) => randomBytes(bytes).toString("base64url");
const pause = (/** @type {number} */ ms) => new Promise((done) => setTimeout(done, ms));

/** Asks until the answer is truthy. @template T @param {string} what @param {() => Promise<T>} ask @param {number} [ms] */
async function until(what, ask, ms = 20_000) {
  const end = Date.now() + ms;
  /** @type {unknown} */
  let last;
  for (;;) {
    try {
      last = await ask();
      if (last) return /** @type {NonNullable<T>} */ (last);
    } catch (e) {
      last = e;
    }
    if (Date.now() > end)
      throw new Error(`${what}: not after ${ms / 1000} s (${last instanceof Error ? last.message : last})`);
    await pause(250);
  }
}

// ---- The pair -----------------------------------------------------------------------------------------------------------

/** @returns {Promise<number>} */
const freePort = () =>
  new Promise((done) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
      server.close(() => done(port));
    });
  });

/** Both Workers on ports of their own, with a member and an admin logged in and every step before public pages done. */
export async function startPair({ apart = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bloop-pair-"));
  ends.push(() => rmSync(dir, { recursive: true, force: true }));
  const [app, pages] = [await freePort(), await freePort()].map((port) => ({
    port,
    origin: `http://localhost:${port}`,
  }));
  if (!app || !pages) throw new Error("no port");
  const state = join(dir, "state");
  const env = {
    ...process.env,
    WRANGLER_SEND_METRICS: "false",
    WRANGLER_LOG_PATH: join(dir, "logs"),
    WRANGLER_REGISTRY_PATH: join(dir, "registry"),
    CLOUDFLARE_CF_FETCH_ENABLED: "false",
  };
  writeFileSync(join(dir, "near.js"), NEAR);
  const config = (/** @type {string} */ name, /** @type {(c: Record<string, any>) => object} */ change) => {
    const read = wranglerConfig(readFileSync(join(ROOT, `${name}.jsonc`), "utf8"));
    const { build, routes, ...kept } = read;
    const path = join(dir, `${name}.json`);
    const { directory } = read.assets;
    const [main, own] = [join(dir, `${name}.main.js`), JSON.stringify(join(ROOT, read.main))];
    writeFileSync(main, `import "./near.js";\nexport * from ${own};\nexport { default } from ${own};\n`);
    writeFileSync(
      path,
      JSON.stringify({
        ...kept,
        main,
        assets: { ...read.assets, directory: join(ROOT, directory) },
        ...change(read),
      }),
    );
    return path;
  };
  const appConfig = config("wrangler", (c) => ({
    d1_databases: [{ ...c.d1_databases[0], migrations_dir: join(ROOT, "migrations") }],
    // The bucket is the run's own, in place of the config's where it has one: bound twice, wrangler refuses the config.
    r2_buckets: [
      ...c.r2_buckets.filter((/** @type {{binding: string}} */ b) => b.binding !== "PUBLIC_PAGES"),
      { binding: "PUBLIC_PAGES", bucket_name: apart ? "bloop-apart" : "bloop-public" },
    ],
    vars: {
      ...c.vars,
      CONVERT_MODE: "stub",
      PUBLIC_CHECKS: "stub",
      PUBLIC_PAGES_ORIGIN: pages.origin,
      CF_ANALYTICS_TOKEN: "none",
    },
  }));
  const pagesConfig = config("wrangler.public", (c) => ({
    r2_buckets: [{ binding: "PUBLIC_PAGES", bucket_name: "bloop-public" }],
    // The local runtime has no trace of the cache.
    vars: { ...c.vars, PUBLIC_PAGES_ORIGIN: pages.origin, APP_ORIGIN: app.origin, FRESH_FROM: "bucket" },
  }));

  const run = (/** @type {string[]} */ ...args) => {
    const r = spawnSync(
      process.execPath,
      [WRANGLER, ...args, "--local", "--persist-to", state, "--config", appConfig],
      { encoding: "utf8", env },
    );
    if (r.status !== 0) throw new Error(`wrangler ${args.slice(0, 3).join(" ")}: ${r.stdout}${r.stderr}`);
    return r.stdout;
  };
  /** @param {string} command */
  const sql = (command) => JSON.parse(run("d1", "execute", "bloop", "--json", "--command", command))[0].results;

  run("d1", "migrations", "apply", "bloop");
  const [now, day] = [Date.now(), 86_400_000];
  const who = (/** @type {string} */ email) => ({ id: token(), email, sid: token(32), key: token() });
  const people = { member: who("ada@example.test"), admin: who("admin@example.test") };
  const settings = {
    launch_mode: "open",
    ...Object.fromEntries([...missingFor("links", {}, 0), ...missingFor("files", {}, 0)].map((k) => [k, "2020-01-01"])),
  };
  sql(
    [
      ...Object.values(people).flatMap((p) => [
        `INSERT INTO app_user (id, tid, oid, email, email_norm, created_at, last_seen_at) VALUES ('${p.id}', 'email', '${p.id}', '${p.email}', '${p.email}', ${now}, ${now})`,
        `INSERT INTO passkey (id, user_id, public_key, sign_count, backed_up, name, created_at) VALUES ('${p.key}', '${p.id}', x'00', 0, 1, 'Passkey', ${now - 2 * day})`,
        `INSERT INTO phone_session (id_hash, user_id, created_at, last_seen_at, expires_at, public_id, method, label, reauth_at) VALUES ('${createHash("sha256").update(p.sid).digest("hex")}', '${p.id}', ${now}, ${now}, ${now + day}, '${token()}', 'passkey:${p.key}', 'Chrome', ${now})`,
      ]),
      ...Object.entries(settings).map(
        ([key, value]) => `INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('${key}', '${value}', 0)`,
      ),
    ].join("; "),
  );

  let log = "";
  /** Starts one and waits for it: two that start at once can pick the same port for their own use. */
  const dev = async (
    /** @type {string} */ path,
    /** @type {{port: number, origin: string}} */ at,
    /** @type {string} */ asks,
    /** @type {string[]} */ ...more
  ) => {
    const args = [
      "dev",
      "--config",
      path,
      "--ip",
      "127.0.0.1",
      "--port",
      String(at.port),
      "--inspector-port",
      String(await freePort()),
    ];
    args.push("--persist-to", state, "--infer-origin-from-routes=false", ...more);
    const child = spawn(process.execPath, [WRANGLER, ...args], { stdio: ["ignore", "pipe", "pipe"], env });
    for (const out of [child.stdout, child.stderr]) out.on("data", (d) => (log += d));
    ends.push(() => child.kill("SIGTERM"));
    await until(path, async () => (await fetch(at.origin + asks)).ok, 90_000).catch((e) => {
      throw new Error(`${e.message}\n${log.slice(-3000)}`);
    });
  };
  await dev(
    appConfig,
    app,
    "/api/health",
    "--enable-containers=false",
    "--env-file",
    join(ROOT, ".dev.vars.example"),
    "--var",
    `PUBLIC_ORIGIN:${app.origin}`,
    "--var",
    "FILE_SOURCE:library",
  );
  await dev(pagesConfig, pages, "/robots.txt");
  /** The five-minute job. Its first run starts the guard without which nothing is copied or taken away. */
  const job = () => fetch(`${app.origin}/cdn-cgi/local/scheduled?cron=${encodeURIComponent("*/5 * * * *")}`);
  await job();
  return { app: app.origin, pages: pages.origin, sql, job, people, log: () => log };
}

export const stop = () => {
  for (const end of ends.splice(0).reverse()) end();
};

// ---- The browser --------------------------------------------------------------------------------------------------------

/** A Chrome of the run's own, spoken to over a pipe: no port anyone else could reach. */
function startBrowser() {
  const dir = mkdtempSync(join(tmpdir(), "bloop-chrome-"));
  ends.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const flags = [
    "--headless=new",
    "--remote-debugging-pipe",
    `--user-data-dir=${dir}`,
    "--no-first-run",
    "--no-default-browser-check",
  ];
  const child = spawn(CHROME, [...flags, "--window-size=1280,900", "about:blank"], {
    stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"],
  });
  let [err, buffer, last] = ["", "", 0];
  child.stderr?.on("data", (d) => (err += d));
  /** @type {Map<number, {done: (value: any) => void, fail: (error: Error) => void}>} */
  const asked = new Map();
  /** Whose page a session is. @type {Map<string, string>} */
  const names = new Map();
  child.on("exit", (code) => {
    for (const { fail } of asked.values()) fail(new Error(`Chrome ended (${code}): ${err.slice(-600)}`));
  });
  ends.push(() => child.kill("SIGTERM"));
  const [to, from] = [/** @type {import("node:stream").Writable} */ (child.stdio[3]), child.stdio[4]];
  from?.on("data", (d) => {
    const parts = (buffer + d).split("\0");
    buffer = parts.pop() ?? "";
    for (const part of parts) {
      const { id, result, error, method, params, sessionId } = JSON.parse(part);
      if (method) trail.event(names.get(sessionId) ?? "", method, params);
      else if (error) asked.get(id)?.fail(new Error(error.message));
      else asked.get(id)?.done(result);
      asked.delete(id);
    }
  });
  /** @param {string} method @param {object} [params] @param {string} [sessionId] @returns {Promise<any>} */
  const send = (method, params = {}, sessionId) =>
    new Promise((done, fail) => {
      if (child.exitCode !== null) return fail(new Error(`Chrome ended: ${err.slice(-600)}`));
      asked.set(++last, { done, fail });
      to.write(`${JSON.stringify({ id: last, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });

  /** A person with cookies of their own: one tab. @param {string} name @param {string} origin @param {string} [sid] */
  return async (name, origin, sid) => {
    const { browserContextId } = await send("Target.createBrowserContext");
    if (sid) {
      const cookie = { name: "__Host-bloop_sid", value: sid, url: origin, path: "/", secure: true, httpOnly: true };
      await send("Storage.setCookies", { browserContextId, cookies: [cookie] });
    }
    const { targetId } = await send("Target.createTarget", {
      url: "about:blank",
      browserContextId,
      width: 1280,
      height: 900,
    });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    names.set(sessionId, name);
    await send("Network.enable", {}, sessionId);
    return new Tab(name, (method, params) => send(method, params, sessionId));
  };
}

class Tab {
  /** @param {string} name @param {(method: string, params?: object) => Promise<any>} send */
  constructor(name, send) {
    this.name = name;
    this.send = send;
  }
  /** What `code` gives in the page. @param {string} code @returns {Promise<any>} */
  async ask(code) {
    const { result, exceptionDetails } = await this.send("Runtime.evaluate", {
      expression: `(async () => (${code}))()`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }
  /** @param {string} url */
  async go(url) {
    await this.send("Page.navigate", { url });
    await until(url, () =>
      this.ask(`location.href.startsWith(${JSON.stringify(url)}) && document.readyState === "complete"`),
    );
  }
  /** Until the page, or its preview, says this. @param {string} words @param {number} [ms] */
  says(words, ms) {
    const all = `[document, ...[...document.querySelectorAll("iframe")].map((f) => f.contentDocument)].map((d) => d?.body?.innerText).join()`;
    return until(`"${words}"`, () => this.ask(`${all}.includes(${JSON.stringify(words)})`), ms).catch(async (e) => {
      throw new Error(`${e.message}; the page: ${String(await this.ask(all)).slice(0, 1500)}`);
    });
  }
  /**
   * Where the first of `selector` can be pressed: in view, at rest and with nothing over it.
   * @param {string} selector @param {string} [words] of those, the one whose text or label starts like this
   */
  spot(selector, words = "") {
    const code = `(async () => {
      const said = (e) => [e.textContent.trim(), e.getAttribute("aria-label")];
      const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.checkVisibility() && !e.disabled && (!${JSON.stringify(words)} || said(e).some((t) => t?.startsWith(${JSON.stringify(words)}))));
      if (!e) return null;
      e.scrollIntoView({ block: "center", behavior: "instant" });
      const at = () => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
      const was = at();
      await new Promise((done) => setTimeout(done, 80));
      const { x, y } = at();
      const top = document.elementFromPoint(x, y);
      return was.x === x && was.y === y && top && (e.contains(top) || top.contains(e)) ? { x, y } : null;
    })()`;
    return until(`${selector} ${words}`, () => this.ask(code));
  }
  /** @param {string} selector @param {string} [words] @param {"left" | "right"} [button] */
  async press(selector, words, button = "left") {
    const at = { ...(await this.spot(selector, words)), button, clickCount: 1 };
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
      await this.send("Input.dispatchMouseEvent", { ...at, type });
    trail.note(this.name, `pressed ${selector} at ${Math.round(at.x)}, ${Math.round(at.y)}`);
  }
  /** @param {string} selector @param {string} text */
  async type(selector, text) {
    await this.press(selector);
    await this.send("Input.insertText", { text });
  }
}

// ---- What the three do --------------------------------------------------------------------------------------------------

async function main() {
  const pair = await startPair({ apart: process.argv.includes("--apart") });
  const { app, pages, people, sql } = pair;
  const step = (/** @type {string} */ what) => process.stdout.write(`${what}\n`);
  /** @param {"member" | "admin"} who @param {string} method @param {string} path @param {object} [body] */
  const call = async (who, method, path, body) => {
    const headers = {
      Cookie: `__Host-bloop_sid=${people[who].sid}`,
      Origin: app,
      "Content-Type": "application/json",
      "Idempotency-Key": crypto.randomUUID(),
    };
    const res = await fetch(app + path, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return res.json();
  };
  /** Sends the deck as the library does, and waits for its slides. @param {{onClash?: "replace"}} [end] @returns {Promise<string>} its id */
  const upload = async (end = {}) => {
    const bytes = readFileSync(DECK);
    const fingerprint = createHash("sha256").update(bytes).digest("hex");
    const about = { name: "Deck.pptx", bytes: bytes.length, fingerprint, allowDuplicate: true };
    const { uploadId, fileId, partBytes, urls } = await call("member", "POST", "/api/uploads", about);
    for (const { n, url } of urls) {
      const headers = { Cookie: `__Host-bloop_sid=${people.member.sid}`, Origin: app };
      const body = bytes.subarray((n - 1) * partBytes, n * partBytes);
      const sent = await fetch(new URL(url, app), { method: "PUT", headers, body });
      if (!sent.ok) throw new Error(`part ${n}: ${sent.status} ${await sent.text()}`);
    }
    await call("member", "POST", `/api/uploads/${uploadId}/complete`, end);
    const slides = () => sql(`SELECT status FROM derived WHERE file_id = '${fileId}'`)[0]?.status;
    await until("the slides", async () => slides() === "done", 60_000);
    return fileId;
  };
  const status = async (/** @type {string} */ address) => (await fetch(address)).status;
  /** @param {string} address @param {number} code @param {number} [ms] */
  const answers = (address, code, ms) =>
    until(`${address} answers ${code}`, async () => (await status(address)) === code, ms);
  const open = async () => {
    for (const key of ["public", "public_files"])
      await call("admin", "PUT", `/api/admin/settings/${key}`, { value: "on", reason: "Every step is done" });
  };
  /** The five-minute job makes the copies. Without Cloudflare's figures its brake says "back soon", so pages are opened again. */
  const work = async () => {
    await pair.job();
    // To turn pages on puts files off for a moment, and a hash job that sees that gives up.
    const busy = "SELECT 1 FROM hash_job WHERE status IN ('queued', 'running')";
    await until("the hashes", async () => sql(busy).length === 0, 60_000);
    await open();
  };
  /** The job asks for the files' hashes, then the two made-up lists about them (`PUBLIC_CHECKS`). */
  const checked = () =>
    until(
      "the files are checked",
      async () => {
        await work();
        return (
          sql(
            `SELECT 1 FROM public_item WHERE file_id IS NOT NULL AND visibility != 'me' AND (check_state != 'clear' OR check_key IS NOT file_id || '.1')`,
          ).length === 0
        );
      },
      60_000,
    );
  const deck = async () =>
    (await call("member", "GET", "/api/page")).sections
      .flatMap((/** @type {any} */ s) => s.items)
      .find((/** @type {any} */ i) => i.kind === "deck");

  await open();
  const person = startBrowser();
  const [member, admin, visitor] = [
    await person("member", app, people.member.sid),
    await person("admin", app, people.admin.sid),
    await person("visitor", pages),
  ];
  const why = async (/** @type {string} */ text) => {
    await admin.type("dialog[open] .field", text);
    await admin.press("dialog[open] [data-feature=ask-go]");
  };
  const tab = async () => {
    await admin.go(`${app}/admin`);
    await admin.press("#side [href='#public']");
  };
  /** The admin looks at the page as visitors would get it, and lets it out. @param {string} words what must stand on it */
  const look = async (words) => {
    await tab();
    await admin.press("[data-feature=admin-public-look]");
    await admin.says(words);
    await admin.press("[data-feature=admin-public-approve]");
    await why("Looked at");
    await admin.says("Nobody is waiting");
  };

  step("claim a name, share a link");
  await member.go(`${app}/page`);
  await member.type("#main .field", NAME);
  await member.press("[data-feature=page-claim]");
  await member.press("[data-feature=page-link], [data-feature=page-first]");
  await member.type(".fm-field", "forms.office.com/r/8sKq2");
  await member.press("dialog[open] .fm-btns > :last-child");
  await member.press("dialog[open] [data-feature=page-show]");
  await member.says("forms.office.com");
  if ((await status(`${pages}/${NAME}`)) !== 404) throw new Error("open before anyone looked");

  step("the first look, then open signed out");
  // The link's check answers on its own time and raises the page's `rev`: a look opened before it could not approve.
  await until("the link's check has answered", async () => {
    const items = (await call("admin", "GET", "/api/admin/public")).waiting.flatMap((/** @type {any} */ w) => w.items);
    return items.length > 0 && items.every((/** @type {any} */ i) => i.unanswered);
  });
  await look("forms.office.com");
  await answers(`${pages}/${NAME}`, 200);
  await visitor.go(`${pages}/${NAME}`);
  await visitor.says("forms.office.com");

  step("share a deck from the library");
  const id = await upload();
  await member.go(`${app}/library`);
  await member.press(`.fm-row[data-id="${id}"]`, "", "right");
  await member.press(".menu-item", "Share…");
  await member.press("dialog[open] .owner-choices label:has([value=calm])");
  await member.press("dialog[open] .owner-more");
  await member.press("dialog[open] .owner-choices label:has([value=no])");
  await member.press("dialog[open] [data-feature=page-show]");
  await member.says("A Person Looks First");
  await checked();
  await look("Deck");
  const { address } = await deck();
  await answers(address, 200);
  // Readable with script off, and its pictures are there.
  await visitor.send("Emulation.setScriptExecutionDisabled", { value: true });
  await visitor.go(`${pages}/${NAME}`);
  await visitor.says("Deck");
  await visitor.go(address);
  await visitor.says("Deck");
  await visitor.send("Emulation.setScriptExecutionDisabled", { value: false });
  const picture = () =>
    visitor.ask(`document.querySelector("li img").currentSrc || document.querySelector("li img").src`);
  await visitor.go(address);
  const old = await picture();
  if ((await status(old)) !== 200) throw new Error("a slide's picture does not open");

  step("replace: private until its owner answers, then the same address, other copies, the old ones gone");
  const next = await upload({ onClash: "replace" });
  await answers(address, 404, GONE_MS);
  await member.go(`${app}/page`);
  await member.says("The file was replaced");
  await member.press("[data-feature=page-item]", "More for Deck");
  await member.press(".menu-item", "Show Again");
  await member.press("dialog[open] [data-feature=ask-go]", "No");
  await until("shown again", async () => (await deck()).visibility === "page");
  await checked();
  await look("Deck");
  await until("other copies", async () => {
    await visitor.go(address);
    return (await picture()) !== old;
  });
  await answers(old, 404, GONE_MS);

  step("report it, signed out");
  await visitor.go(address);
  await visitor.press("a", "Report");
  await until("the form", () => visitor.ask(`!!document.querySelector("#category option[value=scam]")`));
  await visitor.ask(
    `(document.querySelector("#category").value = "scam", document.querySelector("#category").dispatchEvent(new Event("input", { bubbles: true })))`,
  );
  await visitor.type("#detail", "It asks for bank cards");
  await visitor.press("#send");
  await visitor.says("Report Received", 40_000);

  step("hide it: gone, and the owner reads why");
  await tab();
  await admin.says("It asks for bank cards");
  await admin.press("[aria-labelledby=w-reports] .row-act");
  await admin.press("[data-feature=admin-public-hide]");
  await why("It asks for bank cards on slide 2");
  await answers(address, 404, GONE_MS);
  await until("the mail", async () =>
    JSON.stringify(await call("member", "GET", `/api/dev/mailbox?to=${people.member.email}`)).includes(
      "It asks for bank cards on slide 2",
    ),
  );

  step("the appeal is right: put back");
  await tab();
  await admin.press("[aria-labelledby=w-taken] .row-act");
  await admin.press("[data-feature=admin-public-put_back]");
  await why("Slide 2 is an example of a scam");
  await admin.says("No open reports");
  // Its copies went when it was hidden: the job makes them again.
  await work();
  await answers(address, 200, GONE_MS);

  step("trash: gone, the link stays");
  await call("member", "POST", "/api/library/trash", { files: [next], folders: [], links: [] });
  await answers(address, 404, GONE_MS);
  await visitor.go(`${pages}/${NAME}`);
  await visitor.says("forms.office.com");

  step("switched off: nothing opens");
  await admin.go(`${app}/admin`);
  await admin.press("#side [href='#settings']");
  await admin.press("[data-feature=admin-public]");
  await why("The end of the run");
  await until("off", async () => (await status(`${pages}/${NAME}`)) !== 200, GONE_MS);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1));
  process.on("exit", stop);
  await main().then(
    () => process.stdout.write("all of it held\n"),
    (e) => {
      console.error(`${e.message}\n${trail.text()}`);
      process.exitCode = 1;
    },
  );
  process.exit();
}
