// The two views of a session (seam: protocol), built from the machine. Pure.
// The views carry the approved items as `itemView` shapes them and nothing else about the source (SRC-01). Phone-only
// data (`session.extra`, the items' folders, an open pick's choices) is added in `phoneView` alone, so a screen view cannot carry it.

import { codePath } from "../../public/js/shared/codes.js";
import { LIVE_CLAIM } from "../../public/js/shared/session.js";
import { secToMs } from "../../public/js/shared/units.js";
import type { Mode, PhoneView, RoomView, ScreenView } from "../shared/protocol.ts";
import { itemView } from "./items.ts";
import { awaits } from "./machine/control.ts";
import { latestEnd } from "./machine/idle.ts";
import { heldCode } from "./machine/step.ts";
import type { Machine, MachineConfig } from "./machine.ts";
import { foldersOf } from "./session-folders.ts";

export interface Meta {
  screenRef: string;
  mode: Mode;
  roomId: string | null;
  screenSecretHash: string;
  createdAt: number;
  /** The origin the screen's links use: set only by the screen's own hello, and only before approval (FO-01). */
  linkOrigin: "file" | "main";
  /** The page that last spoke for the screen, by socket or by poll, can draw modules (`modules=1` in its address). */
  modules?: true;
}

export interface ViewConfig {
  origin: string;
  machine: MachineConfig;
  library: { largeFileChoiceBytes: number };
}

export function roomView(meta: Meta): RoomView {
  return { registered: meta.roomId !== null };
}

/** The code the screen shows: only while waiting, and only until its hard expiry. */
function codeView(m: Machine, cfg: ViewConfig, now: number): ScreenView["code"] {
  const code = heldCode(m.codes);
  if (m.state !== "waiting" || !code || now >= code.expiresAt) return null;
  return {
    code: code.value,
    expiresAt: code.issuedAt + secToMs(cfg.machine.codeTtlSeconds),
    // All in capitals: a QR code packs those tighter, so its squares can be larger.
    qrUrl: `${cfg.origin}${codePath(code.value)}`.toUpperCase(),
  };
}

/** Only `false` is an open pick: no pairing reads false, and a pairing stored before the pick reads true. */
const isConfirmed = (m: Machine): boolean => m.pairing !== null && m.pairing.confirmed !== false;

export function screenView(meta: Meta, m: Machine, cfg: ViewConfig, now: number): ScreenView {
  return {
    state: m.state,
    mode: meta.mode,
    kind: m.pairing?.kind ?? null,
    room: roomView(meta),
    code: codeView(m, cfg, now),
    // Only for a pick still open: nothing else of a claim has a number to show.
    match: m.pairing?.confirmed === false ? m.pairing.match : null,
    confirmed: isConfirmed(m),
    items: m.session?.items.map(itemView) ?? [],
    shown: m.session?.shown ?? null,
    ...(awaits(m.session) ? { awaits: true } : {}),
    ...(m.session?.linkOpen ? { linkOpen: m.session.linkOpen } : {}),
    ...(m.session?.join ? { join: m.session.join } : {}),
    openMode: m.session?.openMode ?? null,
    endsAt: m.session?.endsAt ?? null,
    approvedAt: m.session?.approvedAt ?? null,
    latestEnd: latestEnd(m, cfg.machine),
    endReason: m.state === "ended" || m.state === "waiting" ? m.endReason : null,
    choiceBytes: cfg.library.largeFileChoiceBytes,
    // The one thing the screen learns of files a phone added and has not presented yet (DROP-17).
    stagedCount: m.pairing && LIVE_CLAIM.includes(m.state) ? m.pairing.staged.filter((r) => r.ready).length : 0,
    seq: m.session?.seq.screen ?? 0,
    v: m.v,
    now,
  };
}

/** The per-mode limits a phone shows: the largest drop and the longest length it may set. */
export interface PhoneLimits {
  dropMaxBytes: number;
  sessionMaxBytes: number;
  maxMinutes: number;
  machine: MachineConfig;
}

/** Null when no phone is paired: the caller answers `pairing_invalid`. */
export function phoneView(meta: Meta, m: Machine, now: number, limits: PhoneLimits): PhoneView | null {
  const { pairing, session } = m;
  if (!pairing) return null;
  const confirmed = isConfirmed(m);
  const extra = session?.extra ?? {};
  // Of the items that are here: a folder whose last one was taken out is not named.
  const folders = foldersOf(session?.items ?? [], session?.folders ?? []);
  return {
    state: m.state,
    mode: meta.mode,
    kind: pairing.kind,
    room: roomView(meta),
    // The phone never holds the match: of a pick still open it has the three choices (PAIR-14).
    match: null,
    choices: confirmed ? null : (pairing.choices ?? null),
    confirmed,
    firstShownAt: session?.firstShownAt ?? null,
    items:
      session?.items.map((i) => {
        return {
          ...itemView(i),
          // Read by the phone's sign-in (routes/session-library.ts), which no screen has.
          ...(i.kind === "link" && i.pic ? { preview: `/api/session/picture/${meta.screenRef}/${i.id}` } : {}),
          ...(Object.hasOwn(extra, i.id) ? { extra: extra[i.id] } : {}),
          ...(folders.some((f) => f.id === i.folderId) ? { folderId: i.folderId } : {}),
        };
      }) ?? [],
    ...(folders.length ? { folders } : {}),
    // Before approval only: from then on the approved ones are items. Named field by field, so no key or digest leaks.
    staged: LIVE_CLAIM.includes(m.state)
      ? pairing.staged.map(({ id, name, type, size, ready, derived, held, extra }) => ({
          ...{ id, name, type, size, ready },
          ...(derived && { derived }),
          ...(held && { held }),
          ...(extra && { extra }),
        }))
      : [],
    shown: session?.shown ?? null,
    ...(awaits(session) ? { awaits: true } : {}),
    ...(session?.linkOpen ? { linkOpen: session.linkOpen } : {}),
    openMode: session?.openMode ?? null,
    ...(pairing.downloaded ? { downloaded: true } : {}),
    ...(pairing.launched ? { launched: true } : {}),
    endsAt: session?.endsAt ?? null,
    endReason: m.state === "ended" ? m.endReason : null,
    dropMaxBytes: limits.dropMaxBytes,
    sessionMaxBytes: limits.sessionMaxBytes,
    maxMinutes: limits.maxMinutes,
    latestEnd: latestEnd(m, limits.machine),
    seq: session?.seq.phone ?? 0,
    v: m.v,
    now,
  };
}
