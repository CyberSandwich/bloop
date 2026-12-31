// Zod-parsed Worker configuration. Fails closed: a bad value returns an error instead of a default.
// The variables live in config/<area>.ts; this file composes them, adds the cross-variable rules and builds Config.
import { z } from "zod";
import { SILENCE_MS } from "../../public/js/core/timing.js";
import { secToMs } from "../../public/js/shared/units.js";
import { emailSet } from "./auth/email-norm.ts";
import type { Keks } from "./auth/vault.ts";
import { type AccountConfig, accountVars, OIDC_VARS, type OidcConfig, type OidcProvider } from "./config/account.ts";
import { coreVars, isLocalOrigin } from "./config/core.ts";
import { type LibraryConfig, libraryVars } from "./config/library.ts";
import { publicPagesVars } from "./config/public-pages.ts";
import { spendVars } from "./config/spend.ts";
import { CLAIM_MAX_WAITS, type MachineConfig } from "./machine.ts";
import { THUMB_ORIGIN } from "./yt-thumb.ts";

export type { AccountConfig, OidcConfig, OidcProvider };
export { isLocalOrigin };

const schema = z
  .object({ ...coreVars, ...libraryVars, ...accountVars, ...spendVars, ...publicPagesVars })
  .superRefine((v, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    const test = v.TEST_TIMING === "1";
    if (v.FILE_SOURCE === "graph") {
      // Fails closed: the Graph source never runs on a partial configuration.
      if (!v.ENTRA_CLIENT_ID) issue("ENTRA_CLIENT_ID", "required when FILE_SOURCE=graph");
      if (!v.ENTRA_CLIENT_SECRET) issue("ENTRA_CLIENT_SECRET", "required when FILE_SOURCE=graph");
      if (!v.COOKIE_KEY) issue("COOKIE_KEY", "required when FILE_SOURCE=graph");
      if (!v.TOKEN_KEKS?.[v.TOKEN_KEK_CURRENT])
        issue("TOKEN_KEKS", "must hold TOKEN_KEK_CURRENT when FILE_SOURCE=graph");
      if (!v.ENTRA_AUTHORITY.startsWith("https://") && !isLocalOrigin(v.PUBLIC_ORIGIN)) {
        issue("ENTRA_AUTHORITY", "must be https");
      }
      if (!v.ENTRA_SCOPES.split(/\s+/).includes("openid")) issue("ENTRA_SCOPES", "must include openid");
    }
    for (const [id, secret] of Object.values(OIDC_VARS)) {
      if (Boolean(v[id]) !== Boolean(v[secret])) issue(id, "the client id and secret are set together");
      if (v[id] && !v.COOKIE_KEY) issue("COOKIE_KEY", "required when a sign-in provider is set");
    }
    if (v.DEV_MAILBOX === "1" && !isLocalOrigin(v.PUBLIC_ORIGIN)) {
      issue("DEV_MAILBOX", "refused: PUBLIC_ORIGIN is not a local address");
    }
    if (v.DEV_LOCAL === "1" && !isLocalOrigin(v.PUBLIC_ORIGIN)) {
      issue("DEV_LOCAL", "refused: PUBLIC_ORIGIN is not a local address");
    }
    if (v.YT_THUMB_ORIGIN && !isLocalOrigin(v.PUBLIC_ORIGIN)) {
      issue("YT_THUMB_ORIGIN", "refused: PUBLIC_ORIGIN is not a local address");
    }
    if (v.FILE_SOURCE === "mock" && !isLocalOrigin(v.PUBLIC_ORIGIN)) {
      issue("FILE_SOURCE", "mock refused: PUBLIC_ORIGIN is not a local address");
    }
    if (v.CONVERT_MODE === "stub" && !isLocalOrigin(v.PUBLIC_ORIGIN)) {
      issue("CONVERT_MODE", "stub refused: PUBLIC_ORIGIN is not a local address");
    }
    if (v.PUBLIC_CHECKS === "stub" && !isLocalOrigin(v.PUBLIC_ORIGIN)) {
      issue("PUBLIC_CHECKS", "stub refused: PUBLIC_ORIGIN is not a local address");
    }
    if (v.FILE_ORIGIN) {
      if (new URL(v.FILE_ORIGIN).origin === new URL(v.PUBLIC_ORIGIN).origin) {
        issue("FILE_ORIGIN", "must differ from PUBLIC_ORIGIN");
      }
      if (!v.FILE_ORIGIN.startsWith("https://") && !isLocalOrigin(v.FILE_ORIGIN)) issue("FILE_ORIGIN", "must be https");
    }
    if (v.PUBLIC_PAGES_ORIGIN) {
      // The app's own address is for the owner's pages alone: public/gate.ts keeps `on` from it.
      if (v.FILE_ORIGIN && new URL(v.FILE_ORIGIN).origin === v.PUBLIC_PAGES_ORIGIN) {
        issue("PUBLIC_PAGES_ORIGIN", "must differ from FILE_ORIGIN");
      }
      if (!v.PUBLIC_PAGES_ORIGIN.startsWith("https://") && !isLocalOrigin(v.PUBLIC_PAGES_ORIGIN)) {
        issue("PUBLIC_PAGES_ORIGIN", "must be https");
      }
    }
    if (test && !isLocalOrigin(v.PUBLIC_ORIGIN)) {
      return issue("TEST_TIMING", "refused: PUBLIC_ORIGIN is not a local address");
    }
    if (test) return;
    if (v.CODE_TTL_SECONDS < 30) issue("CODE_TTL_SECONDS", "at least 30");
    if (v.CODE_GRACE_SECONDS < 5) issue("CODE_GRACE_SECONDS", "at least 5");
    if (v.CLAIM_TIMEOUT_SECONDS < 60) issue("CLAIM_TIMEOUT_SECONDS", "at least 60");
    // Under 2 minutes the typed time is usable about 1 s in 60 and every preset is hidden.
    const min = 2;
    if (v.SESSION_MAX_MINUTES < min || v.SESSION_MAX_MINUTES > 720) issue("SESSION_MAX_MINUTES", `${min} to 720`);
    if (v.DEMO_MAX_MINUTES < min || v.DEMO_MAX_MINUTES > v.SESSION_MAX_MINUTES) {
      issue("DEMO_MAX_MINUTES", `${min} to SESSION_MAX_MINUTES`);
    }
    // The pages warn 5 minutes before the end, after the server has asked whether a film runs.
    if (v.SESSION_IDLE_MINUTES < 10 || v.SESSION_IDLE_MINUTES > v.SESSION_MAX_MINUTES) {
      issue("SESSION_IDLE_MINUTES", "10 to SESSION_MAX_MINUTES");
    }
    if (v.SESSION_APART_MINUTES < v.SESSION_IDLE_MINUTES || v.SESSION_APART_MINUTES > v.SESSION_MAX_MINUTES) {
      issue("SESSION_APART_MINUTES", "SESSION_IDLE_MINUTES to SESSION_MAX_MINUTES");
    }
  });

