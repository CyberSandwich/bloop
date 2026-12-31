// Whether a public link is on a list of harmful addresses (seam: link-risk): Google Web Risk's Lookup API, as published at
// docs.cloud.google.com/web-risk/docs/lookup-api (read 2026-12-22). One address a request; `{}` is "not listed". Its
// error answers are not stated, so anything but the two published answers is `unknown`.
import { z } from "zod";

export type LinkRisk = (url: string) => Promise<"clear" | "listed" | "unknown">;

const LOOKUP = "https://webrisk.googleapis.com/v1/uris:search";
const THREATS = ["MALWARE", "SOCIAL_ENGINEERING", "UNWANTED_SOFTWARE"];
const TIMEOUT_MS = 10_000;
const answer = z.strictObject({
  threat: z.object({ threatTypes: z.array(z.string()).min(1) }).optional(),
});

export const webRisk =
  (key: string, send: typeof fetch = (input, init) => fetch(input, init)): LinkRisk =>
  async (url) => {
    const query = new URLSearchParams({ uri: url, key });
    for (const type of THREATS) query.append("threatTypes", type);
    try {
      const res = await send(`${LOOKUP}?${query}`, {
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const read = res.ok ? answer.safeParse(await res.json()) : null;
      if (!read?.success) return "unknown";
      return read.data.threat ? "listed" : "clear";
    } catch {
      return "unknown";
    }
  };
