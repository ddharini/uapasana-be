import { Request, Response } from "express";

import {
  OTP_TOKEN_TTL_HOURS,
  hashToken,
  newVerificationToken,
  sendOtpCode,
  sendOtpSchema,
  verifyOtpCode,
  verifyOtpSchema,
  type OtpFailure,
} from "../lib/otp";
import { registrationsWithNumbers, toNumberUseSummary } from "../lib/number-in-use";
import { toRegistrationSummary } from "../lib/registrations";
import { prisma } from "../utils/db";

/**
 * Mobile verification for the registration form. Public: devotees register
 * without an account.
 *
 *   POST /otp/send     { mobile }        a code on WhatsApp
 *   POST /otp/verify   { mobile, code }  → { verificationToken, existing, listed }
 *
 * The token goes into the registration request; registrationController spends
 * it. See `PhoneVerification` in schema.prisma for the whole flow.
 */

function fail(res: Response, failure: OtpFailure) {
  const { status, code, message, extra } = failure;
  res.status(status).json({ success: false, code, message, ...extra });
}

const send = async (req: Request, res: Response): Promise<void> => {
  const parsed = sendOtpSchema.safeParse(req.body);
  if (!parsed.success) {
    return fail(res, {
      status: 400,
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Invalid number",
    });
  }
  const result = await sendOtpCode(parsed.data.mobile, parsed.data.lang);
  if (!result.ok) return fail(res, result);
  res.status(200).json({ success: true, data: result.data });
};

const verify = async (req: Request, res: Response): Promise<void> => {
  const parsed = verifyOtpSchema.safeParse(req.body);
  if (!parsed.success) {
    return fail(res, {
      status: 400,
      code: "VALIDATION_ERROR",
      message: parsed.error.issues[0]?.message ?? "Invalid code",
    });
  }
  const { mobile, code } = parsed.data;

  const result = await verifyOtpCode(mobile, code);
  if (!result.ok) return fail(res, result);
  const { token } = newVerificationToken();
  const { count } = await prisma.phoneVerification.updateMany({
    where: { id: result.id },
    data: {
      tokenHash: hashToken(token),
      tokenExpiresAt: new Date(Date.now() + OTP_TOKEN_TTL_HOURS * 60 * 60_000),
    },
  });
  if (count === 0) {
    return fail(res, { status: 400, code: "OTP_EXPIRED", message: "This code has already been used. Send a new one." });
  }

  // The registration this number is already the contact for (one per number),
  // so the form can stop and offer to change that one instead. Safe to show:
  // the code just proved the number is theirs.
  const existing = await prisma.registration.findMany({
    where: { contactMobile: mobile },
    orderBy: { createdAt: "desc" },
  });

  // Where else this number is used — typed against a family member, not as
  // the contact (that is `existing`). One number, one registration
  // (lib/number-in-use.ts): the form stops on it and says which registration
  // and whose entry, so they know whom to ask. Safe for the same reason as
  // `existing`: the code just proved the number is theirs.
  const listed = (await registrationsWithNumbers([mobile]))
    .filter((r) => r.contactMobile !== mobile)
    .flatMap((r) => r.members.filter((m) => m.mobile === mobile).map((m) => toNumberUseSummary(r, m, true)));

  res.status(200).json({
    success: true,
    data: {
      verificationToken: token,
      existing: existing.map((r) => toRegistrationSummary(r, true)),
      listed,
    },
  });
};

export const otpController = { send, verify };
