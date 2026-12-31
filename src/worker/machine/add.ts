// Items added to a session that runs. They go behind the ones there, which keep their ids, links and place; nothing
// launches and nothing on the stage changes.
import { IN_SESSION } from "../../../public/js/shared/session.js";
import { MAX_ITEMS, ofLibrary, validExtra, validLibraryRef, withAdded } from "../items.ts";
import type { EventOf, Machine, Step } from "../machine.ts";
import { foldersFirst, foldersOf } from "../session-folders.ts";
import { extraById } from "./lists.ts";
import { fail, ok, unconfirmed } from "./step.ts";

export function add(m: Machine, { now, items, extra = {}, folders = [] }: EventOf<"add">): Step {
  const { session } = m;
  if (m.state === "ended") return fail("session_ended");
  // From the library, so a member's phone alone.
  const member = m.pairing?.kind === "owner" && m.pairing.userId !== null && !unconfirmed(m);
  if (!IN_SESSION.includes(m.state) || !session || m.mode !== "live" || !member) return fail("wrong_state");
  // The alarm that ends the session may come late.
  if (session.endsAt !== null && now >= session.endsAt) return fail("session_ended");
  const refs = new Set(items.map((i) => i.ref));
  const own = items.every((i) => i.kind === "link" || (ofLibrary(i) && validLibraryRef(i.ref)));
  if (items.length === 0 || refs.size !== items.length || !own) return fail("bad_request");
  if (!Object.values(extra).every(validExtra)) return fail("bad_request");
  if (session.items.some((i) => i.ref !== undefined && refs.has(i.ref))) return fail("wrong_state");
  if (session.items.length + items.length > MAX_ITEMS) return fail("session_full");
  const { taken } = session;
  const given = taken?.given ?? session.items.length;
  const all = withAdded(session.items, foldersFirst(items, folders), given);
  // Of a folder both know, the newer name; one whose items are all out is kept for their Undo.
  const known = [...folders, ...(session.folders ?? []).filter((f) => !folders.some((n) => n.id === f.id))];
  const filed = foldersOf([...all, ...(taken?.out ?? []).map((k) => k.item)], known);
  const ids = all.slice(session.items.length).map((i) => i.id);
  const next = {
    ...session,
    items: all,
    minted: all.map((_, i) => session.minted[i] ?? 0),
    extra: { ...session.extra, ...extraById(all, extra) },
    ...(filed.length ? { folders: filed } : {}),
    ...(taken ? { taken: { ...taken, given: given + ids.length, order: [...taken.order, ...ids] } } : {}),
  };
  return ok({ ...m, session: next }, [
    { fx: "push", to: "both" },
    { fx: "audit", type: "item.added", actor: "phone" },
  ]);
}
