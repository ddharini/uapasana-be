import { z } from "zod";

import { MOBILE_E164 } from "./event";
import { hasNonLatinLetters } from "./registrations";

/**
 * Dashabdi Mahotsav outfits: Ahmedabad mandal members answering whether they
 * want the welcome outfits tailored. Mirrors upasana-fe/src/features/vastra —
 * change both together. The endpoint is public, so anything the form refuses
 * is refused here too.
 */

/** The tailoring cost per person, in rupees, as the announcement states it. */
export const VASTRA_PRICE_INR = 3150;

/**
 * Most different names one number can answer for from the public link. A
 * family on one phone is a handful; the cap is there because nothing on the
 * link is verified, and an open form is an easy list to fill with junk.
 */
export const MAX_NAMES_PER_NUMBER = 10;

export const vastraOrderSchema = z.object({
  name: z
    .string({ error: "Enter your name" })
    .trim()
    .min(1, "Enter your name")
    .max(80, "Keep it under 80 characters")
    // Same rule as a registration's names (invariant 4): the list is searched
    // and exported, and a name typed in Gujarati script breaks both.
    .refine(v => !hasNonLatinLetters(v), "Write the name in English letters")
    .transform(v => v.replace(/\s+/g, " ")),
  mobile: z
    .string({ error: "Enter a mobile number" })
    .regex(MOBILE_E164, "Enter a valid mobile number"),
  wants: z.boolean({ error: "Choose yes or no" }),
  /**
   * From POST /otp/verify. No longer asked for (2026-12-17); still read when a
   * page opened before then sends it, to mark the answer as verified.
   */
  verificationToken: z.string().trim().max(200).optional(),
});

export type VastraOrderInput = z.infer<typeof vastraOrderSchema>;

/** The half of the person's key that comes from the name. */
export const nameKeyOf = (name: string) => name.toLowerCase();
