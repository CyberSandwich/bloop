// The Sample Deck: the demo's deck copied into a member's library as an ordinary file, saved like an upload (add.ts).
import { crc32 } from "../crc32.ts";
import { sha256Hex } from "../ids.ts";
import { type AddOutcome, addFile } from "./add.ts";
import { freeName, libDbOf } from "./store.ts";

const SAMPLE_NAME = "Deck.pptx";

export type SampleOutcome = { ok: true; id: string } | Extract<AddOutcome, { ok: false }>;

export async function addSample(
  env: { DB: unknown; LIBRARY: unknown },
  userId: string,
  deck: Uint8Array<ArrayBuffer>,
  limits: { quotaBytes: number; maxFiles: number },
  id: string,
  now: number,
): Promise<SampleOutcome> {
  // A second Sample is numbered like any twin, never a second "Deck.pptx".
  const name = await freeName(libDbOf(env.DB), userId, SAMPLE_NAME, null, null);
  const file = {
    id,
    name,
    ext: "pptx",
    bytes: deck.length,
    sha256: await sha256Hex(deck),
    crc32: crc32(deck),
    folderId: null,
  };
  const added = await addFile(env, userId, file, async () => deck, limits, now);
  return added.ok ? { ok: true, id } : added;
}
