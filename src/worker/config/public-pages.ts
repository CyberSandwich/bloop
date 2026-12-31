// The public pages' variables (seam: public pages). All unset: there is no public address, so public pages stay off.
import { z } from "zod";
import { sha } from "../shapes.ts";
import { MAX_ORIGIN_CHARS, optional } from "./core.ts";

export const publicPagesVars = {
  PUBLIC_PAGES_ORIGIN: optional(
    z
      .url()
      .max(MAX_ORIGIN_CHARS)
      .refine((v) => new URL(v).origin === v, "an origin: scheme and host, no path or trailing slash"),
  ).describe(
    "The host of members' public pages, served by a Worker of its own (wrangler.public.jsonc). Unset: public pages are off, whatever their switch says.",
  ),
  WEB_RISK_KEY: optional(z.string().min(1)).describe(
    "Secret. Google Web Risk, asked about each public link. Unset: every first link waits for an admin's look.",
  ),
  SHIELD_USERNAME: optional(z.string().min(1)).describe(
    "Secret. The Arachnid Shield login, asked about the hashes of each public file. Unset: no file is public.",
  ),
  SHIELD_PASSWORD: optional(z.string().min(1)).describe("Secret. Goes with SHIELD_USERNAME."),
  SHIELD_TEST_HASH: optional(sha).describe(
    "Secret. The PDQ hash of Arachnid Shield's own test picture, 64 hex digits. Unset, or not matched on the day: no file is public.",
  ),
  PUBLIC_CHECKS: z
    .enum(["providers", "stub"])
    .default("providers")
    .describe(
      "Test only. stub asks two made-up lists about public files in place of the providers; refused unless PUBLIC_ORIGIN is a local address.",
    ),
};