/** Every variable the Worker parses, each with its `.describe()` meaning; docs point here instead of listing them. */
export const CONFIG_VARS = schema.shape;

/** Present only when FILE_SOURCE=graph: the Entra app, the vault keys and the cookie key. */
export interface GraphConfig {
  authority: string;
  clientId: string;
  clientSecret: string;
  /** ENTRA_SCOPES as configured; `offline_access` is dropped at sign-in in session mode. */
  scopes: string[];
  keks: Keks;
  cookieKey: string;
}

/** Secrets of the v4 features, each null while unset; a feature that needs one fails closed without it. */
interface V4Secrets {
  fileTokenKey: string | null;
  fileTokenKeyPrevious: string | null;
  codePepper: string | null;
  turnstileSecret: string | null;
  tallySecret: string | null;
}

/** The open path's limits: how long and how often a /f/ link works. */
export interface LinkConfig {
  /** A link never fetched dies this long after minting. */
  firstFetchSeconds: number;
  /** After the first fetch a link lives this long. */
  fetchWindowSeconds: number;
  maxFetches: number;
  /** Links per approved item after its first, which is free (download, PDF or image view, a relaunch). */
  maxMints: number;
  /** Compare the fetching IP with the screen's: `log` records a mismatch, `enforce` refuses it. */
  binding: "off" | "log" | "enforce";
}

