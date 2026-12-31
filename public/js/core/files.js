// The phone's list: GET /api/files, files by name, then links, and the folders they sit in.
/** @import {Entry, ListFolder} from "../../../src/shared/protocol.ts" */

/**
 * @param {import("./api.js").Api} api
 * @param {string} pid
 * @returns {Promise<{ok: true, files: Entry[], folders: ListFolder[], modules?: boolean, preselected?: string[]} | {ok: false, error: import("../../../src/shared/protocol.ts").ErrorCode}>}
 */
export async function loadFiles(api, pid) {
  const res = await api.get("/api/files", pid);
  if (!res.ok) return res;
  return {
    ok: true,
    files: Array.isArray(res.value?.items) ? res.value.items : [],
    folders: Array.isArray(res.value?.folders) ? res.value.folders : [],
    ...(res.value?.modules === "on" && { modules: true }),
    ...(Array.isArray(res.value?.preselected) && { preselected: res.value.preselected }),
  };
}
