// Contract, account requests: every schema an account entry names that requests.ts does not hold. No prose here: a
// route that takes a value from this file ships it whole.
import { z } from "zod";
import { displayName } from "../../worker/auth/names.ts";
import { challengeId, credential } from "./requests.ts";

export const renamePasskeyBody = z.strictObject({ name: displayName });
export const registerPasskeyBody = z.strictObject({ challengeId, credential, name: displayName.optional() });
export const emailRequestBody = z.strictObject({ email: z.string().min(1).max(320) });
export const emailRevertBody = z.strictObject({ token: z.string().regex(/^[A-Za-z0-9_-]{1,64}\.\d{6}$/) });
export const auditPageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  beforeId: z.coerce.number().int().positive().optional(),
});
