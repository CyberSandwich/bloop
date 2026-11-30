// Zod primitives more than one schema uses. The Converter's stored `stored` rows stay looser on purpose
// (do/converter-schema.ts): a stricter parse there would destroy a record that parsed when it was written.
import { z } from "zod";

/** A lowercase hex SHA-256. */
export const HEX64 = "[0-9a-f]{64}";
export const SHA256_HEX = new RegExp(`^${HEX64}$`);
export const sha = z.string().regex(SHA256_HEX);
export const int = z.number().int().nonnegative();
/** The id of one item in a screen's session list. */
export const itemIdSchema = z.string().min(1).max(32);
/** One output file the container reports: a relative path, its size and its digest. */
export const outputFile = z.strictObject({ path: z.string().max(64), size: int, sha256: sha });
