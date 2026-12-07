// The animated view's serving rule (seam: animated view): when a library deck's `/b/<token>/deck` answers, and with
// what bytes. `animatedFor` is the one place that says who may have it (the setting today; a per-member tier would plug
// in there). Every refusal is the caller's bad-token 404, so a deck that cannot play looks like one that does not exist
// and the screen stays on images. ANIM-04, ANIM-07.
import { z } from "zod";
import { MIB } from "../../public/js/shared/units.js";
import type { FileType } from "../shared/protocol.ts";
import { dbOf } from "./auth/db.ts";
import { ANIMATED_MAX_BYTES } from "./config/library.ts";
import type { Config } from "./config.ts";
import type { Env } from "./env.ts";
import { bucketOf } from "./library/bucket.ts";
import { assetOf, type Stored, storedAsset } from "./library/bundle.ts";
import { libDbOf } from "./library/store.ts";
import { resolvedOf } from "./seams/file-source/library.ts";
import type { Asset } from "./seams/open-path/bundle.ts";
import { readSettings, type Settings } from "./settings.ts";

/** The vendored converter and player's folder under public/js/vendor, named once here; `tools/rehash-immutable.mjs` renames it. */
export const PLAYER_UNIT = "pptx2html-2223bf7d";

/** What serves a type: the original file itself, or the pptx LibreOffice wrote from it (`deck.pptx`, stored by the conversion). */
const SOURCE: Readonly<Record<string, "original" | "rendition">> = {
  pptx: "original",
  ppsx: "original",
  ppt: "rendition",
  pps: "rendition",
  odp: "rendition",
};

/** The stored `slides.json` is small; a larger one is not read. */
const SLIDES_MAX_BYTES = MIB;

/** The one field of `slides.json` read here: the converter's per-slide timing, hidden slides included (stored with the deck). */
const slidesSchema = z.object({
  timing: z
    .array(z.object({ hidden: z.boolean() }))
    .min(1)
    .max(2000),
});

/**
 * Whether the setting lets this owner's decks play: `on` for everyone, `owner` for an address in ADMIN_EMAILS (the same
 * rule as a member's `admin`), anything else, an unset or failing read included, no (RESTRICTIVE is `off`).
 */
async function animatedFor(env: Env, config: Config, settings: Settings, userId: string): Promise<boolean> {
  const mode = settings.animated_view;
  if (mode === "on") return true;
  if (mode !== "owner") return false;
  const row = await dbOf(env.DB)
    .prepare("SELECT email_norm FROM app_user WHERE id = ?")
    .bind(userId)
    .first<{ email_norm: string | null }>();
  return row?.email_norm != null && config.account.adminEmails.has(row.email_norm);
}

/** Whether `slides.json` has timing and no more visible slides than rendered pages (the page cap). */
async function timed(env: Env, stored: Stored): Promise<boolean> {
  const asset = assetOf(env, stored, "slides.json");
  if (!asset || asset.size > SLIDES_MAX_BYTES) return false;
  const body = await asset.body();
  if (!body.ok) return false;
  let json: unknown = null;
  try {
    json = JSON.parse(await new Response(body.stream).text());
  } catch {
    return false;
  }
  const parsed = slidesSchema.safeParse(json);
  return parsed.success && parsed.data.timing.filter((s) => !s.hidden).length <= stored.outputs.rendered;
}

/**
 * The deck bytes of a stored version, or null when any condition fails: the setting, a type the table plays, the
 * conversion's motion flag, a stored rendition for a type that needs one, the size cap, and `slides.json` timing.
 * `userId` is the file's owner, from the pairing's link.
 */
export async function deckAsset(env: Env, config: Config, userId: string, stored: Stored): Promise<Asset | null> {
  const { row } = stored;
  const source = SOURCE[row.ext];
  if (!source || !stored.motion) return null;
  const rendition = source === "rendition" ? storedAsset(env, stored, "deck.pptx") : null;
  const size = rendition ? rendition.size : row.bytes;
  if ((source === "rendition" && !rendition) || size > ANIMATED_MAX_BYTES) return null;
  // Uncached: the switch is felt at once, and a failed read is `off` (settings.ts RESTRICTIVE), never a stale `on`.
  if (!(await animatedFor(env, config, await readSettings(env, { fresh: true }), userId))) return null;
  if (!(await timed(env, stored))) return null;
  if (rendition) return rendition;
  const original = resolvedOf({ DB: libDbOf(env.DB), LIBRARY: bucketOf(env.LIBRARY) }, row, row.ext as FileType);
  return { rel: "deck", size, body: original.body };
}
