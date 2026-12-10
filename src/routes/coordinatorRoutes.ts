import express from "express";

import { coordinatorController, requireCoordinator } from "../controllers/coordinatorController";

export const coordinatorRouter = express.Router();

const { linkInfo, sendCode, startSession, me, uploadId, removeId, coordinatorPhoto, signOut } =
  coordinatorController;

/**
 * @openapi
 * tags:
 *   name: Coordinator
 *   description: >
 *     A mandal coordinator's link: a WhatsApp code to their number signs them in,
 *     and they upload the ID documents of their mandal's devotees who asked for a
 *     bed. No account; the session is a bearer token.
 */

// The signed-in routes come first: "me" would otherwise be read as a link key.

/**
 * @openapi
 * /coordinator/me:
 *   get:
 *     summary: The coordinator's rooms and their mandals' people who asked for a bed
 *     description: >
 *       Every registration of the coordinator's mandals that is not cancelled,
 *       with each person who asked for a bed and whether their ID is in.
 *       `Authorization: Bearer <token>` from POST /coordinator/{key}/session.
 *     tags: [Coordinator]
 *     responses:
 *       200:
 *         description: "`{ name, mandals, stays, families, deleteAfter }`"
 *       401:
 *         description: COORDINATOR_SIGNED_OUT
 */
coordinatorRouter.get("/me", requireCoordinator, me);

/**
 * @openapi
 * /coordinator/me/people/{registrationId}/{memberId}/id:
 *   put:
 *     summary: Upload or replace one person's ID document
 *     description: >
 *       `{ docType, photos }` — photos are `data:image/...;base64` URLs, the
 *       front and optionally the back, each at most 2.5 MB. Replacing deletes
 *       the old photos.
 *     tags: [Coordinator]
 *     responses:
 *       200:
 *         description: The person, with their ID
 *       400:
 *         description: VALIDATION_ERROR or BAD_PHOTO
 *       404:
 *         description: PERSON_NOT_FOUND — not in the coordinator's mandals, cancelled, or no bed asked
 *       410:
 *         description: ID_COLLECTION_CLOSED — after the deletion date
 *       502:
 *         description: ID_UPLOAD_FAILED
 *       503:
 *         description: ID_STORAGE_UNAVAILABLE — no ID bucket configured (production)
 *   delete:
 *     summary: Remove one person's ID document and its photos
 *     tags: [Coordinator]
 *     responses:
 *       200:
 *         description: The person, without an ID
 */
coordinatorRouter.put("/me/people/:registrationId/:memberId/id", requireCoordinator, uploadId);
coordinatorRouter.delete("/me/people/:registrationId/:memberId/id", requireCoordinator, removeId);

/**
 * @openapi
 * /coordinator/me/people/{registrationId}/{memberId}/id/photos/{index}:
 *   get:
 *     summary: One ID photo (0 = front, 1 = back)
 *     description: The image itself, never cached. Every view is logged.
 *     tags: [Coordinator]
 *     responses:
 *       200:
 *         description: The image
 *       404:
 *         description: PERSON_NOT_FOUND or PHOTO_NOT_FOUND
 */
coordinatorRouter.get(
  "/me/people/:registrationId/:memberId/id/photos/:index",
  requireCoordinator,
  coordinatorPhoto
);

/**
 * @openapi
 * /coordinator/me/sign-out:
 *   post:
 *     summary: End this device's session
 *     tags: [Coordinator]
 *     responses:
 *       200:
 *         description: Signed out
 */
coordinatorRouter.post("/me/sign-out", requireCoordinator, signOut);

/**
 * @openapi
 * /coordinator/{key}:
 *   get:
 *     summary: Whose link this is — first name and the last digits of the number
 *     tags: [Coordinator]
 *     responses:
 *       200:
 *         description: "`{ firstName, mobile }` (masked)"
 *       404:
 *         description: LINK_NOT_FOUND — no mandal's rooms name this coordinator now
 */
coordinatorRouter.get("/:key", linkInfo);

/**
 * @openapi
 * /coordinator/{key}/code:
 *   post:
 *     summary: Send a sign-in code to the coordinator's WhatsApp
 *     description: >
 *       `{ lang? }`. Same limits as POST /otp/send, counted together with it.
 *     tags: [Coordinator]
 *     responses:
 *       200:
 *         description: "`{ expiresInSeconds, resendAfterSeconds, devCode? }`"
 *       404:
 *         description: LINK_NOT_FOUND
 *       429:
 *         description: OTP_COOLDOWN, OTP_LIMIT or OTP_BUSY
 */
coordinatorRouter.post("/:key/code", sendCode);

/**
 * @openapi
 * /coordinator/{key}/session:
 *   post:
 *     summary: Sign in with the code
 *     description: >
 *       `{ code }` → `{ token, expiresAt }`. The session lasts 30 days, and
 *       never past the date the IDs are deleted.
 *     tags: [Coordinator]
 *     responses:
 *       200:
 *         description: "`{ token, expiresAt }`"
 *       400:
 *         description: OTP_WRONG or OTP_EXPIRED
 *       404:
 *         description: LINK_NOT_FOUND
 *       429:
 *         description: OTP_TOO_MANY_ATTEMPTS
 */
coordinatorRouter.post("/:key/session", startSession);
