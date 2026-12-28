import express from "express";

import { guestController } from "../controllers/guestController";
import { GUEST_KINDS, type GuestKind } from "../lib/guests";
import { protect, requirePermission, requireTeam } from "../middlewares/authMiddleware";

/**
 * One router per hand-added list, mounted at /vip (VIP guests, `vip.manage`)
 * and /guests (Guests, `guests.manage`) in routes.ts. The paths below are
 * documented once, with `{list}` standing for either.
 */
export function guestRouter(kind: GuestKind) {
  const router = express.Router();
  const { list, create, update, remove, pass, arrived, scan } = guestController(kind);
  const manage = requirePermission(GUEST_KINDS[kind].permission);

  /**
   * @openapi
   * tags:
   *   name: Guest lists
   *   description: >
   *     VIP guests (`/vip`, VIP-001, red pass, `vip.manage`) and Guests (`/guests`,
   *     GUEST-001, blue pass, `guests.manage`) — a name and a phone number each,
   *     with a QR pass. The two lists share every endpoint below.
   */

  /**
   * @openapi
   * /{list}/pass/{token}:
   *   get:
   *     summary: What a pass's QR code opens
   *     description: >
   *       Public — a volunteer at the gate scans the pass with their phone's camera.
   *       The token is the guest's id and a signature of it (`<id>-<signature>`), so
   *       only a pass made here opens anything, and only at its own list's address.
   *       Never includes the guest's own number.
   *     tags: [Guest lists]
   *     parameters:
   *       - { in: path, name: list, required: true, schema: { type: string, enum: [vip, guests] } }
   *       - { in: path, name: token, required: true, schema: { type: string } }
   *     responses:
   *       200:
   *         description: "`{ id, code, name, escortName, escortMobile, seating, notes, arrivedAt }`"
   *       404:
   *         description: NOT_FOUND — not signed here, removed, or on the other list
   */
  router.get("/pass/:token", scan);

  router.use(protect, requireTeam);

  /**
   * @openapi
   * /{list}:
   *   get:
   *     summary: Everyone on the list, in the order they were added
   *     tags: [Guest lists]
   *     parameters:
   *       - { in: path, name: list, required: true, schema: { type: string, enum: [vip, guests] } }
   *     responses:
   *       200:
   *         description: The list
   *   post:
   *     summary: Add someone to the list
   *     description: Only a name (English letters) and a phone number (E.164). They get the list's next number.
   *     tags: [Guest lists]
   *     parameters:
   *       - { in: path, name: list, required: true, schema: { type: string, enum: [vip, guests] } }
   *     requestBody:
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [name, mobile]
   *             properties:
   *               name: { type: string }
   *               mobile: { type: string, description: E.164 }
   *     responses:
   *       201:
   *         description: The guest, with their code
   *       400:
   *         description: VALIDATION_ERROR
   *       409:
   *         description: GUEST_EXISTS — the same name on the same number is already on either list
   */
  router.get("/", manage, list);
  router.post("/", manage, create);

  /**
   * @openapi
   * /{list}/{id}:
   *   patch:
   *     summary: Change a guest's name or number, or what was arranged for them
   *     description: "`{ name, mobile, escortName?, escortMobile?, seating?, notes? }` — the arrangements are optional."
   *     tags: [Guest lists]
   *     parameters:
   *       - { in: path, name: list, required: true, schema: { type: string, enum: [vip, guests] } }
   *       - { in: path, name: id, required: true, schema: { type: string } }
   *     responses:
   *       200:
   *         description: The guest
   *       400:
   *         description: VALIDATION_ERROR
   *       404:
   *         description: NOT_FOUND
   *       409:
   *         description: GUEST_EXISTS
   *   delete:
   *     summary: Remove a guest
   *     description: Their pass then reads "Not a valid pass". The number is not reused.
   *     tags: [Guest lists]
   *     parameters:
   *       - { in: path, name: list, required: true, schema: { type: string, enum: [vip, guests] } }
   *       - { in: path, name: id, required: true, schema: { type: string } }
   *     responses:
   *       200:
   *         description: Removed
   *       404:
   *         description: NOT_FOUND
   */
  router.patch("/:id", manage, update);
  router.delete("/:id", manage, remove);

  /**
   * @openapi
   * /{list}/{id}/pass:
   *   get:
   *     summary: The token a guest's QR code carries
   *     tags: [Guest lists]
   *     parameters:
   *       - { in: path, name: list, required: true, schema: { type: string, enum: [vip, guests] } }
   *       - { in: path, name: id, required: true, schema: { type: string } }
   *     responses:
   *       200:
   *         description: "`{ token }` — the QR opens `<frontend>/vip-pass/<token>` or `/guest-pass/<token>`"
   *       404:
   *         description: NOT_FOUND
   *       503:
   *         description: PASS_UNAVAILABLE — the server has no secret to sign with
   */
  router.get("/:id/pass", manage, pass);

  /**
   * @openapi
   * /{list}/{id}/arrived:
   *   post:
   *     summary: Mark a guest arrived at the gate, or `{ arrived false }` to undo
   *     tags: [Guest lists]
   *     parameters:
   *       - { in: path, name: list, required: true, schema: { type: string, enum: [vip, guests] } }
   *       - { in: path, name: id, required: true, schema: { type: string } }
   *     responses:
   *       200:
   *         description: The guest
   *       404:
   *         description: NOT_FOUND
   */
  router.post("/:id/arrived", requirePermission("registrations.status"), arrived);

  return router;
}
