// Deletion at every end of a session (seam: residue; DROP-07, RES-03) and at every decision about added files (D11): by the object's
// key when the session holds the file, else by session id (an upload still in flight has no ref yet), and by `items`
// for the files one decision names. Audited as `guest.deleted` when an object existed.
import type { AuditLog } from "../../audit.ts";
import { bestEffort } from "../../do/effects.ts";
import type { FileRef } from "../../machine.ts";
import type { GuestDrop } from "./index.ts";

export interface PurgeDeps {
  drop: Pick<GuestDrop, "purge" | "itemIds">;
  audit: Pick<AuditLog, "record">;
  now(): number;
  /** Ends a file's live conversion first (a guest_item id, or the session id of a single-file drop), so a put in flight cannot land after the delete below. */
  cancelConversion?(fileId: string): Promise<void>;
  /** Closes the session's open uploads (or those of `items`) and aborts their multiparts, so no part lands after the delete. */
  closeUploads?(sessionId: string, items?: readonly string[]): Promise<void>;
}

/**
 * Never throws: a failed delete is logged and left for the hourly sweep and the lifecycle rule, and must not
 * stop the session from ending.
 */
export async function purgeGuest(
  deps: PurgeDeps,
  input: { sessionId: string | null; file: FileRef | null; items?: readonly string[] | undefined },
): Promise<void> {
  const { sessionId, file, items } = input;
  if (file && file.source !== "guest") return;
  try {
    if (sessionId) {
      await deps.closeUploads?.(sessionId, items).catch(() => console.error("guest_close_failed"));
      const ids = [...(items ? [] : [sessionId]), ...(await deps.drop.itemIds(sessionId, items))];
      for (const id of ids) await deps.cancelConversion?.(id).catch(() => console.error("guest_cancel_failed"));
    }
    const deleted = await deps.drop.purge(sessionId, file?.ref ?? null, items);
    if (deleted && sessionId) {
      await bestEffort(
        deps.audit.record({
          sessionId,
          at: deps.now(),
          actor: "system",
          type: "guest.deleted",
          detail: { source: "guest" },
        }),
      );
    }
  } catch {
    console.error("guest_delete_failed");
  }
}
