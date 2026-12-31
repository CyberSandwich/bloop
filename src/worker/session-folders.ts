// The folders a session's items were approved from, for the phone's list alone: names to find a file by. Pure.
import type { ListFolder } from "../shared/protocol.ts";

/** What stands in a folder; absent or an id no folder has: at the top. */
interface Filed {
  folderId?: string | null | undefined;
}

/** From `id` up to the top; one that would come round again ends the way. */
function wayUp(id: string | null | undefined, byId: ReadonlyMap<string, ListFolder>): string[] {
  const way: string[] = [];
  for (let f = byId.get(id ?? ""); f && !way.includes(f.id); f = byId.get(f.parentId ?? "")) way.push(f.id);
  return way;
}

const byIdOf = (folders: readonly ListFolder[]) => new Map(folders.map((f) => [f.id, f]));

/** The folders that hold an item, and those around them: of any other the session says nothing. */
export function foldersOf(items: readonly Filed[], folders: readonly ListFolder[]): ListFolder[] {
  const byId = byIdOf(folders);
  const kept = new Set(items.flatMap((i) => wayUp(i.folderId, byId)));
  return folders.filter((f) => kept.has(f.id));
}

/** The items as a list with folders shows them: at each level its folders first, in the order their items come in. */
export function foldersFirst<T extends Filed>(items: readonly T[], folders: readonly ListFolder[]): T[] {
  const byId = byIdOf(folders);
  const level = (at: readonly { item: T; way: string[] }[], depth: number): T[] => {
    const inside = new Map<string, { item: T; way: string[] }[]>();
    const here: T[] = [];
    for (const one of at) {
      const id = one.way[depth];
      if (id === undefined) here.push(one.item);
      else inside.set(id, [...(inside.get(id) ?? []), one]);
    }
    return [...[...inside.values()].flatMap((held) => level(held, depth + 1)), ...here];
  };
  return level(
    items.map((item) => ({ item, way: wayUp(item.folderId, byId).reverse() })),
    0,
  );
}
