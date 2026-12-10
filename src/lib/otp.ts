import crypto from "crypto";
import { z } from "zod";

import { prisma } from "../utils/db";
import { MOBILE_E164 } from "./event";
import {
  WHATSAPP_LANGS,
  WHATSAPP_TEMPLATES,
  isWhatsAppConfigured,
  sendWhatsAppTemplate,
  type WhatsAppLang,
} from "./whatsapp";

/**
 * Mobile number verification: one-time codes, and the token that proves a
 * number was verified.
 *
 * Codes are sent on WhatsApp through Meta's Cloud API (src/lib/whatsapp.ts),
 * using an Authentication template, in the language the form is shown in. The
 * rate limits below are counted from the `PhoneVerification` rows themselves,
 * so they need no extra store, and they matter: the endpoint is public, and
 * every code sent is paid for.
 */

/**
 * Whether a new registration's contact number needs a WhatsApp code. Off from
 * 2026-10-13 to 2026-10-23 while WhatsApp was not set up; registrations saved
 * then have `mobileVerification` null. Off, devotees editing their own
 * registration (/register/edit) still need a code — that is what keeps one
 * devotee out of another's details. Change together with MOBILE_OTP_REQUIRED
 * in upasana-fe/src/features/registrations/form/schema.ts.
 */
export const MOBILE_OTP_REQUIRED = true;

/** How long a code works. */
export const OTP_TTL_MINUTES = 10;
/** Wrong guesses before a code stops working and a new one is needed. */
export const OTP_MAX_ATTEMPTS = 5;
/** Minimum gap between two codes to the same number. */
export const OTP_RESEND_SECONDS = 30;
/** Codes per number per hour. */
export const OTP_MAX_PER_NUMBER_PER_HOUR = 5;
/**
 * Codes per hour across everyone: a ceiling on what a script cycling through
 * numbers can spend on Meta's invoice. Well above any real registration
 * rush. Not per IP on purpose — behind a reverse proxy without `trust proxy`,
 * every visitor shares the proxy's address, and a per-IP limit would quietly
 * become this one at a far lower number.
 */
export const otpMaxPerHour = () => Number(process.env.OTP_MAX_PER_HOUR) || 500;
/** How long a verified number stays verified for submitting the form. */
export const OTP_TOKEN_TTL_HOURS = 2;

export const sendOtpSchema = z.object({
  mobile: z.string().trim().regex(MOBILE_E164, "Enter a valid mobile number with country code"),
  /** The language the form is shown in, so the code arrives in it too. */
  lang: z.enum(WHATSAPP_LANGS).optional(),
});

export const verifyOtpSchema = z.object({
  mobile: z.string().trim().regex(MOBILE_E164, "Enter a valid mobile number with country code"),
  code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code"),
});

/** Six digits, leading zeros kept. `randomInt` is uniform; `Math.random` is not a secret. */
export function newOtpCode() {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
}

/**
 * Keyed with the server secret and bound to the number, so a code entered for
 * one number cannot match a row for another, and a leaked row is useless.
 */
export function hashOtpCode(mobile: string, code: string) {
  const secret = process.env.BETTER_AUTH_SECRET || "dev-secret";
  return crypto.createHmac("sha256", secret).update(`${mobile}:${code}`).digest("hex");
}

export function newVerificationToken() {
  const token = crypto.randomBytes(24).toString("base64url");
  return { token, tokenHash: hashToken(token) };
}

export const hashToken = (token: string) => crypto.createHash("sha256").update(token).digest("hex");

