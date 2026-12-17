import { Request, Response } from "express";

import { peekVerificationToken } from "../lib/otp";
import { MAX_NAMES_PER_NUMBER, nameKeyOf, vastraOrderSchema } from "../lib/vastra";
import { can } from "../middlewares/authMiddleware";
import { prisma } from "../utils/db";

/**
 * Dashabdi Mahotsav outfits: who among the Ahmedabad mandal wants the welcome
 * outfits tailored. Members answer from the public /vastra/register link; the
 * team sees the answers, the head-count and the total at /vastra.
 */

/** Same 400 shape as registrationController, so the frontend reads both the same way. */
function validationError(res: Response, issues: { path: PropertyKey[]; message: string }[]) {
  res.status(400).json({
    success: false,
    code: "VALIDATION_ERROR",
    message: issues[0]?.message ?? "Some details are missing or invalid.",
    errors: issues.map(i => ({ path: i.path.map(String).join("."), message: i.message })),
  });
}

const isObjectId = (id: string) => /^[a-f\d]{24}$/i.test(id);

/**
 * Public, or the desk. The same name on the same number is the same person:
 * their earlier answer is replaced, so changing one's mind never leaves two
 * rows to reconcile. A new name on a number already used is a family member,
 * up to MAX_NAMES_PER_NUMBER from the public link.
 */
const submit = async (req: Request, res: Response): Promise<void> => {
  const parsed = vastraOrderSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed.error.issues);
  const { name, mobile, wants, verificationToken } = parsed.data;
  const nameKey = nameKeyOf(name);
  const atDesk = can(req, "vastra.view");

  // No WhatsApp code since 2026-12-17 (owner's call): the mobile is taken as
  // typed, and the per-number cap below is the only guard on the open link.
  // A token from a page opened before then is still checked, so
  // `mobileVerified` stays true only for numbers that were really proved.
  const verified =
    !atDesk && !!verificationToken && (await peekVerificationToken(verificationToken, mobile));

  const existing = await prisma.vastraOrder.findUnique({
    where: { mobile_nameKey: { mobile, nameKey } },
  });

  if (!existing && !atDesk) {
    const names = await prisma.vastraOrder.count({ where: { mobile } });
    if (names >= MAX_NAMES_PER_NUMBER) {
      res.status(429).json({
        success: false,
        code: "TOO_MANY_ENTRIES",
        message: "This number has already answered for many people. Please call the team.",
      });
      return;
    }
  }

  // An upsert, not create-then-update: two taps on Submit must not race into
  // a P2002 on the unique (mobile, nameKey) index.
  const order = await prisma.vastraOrder.upsert({
    where: { mobile_nameKey: { mobile, nameKey } },
    create: {
      name,
      nameKey,
      mobile,
      wants,
      source: atDesk ? "staff" : "self",
      mobileVerified: verified,
    },
    update: { name, wants, answers: { increment: 1 }, ...(verified ? { mobileVerified: true } : {}) },
  });
  res.status(existing ? 200 : 201).json({
    success: true,
    data: { ...order, updated: !!existing, previous: existing ? existing.wants : null },
  });
};

/** Every answer, newest first. A few hundred rows at most: sent whole. */
const list = async (_req: Request, res: Response): Promise<void> => {
  const orders = await prisma.vastraOrder.findMany({ orderBy: { updatedAt: "desc" } });
  res.status(200).json({ success: true, data: orders });
};

/** Removes an answer — a test entry, or a duplicate under a misspelt name. */
const remove = async (req: Request, res: Response): Promise<void> => {
  const id = String(req.params.id);
  const { count } = isObjectId(id)
    ? await prisma.vastraOrder.deleteMany({ where: { id } })
    : { count: 0 };
  if (count === 0) {
    res.status(404).json({ success: false, code: "NOT_FOUND", message: "That answer is no longer there." });
    return;
  }
  res.status(200).json({ success: true, data: { id } });
};

export const vastraController = { submit, list, remove };
