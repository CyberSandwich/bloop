// Contract, requests of /api/admin. No prose here: the Worker takes these at run time.
import { z } from "zod";
import { GIB } from "../../../public/js/shared/units.js";
import { stripControls } from "../../worker/auth/templates.ts";
import { REPORT_CATEGORIES, reportDetail } from "./requests-other.ts";

export const adminReason = z.string().transform(stripControls).pipe(z.string().trim().min(1).max(500));
export const adminReasonBody = z.strictObject({ reason: adminReason });

export const inviteBody = z.strictObject({
  email: z.string().min(1).max(320),
  note: z.string().transform(stripControls).pipe(z.string().trim().max(200)).optional(),
});
export const viewBody = z.strictObject({ open: z.boolean(), reason: adminReason });
export const settingBody = z.strictObject({ value: z.string().max(16), reason: adminReason });
export const memberEmailBody = z.strictObject({ email: z.string().min(1).max(320), reason: adminReason });
export const memberQuotaBody = z.strictObject({
  quotaBytes: z
    .number()
    .int()
    .max(100 * GIB),
  reason: adminReason,
});
export const mailedReportBody = z.strictObject({
  category: z.enum(REPORT_CATEGORIES),
  detail: reportDetail,
  email: z.string().max(320).optional(),
  reason: adminReason,
});
export const blockBody = z.strictObject({
  email: z.string().min(1).max(320),
  blocked: z.boolean(),
  reason: adminReason,
});
export const resolveReportBody = z.strictObject({ action: z.enum(["dismiss", "disable"]), reason: adminReason });
export const ncaBody = z.strictObject({
  reference: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/),
});
