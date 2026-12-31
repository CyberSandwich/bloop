// CONVERT_MODE=stub: a fake job server in place of the container, so the whole path (upload, convert, store, publish,
// cancel) runs under `wrangler dev` and in tests with no Docker. config.ts refuses the mode on a non-local origin.
// A failure is chosen by the original's first bytes: `BLOOP-STUB:<mode>`, honored only here. A deck is made playable by
// its zip comment (the file's last bytes): `BLOOP-STUB-TIMING:<JSON array of {hidden, clicks, auto, triggers}, one per slide>`
// (python: `zipfile.ZipFile(path, "a").comment = b"BLOOP-STUB-TIMING:[...]"`). The result has motion and, but for a
// ppt or pps, that timing; an odp also gets a stand-in deck.pptx. As container/ writes them, with no container.
import { z } from "zod";
import type { Store } from "../do/converter-schema.ts";
import { json } from "../http.ts";
import { sha256Hex } from "../ids.ts";
import { SECOND_CONVERT_EXTS, type SlideTiming, slideTimingSchema } from "./contract.ts";
import type { ContainerPort } from "./port.ts";
import type { Profile } from "./profile.ts";
import { buildStubOutputs, stubWebp } from "./stub-outputs.ts";

const STUB_MODES = [
  "timeout",
  "bomb",
  "bad_webp",
  "active_pdf",
  "extra_file",
  "slow",
  "crash_once",
  "pages60",
  "pages301",
] as const;
type Mode = (typeof STUB_MODES)[number] | null;

interface JobState {
  env: Record<string, string>;
  jobId: string | null;
  ext: string;
  size: number;
  sha256: string;
  mode: Mode;
  startedAt: number;
  chunks: number[];
  timing?: SlideTiming[];
  /** Pages of a PDF this stub made, which it says in its second line (stub-outputs.ts). */
  pages?: number;
  /** A hash job, and what it was asked for. */
  hash?: { hashes: boolean; text: boolean };
}

const KEY = "stub";
/** Binary formats whose click groups the container cannot count (container/deck.go): motion, never timing. */
const UNCOUNTED = ["ppt", "pps"];
const MARKER = "BLOOP-STUB:";
const TIMING_MARKER = "BLOOP-STUB-TIMING:";
const timingSchema = z.array(slideTimingSchema).max(2000);
const SLOW_MS = 180_000;
const STEP_MS = 1_000;
const enc = new TextEncoder();
const err = (code: string, status: number): Response => json({ error: code }, status);

function modeOf(head: Uint8Array): Mode {
  const text = new TextDecoder().decode(head.subarray(0, 64));
  if (!text.startsWith(MARKER)) return null;
  const name = text.slice(MARKER.length).split(/[^a-z_0-9]/)[0];
  return (STUB_MODES as readonly string[]).includes(name ?? "") ? (name as Mode) : null;
}

/** The timing a deck's zip comment carries, from the last 64 KiB of a chunk; none when absent or not valid. */
function timingOf(chunk: Uint8Array): SlideTiming[] | undefined {
  const text = new TextDecoder().decode(chunk.subarray(-65_536));
  const at = text.lastIndexOf(TIMING_MARKER);
  if (at < 0) return undefined;
  try {
    return timingSchema.parse(JSON.parse(text.slice(at + TIMING_MARKER.length)));
  } catch {
    return undefined;
  }
}

const pdfPagesOf = (head: Uint8Array): number =>
  Number(/^% stub, (\d+) pages$/m.exec(new TextDecoder().decode(head.subarray(0, 64)))?.[1] ?? 1);

/** A hash job's answer: a hash for each page, no picture inside one, and a line of words on each. */
async function hashResult(s: JobState) {
  const pages = Array.from({ length: s.pages ?? 1 }, (_, i) => i + 1);
  const hashes = await Promise.all(
    pages.map(async (n) => ({ hash: await sha256Hex(`${s.sha256}:${n}`), quality: 100, turned: [] })),
  );
  return {
    v: 1,
    jobId: s.jobId,
    check: s.hash?.hashes ? { v: 1, pages: hashes, pictures: { found: 0, hashed: 0, skipped: 0, hashes: [] } } : null,
    text: s.hash?.text ? { v: 1, pages: pages.map((n) => ({ n, text: `Page ${n}`, cut: false })) } : null,
  };
}

const profileOf = (env: Record<string, string>): Profile => ({
  name: env.BLOOP_MAX_PAGES === "40" ? "demo" : "full",
  widths: (env.BLOOP_WIDTHS ?? "1920,480").split(",").map(Number),
  maxPages: Number(env.BLOOP_MAX_PAGES ?? 300),
  maxUnpacked: 0,
  totalBytes: 0,
});

