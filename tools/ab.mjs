// Two local builds side by side, for the compare view on 8790:
//   node tools/ab.mjs <refA> <refB> [--pages /,/a,/s,/demo] [--ports 8788,8789]   serves A on 8788 and B on 8789, prints one compare URL per page
//   node tools/ab.mjs stop                                    stops both servers and removes both worktrees
// A ref is a sha, branch or tag; or a directory path, or WORKTREE for this checkout, to compare uncommitted work.
// Ctrl-C does the same as stop.
//
// Invariant: nothing outlives the run. Each build gets its own detached worktree under $TMPDIR (never a branch), its
// own D1 state and its own two ports, and `stop` reads the state file this writes, so it works from another shell.
// Traps, each of which cost a retry:
// - PUBLIC_ORIGIN must be the exact origin the page is served from; the example's localhost:8787 makes every write
//   (POST /api/screens) answer 403 on another port. wrangler reads .dev.vars only at start, so write it first.
// - Two wrangler dev instances collide on the default inspector port ("Address already in use"), and other servers on
//   the machine hold 9229 and its neighbours: each build gets its own, at its port + 1000.
// - Migrations apply before the server starts (what predev does), or the first request finds no tables.
// - 8787 is usually the owner's own server; this tool never touches it.
// - Servers get their own process group: wrangler leaves workerd behind when only its pid is killed.
// - A path ref is run in place, so its own .dev.vars is moved aside and put back on stop.
import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fail, git, MAIN, ROOT } from "./lib.mjs";

const TMP = resolve(process.env.TMPDIR || tmpdir());
const DIR = join(TMP, "bloop-ab");
const STATE = join(DIR, "state.json");
/** @typedef {{ label: string, port: number, inspector: number }} Slot
 * @typedef {{ path: string, owned: boolean, backup: string | null }} Tree
 * @typedef {{ pid: number, port: number, log: string }} Server
 * @typedef {{ pid: number, main: string, trees: Tree[], servers: Server[] }} State
 * @typedef {{ path: string | null, ref: string | null, owned: boolean }} Spec */

/** @type {Slot[]} */
let SLOTS = [
  { label: "a", port: 8788, inspector: 9788 },
  { label: "b", port: 8789, inspector: 9789 },
];
const COMPARE = "http://127.0.0.1:8790/compare.html";
const WIDTHS = "320,390,844x390,1280";
const READY_MS = 180_000;

/** @param {number} pid */
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Sets `KEY=value` in dotenv text, replacing a line or appending one.
 * @param {string} text @param {string} key @param {string} value */
function setVar(text, key, value) {
  const line = `${key}=${value}`;
  const re = new RegExp(`^${key}=.*$`, "m");
  return re.test(text) ? text.replace(re, () => line) : `${text.replace(/\n*$/, "\n")}${line}\n`;
}

/** @returns {State | null} */
function readState() {
  try {
    return JSON.parse(readFileSync(STATE, "utf8"));
  } catch {
    return null;
  }
}

/** Stops the servers and removes what this run made; safe to call twice.
 * @param {State} state */
async function cleanup(state) {
  for (const s of state.servers) {
    for (const sig of ["SIGTERM", "SIGKILL"]) {
      try {
        process.kill(-s.pid, sig);
      } catch {}
      for (let i = 0; i < 20 && alive(s.pid); i++) await sleep(100);
      if (!alive(s.pid)) break;
    }
  }
  for (const t of state.trees) {
    if (t.owned) {
      if (existsSync(join(t.path, "node_modules")) && lstatSync(join(t.path, "node_modules")).isSymbolicLink()) {
        unlinkSync(join(t.path, "node_modules"));
      }
      git(["worktree", "remove", "--force", t.path], state.main);
    } else {
      rmSync(join(t.path, ".dev.vars"), { force: true });
      if (t.backup && existsSync(t.backup)) renameSync(t.backup, join(t.path, ".dev.vars"));
    }
  }
  git(["worktree", "prune"], state.main);
  rmSync(STATE, { force: true });
}

async function stop() {
  const state = readState();
  if (!state) return console.log("ab: nothing running");
  if (state.pid && state.pid !== process.pid && alive(state.pid)) {
    process.kill(state.pid, "SIGTERM");
    for (let i = 0; i < 100 && existsSync(STATE); i++) await sleep(100);
  }
  const left = readState();
  if (left) await cleanup(left);
  console.log("ab: stopped, worktrees removed");
}

/** @param {string} ref @returns {Spec} */
function resolveRef(ref) {
  const path =
    ref === "WORKTREE"
      ? ROOT.replace(/\/$/, "")
      : existsSync(ref) && lstatSync(ref).isDirectory()
        ? resolve(ref)
        : null;
  if (path) return { path, ref: null, owned: false };
  if (!git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], MAIN).ok)
    fail(`${ref} is not a commit or a directory`);
  return { path: null, ref, owned: true };
}

/** @param {Slot} slot @param {Spec} spec */
function prepare(slot, spec) {
  const env = {
    ...process.env,
    XDG_CONFIG_HOME: join(TMP, "wrangler-config"),
    WRANGLER_SEND_METRICS: "false",
    DEV_BUILD: "1",
  };
  let path = spec.path ?? "";
  /** @type {string | null} */
  let backup = null;
  if (spec.owned) {
    path = join(DIR, slot.label);
    rmSync(path, { recursive: true, force: true });
    git(["worktree", "prune"], MAIN);
    const added = git(["worktree", "add", "--detach", path, spec.ref ?? ""], MAIN);
    if (!added.ok) throw new Error(added.err);
    symlinkSync(join(MAIN, "node_modules"), join(path, "node_modules"));
  } else if (existsSync(join(path, ".dev.vars"))) {
    backup = join(path, ".dev.vars.ab-backup");
    renameSync(join(path, ".dev.vars"), backup);
  }
  const tree = { path, owned: spec.owned, backup };
  let vars = readFileSync(join(path, ".dev.vars.example"), "utf8");
  vars = setVar(setVar(vars, "DEV_LOCAL", "1"), "PUBLIC_ORIGIN", `http://127.0.0.1:${slot.port}`);
  writeFileSync(join(path, ".dev.vars"), vars);
  return { tree, env, path };
}