export interface Config {
  origin: string;
  hashPepper: string;
  fileSource: "mock" | "graph" | "library";
  /** The most entries the phone lists. */
  fileListLimit: number;
  openPathMode: "redirect" | "stream";
  links: LinkConfig;
  tokenMode: "refresh" | "session";
  grantIdleDays: number;
  auditRetentionDays: number;
  metricsRetentionDays: number;
  demoRetentionDays: number;
  itExportToken: string | null;
  downloadHosts: string[];
  graph: GraphConfig | null;
  uploadTimeoutSeconds: number;
  /** The longest a live session stays open without the phone, and the most the phone sets at once. */
  sessionMaxMinutes: number;
  /** The demo cap. */
  demoMaxMinutes: number;
  /** A session ends this long after the last act in it. */
  sessionIdleMinutes: number;
  /**
   * The longest a session lasts from its claim with no press of the phone after approval (two claim windows, an upload,
   * the time alone). A row older than this is asked after (retention.ts): one in use may be of any age.
   */
  longestSessionMs: number;
  demoEnabled: boolean;
  guestDrop: "off" | "open" | "pass";
  guestMaxBytes: number;
  demoGuestMaxBytes: number;
  demoMaxConcurrent: number;
  demoMaxPerIp: number;
  /** How long a demo screen holds one of the concurrent slots: a claim window plus the longest demo session. */
  demoHoldMs: number;
  guestStorageBudgetBytes: number;
  guestSessionMaxBytes: number;
  /** Test only: the platform rate-limit bindings are skipped; the exact limits in the objects stay on. */
  testTiming: boolean;
  devLocal: boolean;
  /** Where the thumbnail route fetches from: i.ytimg.com, or (test only) a local stand-in. */
  thumbOrigin: string;
  library: LibraryConfig;
  account: AccountConfig;
  secrets: V4Secrets;
  publicPages: {
    origin: string | null;
    webRiskKey: string | null;
    shield: { user: string | null; pass: string | null; testHash: string | null };
    /** Test only: made-up lists in place of the providers. */
    standIns: boolean;
  };
  /** An authed screen socket heard from within this is live (the OPEN-02 binding); TEST_TIMING shortens it. */
  socketSilenceMs: number;
  machine: MachineConfig;
}

/** Fixed, not configurable: the grace and rate rules the docs state. */
const MAX_CODES_PER_MINUTE = 6;
const ENDED_MIN_SECONDS = 3;
const CLOSE_AFTER_SECONDS = 600;
/** Short enough for a test to watch a binding hand over, long enough for one test's steps after a hello. */
const TEST_SILENCE_MS = 4000;

export type ConfigResult = { ok: true; config: Config } | { ok: false; problems: string[] };

/** The variable names behind `problems`, sorted, with no message text: a value can reach a message, so an alert gets only these. */
export const problemVars = (problems: readonly string[]): string[] =>
  [...new Set(problems.map((p) => p.split(":")[0] ?? ""))].filter(Boolean).sort();

/** The providers whose client id and secret are both set; the superRefine guarantees COOKIE_KEY for them. */
function oidcOf(v: z.output<typeof schema>): OidcConfig | null {
  const clients: OidcConfig["clients"] = {};
  for (const provider of Object.keys(OIDC_VARS) as OidcProvider[]) {
    const [clientId, clientSecret] = OIDC_VARS[provider].map((name) => v[name]);
    if (clientId && clientSecret) clients[provider] = { clientId, clientSecret };
  }
  return v.COOKIE_KEY && Object.keys(clients).length > 0 ? { cookieKey: v.COOKIE_KEY, clients } : null;
}

