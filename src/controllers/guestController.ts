import { Request, Response } from "express";

import {
  GUEST_KINDS,
  type GuestKind,
  guestCreateSchema,
  guestPassToken,
  guestUpdateSchema,
  idFromGuestPassToken,
  toGuestDto,
  toGuestPassDto,
} from "../lib/guests";
import { takeNumbers } from "../lib/registration-codes";
import { prisma } from "../utils/db";

/**
 * VIP guests and Guests (lib/guests.ts): one set of handlers, made once per
 * list. Every handler reads and writes only rows of its own kind, so a VIP's
 * id under /guests is "not found", and the other way round.
 */

function validationError(res: Response, issues: { path: PropertyKey[]; message: string }[]) {
  res.status(400).json({
    success: false,
    code: "VALIDATION_ERROR",
    message: issues[0]?.message ?? "Some details are missing or invalid.",
    errors: issues.map(i => ({ path: i.path.map(String).join("."), message: i.message })),
  });
}

const isObjectId = (id: string) => /^[a-f\d]{24}$/i.test(id);

const notFound = (res: Response) =>
  res.status(404).json({ success: false, code: "NOT_FOUND", message: "Guest not found" });

export function guestController(kind: GuestKind) {
  const config = GUEST_KINDS[kind];

  const find = (id: string) =>
    isObjectId(id) ? prisma.guest.findFirst({ where: { id, kind } }) : null;

  /**
   * The same person added twice — the same name on the same number, on either
   * list — is refused (409 GUEST_EXISTS): one person should not hold a red
   * pass and a blue one. Two people may share a number: an assistant often
   * answers for more than one.
   */
  async function alreadyAdded(res: Response, name: string, mobile: string, exceptId?: string) {
    const sameNumber = await prisma.guest.findMany({ where: { mobile } });
    const twin = sameNumber.find(
      g => g.id !== exceptId && g.name.toLowerCase() === name.toLowerCase()
    );
    if (!twin) return false;
    const as = GUEST_KINDS[twin.kind as GuestKind]?.one ?? "a guest";
    res.status(409).json({
      success: false,
      code: "GUEST_EXISTS",
      message: `${twin.name} is already ${as} with this number (${twin.code}).`,
      errors: [{ path: "name", message: `Already added as ${twin.code}` }],
    });
    return true;
  }

  const list = async (_req: Request, res: Response): Promise<void> => {
    const guests = await prisma.guest.findMany({ where: { kind }, orderBy: { createdAt: "asc" } });
    res.status(200).json({ success: true, data: guests.map(toGuestDto) });
  };

  const create = async (req: Request, res: Response): Promise<void> => {
    const parsed = guestCreateSchema.safeParse(req.body);
    if (!parsed.success) return validationError(res, parsed.error.issues);
    if (await alreadyAdded(res, parsed.data.name, parsed.data.mobile)) return;

    // From the atomic counter, never from counting: two people adding at the
    // same instant must not get the same number, and a removed guest's number
    // is never handed to someone else (it may be printed on a pass).
    const [n] = await takeNumbers(config.counter, 1);
    const guest = await prisma.guest.create({
      data: {
        ...parsed.data,
        kind,
        code: config.formatCode(n),
        createdById: req.user.id,
        createdByName: req.user.name,
      },
    });
    res.status(201).json({ success: true, data: toGuestDto(guest) });
  };

  const update = async (req: Request, res: Response): Promise<void> => {
    const existing = await find(String(req.params.id));
    if (!existing) return void notFound(res);
    const parsed = guestUpdateSchema.safeParse(req.body);
    if (!parsed.success) return validationError(res, parsed.error.issues);
    if (await alreadyAdded(res, parsed.data.name, parsed.data.mobile, existing.id)) return;

    const guest = await prisma.guest.update({ where: { id: existing.id }, data: parsed.data });
    res.status(200).json({ success: true, data: toGuestDto(guest) });
  };

  /** Gone for good: their pass then reads "Not a valid pass", and their number is not reused. */
  const remove = async (req: Request, res: Response): Promise<void> => {
    const existing = await find(String(req.params.id));
    if (!existing) return void notFound(res);
    await prisma.guest.delete({ where: { id: existing.id } });
    res.status(200).json({ success: true, data: { id: existing.id } });
  };

  /** The token the guest's QR code carries; the frontend draws the card. */
  const pass = async (req: Request, res: Response): Promise<void> => {
    const existing = await find(String(req.params.id));
    if (!existing) return void notFound(res);
    const token = guestPassToken(existing.id);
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

  /** Marked arrived at the gate (or unmarked, for a mistake). */
  const arrived = async (req: Request, res: Response): Promise<void> => {
    const existing = await find(String(req.params.id));
    if (!existing) return void notFound(res);
    const on = req.body?.arrived !== false;
    const guest = await prisma.guest.update({
      where: { id: existing.id },
      data: on
        ? {
            arrivedAt: existing.arrivedAt ?? new Date(),
            arrivedByName: existing.arrivedByName ?? req.user.name,
          }
        : { arrivedAt: null, arrivedByName: null },
    });
    res.status(200).json({ success: true, data: toGuestDto(guest) });
  };

  /**
   * Public: what a pass's QR code opens. A token not signed here, for someone
   * removed, or for the other list, is the same 404 — the page then says
   * "Not a valid pass".
   */
  const scan = async (req: Request, res: Response): Promise<void> => {
    const id = idFromGuestPassToken(String(req.params.token));
    const guest = id ? await prisma.guest.findFirst({ where: { id, kind } }) : null;
    res.set({ "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" });
    if (!guest) {
      res
        .status(404)
        .json({ success: false, code: "NOT_FOUND", message: "This is not a valid pass." });
      return;
    }
    res.status(200).json({ success: true, data: toGuestPassDto(guest) });
  };

  return { list, create, update, remove, pass, arrived, scan };
}
