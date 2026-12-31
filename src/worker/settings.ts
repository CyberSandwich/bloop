// The one reader of the `setting` table (seam: settings): one SELECT, one cache per isolate, a `fresh` option for the steps
// that create state. A consumer turns the snapshot into its own typed view (mode.ts is the first).
import { MINUTE_MS } from "../../public/js/shared/units.js";
import { type Db, dbOf } from "./auth/db.ts";
import { configFor } from "./config.ts";
import { effectiveAll } from "./spend/switches.ts";

/** Raw rows by key; a key with no row is absent. Values are strings: each consumer parses and fails closed. */
export type Settings = Readonly<Record<string, string>>;

/** How long an isolate trusts a read. A switch reaches every isolate within this. */
export const SWITCH_REACH_MS = 30_000;
/** After a failed read the last good snapshot is served this long, then every key falls back to RESTRICTIVE. */
const STALE_MS = 300_000;
/** How long a caller waits for a slow read while an older answer is at hand. */
export const SLOW_READ_MS = 1_000;
/** A read unanswered for this long is taken for lost, and the next caller begins another. */
export const LOST_READ_MS = 5_000;
/** How often one that waits beside another's read looks whether it is there. */
const LOOK_MS = 50;

/** Each key's most restrictive value: what a consumer sees when it cannot know the real one. */
export const RESTRICTIVE: Settings = {
  launch_mode: "preview",
  preview_lockout: "1",
  // off, owner (admins only) or on: whether a deck plays animated (animated.ts).
  animated_view: "off",
  crowd: "off",
  crowd_text: "off",
};

async function readAll(db: Db): Promise<Settings> {
  const { results } = await db.prepare("SELECT key, value FROM setting").all<{ key: string; value: string }>();
  return Object.fromEntries(results.map((r) => [r.key, r.value]));
}

/**
 * A reader with its own cache, so a test owns one. A failed read is logged and never cached: the next call retries.
 * With a good snapshot at hand one caller reads and waits `SLOW_READ_MS` at most, and those that come meanwhile are given the
 * snapshot at once; one older than a minute only after they have waited as long for the new one, each by a timer of its own.
 * They never wait for the read itself: a request that waits for another's I/O hangs when that one ends.
 * `fresh` skips the cache for the steps that create state (invite create and accept, code verify, passkey session
 * creation, /admin), so no one slips through the window after a switch back to preview.
 */
export function settingsReader(now: () => number = Date.now) {
  /** `at`: when its read began. */
  let good: { settings: Settings; at: number } | null = null;
  /** When the read that is under way began. */
  let reading: number | null = null;
  const within = (ms: number) => (good && now() - good.at < ms ? good.settings : null);
  async function load(db: Db): Promise<Settings | null> {
    const at = now();
    try {
      const settings = await readAll(db);
      // A slow read never replaces what a later one found.
      if (!good || at >= good.at) good = { settings, at };
      return settings;
    } catch {
      console.error("settings_read_failed");
      return null;
    }
  }
  return async (db: Db, options: { fresh?: boolean; ttlMs?: number } = {}): Promise<Settings> => {
    const ttl = options.ttlMs ?? SWITCH_REACH_MS;
    if (options.fresh) return (await load(db)) ?? RESTRICTIVE;
    const trusted = within(ttl);
    if (trusted) return trusted;
    const last = within(STALE_MS);
    const began = now();
    if (last && ttl > 0 && reading !== null && began - reading < LOST_READ_MS) {
      if (within(MINUTE_MS)) return last;
      const before = good;
      for (let ms = 0; ms < SLOW_READ_MS && good === before; ms += LOOK_MS)
        await new Promise((done) => setTimeout(done, LOOK_MS));
      return good?.settings ?? last;
    }
    reading = began;
    const read = load(db).finally(() => {
      if (reading === began) reading = null;
    });
    let end = () => {};
    const slow = () =>
      new Promise<null>((done) => {
        const timer = setTimeout(done, SLOW_READ_MS, null);
        end = () => clearTimeout(timer);
      });
    try {
      return (await (last ? Promise.race([read, slow()]) : read)) ?? within(STALE_MS) ?? RESTRICTIVE;
    } finally {
      end();
    }
  };
}

const read = settingsReader();

/** The settings for this request. TEST_TIMING (and an invalid configuration) turns the cache off. */
export function readSettings(env: { DB: unknown }, options: { fresh?: boolean } = {}): Promise<Settings> {
  const config = configFor(env);
  const ttlMs = config.ok && !config.config.testTiming ? SWITCH_REACH_MS : 0;
  return read(dbOf(env.DB), { ...options, ttlMs });
}

/** Every switch in force for this request, by the vars and the settings. */
export const switchesNow = async (env: { DB: unknown }, options: { fresh?: boolean } = {}) =>
  effectiveAll(env as unknown as Record<string, unknown>, await readSettings(env, options));

/** Whether an audience may join a session. Off, no page of it is here. */
export const joiningOn = async (env: { DB: unknown }): Promise<boolean> => (await switchesNow(env)).crowd === "on";
