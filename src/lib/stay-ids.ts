import { z } from "zod";
import type { Registration, StayIdDocument } from "@prisma/client";

import { prisma } from "../utils/db";
import { idStorage } from "./id-storage";
import { wantsBed } from "./registrations";

/**
 * Identity documents for the hotels' guest registers. Hotels and guest houses in India must see
 * a government ID for every adult guest, so each mandal's coordinator collects one from the
 * devotees of their mandal who asked for a bed, and uploads a photo of it on their link
 * (src/controllers/coordinatorController.ts). Decided with the owner on 2026-12-10:
 *
 * - **The coordinator uploads**, never the devotee: they reach their people in person or by
 *   phone anyway.
 * - **Seen by the mandal's coordinators and by admins.** Staff see only whether it is there.
 * - **No room placement** — who sleeps where is settled in person, not in the app.
 * - **Every adult (18+) who asked for a bed**, on any registration that is not cancelled.
 *
 * What is kept is the least the hotel needs: the type and the photos. No ID number is typed in —
 * the photo carries it — so there is no column of Aadhaar numbers to leak, and the form asks for
 * a masked Aadhaar (the one UIDAI's site downloads with only the last four digits showing).
 *
 * **Everything is deleted after the event** (`ID_DELETE_AFTER`, `purgeStayIds`): the photos from
 * the bucket, then the rows. The view log stays: it names who looked, and holds no ID.
 */

export const ID_DOC_TYPES = {
  aadhaar: "Aadhaar card",
  pan: "PAN card",
  driving_licence: "Driving licence",
  voter_id: "Voter ID",
  passport: "Passport",
  other: "Other government ID",
} as const;
export type IdDocType = keyof typeof ID_DOC_TYPES;

/** Adults need an ID at a hotel; children come in on their parent's. */
export const ID_ADULT_AGE = 18;

/**
 * When every ID photo and record is deleted: two weeks after the event's last day (1 Feb 2027),
 * time enough to settle any question a hotel raises. Midnight IST. Uploads are refused from then.
 */
export const ID_DELETE_AFTER = new Date("2027-02-15T00:00:00+05:30");

/** Front and, for a two-sided card, the back. */
export const MAX_ID_PHOTOS = 2;
/**
 * The largest photo accepted, decoded. The page shrinks photos to about 1600 px before sending —
 * a few hundred KB — so this only stops a page that did not.
 */
export const MAX_ID_PHOTO_BYTES = 2.5 * 1024 * 1024;

const IMAGE_TYPES = [
  {
    contentType: "image/jpeg",
    ext: "jpg",
    magic: (b: Buffer) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  },
  {
    contentType: "image/png",
    ext: "png",
    magic: (b: Buffer) =>
      b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  },
  {
    contentType: "image/webp",
    ext: "webp",
    magic: (b: Buffer) =>
      b.subarray(0, 4).toString("latin1") === "RIFF" &&
      b.subarray(8, 12).toString("latin1") === "WEBP",
  },
] as const;

/**
 * A photo from the page, as a `data:image/…;base64,…` URL. Its type is read from the bytes, never
 * from the label the page put on it: what the bucket hands back to an admin's browser must be the
 * image it claims to be.
 */
export function decodeIdPhoto(
  dataUrl: string
): { bytes: Buffer; contentType: string; ext: string } | { error: string } {
  const match = /^data:image\/[a-z+.-]+;base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl);
  if (!match) return { error: "That is not a photo. Take or choose a photo of the ID." };
  const bytes = Buffer.from(match[1], "base64");
  if (bytes.length === 0) return { error: "The photo is empty. Take it again." };
  if (bytes.length > MAX_ID_PHOTO_BYTES) {
    return { error: "The photo is too large. Take it again, or choose a smaller one." };
  }
  const type = IMAGE_TYPES.find(t => t.magic(bytes));
  if (!type) return { error: "Only JPEG, PNG or WebP photos can be uploaded." };
  return { bytes, contentType: type.contentType, ext: type.ext };
}

export const idUploadSchema = z.object({
  docType: z.enum(Object.keys(ID_DOC_TYPES) as [IdDocType, ...IdDocType[]], {
    error: "Pick the type of ID",
  }),
  photos: z
    .array(z.string().max(Math.ceil(MAX_ID_PHOTO_BYTES * 1.4) + 100, "The photo is too large"))
    .min(1, "Add a photo of the ID")
    .max(MAX_ID_PHOTOS, `At most ${MAX_ID_PHOTOS} photos: the front and the back`),
});

type Member = Registration["members"][number];

/** Whether this person needs an ID for the hotel: an adult who asked for a bed. */
export const needsId = (
  registration: Pick<Registration, "accommodationRequired">,
  member: Pick<Member, "age" | "needsAccommodation">
) => wantsBed(registration, member) && member.age >= ID_ADULT_AGE;

/** Whether a registration's people can be on a coordinator's list at all. */
export const listable = (registration: Pick<Registration, "status" | "isSample">) =>
  registration.status !== "cancelled" && !registration.isSample;

