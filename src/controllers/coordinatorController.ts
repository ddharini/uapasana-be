import { NextFunction, Request, Response } from "express";
import { z } from "zod";
import type { Registration } from "@prisma/client";

import {
  coordinatorByKey,
  coordinatorBySession,
  endCoordinatorSession,
  maskMobile,
  startCoordinatorSession,
  type Coordinator,
} from "../lib/coordinators";
import { newPhotoKey, idStorage } from "../lib/id-storage";
import { sendOtpCode, verifyOtpCode, type OtpFailure } from "../lib/otp";
import { toPlaceDto } from "../lib/accommodation";
import { wantsBed } from "../lib/registrations";
import {
  ID_DELETE_AFTER,
  bedRegistrations,
  decodeIdPhoto,
  deleteIdDocuments,
  idUploadSchema,
  listable,
  needsId,
  toIdDocumentDto,
} from "../lib/stay-ids";
import { WHATSAPP_LANGS } from "../lib/whatsapp";
import { prisma } from "../utils/db";

/**
 * A mandal coordinator's link, `/coordinator/<key>` on the frontend (src/lib/coordinators.ts).
 * No account: the key names the coordinator, a WhatsApp code to their number proves it is them,
 * and the session that starts is a bearer token the page keeps.
 *
 *   GET    /coordinator/:key                 public  first name + masked number, to confirm
 *   POST   /coordinator/:key/code            public  a code on WhatsApp to that number
 *   POST   /coordinator/:key/session         public  { code } → { token, expiresAt }
 *   GET    /coordinator/me                   bearer  their rooms, and their mandals' people
 *   PUT    /coordinator/me/people/:r/:m/id   bearer  { docType, photos[] } — upload or replace
 *   DELETE /coordinator/me/people/:r/:m/id   bearer
 *   GET    /coordinator/me/people/:r/:m/id/photos/:n   bearer  the photo itself
 *   POST   /coordinator/me/sign-out          bearer
 *
 * Plus, for admins only, the same photos from the desk (`adminIds`, mounted under
 * /accommodation/ids). Staff never see a photo.
 */

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      coordinator?: Coordinator & { sessionId: string };
    }
  }
}

function fail(res: Response, status: number, code: string, message: string, extra?: object) {
  res.status(status).json({ success: false, code, message, ...extra });
}

const otpFail = (res: Response, f: OtpFailure) => fail(res, f.status, f.code, f.message, f.extra);

const LINK_NOT_FOUND =
  "This link is not active. Ask the seva team for your coordinator link — it may have changed if your rooms were given to someone else.";

const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? "";

const linkInfo = async (req: Request, res: Response): Promise<void> => {
  const coordinator = await coordinatorByKey(String(req.params.key));
  if (!coordinator) return fail(res, 404, "LINK_NOT_FOUND", LINK_NOT_FOUND);
  res.status(200).json({
    success: true,
    data: { firstName: firstName(coordinator.name), mobile: maskMobile(coordinator.mobile) },
  });
};

const sendCode = async (req: Request, res: Response): Promise<void> => {
  const coordinator = await coordinatorByKey(String(req.params.key));
  if (!coordinator) return fail(res, 404, "LINK_NOT_FOUND", LINK_NOT_FOUND);
  const lang = z.enum(WHATSAPP_LANGS).optional().safeParse(req.body?.lang);
  const result = await sendOtpCode(coordinator.mobile, lang.success ? lang.data : undefined);
  if (!result.ok) return otpFail(res, result);
  res.status(200).json({ success: true, data: result.data });
};

