// What the public Worker is told before it answers anything: on, busy or off, and whether files are shown (manifest.ts
// `atControl`). Two write it here: an admin's switches, and the brake on what visitors cost (spend/breaker.ts), which
// opens no files. The lockdown tool writes `off` by itself.
import { atControl, CONTROL_KEY, type Control, decode, encode } from "../../shared/public/manifest.ts";
import { errorName } from "../cron.ts";
import type { PagesSwitch } from "./gate.ts";
import type { PublicBucket } from "./project.ts";

type Told = Pick<Control, "state" | "files">;

export interface PagesControl {
  /** Null when nothing was ever written, or nothing this version reads: the pages are off. */
  read(): Promise<{ told: Told; etag: string } | null>;
  /**
   * With the `etag` that was read (null: nothing was there), only while nobody wrote since: what opens must never write
   * over a person's `off`. Without it, whatever is there. False when it was not written.
   */
  write(told: Told, etag?: string | null): Promise<boolean>;
}

/** Undefined without the bucket: then there are no public pages. */
export function controlOf(bucket: unknown): PagesControl | undefined {
  if (!bucket) return undefined;
  const pages = bucket as PublicBucket;
  return {
    async read() {
      const found = await pages.get(CONTROL_KEY);
      const control = decode(atControl, await found?.text());
      return found && control && { told: { state: control.state, files: control.files }, etag: found.etag };
    },
    async write(told, etag) {
      const onlyIf = etag === null ? { etagDoesNotMatch: "*" } : { etagMatches: etag ?? "" };
      return (await pages.put(CONTROL_KEY, encode(atControl, told), etag === undefined ? {} : { onlyIf })) !== null;
    },
  };
}

/** What visitors get, for the panel beside the switches; null when it cannot be read. */
export async function toldNow(bucket: unknown): Promise<{ state: Control["state"]; files: boolean } | null> {
  try {
    const told = (await controlOf(bucket)?.read())?.told;
    return { state: told?.state ?? "off", files: told?.files === true };
  } catch {
    return null;
  }
}

/** Files shut and the rest as it is. Tried again when somebody wrote meanwhile. */
async function shutFiles(to: PagesControl): Promise<boolean> {
  for (let tries = 0; tries < 5; tries++) {
    const held = await to.read();
    if (!held || (await to.write({ state: held.told.state }, held.etag))) return true;
  }
  return false;
}

/**
 * An admin's word, in both places that hold it: the row, which the app reads and `commit` writes, and control.json,
 * which the public Worker reads. What shuts reaches the file first and what opens reaches it last, so what stops half
 * way leaves it shut. `off` tells the file once more after its row, so it also wins over an `on` that ran in between, and
 * each telling is a write, so an `on` that read before it is refused. When the file cannot be written `off` still reaches the row, and from there the spend job shuts
 * the pages (spend/breaker.ts) and the sweep takes the files down. Either word on `public` leaves files shut. False when
 * `commit` refused, what opens was not `inStep` yet, or the public Worker was not told: the change is not done.
 * @param inStep behind the row and before visitors are told of what opens: whether the bucket holds what they may have by it
 */
export async function setPages(
  pages: PagesControl | undefined,
  name: PagesSwitch,
  on: boolean,
  commit: () => Promise<boolean>,
  inStep: () => Promise<boolean> = async () => true,
): Promise<boolean> {
  const tell = (write: (to: PagesControl) => Promise<boolean>) =>
    pages
      ? write(pages).catch((e) => {
          console.error(JSON.stringify({ evt: "public_control_failed", error: errorName(e) }));
          return false;
        })
      : Promise.resolve(true);
  if (!on) {
    const shut = () => tell((to) => (name === "public" ? to.write({ state: "off" }) : shutFiles(to)));
    await shut();
    return (await commit()) && shut();
  }
  const held = await pages?.read();
  if (!(await commit()) || !(await inStep())) return false;
  return tell(async (to) => {
    if (name === "public") return to.write({ state: "on" }, held?.etag ?? null);
    return !!held && to.write({ ...held.told, files: true }, held.etag);
  });
}
