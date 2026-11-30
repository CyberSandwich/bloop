// The duplicate check at create (src/worker/uploads/pipeline.ts `LibraryCreated`): a file the owner already has saved is
// answered, not stored again, until the person chooses Keep Both. Runs in `worker` (the proxy-mode pipeline over HTTP).
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { api, cookie, d1, hex, member, ORIGIN } from "./harness.ts";
import { validVideo } from "./zip-builder.ts";

const BYTES = validVideo("isom", 64);

interface Answer {
  uploadId?: string;
  fileId?: string;
  duplicate?: { fileId: string; name: string; folder: string };
}
const create = (sid: string, fingerprint: string, extra: Record<string, unknown> = {}) =>
  api<Answer>("/api/uploads", {
    body: { name: "clip.mp4", bytes: BYTES.length, fingerprint, ...extra },
    headers: cookie(sid).headers,
  });

/** Creates, sends the one part and completes: the file is saved and ready. */
async function save(sid: string, fingerprint: string, extra: Record<string, unknown> = {}) {
  const made = await create(sid, fingerprint, extra);
  expect(made.status).toBe(201);
  const part = await exports.default.fetch(
    new Request(`${ORIGIN}/api/uploads/${made.body.uploadId}/parts/1`, {
      method: "PUT",
      headers: { Origin: ORIGIN, ...cookie(sid).headers, "Content-Type": "application/octet-stream" },
      body: BYTES,
    }),
  );
  expect(part.status).toBe(200);
  const done = await api<{ state: string }>(`/api/uploads/${made.body.uploadId}/complete`, {
    body: {},
    headers: cookie(sid).headers,
  });
  expect(done.body.state).toBe("ready");
  return made.body.fileId as string;
}

describe("UP-17 a file the owner already has saved", () => {
  it("is answered with the saved file and opens nothing; Keep Both stores a second file named (2)", async () => {
    const m = await member();
    const fp = await hex(`dup-${m.id}`);
    const folder = await api<{ id: string }>("/api/library/folders", {
      body: { name: "Trips", parentId: null },
      headers: cookie(m.sid).headers,
    });
    const folderId = folder.body.id;
    const fileId = await save(m.sid, fp, { folderId });

    const again = await create(m.sid, fp);
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ duplicate: { fileId, name: "clip.mp4", folder: "Trips" } });
    expect(await d1("SELECT count(*) AS n FROM upload WHERE user_id = ?", m.id)).toEqual([{ n: 1 }]);

    // Break: Keep Both drops the open folder.
    await save(m.sid, fp, { allowDuplicate: true, folderId });
    const rows = await d1("SELECT name, folder_id FROM library_file WHERE user_id = ? ORDER BY created_at", m.id);
    expect(rows).toEqual([
      { name: "clip.mp4", folder_id: folderId },
      { name: "clip (2).mp4", folder_id: folderId },
    ]);
  });

  it.each([
    ["another owner's file", "other", ""],
    ["a file in the trash", "owner", "UPDATE library_file SET trashed_at = 1 WHERE user_id = ?"],
    [
      "a file saved before fingerprints were kept",
      "owner",
      "UPDATE library_file SET fingerprint = NULL WHERE user_id = ?",
    ],
  ])("never matches %s", async (_name, who, change) => {
    const m = await member();
    const other = await member();
    const fp = await hex(`miss-${m.id}`);
    await save(m.sid, fp);
    if (change) await d1(change, m.id);
    expect((await create(who === "other" ? other.sid : m.sid, fp)).status).toBe(201);
  });
});
