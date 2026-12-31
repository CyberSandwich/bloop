// A file, module or saved link of the owner's library was renamed while a session holds it: its item takes the name, also
// one that is out for its Undo. It is no press of the phone, so it moves no end.
import { type ItemRef, libraryIdOf, moduleTitle } from "../items.ts";
import type { EventOf, Machine, Step } from "../machine.ts";
import { fail, inSession, ok } from "./step.ts";

export function renamed(m: Machine, { id, name }: EventOf<"renamed">): Step {
  const { session } = m;
  if (!inSession(m) || !session || m.mode !== "live") return fail("wrong_state");
  let moved = false;
  const to = (i: ItemRef): ItemRef => {
    if (libraryIdOf(i) !== id) return i;
    const called = i.kind === "module" ? moduleTitle(name) : name;
    if (called === (i.kind === "file" ? i.name : i.title)) return i;
    moved = true;
    return i.kind === "file" ? { ...i, name: called } : { ...i, title: called };
  };
  const items = session.items.map(to);
  const taken = session.taken && { ...session.taken, out: session.taken.out.map((k) => ({ ...k, item: to(k.item) })) };
  return moved
    ? ok({ ...m, session: { ...session, items, ...(taken && { taken }) } }, [{ fx: "push", to: "both" }])
    : ok(m);
}
