// Hash matching for public files (seam: image-match). `match` asks every provider and says `clear` only when each need
// of the gate is covered and every provider asked said `clear`: a provider that is missing, fails, is unsure or holds a
// cut list, and a file whose hashes are not all there, give `unknown`. Only hashes are sent, never a picture.
//
// A provider also has to prove itself (`prove`): a test hash of its own, a setting with no default, must come back as a
// match, or it counts as missing. A wrong encoding, a test login or an empty list answers "no match" to everything, and
// without this every file would read as clear. It must also call a made-up hash clear: one that matches everything knows
// nothing, and what it says of a file counts for nothing.
import { z } from "zod";
import { base64url, utf8 } from "../../ids.ts";
import { SHA256_HEX } from "../../shapes.ts";

/** What files need before they are public: a list of child abuse images and one of intimate images. */
const NEEDS = ["abuse", "intimate"] as const;
export type Need = (typeof NEEDS)[number];

type Answer = "clear" | "hit" | "unknown";

export interface ImageProvider {
  /** For the admin, who is told when it cannot prove itself. */
  name: string;
  need: Need;
  /** `hashes` are PDQ hashes, 64 hex characters each, and never none. Past `until` nothing more is asked. */
  ask(hashes: readonly string[], until?: AbortSignal): Promise<Answer>;
  /** Whether its test hash comes back as a match now. No answer in time is no. */
  prove(now: number): Promise<boolean>;
}

/** `others`, beside a hit: `clear` when each need is covered and every provider that did not match said `clear`. */
export type Match = { answer: "clear" | "unknown" } | { answer: "hit"; needs: Need[]; others: "clear" | "unknown" };

/** The answer, or `unknown` where there is none by `until`. */
async function answerOf(p: ImageProvider, hashes: readonly string[], until: AbortSignal | undefined): Promise<Answer> {
  if (until?.aborted) return "unknown";
  const late = new Promise<Answer>((done) => until?.addEventListener("abort", () => done("unknown"), { once: true }));
  return Promise.race([p.ask(hashes, until).catch((): Answer => "unknown"), late]);
}

/** A PDQ hash is 256 bits, written as a SHA-256 is. */
const PDQ = SHA256_HEX;

export async function match(
  providers: readonly ImageProvider[],
  hashes: readonly string[] | "unknown",
  until?: AbortSignal,
): Promise<Match> {
  if (hashes === "unknown" || hashes.length === 0 || !hashes.every((h) => PDQ.test(h))) return { answer: "unknown" };
  const answers = await Promise.all(
    providers.map(async (p) => ({ need: p.need, answer: await answerOf(p, hashes, until) })),
  );
  const covered = NEEDS.every((need) => answers.some((a) => a.need === need));
  const said = answers.every((a) => a.answer === "clear" || a.answer === "hit");
  const whole = covered && said ? "clear" : "unknown";
  const needs = NEEDS.filter((need) => answers.some((a) => a.need === need && a.answer === "hit"));
  return needs.length > 0 ? { answer: "hit", needs, others: whole } : { answer: whole };
}

/** Drawn at random, so of no picture. */
export const NO_PICTURE = "9d3b61f0c84e2a7715bd90e6f3582c4ba16e07d95cf2384b8e60d71a49b5c32f";

const provenBy = (p: ImageProvider, now: number, until: AbortSignal): Promise<boolean> =>
  new Promise((done) => {
    until.addEventListener("abort", () => done(false), { once: true });
    p.prove(now).then(
      (yes) => done(yes === true),
      () => done(false),
    );
  });

/**
 * Every provider as it may be asked in this run, once each has proved itself or `until` has passed. One that cannot is
 * kept for what it matches, but its `clear` is `unknown`: it counts as missing. One that matches `NO_PICTURE` is not
 * kept even for that.
 */
export const proveAll = (providers: readonly ImageProvider[], now: number, until: AbortSignal) =>
  Promise.all(
    providers.map(async (p) => {
      const [knows, none] = await Promise.all([provenBy(p, now, until), answerOf(p, [NO_PICTURE], until)]);
      const proven = knows && none === "clear";
      const ask: ImageProvider["ask"] = async (...asked) =>
        none !== "hit" && (await p.ask(...asked)) === "hit" ? "hit" : "unknown";
      return { name: p.name, proven, provider: proven ? p : { ...p, ask } };
    }),
  );

/** Whether the provider's test hash is set and comes back as a match. */
const matchesTest = async (ask: ImageProvider["ask"], testHash: string | undefined): Promise<boolean> =>
  testHash !== undefined && PDQ.test(testHash) && (await ask([testHash])) === "hit";

