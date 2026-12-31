// Play on Two Phones: the server starts the file's game, or finds the one that runs, and this phone goes to it in the
// owner's own seat (join/host.js). Loaded with the first tap.
import { createApi } from "../core/api.js";
import { refusedToast } from "../core/lazy.js";
import { pidStore } from "../core/store.js";
import { toast } from "../core/toast.js";
import { SEAT_KEY } from "../join/seat.js";
import { joinPath } from "../shared/join.js";
import { signInAgain } from "./read.js";

/** @param {string} fileId */
export async function twoPhones(fileId) {
  const res = await createApi().post(`/api/library/${encodeURIComponent(fileId)}/play`, {}, null, true);
  if (res.ok) {
    const { key, code } = res.value;
    pidStore().set(SEAT_KEY, JSON.stringify({ key, code, own: true }));
    location.assign(joinPath(code));
  } else if (res.status === 401) signInAgain();
  else if (res.code === "session_full") {
    const action = { label: "Settings", run: () => location.assign("/settings") };
    toast({ title: "3 Games Are Open", body: "End one in Settings", tone: "error", action });
  } else toast(refusedToast(res.code === "join_paused" ? "Joining Is Paused" : "Game Not Started", res.error));
}
