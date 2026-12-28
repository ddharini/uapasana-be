import { Request, Response } from "express";
import { Prisma, type Registration, type RegistrationMember } from "@prisma/client";
import { z } from "zod";

import {
  attendanceDay,
  attendanceDayFor,
  ATTENDANCE_DAYS,
  entryPassFromToken,
  isCountable,
  normaliseTypedCode,
  summariseDays,
  toAttendanceDto,
  toEntryPassDto,
} from "../lib/attendance";
import { registrationScope } from "../middlewares/authMiddleware";
import { entryPassToken } from "../lib/attendance";
import { prisma } from "../utils/db";

/**
 * Entry passes and the gate count (lib/attendance.ts). Two kinds of caller:
 * the public scan page, which reads a pass's current details and nothing
 * else, and the team's gate scanner and count screen, which may count people
 * in and undo a mistake.
 */

const isObjectId = (id: string) => /^[a-f\d]{24}$/i.test(id);

const notAValidPass = (res: Response) =>
  res
    .status(404)
    .json({ success: false, code: "NOT_FOUND", message: "This is not a valid pass." });

const checkInSchema = z
  .object({
    /** What the QR code carried. */
    token: z.string().trim().max(200).optional(),
    /** Or the number printed on the pass, typed in by the volunteer. */
    code: z.string().trim().max(20).optional(),
  })
  .refine(v => Boolean(v.token) !== Boolean(v.code), {
    message: "Scan the pass, or type its number, not both",
    path: ["token"],
  });

/** The registration and person a token or a typed number points at, or null. */
async function resolvePerson(input: { token?: string; code?: string }): Promise<
  | { registration: Registration; member: RegistrationMember }
  | { ambiguous: true }
  | null
> {
  if (input.token) {
    const ref = entryPassFromToken(input.token);
    if (!ref || !isObjectId(ref.registrationId)) return null;
    const registration = await prisma.registration.findUnique({
      where: { id: ref.registrationId },
    });
    const member = registration?.members.find(m => m.id === ref.memberId);
    return registration && member ? { registration, member } : null;
  }
  const code = normaliseTypedCode(input.code ?? "");
  const registration = await prisma.registration.findFirst({
    where: { members: { some: { code } } },
  });
  const member = registration?.members.find(m => m.code === code);
  if (registration && member) return { registration, member };
  // A family's own number ("DM-F-0524") is not on any one person. A family of
  // one can count; a bigger family must scan the person's own pass.
  const family = await prisma.registration.findFirst({ where: { code } });
  if (family && family.members.length === 1) return { registration: family, member: family.members[0] };
  if (family) return { ambiguous: true as const };
  return null;
}

