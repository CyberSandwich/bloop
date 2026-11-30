// Zod schemas for the WebSocket frames a client may send (seam: protocol).
// The shared type-only contract is src/shared/protocol.ts; these must accept exactly those shapes.
import { z } from "zod";
import { FRAME_VERSION } from "../../public/js/shared/frame.js";
import { OPEN_MODES, type PhoneMsgIn, type ScreenMsgIn } from "../shared/protocol.ts";

const frame = <T extends string>(t: T) => z.object({ v: z.literal(FRAME_VERSION), t: z.literal(t) }).strict();
const openMode = z.enum(OPEN_MODES);

export const screenFrame = z.discriminatedUnion("t", [
  frame("hello").extend({ sid: z.string().max(128), fo: z.enum(["file", "main"]).optional() }),
  frame("code.next"),
  frame("open.click"),
  frame("launched").extend({ mode: openMode }),
  frame("ping"),
]) satisfies z.ZodType<ScreenMsgIn>;

export const phoneFrame = z.discriminatedUnion("t", [
  frame("hello").extend({ pid: z.string().max(128) }),
  frame("ping"),
]) satisfies z.ZodType<PhoneMsgIn>;
