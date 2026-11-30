// A software WebAuthn authenticator for tests: makes the registration and assertion JSON a browser posts, with the
// knobs a test needs to break one thing at a time (origin, rpId, user verification, counter, signing key).
import { base64url, fromBase64url } from "../src/worker/ids.ts";

const ALGS = {
  [-7]: { curve: "P-256", hash: "SHA-256", size: 32, crv: 1 },
  [-35]: { curve: "P-384", hash: "SHA-384", size: 48, crv: 2 },
  [-257]: { hash: "SHA-256" },
} as const;
export type Alg = keyof typeof ALGS;

type Bytes = Uint8Array<ArrayBuffer>;
const FLAG = { up: 0x01, uv: 0x04, at: 0x40 } as const;
const encoder = new TextEncoder();

const unb64 = fromBase64url;
const sha256 = async (data: Bytes): Promise<Bytes> => new Uint8Array(await crypto.subtle.digest("SHA-256", data));
const concat = (...parts: Iterable<number>[]): Bytes => Uint8Array.from(parts.flatMap((p) => [...p]));

const head = (major: number, n: number): number[] =>
  n < 24 ? [(major << 5) | n] : n < 256 ? [(major << 5) | 24, n] : [(major << 5) | 25, n >> 8, n & 255];

type Cbor = number | string | Uint8Array | Map<number | string, Cbor>;

/** The CBOR subset a COSE key and an attestation object use. */
function cbor(v: Cbor): number[] {
  if (typeof v === "number") return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === "string") return [...head(3, v.length), ...encoder.encode(v)];
  if (v instanceof Uint8Array) return [...head(2, v.length), ...v];
  return [...head(5, v.size), ...[...v].flatMap(([k, val]) => [...cbor(k), ...cbor(val)])];
}

const derInt = (b: Bytes): number[] => {
  let i = 0;
  while (i < b.length - 1 && b[i] === 0) i++;
  const v = [...b.slice(i)];
  if ((v[0] as number) & 0x80) v.unshift(0);
  return [0x02, v.length, ...v];
};

/** WebCrypto signs ECDSA as r||s; a credential's signature is DER. */
const rawToDer = (raw: Bytes): Bytes => {
  const half = raw.length / 2;
  const [r, s] = [derInt(raw.slice(0, half)), derInt(raw.slice(half))];
  return Uint8Array.from([0x30, r.length + s.length, ...r, ...s]);
};

export interface Ceremony {
  origin?: string;
  rpId?: string;
  /** The user-verified flag; the server requires it. */
  uv?: boolean;
  /** Overrides the challenge in the options. */
  challenge?: string;
}

export interface SoftKey {
  id: string;
  alg: Alg;
  signData(data: Bytes): Promise<Bytes>;
  register(options: { challenge: string; rp: { id: string } }, o?: Ceremony): Promise<Record<string, unknown>>;
  assert(
    options: { challenge: string; rpId: string },
    o?: Ceremony & { counter?: number; signWith?: SoftKey },
  ): Promise<Record<string, unknown>>;
}

const clientData = (type: string, challenge: string, origin: string): Bytes =>
  Uint8Array.from(encoder.encode(JSON.stringify({ type, challenge, origin, crossOrigin: false })));

const rpIdHash = async (rpId: string): Promise<Bytes> => sha256(Uint8Array.from(encoder.encode(rpId)));

export async function softKey(alg: Alg = -7): Promise<SoftKey> {
  const spec = ALGS[alg];
  const pair = (await crypto.subtle.generateKey(
    "curve" in spec
      ? { name: "ECDSA", namedCurve: spec.curve }
      : { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: spec.hash },
    true,
    ["sign"],
  )) as { publicKey: CryptoKey; privateKey: CryptoKey };
  const jwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as unknown as Record<string, string>;
  const cose = new Map<number, Cbor>(
    "curve" in spec
      ? [
          [1, 2],
          [3, alg],
          [-1, spec.crv],
          [-2, unb64(jwk.x as string)],
          [-3, unb64(jwk.y as string)],
        ]
      : [
          [1, 3],
          [3, alg],
          [-1, unb64(jwk.n as string)],
          [-2, unb64(jwk.e as string)],
        ],
  );
  const credentialId = crypto.getRandomValues(new Uint8Array(32));
  const id = base64url(credentialId);

  const sign = async (data: Bytes): Promise<Bytes> => {
    const raw = new Uint8Array(
      await crypto.subtle.sign(
        "curve" in spec ? { name: "ECDSA", hash: spec.hash } : { name: "RSASSA-PKCS1-v1_5" },
        pair.privateKey,
        data,
      ),
    );
    return "curve" in spec ? rawToDer(raw) : raw;
  };

  const flags = (o: Ceremony, extra = 0) => FLAG.up | (o.uv === false ? 0 : FLAG.uv) | extra;
  const counterBytes = (n: number) => Uint8Array.from([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);

  const self: SoftKey = {
    id,
    alg,
    signData: sign,
    async register(options, o = {}) {
      const origin = o.origin ?? "http://localhost:8787";
      const data = clientData("webauthn.create", o.challenge ?? options.challenge, origin);
      const attested = concat(
        new Uint8Array(16),
        Uint8Array.from([credentialId.length >> 8, credentialId.length & 255]),
        credentialId,
        cbor(cose),
      );
      const authData = concat(await rpIdHash(o.rpId ?? options.rp.id), [flags(o, FLAG.at)], counterBytes(0), attested);
      const attestation = new Map<string, Cbor>([
        ["fmt", "none"],
        ["attStmt", new Map()],
        ["authData", authData],
      ]);
      return {
        id,
        rawId: id,
        type: "public-key",
        response: {
          clientDataJSON: base64url(data),
          attestationObject: base64url(Uint8Array.from(cbor(attestation))),
          transports: ["internal"],
        },
        clientExtensionResults: {},
        authenticatorAttachment: "platform",
      };
    },
    async assert(options, o = {}) {
      const origin = o.origin ?? "http://localhost:8787";
      const data = clientData("webauthn.get", o.challenge ?? options.challenge, origin);
      const authData = concat(await rpIdHash(o.rpId ?? options.rpId), [flags(o)], counterBytes(o.counter ?? 1));
      const signature = await (o.signWith ?? self).signData(concat(authData, await sha256(data)));
      return {
        id,
        rawId: id,
        type: "public-key",
        response: {
          clientDataJSON: base64url(data),
          authenticatorData: base64url(authData),
          signature: base64url(signature),
        },
        clientExtensionResults: {},
      };
    },
  };
  return self;
}
