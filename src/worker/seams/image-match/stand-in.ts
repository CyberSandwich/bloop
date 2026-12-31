// PUBLIC_CHECKS=stub: two made-up lists in place of the providers, so a public file goes through its whole check on one
// machine. Each holds one made-up hash, of no picture. config.ts refuses the setting on a non-local origin.
import { hashList, type ImageProvider } from "./index.ts";

const LISTED = "5a".repeat(32);

export const imageStandIns = (): ImageProvider[] =>
  (["abuse", "intimate"] as const).map((need) => ({
    ...hashList(async () => ({ hashes: [LISTED], complete: true, at: Date.now() }), { testHash: LISTED, maxAgeMs: 1 }),
    name: `stand-in (${need})`,
    need,
  }));
