// The Converter's one stored record (`v: 2`), read on every wake: a record that does not parse is destroyed and the
// row failed, never trusted. A shape change is a new `v` read by a numbered step (CLAUDE.md, Durable Object schema):
// `readJob` lifts a `v: 1` record (no `byOwner`, or one written with it) to `v: 2`, which the next write stores.
// A build older than `v: 2` fails a `v: 2` record in flight (that one conversion, retryable).
import { z } from "zod";
import { infoSchema } from "../convert/contract.ts";
import { int, sha } from "../shapes.ts";

const PHASES = ["admit", "lease", "start", "health", "input", "run", "store", "publish", "finish", "done"] as const;

const ticket = z.strictObject({
  id: z.string(),
  meter: z.literal("container_seconds"),
  n: z.number().int().positive(),
});
/** The same seconds on the guests' share (a run for someone with no account). */
const guestTicket = ticket.extend({ meter: z.literal("guest_container_seconds") });
const groups = z.array(z.enum(["slides", "pdf", "notes", "media", "image", "deck"]));

const TERMINAL_STATES = ["done", "failed", "skipped", "cancelled"] as const;

/** Who hears about progress: a user's library, or the guest's screen. */
const target = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("library"), userId: z.string() }),
  z.strictObject({ kind: z.literal("guest"), screenRef: z.string() }),
]);

/** What the store learned from the manifest and the three JSON files; units after it only read this. */
const plan = z.strictObject({
  /** sha256 of the manifest the plan was checked against; a later unit that sees another manifest fails. */
  manifest: z.string(),
  rendered: int,
  total: int,
  /** Groups that passed every check so far. A failing unit removes its group. */
  passed: groups,
  /** `[w, h]` of each page's widest rendition, for the height of each stored image. */
  pages: z.array(z.tuple([z.number().int().positive(), z.number().int().positive()])),
  noteCount: int,
  motion: z.boolean(),
  media: z.boolean(),
  fonts: z.array(z.string()),
  /** What the Information rows say (a picture's camera, a video's length); absent when the file has none. */
  info: infoSchema.optional(),
  /** The video's mp4 is the 720p (the early publish, or the full encode did not finish). */
  preview: z.boolean().default(false),
});

const jobRecordSchema = z.strictObject({
  v: z.literal(2),
  runId: z.string(),
  attempt: z.number().int().min(1),
  phase: z.enum(PHASES),
  ownerKind: z.enum(["library", "guest"]),
  target,
  fileId: z.string(),
  version: z.number().int().positive(),
  profile: z.enum(["full", "demo"]),
  /** What the guard's pool and the per-day take were keyed by. */
  scope: z.string(),
  /** `StartRequest.byOwner`. */
  byOwner: z.boolean(),
  enqueuedAt: int,
  leaseId: z.string().nullable(),
  secondsTicket: ticket.nullable(),
  guestTicket: guestTicket.nullable().default(null),
  secondsTaken: int,
  takenAt: int,
  deadline: int,
  startedAt: int,
  inputDone: int,
  /** The original's SHA-256, from the file row or computed once. */
  sha256: sha.nullable(),
  unit: int,
  plan: plan.nullable(),
  /** The stage and percent last pushed, so frames only rise. */
  lastStage: z.string().nullable(),
  lastPct: z.number().min(0).max(100),
  lastDone: int,
  lastPushAt: int,
  lastHeartbeat: int,
  /** Every key this run put, so a failure or cancel deletes them. */
  written: z.array(z.string()).max(64),
  stored: z.array(z.strictObject({ path: z.string(), size: int, sha256: z.string() })).max(64),
  infraErrors: int,
  released: z.boolean(),
  /** The end was counted for the breaker; set before the count so a repeated finish never counts twice. */
  recorded: z.boolean(),
  /** A video's 720p: `storing` while it is read from the container, `stored` once it is published and playable, `dropped` when it failed a check. */
  preview: z.enum(["none", "storing", "stored", "dropped"]).default("none"),
  /** Container seconds are metered in standard-2 seconds: this many per second of the instance the run uses. */
  weight: z.number().positive().default(1),
  /** Set once: the run's end. `code` is set for failed and skipped. */
  end: z.strictObject({ state: z.enum(TERMINAL_STATES), code: z.string().nullable() }).nullable(),
});
export type JobRecord = z.infer<typeof jobRecordSchema>;
export type Plan = z.infer<typeof plan>;
export type Target = z.infer<typeof target>;

