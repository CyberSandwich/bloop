// Contract, other: the abuse report form, public in both launch modes. The routes no page of ours calls have no entry
// (index.ts, the outside list).
import { z } from "zod";
import { reportBody, reportedQuery } from "./requests-other.ts";
import { ALWAYS, type RouteEntry, WRITE } from "./route.ts";

export const otherEntries = [
  {
    methods: ["POST"],
    path: "/api/reports",
    summary:
      "Report abuse. No file is named: `s`, the screen's ref, stands for what it showed, and `on` says which of that session's items Report was pressed on; one the session doesn't have counts as none. `item` or `page`, never both, is what a visitor saw on the public pages.",
    access: "public",
    credential: "None.",
    before:
      "A Turnstile token for action `report`. For an intimate image, `standing` `self` or `acting` needs `declared` (else `bad_request`) and an address (else `email_invalid`).",
    headers: "Idempotency-Key: a UUID, optional; a repeat under it is the same report.",
    limits: "Per address.",
    rates: { RL_REPORT: 5 },
    body: reportBody,
    answers: { 201: z.strictObject({ received: z.literal(true) }) },
    errors: [...WRITE, "rate_limited", "email_invalid", "turnstile_failed"],
    duplicate: "keyed",
    status: "used",
  },
  {
    methods: ["GET"],
    path: "/api/reports/named",
    summary: "What the form says a report from the public pages is about: only what any visitor can read there.",
    access: "public",
    credential: "None.",
    before: "Exactly one of `item` and `page`. Not found while public pages are off.",
    limits: "Per address.",
    rates: { RL_NAMED: 40 },
    query: reportedQuery,
    /** Both null for what is not public. `page` is the page's name; null for an item that stands on none. */
    answers: { 200: z.strictObject({ title: z.string().nullable(), page: z.string().nullable() }) },
    errors: [...ALWAYS, "rate_limited", "bad_request", "not_found"],
    duplicate: "safe",
    status: "used",
  },
] as const satisfies readonly RouteEntry[];
