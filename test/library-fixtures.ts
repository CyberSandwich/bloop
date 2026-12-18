// The wire shapes the file manager's client tests build a library from: one file, one folder, one whole answer.
import type { build } from "../public/js/library/tree.js";

export const NOW = new Date(2026, 11, 2, 10, 40).getTime();
export const HOUR = 3_600_000;

type Wire = Parameters<typeof build>[0];

/** A ready document one hour old; `extra` replaces fields (`folderId` puts it in a folder). */
export const file = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  ext: name.split(".").pop() ?? "",
  kind: "document",
  bytes: 1000,
  status: "ready",
  createdAt: NOW - 5 * HOUR,
  updatedAt: NOW - HOUR,
  selected: false,
  disabled: false,
  derived: { state: "ready" },
  ...extra,
});

export const folder = (id: string, name: string, parentId: string | null = null) => ({
  id,
  parentId,
  name,
  createdAt: NOW - 5 * HOUR,
  updatedAt: NOW - 4 * HOUR,
});

/** What the library answers, whole; the parts left out are empty. */
export const wire = (parts: { folders?: unknown[]; files?: unknown[]; trash?: Record<string, unknown> }) =>
  ({
    folders: parts.folders ?? [],
    files: parts.files ?? [],
    trash: { files: [], folders: [], ...parts.trash },
  }) as unknown as Wire;
