// Items added to a session that runs. They go behind the ones there, which keep their ids, links and place; nothing
// launches and nothing on the stage changes.
import { IN_SESSION } from "../../../public/js/shared/session.js";
import { MAX_ITEMS, ofLibrary, validExtra, validLibraryRef, withAdded } from "../items.ts";
import type { EventOf, Machine, Step } from "../machine.ts";
import { foldersFirst, foldersOf } from "../session-folders.ts";
import { extraById, stagedDrafts, validItems } from "./lists.ts";
import { audited } from "./remove.ts";
import { sendsMore } from "./stage.ts";
import { fail, ok, unconfirmed } from "./step.ts";

export function add(m: Machine, ev: EventOf<"add">): Step {
  const { now, folders = [], staged = [], links = [] } = ev;
  const { session, pairing } = m;
  if (m.state === "ended") return fail("session_ended");
  // A member's phone adds from the library alone, its links too; a guest's or a demo's what it sent itself.
  const member = m.mode === "live" && pairing?.kind === "owner" && pairing.userId !== null && !unconfirmed(m);
  if (!IN_SESSION.includes(m.state) || !session || !pairing) return fail("wrong_state");
  if (member ? staged.length + links.length > 0 : !sendsMore(m)) return fail("wrong_state");
  // The alarm that ends the session may come late.
  if (session.endsAt !== null && now >= session.endsAt) return fail("session_ended");
  // A guest has no list to name an item of.
  if (pairing.kind === "guest" && ev.items.length > 0) return fail("file_not_found");
  if (!validItems([...ev.items, ...links], staged)) return fail("bad_request");
  if (member && !ev.items.every((i) => i.kind === "link" || (ofLibrary(i) && validLibraryRef(i.ref))))
    return fail("bad_request");
  const sent = stagedDrafts(pairing, staged);
  if (!sent.ok) return fail(sent.error);
  const items = [...ev.items, ...links, ...sent.drafts];
  const extra = { ...ev.extra, ...sent.extra };
  const refs = new Set(items.map((i) => i.ref));
  if (!Object.values(extra).every(validExtra)) return fail("bad_request");
  if (session.items.some((i) => i.ref !== undefined && refs.has(i.ref))) return fail("wrong_state");
  if (session.items.length + items.length > MAX_ITEMS) return fail("session_full");
  const here = session.items.map((i) => i.id);
  const { order, given, out } = session.taken ?? { order: here, given: here.length, out: [] };
  const all = withAdded(session.items, foldersFirst(items, folders), given);
  // Of a folder both know, the newer name; one whose items are all out is kept for their Undo.
  const known = [...folders, ...(session.folders ?? []).filter((f) => !folders.some((n) => n.id === f.id))];
  const filed = foldersOf([...all, ...out.map((k) => k.item)], known);
  const ids = all.slice(session.items.length).map((i) => i.id);
  const { moves, audit } = audited(session.taken, "item.added");
  const next = {
    ...session,
    items: all,
    minted: all.map((_, i) => session.minted[i] ?? 0),
    extra: { ...session.extra, ...extraById(all, extra) },
    ...(filed.length ? { folders: filed } : {}),
    taken: { order: [...order, ...ids], given: given + ids.length, moves, out },
  };
  return ok({ ...m, session: next }, [{ fx: "push", to: "both" }, ...audit]);
}
