// A local Worker (values from .dev.vars.example, fresh state) and headless Chrome for a browser run, and stop() for both.
// Chrome is the installed one, or CHROME=/path/to/it; no packages.
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const ROOT = join(import.meta.dirname, "../..");
const WRANGLER = join(ROOT, "node_modules/.bin/wrangler");
const MAC_CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const CHROME = process.env.CHROME ?? (existsSync(MAC_CHROME) ? MAC_CHROME : "google-chrome");
/** The longest any one thing may take to happen; a wait ends as soon as it does. */
export const LIMIT_MS = 30_000;

const temp = mkdtempSync(join(tmpdir(), "bloop-browser-"));
/** @type {import("node:child_process").ChildProcess[]} */
const started = [];

/** Its own process group, so stop() takes its children (workerd, Chrome's renderers) and nothing else.
 * @param {string} cmd @param {string[]} args @param {Record<string, string>} env @param {RegExp} ready
 * @returns {Promise<RegExpMatchArray>} */
function start(cmd, args, env, ready) {
  const child = spawn(cmd, args, { cwd: ROOT, env: { ...process.env, ...env }, detached: true });
  started.push(child);
  let out = "";
  return new Promise((resolve, reject) => {
    const failed = (/** @type {string} */ why) => {
      clearTimeout(timer);
      reject(new Error(`${cmd} ${why}\n${out.slice(-3000)}`));
    };
    const timer = setTimeout(() => failed("was not ready in time"), LIMIT_MS * 4);
    const read = (/** @type {Buffer} */ data) => {
      out = (out + data).slice(-20_000);
      const found = out.match(ready);
      if (!found) return;
      clearTimeout(timer);
      resolve(found);
    };
    child.stdout?.on("data", read);
    child.stderr?.on("data", read);
    child.on("error", (e) => failed(`did not start: ${e.message}`));
    child.on("exit", (code) => failed(`exited ${code}`));
  });
}

export function stop() {
  for (const child of started) {
    try {
      if (child.pid) process.kill(-child.pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
}
// However the run ends, a crash while Chrome starts too: what was started has a process group of its own and would stay.
process.on("exit", stop);
for (const signal of /** @type {const} */ (["SIGHUP", "SIGINT", "SIGTERM"]))
  process.on(signal, () => process.exit(128 + constants.signals[signal]));

/** @returns {Promise<number>} */
const freePort = () =>
  new Promise((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
      server.close(() => resolve(port));
    });
  });

/**
 * @param {Record<string, string>} [more] environment for the build and the server
 * @param {Record<string, string>} [own] Worker vars in place of the example's @param {string} [sql] run on the new database
 */
export async function startWorker(more = {}, own = {}, sql = "") {
  const [port, inspector] = [await freePort(), await freePort()];
  const origin = `http://localhost:${port}`;
  const env = {
    CI: "true",
    XDG_CONFIG_HOME: join(temp, "config"),
    WRANGLER_SEND_METRICS: "false",
    CLOUDFLARE_CF_FETCH_ENABLED: "false",
    NODE_USE_ENV_PROXY: "",
    ...more,
  };
  const state = ["--persist-to", join(temp, "state")];
  const d1 = (/** @type {string[]} */ ...args) =>
    promisify(execFile)(WRANGLER, ["d1", ...args, "--local", ...state], { cwd: ROOT, env: { ...process.env, ...env } });
  await d1("migrations", "apply", "bloop");
  if (sql) await d1("execute", "bloop", "--command", sql);
  // Each as --var, which outranks a .dev.vars in this checkout; the thumbnail stand-in keeps the Worker off the network.
  const vars = Object.fromEntries(
    [...readFileSync(join(ROOT, ".dev.vars.example"), "utf8").matchAll(/^([A-Z][A-Z0-9_]*)=(.*)$/gm)].map((m) => [
      m[1],
      m[2],
    ]),
  );
  Object.assign(vars, { PUBLIC_ORIGIN: origin, YT_THUMB_ORIGIN: origin }, own);
  const args = ["dev", "--enable-containers=false", "--infer-origin-from-routes=false", "--ip", "127.0.0.1"];
  args.push("--port", String(port), "--inspector-port", String(inspector), ...state);
  for (const [name, value] of Object.entries(vars)) args.push("--var", `${name}:${value}`);
  await start(WRANGLER, args, env, /Ready on/);
  return origin;
}

/**
 * @param {(session: string, method: string, params: any) => void} [heard] every DevTools event
 * @param {string[]} [hosts] what may be reached besides localhost
 */
export async function startChrome(heard = () => {}, hosts = []) {
  const args = ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${join(temp, "profile")}`];
  args.push("--no-first-run", "--disable-background-networking", "--disable-breakpad", "--use-mock-keychain");
  args.push("--password-store=basic", "--disable-background-timer-throttling", "--disable-renderer-backgrounding");
  // No name but localhost and `hosts` resolves: nothing else outside this machine is reached.
  const reached = ["localhost", ...hosts].map((host) => `, EXCLUDE ${host}`).join("");
  args.push(`--host-resolver-rules=MAP * ~NOTFOUND${reached}`, "about:blank");
  // On GitHub's machine Linux may refuse Chrome its sandbox. That machine is thrown away, and only our own pages open.
  if (process.env.CI) args.push("--no-sandbox");
  // A home of its own: Chrome on a Mac writes outside --user-data-dir, into the owner's Chrome folder.
  const env = { HOME: temp, CFFIXED_USER_HOME: temp };
  const [, url] = await start(CHROME, args, env, /DevTools listening on (ws:\/\/\S+)/);
  const socket = new WebSocket(String(url));
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve);
    socket.addEventListener("error", () => reject(new Error("Chrome refused the DevTools socket")));
  });
  let id = 0;
  /** @type {Map<number, {resolve: (value: any) => void, reject: (e: Error) => void}>} */
  const waiting = new Map();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.method) heard(message.sessionId ?? "", message.method, message.params);
    const call = waiting.get(message.id);
    if (!call) return;
    waiting.delete(message.id);
    if (message.error) call.reject(new Error(message.error.message));
    else call.resolve(message.result);
  });
  /** @param {string} method @param {object} [params] @param {string} [sessionId] @returns {Promise<any>} */
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      id += 1;
      waiting.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  return { send };
}