/** Constant-time compare of two hex digests of equal length. */
export function sameHash(a: string, b: string) {
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/** The usable-token filter shared by `peek` and `consume`. */
const usableToken = (token: string, mobile: string) => ({
  tokenHash: hashToken(token),
  mobile,
  tokenExpiresAt: { gt: new Date() },
  OR: [{ consumedAt: null }, { consumedAt: { isSet: false } }],
});

/**
 * Whether `token` proves `mobile` was verified and is still unused — without
 * using it up. For reading the devotee's own registrations before they edit
 * one; the edit itself then spends it.
 */
export async function peekVerificationToken(token: string, mobile: string): Promise<boolean> {
  return (await prisma.phoneVerification.count({ where: usableToken(token, mobile) })) === 1;
}

/**
 * Spends a verification token on a registration: true when `token` proves
 * `mobile` was verified within the last OTP_TOKEN_TTL_HOURS and has not been
 * used yet.
 *
 * One conditional update, so two submits racing with the same token cannot
 * both succeed. `consumedAt` is matched as null *or absent*: Prisma does not
 * write an optional field nobody set, and on MongoDB `null` alone does not
 * match a missing key (the trap documented in src/utils/locks.ts).
 */
export async function consumeVerificationToken(token: string, mobile: string): Promise<boolean> {
  const { count } = await prisma.phoneVerification.updateMany({
    where: usableToken(token, mobile),
    data: { consumedAt: new Date() },
  });
  return count === 1;
}

const MINUTE = 60_000;
const isProduction = () => process.env.NODE_ENV === "production";

/** Why a code was not sent or not accepted, as the API answers it. */
export type OtpFailure = {
  ok?: false;
  status: number;
  code: string;
  message: string;
  extra?: Record<string, unknown>;
};

const failure = (
  status: number,
  code: string,
  message: string,
  extra?: Record<string, unknown>
): OtpFailure & { ok: false } => ({ ok: false, status, code, message, extra });

/**
 * Sends a code to `mobile` on WhatsApp, within the limits above. Shared by the registration form
 * (`POST /otp/send`) and the coordinator's link (`POST /coordinator/:key/code`), so both pay
 * from the same per-number and hourly budgets.
 */
export async function sendOtpCode(
  mobile: string,
  lang?: WhatsAppLang
): Promise<
  | { ok: true; data: { expiresInSeconds: number; resendAfterSeconds: number; devCode?: string } }
  | (OtpFailure & { ok: false })
> {
  // Without WhatsApp the code cannot reach anyone. In development it is logged
  // and returned instead, so the form can be tried before WhatsApp is set up;
  // in production that would hand the code to whoever asked, so it refuses.
  const deliverable = isWhatsAppConfigured();
  if (!deliverable && isProduction()) {
    return failure(503, "OTP_UNAVAILABLE", "Verification codes cannot be sent right now. Please try again later.");
  }

  const now = Date.now();
  const hourAgo = new Date(now - 60 * MINUTE);
  const [last, sentToNumber, sentOverall] = await Promise.all([
    prisma.phoneVerification.findFirst({ where: { mobile }, orderBy: { createdAt: "desc" } }),
    prisma.phoneVerification.findMany({
      where: { mobile, createdAt: { gt: hourAgo } },
      orderBy: { createdAt: "asc" },
      select: { createdAt: true },
    }),
    prisma.phoneVerification.count({ where: { createdAt: { gt: hourAgo } } }),
  ]);

  const waitSeconds = last
    ? Math.ceil((last.createdAt.getTime() + OTP_RESEND_SECONDS * 1000 - now) / 1000)
    : 0;
  if (waitSeconds > 0) {
    return failure(429, "OTP_COOLDOWN", `Wait ${waitSeconds} seconds before asking for another code.`, {
      retryAfterSeconds: waitSeconds,
    });
  }
  if (sentToNumber.length >= OTP_MAX_PER_NUMBER_PER_HOUR) {
    // The window is rolling, so the wait is until the oldest code in it is an
    // hour old — not "an hour", which devotees read as an hour from now and
    // then, trying after thirty minutes, found still refused.
    const freesAt = sentToNumber[0].createdAt.getTime() + 60 * MINUTE;
    const minutes = Math.max(1, Math.ceil((freesAt - now) / MINUTE));
    return failure(
      429,
      "OTP_LIMIT",
      `Too many codes sent to this number. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
      { retryAfterSeconds: Math.ceil((freesAt - now) / 1000) }
    );
  }
  if (sentOverall >= otpMaxPerHour()) {
    console.error(`[OTP] Hourly cap of ${otpMaxPerHour()} codes reached — refusing sends.`);
    return failure(429, "OTP_BUSY", "Too many verification requests right now. Please try again shortly.");
  }

  const code = newOtpCode();
  const record = await prisma.phoneVerification.create({
    data: {
      mobile,
      codeHash: hashOtpCode(mobile, code),
      expiresAt: new Date(now + OTP_TTL_MINUTES * MINUTE),
    },
  });

  if (deliverable) {
    try {
      await sendWhatsAppTemplate({
        to: mobile,
        template: WHATSAPP_TEMPLATES.otp(),
        lang,
        // Authentication templates carry the code twice: in the body and as
        // the value of the "Copy code" button.
        body: [code],
        buttonUrl: code,
        usage: { endpoint: "whatsapp:otp" },
      });
    } catch (error) {
      console.error(`[OTP] WhatsApp code to ${mobile} failed:`, error);
      // Not counted against the cooldown or the hourly limit: nothing arrived.
      await prisma.phoneVerification.delete({ where: { id: record.id } });
      return failure(
        502,
        "OTP_SEND_FAILED",
        "We could not send the code on WhatsApp. Check that this number uses WhatsApp, then try again."
      );
    }
  } else {
    console.warn(`[OTP] WhatsApp is not configured. Development code for ${mobile}: ${code}`);
  }

  return {
    ok: true,
    data: {
      expiresInSeconds: OTP_TTL_MINUTES * 60,
      resendAfterSeconds: OTP_RESEND_SECONDS,
      ...(deliverable ? {} : { devCode: code }),
    },
  };
}

/**
 * Checks a code for `mobile` and, when it is right, marks it verified — once: the same code
 * entered twice at once succeeds for one caller only. Returns the `PhoneVerification` id; what
 * the proof is then spent on is the caller's (a registration token, a coordinator session).
 */
export async function verifyOtpCode(
  mobile: string,
  code: string
): Promise<{ ok: true; id: string } | (OtpFailure & { ok: false })> {
  // Every unexpired, unused code for the number works — not only the newest.
  // Retiring the old code on each resend was the commonest way devotees
  // failed: WhatsApp is slow, they asked again, then typed the code that had
  // arrived first (or the one their keyboard offered from an earlier
  // message), were told it was wrong, asked again, and ran into the hourly
  // limit within minutes. Measured on 2026-11-18. The guessing odds barely
  // move: at most OTP_MAX_PER_NUMBER_PER_HOUR live codes, each a one-in-a-
  // million target, behind the same OTP_MAX_ATTEMPTS.
  const [newest, live] = await Promise.all([
    prisma.phoneVerification.findFirst({ where: { mobile }, orderBy: { createdAt: "desc" } }),
    prisma.phoneVerification.findMany({
      where: {
        mobile,
        expiresAt: { gt: new Date() },
        OR: [{ verifiedAt: null }, { verifiedAt: { isSet: false } }],
      },
      orderBy: { createdAt: "desc" },
      take: OTP_MAX_PER_NUMBER_PER_HOUR,
    }),
  ]);

  // Wrong guesses are counted on the newest live code, so one budget of
  // OTP_MAX_ATTEMPTS covers every code in play and a resend renews it.
  const record = live[0];
  if (!record) {
    return newest?.verifiedAt
      ? failure(400, "OTP_EXPIRED", "This code has already been used. Send a new one.")
      : failure(400, "OTP_EXPIRED", "This code has expired. Send a new one.");
  }
  if (record.attempts >= OTP_MAX_ATTEMPTS) {
    return failure(429, "OTP_TOO_MANY_ATTEMPTS", "Too many wrong codes. Send a new one.");
  }

  const codeHash = hashOtpCode(mobile, code);
  const match = live.find(r => sameHash(r.codeHash, codeHash));
  if (!match) {
    const attempts = record.attempts + 1;
    await prisma.phoneVerification.update({ where: { id: record.id }, data: { attempts } });
    const left = OTP_MAX_ATTEMPTS - attempts;
    return failure(
      400,
      "OTP_WRONG",
      left > 0 ? `That code is not right. ${left} ${left === 1 ? "try" : "tries"} left.` : "Too many wrong codes. Send a new one."
    );
  }

  // Conditional on still being unverified, so the same code entered twice at
  // once yields one success, not two.
  const { count } = await prisma.phoneVerification.updateMany({
    where: { id: match.id, OR: [{ verifiedAt: null }, { verifiedAt: { isSet: false } }] },
    data: { verifiedAt: new Date() },
  });
  if (count === 0) return failure(400, "OTP_EXPIRED", "This code has already been used. Send a new one.");
  return { ok: true, id: match.id };
}