/** The registrations of these mandals that someone in asked for a bed. */
export function bedRegistrations(mandals: readonly string[]) {
  return prisma.registration.findMany({
    where: {
      mandal: { in: [...mandals] },
      status: { not: "cancelled" },
      isSample: false,
      accommodationRequired: true,
    },
    orderBy: { sequence: "asc" },
  });
}

export function toIdDocumentDto(doc: StayIdDocument) {
  return {
    docType: doc.docType as IdDocType,
    photos: doc.photoKeys.length,
    uploadedAt: doc.uploadedAt.toISOString(),
    uploadedByName: doc.uploadedByName,
  };
}
export type IdDocumentDto = ReturnType<typeof toIdDocumentDto>;

/**
 * Adults needing an ID and how many have one, per mandal — what the Accommodation screen shows
 * beside each mandal. Staff see these numbers and nothing else.
 */
export async function idProgress(mandals?: readonly string[]) {
  const [registrations, docs] = await Promise.all([
    prisma.registration.findMany({
      where: {
        ...(mandals ? { mandal: { in: [...mandals] } } : {}),
        status: { not: "cancelled" },
        isSample: false,
        accommodationRequired: true,
      },
      select: {
        id: true,
        mandal: true,
        accommodationRequired: true,
        members: { select: { id: true, age: true, needsAccommodation: true } },
      },
    }),
    prisma.stayIdDocument.findMany({
      where: mandals ? { mandal: { in: [...mandals] } } : {},
      select: { registrationId: true, memberId: true },
    }),
  ]);
  const have = new Set(docs.map(d => `${d.registrationId}:${d.memberId}`));
  const byMandal = new Map<string, { mandal: string; adults: number; withId: number }>();
  for (const r of registrations) {
    for (const m of r.members) {
      if (!needsId(r, m)) continue;
      const row = byMandal.get(r.mandal) ?? { mandal: r.mandal, adults: 0, withId: 0 };
      row.adults += 1;
      if (have.has(`${r.id}:${m.id}`)) row.withId += 1;
      byMandal.set(r.mandal, row);
    }
  }
  return [...byMandal.values()];
}

/** Deletes ID records and their photos — photos first, so a failure leaves a record to retry. */
export async function deleteIdDocuments(docs: readonly Pick<StayIdDocument, "id" | "photoKeys">[]) {
  if (docs.length === 0) return 0;
  const storage = idStorage();
  const keys = docs.flatMap(d => d.photoKeys);
  if (keys.length > 0) {
    if (!storage) throw new Error("ID storage is not configured; cannot delete ID photos");
    await storage.remove(keys);
  }
  const { count } = await prisma.stayIdDocument.deleteMany({
    where: { id: { in: docs.map(d => d.id) } },
  });
  return count;
}

/**
 * The records nobody should hold any more: the registration is gone or cancelled, or the person
 * was taken off it. A person who only unticked "needs accommodation" keeps theirs — they may tick
 * it again tomorrow, and it goes with everything else after the event.
 */
export async function orphanedIdDocuments() {
  const docs = await prisma.stayIdDocument.findMany({
    select: { id: true, registrationId: true, memberId: true, photoKeys: true },
  });
  if (docs.length === 0) return [];
  const registrations = await prisma.registration.findMany({
    where: { id: { in: [...new Set(docs.map(d => d.registrationId))] } },
    select: { id: true, status: true, members: { select: { id: true } } },
  });
  const byId = new Map(registrations.map(r => [r.id, r]));
  return docs.filter(d => {
    const r = byId.get(d.registrationId);
    return !r || r.status === "cancelled" || !r.members.some(m => m.id === d.memberId);
  });
}

/** After `ID_DELETE_AFTER` every record goes; before it, only the orphaned ones. */
export async function purgeStayIds(now = new Date()) {
  if (now >= ID_DELETE_AFTER) {
    const all = await prisma.stayIdDocument.findMany({ select: { id: true, photoKeys: true } });
    const deleted = await deleteIdDocuments(all);
    // Then whatever is left in the folder: photos a failed replace left behind.
    const stray = (await idStorage()?.removeAll()) ?? 0;
    return { reason: "after the event" as const, deleted: deleted + stray };
  }
  return {
    reason: "orphaned" as const,
    deleted: await deleteIdDocuments(await orphanedIdDocuments()),
  };
}

const PURGE_EVERY_MS = 6 * 60 * 60 * 1000;
let purging: Promise<unknown> | null = null;

/**
 * Runs `purgeStayIds` a minute after boot and every 6 hours. Off a timer in the API process, like
 * the backups (src/lib/backup.ts): Hostinger stops an idle app, and a check at every start is
 * what makes sure a long sleep across 15 Feb still ends with the photos deleted.
 */
export function startIdPurgeSchedule() {
  const run = () => {
    if (purging) return;
    purging = purgeStayIds()
      .then(({ reason, deleted }) => {
        if (deleted > 0)
          console.log(`[IDs] Deleted ${deleted} ID record(s) and their photos (${reason}).`);
      })
      .catch(error => console.error("[IDs] Purge failed:", error))
      .finally(() => {
        purging = null;
      });
  };
  setTimeout(run, 60 * 1000).unref();
  setInterval(run, PURGE_EVERY_MS).unref();
}
