// The admin's side of public pages: first looks and reports waiting, the look itself, and what is decided (seam:
// moderation). Each route is Admin plus the step-up, as admin-ops.ts; the work is public/review.ts and public/decide.ts.
import type { z } from "zod";
import { findQuery, itemActionBody, pageActionBody } from "../../shared/contract/public.ts";
import { adminReason } from "../../shared/contract/requests-admin.ts";
import { PUBLIC_ID } from "../auth/sessions.ts";
import { withPolicy } from "../headers.ts";
import { fail, json } from "../http.ts";
import { type Decided, type Decision, decideItem, decidePage } from "../public/decide.ts";
import {
  findPage,
  lookAtItem,
  lookAtPage,
  lookAtPdf,
  lookAtWords,
  type Publisher,
  queueOf,
  takenOf,
} from "../public/review.ts";
import type { Route } from "../router.ts";
import { type MemberCall, type MemberRouteOptions, memberRoute } from "./account.ts";
import { ADMIN } from "./admin-ops.ts";
import { framed } from "./public.ts";

const answer = (made: Decided): Response => {
  if (!made.ok) return fail(made.error);
  const { ok: _, ...said } = made;
  return json(said);
};
const idOf = (call: Pick<MemberCall<unknown>, "match">): string | null => {
  const id = call.match.pathname.groups.id ?? "";
  return PUBLIC_ID.test(id) ? id : null;
};

/** `<at>.<id>` of the last row shown. */
const TAKEN_CURSOR = /^(\d{1,15})\.([A-Za-z0-9_-]{22})$/;

/** `publisher` is the projector and the owner's rows (all.ts passes them). */
export function adminPublicRoutes(publisher: Publisher): readonly Route[] {
  /** Whatever the switch says. Without the bucket there never were public pages. */
  const on = <T = Record<string, never>>(
    methods: readonly string[],
    path: string,
    options: MemberRouteOptions<T>,
    work: (call: MemberCall<T>) => Promise<Response>,
  ) =>
    memberRoute(methods, path, options, async (call) =>
      (await publisher.bucket(call.env)) ? work(call) : fail("not_found"),
    );
  const deciding = <A extends string>(
    path: string,
    body: z.ZodType<{
      action: A;
      reason: string;
      report?: string | undefined;
      rev?: number | undefined;
      reverses?: string | undefined;
      leave?: Decision<A>["leave"];
    }>,
    decide: (call: Parameters<typeof decideItem>[0], decision: Decision<A>) => Promise<Decided>,
  ) =>
    on(["POST"], path, { ...ADMIN, body }, async (call) => {
      const id = idOf(call);
      if (!id) return fail("not_found");
      const { env, config, ctx, member } = call;
      return answer(await decide({ env, config, ctx, publisher }, { adminId: member.userId, id, ...call.body }));
    });

  return [
    on(["GET"], "/api/admin/public", ADMIN, async ({ env }) => json(await queueOf(env, publisher, Date.now()))),

    on(["GET"], "/api/admin/public/taken", ADMIN, async ({ env, request }) => {
      const after = new URL(request.url).searchParams.get("after");
      const parsed = after === null ? null : TAKEN_CURSOR.exec(after);
      if (after !== null && !parsed) return fail("bad_request");
      return json(await takenOf(env, publisher, parsed && { at: Number(parsed[1]), id: parsed[2] ?? "" }));
    }),

    on(["GET"], "/api/admin/public/find", ADMIN, async ({ env, config, request }) => {
      const query = findQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
      if (!query.success) return fail("bad_request");
      const found = await findPage(env, config, publisher, query.data.address);
      return found ? json(found) : fail("not_found");
    }),

    on(["GET"], "/api/admin/public/pages/:id/view", ADMIN, async (call) => {
      const id = idOf(call);
      const html = id && (await lookAtPage(call.env, call.config, publisher, call.member.userId, id));
      return html ? framed(html) : fail("not_found");
    }),

    on(["GET"], "/api/admin/public/items/:id/p/:n", { ...ADMIN, limit: "RL_PREVIEW" }, async (call) => {
      const id = idOf(call);
      const n = call.match.pathname.groups.n ?? "";
      const page =
        id && /^[1-9]\d{0,4}$/.test(n) && (await lookAtItem(call.env, publisher, call.member.userId, id, Number(n)));
      return page ? new Response(page.body, { headers: { "Content-Type": page.type } }) : fail("not_found");
    }),

    on(["GET"], "/api/admin/public/items/:id/words", ADMIN, async (call) => {
      const id = idOf(call);
      const words = id && (await lookAtWords(call.env, publisher, call.member.userId, id));
      return words ? json(words) : fail("not_found");
    }),

    on(["GET"], "/api/admin/public/items/:id/pdf", ADMIN, async (call) => {
      const id = idOf(call);
      const pdf = id && (await lookAtPdf(call.env, publisher, call.member.userId, id));
      if (!pdf) return fail("not_found");
      // The policy of an answer of the API would keep the browser's viewer from opening it.
      return withPolicy(new Response(pdf, { headers: { "Content-Type": "application/pdf" } }), "file-pdf");
    }),

    deciding("/api/admin/public/items/:id", itemActionBody.extend({ reason: adminReason }), decideItem),
    deciding("/api/admin/public/pages/:id", pageActionBody.extend({ reason: adminReason }), decidePage),
  ];
}