const startSession = async (req: Request, res: Response): Promise<void> => {
  const coordinator = await coordinatorByKey(String(req.params.key));
  if (!coordinator) return fail(res, 404, "LINK_NOT_FOUND", LINK_NOT_FOUND);
  const code = z
    .string()
    .trim()
    .regex(/^\d{6}$/)
    .safeParse(req.body?.code);
  if (!code.success) return fail(res, 400, "VALIDATION_ERROR", "Enter the 6-digit code");
  const result = await verifyOtpCode(coordinator.mobile, code.data);
  if (!result.ok) return otpFail(res, result);
  const session = await startCoordinatorSession(coordinator.mobile);
  res.status(200).json({
    success: true,
    data: { token: session.token, expiresAt: session.expiresAt.toISOString() },
  });
};

/** Bearer auth for `/coordinator/me/*`. */
export const requireCoordinator = async (req: Request, res: Response, next: NextFunction) => {
  const header = req.headers.authorization ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const coordinator = token ? await coordinatorBySession(token) : null;
  if (!coordinator) {
    return fail(
      res,
      401,
      "COORDINATOR_SIGNED_OUT",
      "You are signed out. Open your link again and enter the code we send on WhatsApp."
    );
  }
  req.coordinator = coordinator;
  next();
};

type Member = Registration["members"][number];

const personDto = (r: Registration, m: Member, doc: ReturnType<typeof toIdDocumentDto> | null) => ({
  memberId: m.id,
  code: m.code ?? undefined,
  fullName: m.fullName,
  age: m.age,
  gender: m.gender,
  mobile: m.mobile ?? undefined,
  isPrimary: m.isPrimary,
  arrival: m.arrival,
  departure: m.departure,
  needsId: needsId(r, m),
  id: doc,
});

/** The coordinator's rooms, and every person of their mandals who asked for a bed. */
const me = async (req: Request, res: Response): Promise<void> => {
  const coordinator = req.coordinator!;
  const [places, registrations, docs] = await Promise.all([
    prisma.accommodationPlace.findMany({
      where: { id: { in: [...new Set(coordinator.stays.map(s => s.placeId))] } },
    }),
    bedRegistrations(coordinator.mandals),
    prisma.stayIdDocument.findMany({ where: { mandal: { in: coordinator.mandals } } }),
  ]);
  const placeById = new Map(places.map(p => [p.id, toPlaceDto(p)]));
  const docFor = new Map(docs.map(d => [`${d.registrationId}:${d.memberId}`, toIdDocumentDto(d)]));

  const stays = coordinator.stays.map(stay => {
    const place = placeById.get(stay.placeId);
    return {
      id: stay.id,
      mandal: stay.mandal,
      place: place
        ? {
            name: place.name,
            kind: place.kind,
            address: place.address,
            area: place.area,
            mapUrl: place.mapUrl,
            contactName: place.coordinatorName,
            contactMobile: place.coordinatorMobile,
          }
        : undefined,
      rooms: (place?.rooms ?? [])
        .filter(room => stay.roomIds.includes(room.id))
        .map(({ label, beds, kind, floor }) => ({ label, beds, kind, floor })),
    };
  });

  const families = registrations
    .map(r => {
      const contact = r.members.find(m => m.isPrimary) ?? r.members[0];
      return {
        registrationId: r.id,
        code: r.code,
        type: r.type,
        familyName: r.groupName ?? undefined,
        mandal: r.mandal,
        contactName: contact?.fullName,
        contactMobile: r.contactMobile ?? contact?.mobile ?? undefined,
        people: r.members
          .filter(m => wantsBed(r, m))
          .map(m => personDto(r, m, docFor.get(`${r.id}:${m.id}`) ?? null)),
      };
    })
    .filter(f => f.people.length > 0);

  res.status(200).json({
    success: true,
    data: {
      name: coordinator.name,
      mandals: coordinator.mandals,
      stays,
      families,
      deleteAfter: ID_DELETE_AFTER.toISOString(),
    },
  });
};

const personParams = z.object({
  registrationId: z.string().regex(/^[a-f\d]{24}$/i),
  memberId: z.string().min(1).max(40),
});

