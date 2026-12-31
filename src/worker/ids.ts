// Randomness and hashing for handles, codes and match codes. Web Crypto only, so it runs in the
// Worker and in Node tests alike.
import { ALPHABET } from "../../public/js/shared/codes.js";
import { toHex } from "../../public/js/shared/hex.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export { toHex };

export const utf8 = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(encoder.encode(text));

export function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

/** The bytes of base64 text in either alphabet, padded or not; throws on text that is not base64. */
export const fromBase64url = (text: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));

export const randomBytes = (n: number): Uint8Array<ArrayBuffer> => crypto.getRandomValues(new Uint8Array(n));

/** Uniform integer in [0, max) for max <= 256, by rejection sampling: `byte % max` alone is biased. */
export function randomInt(max: number): number {
  if (!Number.isInteger(max) || max < 1 || max > 256) throw new RangeError("max must be an integer in 1..256");
  const limit = 256 - (256 % max);
  for (;;) {
    const [byte] = randomBytes(1) as unknown as [number];
    if (byte < limit) return byte % max;
  }
}

const pick = (from: string): string => from.charAt(randomInt(from.length));

export const drawCode = (length: number, first: string = ALPHABET): string =>
  Array.from({ length }, (_, i) => pick(i === 0 ? first : ALPHABET)).join("");

const LETTERS_DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** The key of a join link: 10 base64url characters. The last is a letter or digit, so no mail app cuts it off. */
export const drawLinkKey = (): string =>
  Array.from({ length: 10 }, (_, i) => pick(i < 9 ? `${LETTERS_DIGITS}-_` : LETTERS_DIGITS)).join("");

/** Two digits, "00" to "99", fresh per claim. */
export const drawMatch = (): string => String(randomInt(100)).padStart(2, "0");

/** 128-bit routing handle. Not a secret (ADR 0002). */
export const newRef = (): string => base64url(randomBytes(16));
/** 256-bit secret. Only its hash is stored. */
export const newSecret = (): string => base64url(randomBytes(32));
/** The shape `newSecret` makes: a value of any other shape was never issued. */
export const SECRET_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/** SHA-256 of text (as UTF-8) or bytes, as lowercase hex. */
export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? encoder.encode(data) : data;
  return toHex(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
}

export const hmacKey = (key: string): Promise<CryptoKey> =>
  crypto.subtle.importKey("raw", encoder.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);

/** HMAC-SHA-256 hex, used to pseudonymize an IP with HASH_PEPPER. IPs are never stored raw. */
export async function hmacHex(key: string | CryptoKey, text: string | Uint8Array): Promise<string> {
  return toHex(
    await crypto.subtle.sign(
      "HMAC",
      typeof key === "string" ? await hmacKey(key) : key,
      typeof text === "string" ? encoder.encode(text) : (text as Uint8Array<ArrayBuffer>),
    ),
  );
}

/** AES-GCM with `aad` bound to the ciphertext, under a fresh 12-byte IV. */
export async function aeadSeal(key: CryptoKey, aad: Uint8Array<ArrayBuffer>, plain: string) {
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad }, key, encoder.encode(plain));
  return { ct: new Uint8Array(ct), iv };
}

/** The text `aeadSeal` made; throws for another key, IV or `aad`. */
export async function aeadOpen(
  key: CryptoKey,
  aad: Uint8Array<ArrayBuffer>,
  ct: Uint8Array<ArrayBuffer>,
  iv: Uint8Array<ArrayBuffer>,
): Promise<string> {
  return decoder.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: aad }, key, ct));
}

/** Compares two strings without an early exit on the first differing character. */
export function safeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

const CREDENTIAL = /^([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;

/** `sid` and `pid` are `ref.secret`. Returns null for anything else. */
export function parseCredential(text: string): { ref: string; secret: string } | null {
  const m = CREDENTIAL.exec(text);
  return m ? { ref: m[1] as string, secret: m[2] as string } : null;
}
