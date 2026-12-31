// Contract, errors: the shape of every refusal.
//
// A refusal is application/problem+json (RFC 9457) `{type, status, code}`. A 429 or 503 carries `Retry-After` in whole
// seconds: wait at least that long. Pages choose words by `code`, never by status; a code the page does not know reads as
// the general failure. An ok API answer carries `X-Bloop: 1`: a 200 without it is a network's block page, not bloop.
// core/api.js does all of this; call through it. The code to status tables are public/js/shared/errors.js and
// errors-app.js, the words of today's pages core/copy-phone.js, copy-ends.js and copy-screen.js.
import { z } from "zod";
import type { AppError, ErrorCode } from "../protocol/core.ts";

export type Code = ErrorCode | AppError;

export const problem = z.strictObject({
  type: z.literal("about:blank"),
  status: z.number().int(),
  code: z.string(),
  /** With `account_deleting`: when the account is erased. */
  deleteAfter: z.number().int().optional(),
});
export type Problem = z.infer<typeof problem>;

export const PROBLEM_TYPE = "application/problem+json";
/** The header on every ok API answer, and its value. */
export const MARKER = { name: "X-Bloop", value: "1" } as const;
