// Contract, requests of the routes outside every other area. No prose here: the Worker takes these at run time.
import { z } from "zod";

/** The form offers each of these (core/copy-report.js), and no other. The last four came with public pages. */
export const REPORT_CATEGORIES = [
  ...["child_safety", "intimate_image", "illegal_content", "copyright", "other"],
  ...["scam", "impersonation", "private_information", "harmful_to_children"],
] as const;
const ref = z.string().regex(/^[A-Za-z0-9_-]{22}$/);
/** What on the public pages a report is about: an item's slug or a page's id. */
export const reportedQuery = z.strictObject({ item: ref.optional(), page: ref.optional() });
const typed = (value: string): string => value.replace(/[^\P{Cc}\t\n\r]/gu, "");
export const reportDetail = z.string().transform(typed).pipe(z.string().trim().min(1).max(1000));
/**
 * `on`, with `s`: `<approvedAt>.<item id>` of the Screen's view, the item Report was pressed on. At most one of `item` and
 * `page`. `under18`, with `intimate_image`: the person in it is under 18. It is then a child
 * abuse report, and nothing more is asked.
 */
export const reportBody = z.strictObject({
  category: z.enum(REPORT_CATEGORIES),
  detail: reportDetail,
  email: z.string().max(320).optional(),
  s: ref.optional(),
  on: z
    .string()
    .regex(/^\d{1,15}\.i\d{1,6}$/)
    .optional(),
  turnstile: z.string().min(1).max(2048),
  standing: z.enum(["self", "acting", "neither"]).optional(),
  declared: z.literal(true).optional(),
  ...reportedQuery.shape,
  under18: z.boolean().optional(),
});