/** The spec `enqueue` takes: everything a record starts with, from the caller's checked request. */
export const enqueueSpecSchema = z.strictObject({
  runId: z.string().min(1).max(64),
  ownerKind: z.enum(["library", "guest"]),
  target,
  fileId: z.string().min(1).max(64),
  version: z.number().int().positive(),
  profile: z.enum(["full", "demo"]),
  scope: z.string().max(128),
  byOwner: z.boolean().default(false),
  enqueuedAt: int,
});
export type EnqueueSpec = z.infer<typeof enqueueSpecSchema>;

/** The record's storage key, and a minimal storage the runner needs (a fake in tests). */
export const RECORD_KEY = "job";
export interface Store {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  deleteAll(): Promise<void>;
  setAlarm(at: number): Promise<void>;
  getAlarm(): Promise<number | null>;
  deleteAlarm(): Promise<void>;
}

/** The record, or null when none exists; throws on a record that does not parse. */
export async function readJob(store: Store): Promise<JobRecord | null> {
  const raw = await store.get(RECORD_KEY);
  if (raw === undefined) return null;
  return jobRecordSchema.parse(isV1(raw) ? { ...raw, v: 2, byOwner: raw.byOwner ?? false } : raw);
}

/** What a run holds of the day's seconds, read alone: a record that no longer parses as a whole still gives it back. */
const holds = z.object({
  secondsTicket: ticket.nullable(),
  guestTicket: guestTicket.nullable().default(null),
  secondsTaken: int,
  takenAt: int,
  weight: z.number().positive().default(1),
});
export type Holds = z.infer<typeof holds>;
export const holdsOf = (raw: unknown): Holds | null => holds.safeParse(raw).data ?? null;

const isV1 = (raw: unknown): raw is { v: 1; byOwner?: boolean } => (raw as { v?: unknown } | null)?.v === 1;

/** No ticket, no key: an older build refuses a record that names it, and an undo must not fail members' runs. */
export const writeJob = (store: Store, { guestTicket, ...job }: JobRecord): Promise<void> =>
  store.put(RECORD_KEY, guestTicket ? { ...job, guestTicket } : job);

/** What one attempt holds and has done: empty at enqueue, and again when the run starts over. */
export const freshAttempt = () =>
  ({
    leaseId: null,
    secondsTicket: null,
    guestTicket: null,
    secondsTaken: 0,
    takenAt: 0,
    deadline: 0,
    startedAt: 0,
    inputDone: 0,
    unit: 0,
    plan: null,
    lastStage: null,
    lastPct: 0,
    lastDone: 0,
    lastPushAt: 0,
    infraErrors: 0,
    released: false,
    preview: "none",
  }) satisfies Partial<JobRecord>;

export const newRecord = (spec: EnqueueSpec): JobRecord => ({
  v: 2,
  runId: spec.runId,
  attempt: 1,
  phase: "admit",
  ownerKind: spec.ownerKind,
  target: spec.target,
  fileId: spec.fileId,
  version: spec.version,
  profile: spec.profile,
  scope: spec.scope,
  byOwner: spec.byOwner,
  enqueuedAt: spec.enqueuedAt,
  ...freshAttempt(),
  sha256: null,
  lastHeartbeat: 0,
  written: [],
  stored: [],
  recorded: false,
  weight: 1,
  end: null,
});