// ---- Arachnid Shield --------------------------------------------------------------------------------------------------
// The wire form is that of the provider's own client, github.com/CdnCentreForChildProtection/arachnid-shield-sdk-ts
// (src/client.ts `scanPdqHashes`, read 2026-12-22). Bloop sends each hash as base64 of its 32 bytes. A real test picture
// of the provider must hit before files open.
const SHIELD_URL = "https://shield.projectarachnid.ca/v1/pdq/";
const SHIELD_CHUNK = 100;
const SHIELD_TIMEOUT_MS = 20_000;
const shieldAnswer = z.object({
  scanned_hashes: z.record(z.string(), z.object({ classification: z.string() })),
});
const SHIELD_HITS: readonly string[] = ["csam", "harmful-abusive-material"];

/** Base64 with the standard alphabet and padding, which the service and a Basic login take. */
const base64 = (bytes: Uint8Array): string => {
  const text = base64url(bytes).replaceAll("-", "+").replaceAll("_", "/");
  return text.padEnd(Math.ceil(text.length / 4) * 4, "=");
};
const base64Of = (hex: string): string =>
  base64(Uint8Array.from(hex.match(/../g) as string[], (byte) => Number.parseInt(byte, 16)));

export const arachnidShield = (
  login: { username: string; password: string; testHash: string | undefined },
  send: typeof fetch = (input, init) => fetch(input, init),
): ImageProvider => {
  const ask = async (hashes: readonly string[], until?: AbortSignal): Promise<Answer> => {
    let answer: Answer = "clear";
    for (let at = 0; at < hashes.length; at += SHIELD_CHUNK) {
      if (until?.aborted) return "unknown";
      const sent = hashes.slice(at, at + SHIELD_CHUNK).map(base64Of);
      try {
        const res = await send(SHIELD_URL, {
          method: "POST",
          headers: {
            Authorization: `Basic ${base64(utf8(`${login.username}:${login.password}`))}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ hashes: sent }),
          // The login never follows a redirect.
          redirect: "manual",
          signal: AbortSignal.any([AbortSignal.timeout(SHIELD_TIMEOUT_MS), ...(until ? [until] : [])]),
        });
        const read = res.ok ? shieldAnswer.safeParse(await res.json()) : null;
        for (const hash of sent) {
          // A hash the answer leaves out, or a class this code does not know, is not clear.
          const found = read?.data?.scanned_hashes[hash]?.classification;
          if (found !== undefined && SHIELD_HITS.includes(found)) return "hit";
          if (found !== "no-known-match") answer = "unknown";
        }
      } catch {
        answer = "unknown";
      }
    }
    return answer;
  };
  return { name: "Arachnid Shield", need: "abuse", ask, prove: () => matchesTest(ask, login.testHash) };
};

// ---- A list matched here: StopNCII ------------------------------------------------------------------------------------
// StopNCII gives participants hashes to match themselves; how it hands them over is not stated, so the list comes through
// `load`. Nor is its distance stated: 31 bits of 256 is what PDQ's makers recommend (facebook/ThreatExchange, pdq).
const PDQ_DISTANCE = 31;

const words = (hex: string): number[] => (hex.match(/.{8}/g) as string[]).map((w) => Number.parseInt(w, 16) | 0);

const bits = (x: number): number => {
  let v = x - ((x >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
};

const near = (a: readonly number[], b: readonly number[]): boolean => {
  let distance = 0;
  for (let i = 0; i < a.length && distance <= PDQ_DISTANCE; i++) distance += bits((a[i] as number) ^ (b[i] as number));
  return distance <= PDQ_DISTANCE;
};

interface HashList {
  hashes: readonly string[];
  /** False when the list was cut off anywhere on its way here. */
  complete: boolean;
  /** When it was got from its owner. */
  at: number;
}

/** `maxAgeMs` is the age agreed with the list's owner; with none set, as with no test hash, the list counts as missing. */
export const hashList = (
  load: () => Promise<HashList | null>,
  agreed: { testHash: string | undefined; maxAgeMs: number | undefined },
): ImageProvider => {
  const match = (list: HashList | null, hashes: readonly string[]): Answer => {
    if (!list) return "unknown";
    const known = list.hashes.filter((h) => PDQ.test(h)).map(words);
    if (hashes.map(words).some((h) => known.some((k) => near(h, k)))) return "hit";
    // An empty list is one that did not arrive.
    return list.complete && known.length > 0 && known.length === list.hashes.length ? "clear" : "unknown";
  };
  return {
    name: "hash list",
    need: "intimate",
    ask: async (hashes) => match(await load(), hashes),
    async prove(now) {
      const list = await load();
      if (!list || agreed.maxAgeMs === undefined || !(now - list.at <= agreed.maxAgeMs)) return false;
      // A cut list may still hold the test hash, and counts as missing all the same.
      return list.complete && matchesTest(async (hashes) => match(list, hashes), agreed.testHash);
    },
  };
};
