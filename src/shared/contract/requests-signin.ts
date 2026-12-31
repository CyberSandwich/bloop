// Contract, requests of sign-in, invites and provider connections. No prose here: the Worker takes these at run time.
import { z } from "zod";
import { challengeId, credential, mailedCode } from "./requests.ts";

const turnstile = z.string().min(1).max(2048);
/** The longest address a sign-in goes back to: beside a passkey's answer it still fits a body, and alone a cookie. */
export const NEXT_MAX = 1800;
const next = z.string().max(NEXT_MAX).optional();
const token = z.string().max(200);

export const codeRequestBody = z.strictObject({ email: z.string().min(1).max(320), turnstile });
export const codeVerifyBody = z.strictObject({ challengeId, code: mailedCode, next });
export const invitePeekBody = z.strictObject({ token });
export const inviteAcceptBody = z.strictObject({ token, turnstile });
export const passkeyVerifyBody = z.strictObject({ challengeId, credential, next });
export const oidcVerifyBody = z.strictObject({ code: mailedCode });
export const oidcStartQuery = z.looseObject({ next: z.string().optional() });