export function stubPort(storage: Pick<Store, "get" | "put">, now: () => number = Date.now): ContainerPort {
  let up = false;
  const read = () => storage.get<JobState>(KEY);

  async function outputs(s: JobState) {
    // A deck with timing has one page for each of its visible slides, as the real conversion's PDF does.
    const visible = s.timing?.filter((t) => !t.hidden).length;
    const pages = visible || (s.mode === "pages60" ? 60 : s.mode === "pages301" ? 301 : 3);
    const stepped = s.timing && !UNCOUNTED.includes(s.ext);
    const out = await buildStubOutputs(s.jobId ?? "", s.ext, profileOf(s.env), s.sha256, {
      pages,
      notes: [2],
      motion: !!s.timing,
      ...(stepped ? { timing: s.timing, deck: SECOND_CONVERT_EXTS.includes(s.ext) } : {}),
    });
    if (s.mode === "bad_webp") {
      const w = profileOf(s.env).widths[0] ?? 1920;
      const bad = stubWebp(w - 1, 1080, 2);
      out.files.set(`s/2/${w}.webp`, bad);
      const entry = out.manifest.files.find((f) => f.path === `s/2/${w}.webp`);
      if (entry) Object.assign(entry, { size: bad.length, sha256: await sha256Hex(bad) });
    }
    if (s.mode === "active_pdf") {
      const pdf = enc.encode("%PDF-1.7\n1 0 obj\n<< /S /J#61vaScript >>\nendobj\n%%EOF\n");
      out.files.set("doc.pdf", pdf);
      const entry = out.manifest.files.find((f) => f.path === "doc.pdf");
      if (entry) Object.assign(entry, { size: pdf.length, sha256: await sha256Hex(pdf) });
    }
    if (s.mode === "extra_file") {
      const bytes = enc.encode("<script>1</script>");
      out.files.set("evil.html", bytes);
      out.manifest.files.push({
        path: "evil.html",
        size: bytes.length,
        sha256: await sha256Hex(bytes),
        type: "text/html",
      });
    }
    return out;
  }

  const state = (
    s: JobState,
  ): { state: string; stage: string | null; error: string | null; done: boolean; pages: number } => {
    const elapsed = now() - s.startedAt;
    if (s.mode === "bomb") return { state: "failed", stage: "inspect", error: "bomb", done: false, pages: 0 };
    if (s.mode === "timeout") return { state: "failed", stage: "convert", error: "timeout", done: false, pages: 0 };
    if (s.mode === "crash_once" && s.jobId?.endsWith("_a1"))
      return { state: "idle", stage: null, error: null, done: false, pages: 0 };
    if (s.mode === "slow" && elapsed < SLOW_MS)
      return { state: "running", stage: "rasterize", error: null, done: false, pages: 1 };
    if (elapsed < STEP_MS) return { state: "running", stage: "rasterize", error: null, done: false, pages: 1 };
    return { state: "done", stage: "done", error: null, done: true, pages: 3 };
  };

  return {
    start(env) {
      up = true;
      void storage.put(KEY, {
        env,
        jobId: null,
        ext: "",
        size: 0,
        sha256: "",
        mode: null,
        startedAt: 0,
        chunks: [],
      } satisfies JobState);
    },
    running: () => up,
    destroy: async () => {
      up = false;
    },
    setInactivity: async () => undefined,
    async fetch(path, init) {
      const s = await read();
      if (!up || !s) return err("not_running", 503);
      const url = new URL(path, "http://container");
      const method = init.method ?? "GET";
      if (url.pathname === "/healthz") return new Response("ok");
      if (url.pathname === "/hash") return json({ v: 1 });
      if (method === "PUT" && url.pathname.startsWith("/job/input/")) {
        const n = Number(url.pathname.slice("/job/input/".length));
        if (s.jobId) return err("already_started", 409);
        const bytes = new Uint8Array(await new Response(init.body as NonNullable<RequestInit["body"]>).arrayBuffer());
        if (n === 0) Object.assign(s, { mode: modeOf(bytes), pages: pdfPagesOf(bytes) });
        const timing = timingOf(bytes);
        if (timing) s.timing = timing;
        s.chunks[n] = bytes.length;
        await storage.put(KEY, s);
        return json({ n, size: bytes.length });
      }
      if (method === "POST" && (url.pathname === "/job/start" || url.pathname === "/hash/start")) {
        if (s.jobId) return err("already_started", 409);
        const body = JSON.parse(String(init.body)) as {
          jobId: string;
          ext: string;
          size: number;
          sha256: string;
          chunks: number;
          hashes?: boolean;
          text?: boolean;
        };
        if (s.chunks.length !== body.chunks || s.chunks.reduce((a, b) => a + b, 0) !== body.size)
          return err("chunks_mismatch", 422);
        if (url.pathname === "/hash/start") s.hash = { hashes: body.hashes === true, text: body.text === true };
        Object.assign(s, { jobId: body.jobId, ext: body.ext, size: body.size, sha256: body.sha256, startedAt: now() });
        await storage.put(KEY, s);
        return json({ state: "running" }, 202);
      }
      if (!s.jobId)
        return url.pathname === "/job/status"
          ? json({ state: "idle", stage: null, pct: 0, error: null, pages: null, ready: [] })
          : err("not_ready", 409);
      const st = state(s);
      if (url.pathname === "/job/status") {
        const pages = st.state === "running" || st.done ? { done: st.pages, total: 3 } : null;
        return json({ state: st.state, stage: st.stage, pct: st.done ? 100 : 40, error: st.error, pages, ready: [] });
      }
      if (!st.done) return err("not_ready", 409);
      if (s.hash) return url.pathname === "/hash/result" ? json(await hashResult(s)) : err("not_found", 404);
      const out = await outputs(s);
      if (url.pathname === "/out/manifest.json") return json(out.manifest);
      const file = out.files.get(url.pathname.slice("/out/".length));
      return file ? new Response(file as Uint8Array<ArrayBuffer>) : err("not_found", 404);
    },
  };
}
