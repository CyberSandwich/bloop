// Contract: what one route entry holds. Each area file exports its entries; index.ts gathers them.
//
// Rules every entry lives by (version 1): additions only. Nothing is removed or renamed, no request field becomes
// required, and unknown fields in an answer are ignored by pages. A breaking change is a new route or field beside the
// old one. An entry goes only after it is marked `leaving` and no page names it.
// A list may gain a value (a state, a reason, a type): a page shows one it does not know as the general case, never as a
// failure.
// Every write needs `Content-Type: application/json` and the site's own Origin (a browser sends it), except where an
// entry says otherwise; core/api.js sends both. Requests are refused with unknown fields.
import type { ZodType } from "zod";
import type { Code } from "./errors.ts";

/** An answer that is not JSON. */
export interface Raw {
  kind: "socket" | "empty" | "file" | "zip" | "image" | "redirect";
  /** What it carries, and what a failure looks like when it is not problem+json. */
  note: string;
}

export interface RouteEntry {
  methods: readonly ("GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE")[];
  /** As the Worker matches it: `:name` is one segment, `:name*` the rest. */
  path: string;
  summary: string;
  /** `seat`: a phone in the audience, by its pass or its seat's key. */
  access: "public" | "screen" | "phone" | "seat" | "member" | "fresh" | "link" | "admin";
  /** How the credential is sent and where the page keeps it. */
  credential: string;
  /** What must have happened first. */
  before: string;
  headers?: string;
  /** In words, without the per-minute numbers. */
  limits: string;
  /** Requests a minute by the wrangler.jsonc binding that counts them; a test holds each number to it. */
  rates?: Readonly<Record<string, number>>;
  query?: ZodType;
  // From requests.ts, which the route parses with too. A route that takes a value from any other contract file ships
  // that whole file, every text in it, in the Worker.
  body?: ZodType;
  /** Success answers by status. */
  answers: Readonly<Record<number, ZodType | Raw>>;
  errors: readonly Code[];
  /** Codes of `errors` on their way out: once a frozen snapshot holds the mark, the code may be dropped. */
  leaving?: readonly Code[];
  duplicate: "safe" | "keyed" | "makes another";
  status: "used" | "offered" | "leaving";
}

export const isRaw = (answer: ZodType | Raw): answer is Raw => "kind" in answer;

/** The credential of a phone's route. */
export const PID = "`Authorization: Bearer <pid>`; the phone keeps the pid in localStorage.";

/** What any route may answer. */
export const ALWAYS = ["internal"] as const;
/** What the checks on a write may answer before the route's own work. */
export const WRITE = [...ALWAYS, "forbidden_origin", "unsupported_media_type", "bad_request"] as const;