export function parseConfig(env: Record<string, unknown>): ConfigResult {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    return { ok: false, problems: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  }
  const v = parsed.data;
  return {
    ok: true,
    config: {
      origin: new URL(v.PUBLIC_ORIGIN).origin,
      hashPepper: v.HASH_PEPPER,
      fileSource: v.FILE_SOURCE,
      fileListLimit: v.FILE_LIST_LIMIT,
      openPathMode: v.OPEN_PATH_MODE,
      links: {
        firstFetchSeconds: v.LINK_FIRST_FETCH_SECONDS,
        fetchWindowSeconds: v.LINK_FETCH_WINDOW_SECONDS,
        maxFetches: v.LINK_MAX_FETCHES,
        maxMints: v.LINK_MINTS_PER_ITEM,
        binding: v.LINK_BINDING_DEFAULT,
      },
      tokenMode: v.TOKEN_MODE,
      grantIdleDays: v.GRANT_IDLE_DAYS,
      auditRetentionDays: v.AUDIT_RETENTION_DAYS,
      metricsRetentionDays: v.METRICS_RETENTION_DAYS,
      demoRetentionDays: v.DEMO_RETENTION_DAYS,
      itExportToken: v.IT_EXPORT_TOKEN ?? null,
      downloadHosts: v.GRAPH_DOWNLOAD_HOSTS.split(",")
        .map((h) => h.trim())
        .filter(Boolean),
      graph:
        v.FILE_SOURCE === "graph" && v.ENTRA_CLIENT_ID && v.ENTRA_CLIENT_SECRET && v.TOKEN_KEKS && v.COOKIE_KEY
          ? {
              authority: v.ENTRA_AUTHORITY,
              clientId: v.ENTRA_CLIENT_ID,
              clientSecret: v.ENTRA_CLIENT_SECRET,
              scopes: v.ENTRA_SCOPES.split(/\s+/).filter(Boolean),
              keks: { keys: v.TOKEN_KEKS, current: v.TOKEN_KEK_CURRENT },
              cookieKey: v.COOKIE_KEY,
            }
          : null,
      uploadTimeoutSeconds: v.UPLOAD_TIMEOUT_SECONDS,
      sessionMaxMinutes: v.SESSION_MAX_MINUTES,
      demoMaxMinutes: v.DEMO_MAX_MINUTES,
      sessionIdleMinutes: v.SESSION_IDLE_MINUTES,
      // A claim the phone keeps renewing, then an offer (machine.ts nextDeadline).
      longestSessionMs: secToMs(
        (CLAIM_MAX_WAITS + 1) * v.CLAIM_TIMEOUT_SECONDS + v.UPLOAD_TIMEOUT_SECONDS + v.SESSION_MAX_MINUTES * 60,
      ),
      demoEnabled: v.DEMO_ENABLED === "true",
      guestDrop: v.GUEST_DROP,
      guestMaxBytes: v.GUEST_MAX_BYTES,
      demoGuestMaxBytes: v.DEMO_GUEST_MAX_BYTES,
      demoMaxConcurrent: v.DEMO_MAX_CONCURRENT,
      demoMaxPerIp: v.DEMO_MAX_PER_IP,
      demoHoldMs: secToMs(CLAIM_MAX_WAITS * v.CLAIM_TIMEOUT_SECONDS + v.DEMO_MAX_MINUTES * 60),
      guestStorageBudgetBytes: v.GUEST_STORAGE_BUDGET_BYTES,
      guestSessionMaxBytes: v.GUEST_SESSION_MAX_BYTES,
      testTiming: v.TEST_TIMING === "1",
      devLocal: v.DEV_LOCAL === "1",
      thumbOrigin: v.YT_THUMB_ORIGIN ? new URL(v.YT_THUMB_ORIGIN).origin : THUMB_ORIGIN,
      library: {
        fileOrigin: v.FILE_ORIGIN ?? null,
        partBytes: v.UPLOAD_PART_BYTES,
        quotaBytes: v.LIBRARY_QUOTA_BYTES,
        maxFileBytes: v.LIBRARY_MAX_FILE_BYTES,
        maxFiles: v.LIBRARY_MAX_FILES,
        folderDepth: v.LIBRARY_FOLDER_DEPTH,
        maxFolders: v.LIBRARY_MAX_FOLDERS,
        trashDays: v.TRASH_DAYS,
        largeFileChoiceBytes: v.LARGE_FILE_CHOICE_BYTES,
        convertMode: v.CONVERT_MODE,
      },
      account: {
        inactiveDays: v.INACTIVE_DAYS,
        inactiveGraceDays: v.INACTIVE_GRACE_DAYS,
        deleteGraceDays: v.ACCOUNT_DELETE_GRACE_DAYS,
        inviteTtlDays: v.INVITE_TTL_DAYS,
        previewInviteCap: v.PREVIEW_INVITE_CAP,
        codeTtlSeconds: v.EMAIL_CODE_TTL_SECONDS,
        reauthSeconds: v.REAUTH_SECONDS,
        emailFrom: v.EMAIL_FROM,
        turnstileSiteKey: v.TURNSTILE_SITE_KEY ?? null,
        adminEmails: emailSet(v.ADMIN_EMAILS),
        testEmails: emailSet(v.TEST_EMAILS),
        devMailbox: v.DEV_MAILBOX === "1",
        oidc: oidcOf(v),
      },
      secrets: {
        fileTokenKey: v.FILE_TOKEN_KEY ?? null,
        fileTokenKeyPrevious: v.FILE_TOKEN_KEY_PREVIOUS ?? null,
        codePepper: v.CODE_PEPPER ?? null,
        turnstileSecret: v.TURNSTILE_SECRET_KEY ?? null,
        tallySecret: v.TALLY_SIGNING_SECRET ?? null,
      },
      publicPages: {
        origin: v.PUBLIC_PAGES_ORIGIN ?? null,
        webRiskKey: v.WEB_RISK_KEY ?? null,
        shield: {
          user: v.SHIELD_USERNAME ?? null,
          pass: v.SHIELD_PASSWORD ?? null,
          testHash: v.SHIELD_TEST_HASH ?? null,
        },
        standIns: v.PUBLIC_CHECKS === "stub",
      },
      socketSilenceMs: v.TEST_TIMING === "1" ? TEST_SILENCE_MS : SILENCE_MS,
      machine: {
        codeTtlSeconds: v.CODE_TTL_SECONDS,
        codeGraceSeconds: v.CODE_GRACE_SECONDS,
        claimTimeoutSeconds: v.CLAIM_TIMEOUT_SECONDS,
        closeAfterSeconds: CLOSE_AFTER_SECONDS,
        maxCodesPerMinute: MAX_CODES_PER_MINUTE,
        endedMinSeconds: ENDED_MIN_SECONDS,
        idleSeconds: v.SESSION_IDLE_MINUTES * 60,
        apartSeconds: v.SESSION_APART_MINUTES * 60,
        aloneSeconds: v.SESSION_MAX_MINUTES * 60,
        demoMaxSeconds: v.DEMO_MAX_MINUTES * 60,
      },
    },
  };
}

const cache = new WeakMap<object, ConfigResult>();

/** Parses once per env object. */
/** `to`, a copy of `from` that differs in no var, under the configuration already read for `from`. */
export function sameConfig<T extends object>(from: object, to: T): T {
  cache.set(to, configFor(from));
  return to;
}

export function configFor(env: object): ConfigResult {
  let result = cache.get(env);
  if (!result) {
    result = parseConfig(env as Record<string, unknown>);
    cache.set(env, result);
  }
  return result;
}