/** True when something already answers on the port: a second server would die with "Address already in use" while the other one's answers pass for ours.
 * @param {number} port @returns {Promise<boolean>} */
const busy = (port) =>
  new Promise((done) => {
    const sock = connect({ host: "127.0.0.1", port });
    sock.once("connect", () => {
      sock.destroy();
      done(true);
    });
    sock.once("error", () => done(false));
  });

/** @param {Slot} slot @param {string} path @param {NodeJS.ProcessEnv} env @returns {Promise<Server>} */
async function start(slot, path, env) {
  for (const port of [slot.port, slot.inspector]) {
    if (await busy(port)) throw new Error(`port ${port} is already taken by something else; free it or pass --ports`);
  }
  const wrangler = join(path, "node_modules", ".bin", "wrangler");
  const state = ["--persist-to", ".wrangler/state"];
  const mig = spawnSync(wrangler, ["d1", "migrations", "apply", "bloop", "--local", ...state], {
    cwd: path,
    env,
    encoding: "utf8",
  });
  if (mig.status !== 0) throw new Error(`migrations failed for ${slot.label}:\n${mig.stdout}${mig.stderr}`);
  const log = join(DIR, `${slot.label}.log`);
  const fd = openSync(log, "w");
  const args = [
    "dev",
    "--enable-containers=false",
    "--infer-origin-from-routes=false",
    "--ip",
    "127.0.0.1",
    "--port",
    String(slot.port),
    "--inspector-port",
    String(slot.inspector),
    ...state,
  ];
  const child = spawn(wrangler, args, { cwd: path, env, detached: true, stdio: ["ignore", fd, fd] });
  closeSync(fd);
  child.unref();
  if (child.pid === undefined) throw new Error(`wrangler did not start for ${slot.label}`);
  return { pid: child.pid, port: slot.port, log };
}

/** @param {Server} server */
async function ready(server) {
  const until = Date.now() + READY_MS;
  while (Date.now() < until) {
    if (!alive(server.pid)) throw new Error(`server on ${server.port} exited; see ${server.log}`);
    // Our own log says Ready, so another process's answer on the port is never taken for ours.
    if (readFileSync(server.log, "utf8").includes(`Ready on http://127.0.0.1:${server.port}`)) {
      try {
        if ((await fetch(`http://127.0.0.1:${server.port}/a`)).status === 200) return;
      } catch {}
    }
    await sleep(500);
  }
  throw new Error(`server on ${server.port} did not answer in ${READY_MS / 1000}s; see ${server.log}`);
}

/** @param {string} refA @param {string} refB @param {string[]} pages */
async function run(refA, refB, pages) {
  if (readState()) fail("a run is already up; stop it first: node tools/ab.mjs stop");
  const specs = [resolveRef(refA), resolveRef(refB)];
  mkdirSync(DIR, { recursive: true });
  /** @type {State} */
  const state = { pid: process.pid, main: MAIN, trees: [], servers: [] };
  const save = () => writeFileSync(STATE, JSON.stringify(state));
  const down = async () => {
    await cleanup(state);
    process.exit(0);
  };
  process.on("SIGINT", down);
  process.on("SIGTERM", down);
  try {
    for (const [i, slot] of SLOTS.entries()) {
      const { tree, env, path } = prepare(slot, /** @type {Spec} */ (specs[i]));
      state.trees.push(tree);
      save();
      state.servers.push(await start(slot, path, env));
      save();
    }
    await Promise.all(state.servers.map(ready));
  } catch (e) {
    await cleanup(state);
    fail(e instanceof Error ? e.message : String(e));
  }
  const ports = SLOTS.map((x) => x.port);
  const srcs = (/** @type {string} */ page) => SLOTS.map((s) => `src=http://127.0.0.1:${s.port}${page}`).join("&");
  console.log(`A ${refA} on ${ports[0]}, B ${refB} on ${ports[1]}; Ctrl-C or "node tools/ab.mjs stop" ends both`);
  console.log("Open these in the compare view on 8790:");
  for (const page of pages) console.log(`${COMPARE}?${srcs(page)}&w=${WIDTHS}`);
  setInterval(() => {
    if (state.servers.some((s) => !alive(s.pid))) down();
  }, 2000);
}

const args = process.argv.slice(2);
if (args[0] === "stop") await stop();
else {
  const option = (/** @type {string} */ name) => {
    const at = args.indexOf(name);
    return at >= 0 ? (args.splice(at, 2)[1] ?? "") : null;
  };
  const pages = option("--pages")?.split(",").filter(Boolean) ?? ["/", "/about", "/a", "/s", "/demo"];
  const ports = option("--ports")?.split(",").map(Number);
  if (ports)
    SLOTS = SLOTS.map((slot, i) => {
      const port = ports[i] ?? slot.port;
      return { ...slot, port, inspector: port + 1000 };
    });
  if (args.length !== 2)
    fail("usage: node tools/ab.mjs <refA> <refB> [--pages /,/a,/s,/demo] [--ports 8788,8789] | stop");
  await run(args[0] ?? "", args[1] ?? "", pages);
}
