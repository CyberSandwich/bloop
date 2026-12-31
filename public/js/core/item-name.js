// Alone, so the room screen's first load takes it without the format table.

/** A row's name: a file's name, the title of anything else. @param {import("../../../src/shared/protocol.ts").Item} item */
export const itemName = (item) => (item.kind === "file" ? item.name : item.title);
