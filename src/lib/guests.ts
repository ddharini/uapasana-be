import { createHmac, timingSafeEqual } from "crypto";
import { z } from "zod";
import type { Guest } from "@prisma/client";

import { MOBILE_E164, formatGuestCode, formatVipCode } from "./event";
import type { Permission } from "./permissions";
import type { Counter } from "./registration-codes";
import { hasNonLatinLetters } from "./registrations";

/**
 * Hand-added guest lists: VIP guests (2026-12-18) and Guests (2026-12-28),
 * one module for both (owner: "reuse the same codebase").
 *
 * The team adds someone with a name and a phone number. Nothing else is asked
 * of them: no mandal, dates, travel or bed, so a guest is a `Guest`, not a
 * Registration, and none of the counts, meals or reports see them. Each list
 * has its own numbers and its own colour of pass; everything else — adding,
 * editing, removing, the pass, the scan page, marking arrived — is the same
 * code, run with the list's entry in GUEST_KINDS. A third list is a third
 * entry there (and in the frontend's `features/guests/kinds.ts`).
 *
 * A pass is a card with a QR code. The QR opens the list's scan page on the
 * frontend, which asks this server whether the pass is real. That answer is
 * the check, not the colour: a screenshot can be recoloured, a photocopy turns
 * colour to grey, and anyone can draw a QR code.
 *
 * The token is the guest's id and an HMAC of it under BETTER_AUTH_SECRET, like
 * the registration PDF link: nothing to store, and nobody reaches another
 * guest's page by changing the id. The "guest-pass:" prefix keeps it from
 * matching a signature made for anything else with the same secret. Each
 * list's scan endpoint answers only for its own kind, so a guest's pass shown
 * at the VIP address is not a VIP pass. Rotating the secret voids every pass
 * already printed; removing a guest voids theirs.
 */

export type GuestKind = "vip" | "guest";

export const GUEST_KINDS: Record<
  GuestKind,
  {
    /** Who may add, change, remove and print. Marking arrived is `registrations.status`. */
    permission: Permission;
    counter: Counter;
    formatCode: (n: number) => string;
    /** "a VIP guest" / "a guest", for messages. */
    one: string;
  }
> = {
  vip: { permission: "vip.manage", counter: "vip", formatCode: formatVipCode, one: "a VIP guest" },
  guest: {
    permission: "guests.manage",
    counter: "guest",
    formatCode: formatGuestCode,
    one: "a guest",
  },
};

const signature = (id: string, secret: string) =>
  createHmac("sha256", secret).update(`guest-pass:${id}`).digest("hex").slice(0, 32);

const passSecret = () => {
  const secret = process.env.BETTER_AUTH_SECRET;
  return secret && secret !== "replace-me" ? secret : null;
};

/** "<id>-<signature>", or null without a secret to sign with. */
export function guestPassToken(id: string): string | null {
  const secret = passSecret();
  return secret ? `${id}-${signature(id, secret)}` : null;
}

/** The guest a token was signed for, or null when it was not signed here. */
export function idFromGuestPassToken(token: string): string | null {
  const secret = passSecret();
  const match = /^([0-9a-f]{24})-([0-9a-f]{32})$/.exec(token);
  if (!secret || !match) return null;
  const expected = Buffer.from(signature(match[1], secret));
  const given = Buffer.from(match[2]);
  return timingSafeEqual(expected, given) ? match[1] : null;
}

/** Spaces collapsed: "  Ramesh   Shah " and "Ramesh Shah" are one name. */
const name = z
  .string({ error: "Enter the name" })
  .transform(v => v.trim().replace(/\s+/g, " "))
  .pipe(
    z
      .string()
      .min(1, "Enter the name")
      .max(100, "Keep the name under 100 letters")
      .refine(v => !hasNonLatinLetters(v), "Type the name in English letters")
  );

const mobile = z
  .string({ error: "Enter the phone number" })
  .regex(MOBILE_E164, "Enter a valid mobile number with country code");

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform(v => (v ? v : null));

/** Adding someone: the two things asked. */
export const guestCreateSchema = z.object({ name, mobile });

/**
 * Editing someone: the same two, plus what the team arranged (all optional, and
 * kept as they are when left out).
 */
export const guestUpdateSchema = z.object({
  name,
  mobile,
  escortName: optionalText(80),
  escortMobile: optionalText(16).refine(v => !v || MOBILE_E164.test(v), {
    message: "Enter a valid mobile number with country code",
  }),
  seating: optionalText(120),
  notes: optionalText(500),
});

/** A guest as the desk reads it. */
export function toGuestDto(v: Guest) {
  return {
    id: v.id,
    kind: v.kind,
    code: v.code,
    name: v.name,
    mobile: v.mobile,
    escortName: v.escortName,
    escortMobile: v.escortMobile,
    seating: v.seating,
    notes: v.notes,
    arrivedAt: v.arrivedAt?.toISOString() ?? null,
    arrivedByName: v.arrivedByName,
    createdByName: v.createdByName,
    createdAt: v.createdAt.toISOString(),
  };
}

/**
 * What the scan page shows to whoever scans the pass, signed in or not: who it
 * is and what was arranged — never the guest's own phone number.
 */
export function toGuestPassDto(v: Guest) {
  return {
    id: v.id,
    code: v.code,
    name: v.name,
    escortName: v.escortName,
    escortMobile: v.escortMobile,
    seating: v.seating,
    notes: v.notes,
    arrivedAt: v.arrivedAt?.toISOString() ?? null,
  };
}
