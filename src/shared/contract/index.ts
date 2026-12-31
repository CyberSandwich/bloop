// The contract between the Worker and the pages: every entry described so far, and where the rest still is.

import type { z } from "zod";
import { accountEntries } from "./account.ts";
import { adminEntries } from "./admin.ts";
import { filesEntries } from "./files.ts";
import { joinEntries } from "./join.ts";
import { libraryEntries } from "./library.ts";
import { otherEntries } from "./other.ts";
import { ownerEntries } from "./page.ts";
import { pairingEntries } from "./pairing.ts";
import { adminPublicEntries } from "./public.ts";
import type { RouteEntry } from "./route.ts";
import { signinEntries } from "./signin.ts";
import { uploadsEntries } from "./uploads.ts";

export const ENTRIES: readonly RouteEntry[] = [
  ...pairingEntries,
  ...joinEntries,
  ...filesEntries,
  ...accountEntries,
  ...adminEntries,
  ...libraryEntries,
  ...uploadsEntries,
  ...signinEntries,
  ...otherEntries,
  ...ownerEntries,
  ...adminPublicEntries,
];

/**
 * The routes with no entry, which no page of ours calls by fetch: the dev mailbox, the tally hook, the IT export, health,
 * the sign-in callbacks, the preview addresses and the join page. Every other route has an entry, and an entry has its
 * route.
 */
export const LATER: readonly RegExp[] = [
  /^\/api\/(dev|hooks|it|health)(\/|$)/,
  /^\/auth\/(callback|google\/callback|microsoft\/callback)$/,
  /^\/(p|x|yt)\//,
  /^\/j\/[^/]+$/,
];

// ---- Types for the pages (core/api.js) --------------------------------------------------------------------------------
type Described =
  | (typeof pairingEntries)[number]
  | (typeof joinEntries)[number]
  | (typeof filesEntries)[number]
  | (typeof accountEntries)[number]
  | (typeof libraryEntries)[number]
  | (typeof uploadsEntries)[number]
  | (typeof signinEntries)[number]
  | (typeof otherEntries)[number];
type Bare<P> = P extends `${infer path}?${string}` ? path : P;
type Among<E, M, P> = E extends { path: Bare<P>; methods: readonly (infer Ms)[] } ? (M extends Ms ? E : never) : never;
/** The entry a call names; never for a path built at run time or one not described yet. */
type Found<M, P extends string> = string extends P ? never : Among<Described, M, P>;
type Sent<E> = E extends { body: infer S extends z.ZodType } ? z.input<S> : unknown;
type Told<E> = E extends { answers: infer A }
  ? A[keyof A & (200 | 201 | 202)] extends infer S
    ? S extends z.ZodType
      ? z.output<S>
      : // biome-ignore lint/suspicious/noExplicitAny: a file or a socket has no schema
        any
    : never
  : never;
/** Fields a page holds wider than the schema takes them; the route checks each. */
type Held = {
  "/api/claim": { kind?: string };
  "/api/control/link": { item: string | null };
  "/api/me/reauth/passkey": { credential: unknown };
  "/api/me/passkeys": { credential: unknown };
  "/api/auth/passkey/verify": { credential: unknown };
  "/api/reports": { category: string; standing?: string; declared?: boolean };
};
type Widened<P, B> = P extends keyof Held ? Omit<B, keyof Held[P]> & Held[P] : B;
/** The request body of `M P`; anything for a path the contract does not describe. */
export type BodyOf<M, P extends string> = [Found<M, P>] extends [never] ? unknown : Widened<P, Sent<Found<M, P>>>;
/** The answer of `M P`; anything for a path the contract does not describe. */
export type AnswerOf<M, P extends string> = [Found<M, P>] extends [never]
  ? // biome-ignore lint/suspicious/noExplicitAny: not described yet, so read as before
    any
  : Told<Found<M, P>>;