/**
 * The person in the URL, if this coordinator may hold their ID: their registration is in one of
 * the coordinator's mandals and not cancelled, and they asked for a bed.
 */
async function personFor(req: Request, res: Response, mandals: readonly string[] | "any") {
  const params = personParams.safeParse(req.params);
  if (!params.success) {
    fail(res, 404, "PERSON_NOT_FOUND", "That person is not on your list.");
    return null;
  }
  const registration = await prisma.registration.findUnique({
    where: { id: params.data.registrationId },
  });
  const member = registration?.members.find(m => m.id === params.data.memberId);
  const inScope = registration && (mandals === "any" || mandals.includes(registration.mandal));
  if (
    !registration ||
    !member ||
    !inScope ||
    !listable(registration) ||
    !wantsBed(registration, member)
  ) {
    fail(
      res,
      404,
      "PERSON_NOT_FOUND",
      "That person is not on your list. Their registration may have changed."
    );
    return null;
  }
  return { registration, member };
}

const uploadId = async (req: Request, res: Response): Promise<void> => {
  const coordinator = req.coordinator!;
  if (new Date() >= ID_DELETE_AFTER) {
    return fail(res, 410, "ID_COLLECTION_CLOSED", "ID collection has closed: the event is over.");
  }
  const storage = idStorage();
  if (!storage) {
    console.error("[IDs] Upload refused: R2_IDS_BUCKET is not configured.");
    return fail(
      res,
      503,
      "ID_STORAGE_UNAVAILABLE",
      "ID photos cannot be saved right now. Please try again later."
    );
  }
  const person = await personFor(req, res, coordinator.mandals);
  if (!person) return;
  const { registration, member } = person;

  const parsed = idUploadSchema.safeParse(req.body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return fail(res, 400, "VALIDATION_ERROR", issue?.message ?? "Check the ID details", {
      errors: parsed.error.issues.map(i => ({
        path: i.path.map(String).join("."),
        message: i.message,
      })),
    });
  }
  const photos = parsed.data.photos.map(decodeIdPhoto);
  const bad = photos.findIndex(p => "error" in p);
  if (bad >= 0) {
    const error = (photos[bad] as { error: string }).error;
    return fail(res, 400, "BAD_PHOTO", error, {
      errors: [{ path: `photos.${bad}`, message: error }],
    });
  }

  const sides = ["front", "back"] as const;
  const keys: string[] = [];
  try {
    for (const [i, photo] of (
      photos as { bytes: Buffer; contentType: string; ext: string }[]
    ).entries()) {
      const key = newPhotoKey(registration.id, member.id, sides[i], photo.ext);
      await storage.put(key, photo.bytes, photo.contentType);
      keys.push(key);
    }
  } catch (error) {
    console.error("[IDs] Upload to storage failed:", error);
    await storage.remove(keys).catch(() => undefined);
    return fail(
      res,
      502,
      "ID_UPLOAD_FAILED",
      "The photo could not be saved. Check your connection and try again."
    );
  }

  const previous = await prisma.stayIdDocument.findUnique({
    where: { registrationId_memberId: { registrationId: registration.id, memberId: member.id } },
  });
  const data = {
    mandal: registration.mandal,
    docType: parsed.data.docType,
    photoKeys: keys,
    uploadedByName: coordinator.name,
    uploadedByKind: "coordinator",
    uploadedByMobile: coordinator.mobile,
    uploadedAt: new Date(),
  };
  const doc = await prisma.stayIdDocument.upsert({
    where: { registrationId_memberId: { registrationId: registration.id, memberId: member.id } },
    create: { registrationId: registration.id, memberId: member.id, ...data },
    update: data,
  });
  // The old photos go only once the new ones are saved and pointed at. A failure here leaves
  // stray objects, which the after-event purge clears with the whole folder.
  if (previous?.photoKeys.length) {
    await storage
      .remove(previous.photoKeys)
      .catch(error => console.error("[IDs] Removing replaced photos failed:", error));
  }

  res
    .status(200)
    .json({ success: true, data: personDto(registration, member, toIdDocumentDto(doc)) });
};

