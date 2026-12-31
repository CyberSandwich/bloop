// What the presenting phone reads of its member's library in a session that runs, by its sign-in: what a view or a frame,
// which go out by the pairing alone, must not carry.
import { fail } from "../http.ts";
import { linkAsset } from "../library/link-asset.ts";
import { type Route, route } from "../router.ts";
import { phoneIdentity } from "../source-access.ts";
import { screenStub } from "../stubs.ts";
import { limited, withConfig } from "./common.ts";
import { defaultDeps } from "./library-front.ts";

const SCREEN_REF = /^[A-Za-z0-9_-]{22}$/;

export const sessionLibraryRoutes: readonly Route[] = [
  // A saved link's stored picture (PREVIEW-01). An `<img>` sends no pairing, so the cookie alone is asked: the Screen names
  // the link only to the sign-in that claimed it, and the picture is then read as that sign-in reads its own library.
  // Every miss is one 404.
  route(["GET"], "/api/session/picture/:id/:item", "api", (request, env, match, ctx) =>
    withConfig(async (req, e, config) => {
      const tooMany = await limited(e, "RL_PREVIEW", req, config);
      if (tooMany) return tooMany;
      const who = await phoneIdentity(req, e, config);
      if (!who) return fail("auth_required");
      const { id = "", item = "" } = match.pathname.groups;
      if (!SCREEN_REF.test(id) || (await defaultDeps.switches(e)).previews !== "on") return fail("not_found");
      const link = await screenStub(e, id).linkFor(who, item);
      const pinned = { publicId: who.sessionPublicId, now: Date.now() };
      return (link && (await linkAsset(e, link, "pic", pinned))) || fail("not_found");
    })(request, env, match, ctx),
  ),
];