export const attendanceController = () => {
  /**
   * Public: what a pass's QR code opens on a phone's own camera. The name,
   * the number and the mandal — nothing else. Read fresh on every request, so
   * a correction made at the desk shows here at once.
   */
  const entryPass = async (req: Request, res: Response): Promise<void> => {
    res.set({ "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" });
    const ref = entryPassFromToken(String(req.params.token));
    if (!ref || !isObjectId(ref.registrationId)) return void notAValidPass(res);
    const registration = await prisma.registration.findUnique({
      where: { id: ref.registrationId },
    });
    const member = registration?.members.find(m => m.id === ref.memberId);
    if (!registration || !member || !isCountable(registration)) return void notAValidPass(res);
    res.status(200).json({ success: true, data: toEntryPassDto(registration, member) });
  };

  /**
   * The token a person's QR is drawn from, for the desk to print or save.
   * Read through the registration scope, so a sanchalak gets only their own
   * mandal's people. Nothing is stored: the token is re-derived each time.
   */
  const passFor = async (req: Request, res: Response): Promise<void> => {
    const registrationId = String(req.params.registrationId);
    const memberId = String(req.params.memberId);
    const registration = isObjectId(registrationId)
      ? await prisma.registration.findFirst({
          where: { id: registrationId, ...registrationScope(req.user) },
        })
      : null;
    const member = registration?.members.find(m => m.id === memberId);
    if (!registration || !member) {
      res.status(404).json({ success: false, code: "NOT_FOUND", message: "Person not found" });
      return;
    }
    const token = entryPassToken(registration.id, member.id);
    if (!token) {
      res.status(503).json({
        success: false,
        code: "PASS_UNAVAILABLE",
        message: "Passes cannot be made on this server: BETTER_AUTH_SECRET is not set.",
      });
      return;
    }
    res.status(200).json({ success: true, data: { token } });
  };

  /**
   * Counts one person in on one day. A second scan the same day is not an
   * error: it answers "already", with the time of the first, so the volunteer
   * sees the person was counted rather than a failure.
   */
  const checkIn = async (req: Request, res: Response): Promise<void> => {
    // The day comes from the server's clock, first: counting is closed on any
    // other day, so nothing about a pass is looked at then.
    const day = attendanceDayFor();
    if (!day) {
      res.status(409).json({
        success: false,
        code: "COUNTING_CLOSED",
        message: `Counting is open on event days only: ${ATTENDANCE_DAYS[0]} to ${ATTENDANCE_DAYS[ATTENDANCE_DAYS.length - 1]}.`,
      });
      return;
    }
    const parsed = checkInSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        code: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Check the details.",
        errors: parsed.error.issues.map(i => ({ path: i.path.join("."), message: i.message })),
      });
      return;
    }
    const { token, code } = parsed.data;
    const found = await resolvePerson({ token, code });
    if (found && "ambiguous" in found) {
      res.status(409).json({
        success: false,
        code: "AMBIGUOUS_CODE",
        message: "This number is the family's. Scan the person's own pass.",
      });
      return;
    }
    if (!found || !isCountable(found.registration)) {
      res.status(404).json({
        success: false,
        code: "NOT_FOUND",
        message: code
          ? `No one has the number ${code}.`
          : "This is not a valid pass.",
      });
      return;
    }
    const { registration, member } = found;
    const key = {
      registrationId: registration.id,
      memberId: member.id,
      day,
    };

    const existing = await prisma.attendance.findUnique({
      where: { registrationId_memberId_day: key },
    });
    let row = existing;
    let counted = false;
    if (!row) {
      try {
        row = await prisma.attendance.create({
          data: {
            ...key,
            personCode: member.code,
            name: member.fullName,
            mandal: registration.mandal,
            gender: member.gender,
            scannedById: req.user.id,
            scannedByName: req.user.name,
          },
        });
        counted = true;
      } catch (error: unknown) {
        // Another volunteer counted this person a moment earlier: the unique
        // index refused this row, so the earlier one is the answer.
        if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) {
          throw error;
        }
        row = await prisma.attendance.findUnique({
          where: { registrationId_memberId_day: key },
        });
      }
    }
    if (!row) throw new Error("attendance row missing after a duplicate insert");

    res.status(200).json({
      success: true,
      data: {
        status: counted ? "counted" : "already",
        // The first time this person was counted on this day: shown on a repeat scan.
        firstCountedAt: row.scannedAt.toISOString(),
        attendance: toAttendanceDto(row),
        person: toEntryPassDto(registration, member),
      },
    });
  };

  /** Every event day's count, and the registered total to read it against. */
  const summary = async (_req: Request, res: Response): Promise<void> => {
    const [rows, registrations] = await Promise.all([
      prisma.attendance.findMany({
        select: { day: true, mandal: true, gender: true, scannedAt: true },
      }),
      prisma.registration.findMany({
        where: { isSample: false, status: { not: "cancelled" } },
        select: { members: true },
      }),
    ]);
    const registeredPeople = registrations.reduce((n, r) => n + r.members.length, 0);
    res.status(200).json({
      success: true,
      data: { days: summariseDays(rows), registeredPeople },
    });
  };

  /** One day's people, newest first. */
  const day = async (req: Request, res: Response): Promise<void> => {
    const parsed = attendanceDay.safeParse(req.query.day);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        code: "VALIDATION_ERROR",
        message: "Choose one of the event days",
      });
      return;
    }
    const rows = await prisma.attendance.findMany({
      where: { day: parsed.data },
      orderBy: { scannedAt: "desc" },
      take: 1000,
    });
    res.status(200).json({ success: true, data: rows.map(toAttendanceDto) });
  };

  /** Undo a mistaken count. The person can be counted again afterwards. */
  const undo = async (req: Request, res: Response): Promise<void> => {
    const id = String(req.params.id);
    const row = isObjectId(id) ? await prisma.attendance.findUnique({ where: { id } }) : null;
    if (!row) {
      res.status(404).json({ success: false, code: "NOT_FOUND", message: "Not counted" });
      return;
    }
    await prisma.attendance.delete({ where: { id: row.id } });
    res.status(200).json({ success: true, data: { id: row.id } });
  };

  return { entryPass, passFor, checkIn, summary, day, undo };
};