const removeId = async (req: Request, res: Response): Promise<void> => {
  const person = await personFor(req, res, req.coordinator!.mandals);
  if (!person) return;
  const doc = await prisma.stayIdDocument.findUnique({
    where: {
      registrationId_memberId: {
        registrationId: person.registration.id,
        memberId: person.member.id,
      },
    },
  });
  if (doc) {
    try {
      await deleteIdDocuments([doc]);
    } catch (error) {
      console.error("[IDs] Delete failed:", error);
      return fail(res, 502, "ID_DELETE_FAILED", "The ID could not be removed. Try again.");
    }
  }
  res
    .status(200)
    .json({ success: true, data: personDto(person.registration, person.member, null) });
};

/** Sends one photo, after checking the viewer and writing the view to the log. */
async function sendPhoto(
  req: Request,
  res: Response,
  mandals: readonly string[] | "any",
  viewer: { kind: "coordinator" | "admin"; name: string; ref: string }
) {
  const person = await personFor(req, res, mandals);
  if (!person) return;
  const index = Number(req.params.index);
  const doc = await prisma.stayIdDocument.findUnique({
    where: {
      registrationId_memberId: {
        registrationId: person.registration.id,
        memberId: person.member.id,
      },
    },
  });
  const key = Number.isInteger(index) ? doc?.photoKeys[index] : undefined;
  if (!doc || !key) return fail(res, 404, "PHOTO_NOT_FOUND", "There is no such photo.");
  const storage = idStorage();
  if (!storage)
    return fail(res, 503, "ID_STORAGE_UNAVAILABLE", "ID photos cannot be opened right now.");
  const photo = await storage.get(key);
  if (!photo) return fail(res, 404, "PHOTO_NOT_FOUND", "The photo is missing. Upload it again.");

  await prisma.stayIdView.create({
    data: {
      registrationId: person.registration.id,
      memberId: person.member.id,
      viewerKind: viewer.kind,
      viewerName: viewer.name,
      viewerRef: viewer.ref,
    },
  });
  res.setHeader("Content-Type", photo.contentType);
  // Never kept by the browser or anything between: the next look is a new, logged request.
  res.setHeader("Cache-Control", "no-store, private");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.status(200).send(photo.body);
}

const coordinatorPhoto = (req: Request, res: Response) => {
  const c = req.coordinator!;
  return sendPhoto(req, res, c.mandals, { kind: "coordinator", name: c.name, ref: c.mobile });
};

const signOut = async (req: Request, res: Response): Promise<void> => {
  await endCoordinatorSession(req.coordinator!.sessionId);
  res.status(200).json({ success: true, data: {} });
};

// --- Admins, from the desk -------------------------------------------------------------------

/** Every ID held for one registration's people — the registration page, admins only. */
const registrationIds = async (req: Request, res: Response): Promise<void> => {
  const id = String(req.params.id);
  if (!/^[a-f\d]{24}$/i.test(id)) return fail(res, 404, "NOT_FOUND", "Registration not found");
  const docs = await prisma.stayIdDocument.findMany({ where: { registrationId: id } });
  res.status(200).json({
    success: true,
    data: docs.map(d => ({ memberId: d.memberId, ...toIdDocumentDto(d) })),
  });
};

const adminPhoto = (req: Request, res: Response) =>
  sendPhoto(req, res, "any", {
    kind: "admin",
    name: req.user?.name ?? "Admin",
    ref: String(req.user?.id ?? ""),
  });

export const coordinatorController = {
  linkInfo,
  sendCode,
  startSession,
  me,
  uploadId,
  removeId,
  coordinatorPhoto,
  signOut,
};

export const adminIdsController = { registrationIds, adminPhoto };
