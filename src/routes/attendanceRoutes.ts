import express from "express";

import { attendanceController } from "../controllers/attendanceController";
import { protect, requirePermission, requireTeam } from "../middlewares/authMiddleware";

/**
 * Mounted at /attendance (routes.ts). The entry pass is public — it is what a
 * QR code opens on any phone — and everything else is for the team.
 */
export function attendanceRouter() {
  const router = express.Router();
  const { entryPass, passFor, checkIn, summary, day, undo } = attendanceController();

  /**
   * @openapi
   * tags:
   *   name: Attendance
   *   description: >
   *     Entry passes (one QR per registered person) and the count of who came on
   *     each event day. The count is an estimate: one per person per day.
   */

  /**
   * @openapi
   * /attendance/pass/{token}:
   *   get:
   *     summary: What a person's entry-pass QR opens
   *     description: >
   *       Public. The token is `<registrationId>-<memberId>-<signature>`. Answers
   *       with the person's current name, number and mandal, read on each call.
   *       Cancelled and sample registrations, and removed people, are "not valid".
   *     tags: [Attendance]
   *     parameters:
   *       - { in: path, name: token, required: true, schema: { type: string } }
   *     responses:
   *       200:
   *         description: "`{ registrationId, memberId, code, name, mandal }`"
   *       404:
   *         description: NOT_FOUND — not signed here, or not a valid pass
   */
  router.get("/pass/:token", entryPass);

  router.use(protect, requireTeam);

  /**
   * @openapi
   * /attendance/registrations/{registrationId}/people/{memberId}/pass:
   *   get:
   *     summary: The token a person's entry-pass QR is drawn from
   *     description: >
   *       For the desk, which prints or saves the card. The QR opens
   *       `<origin>/entry-pass/<token>`, which reads the person's details afresh
   *       on every scan. Needs registrations.view; a sanchalak sees only their mandal.
   *     tags: [Attendance]
   *     responses:
   *       200: { description: "`{ token }`" }
   *       404: { description: NOT_FOUND }
   *       503: { description: PASS_UNAVAILABLE — no BETTER_AUTH_SECRET }
   */
  router.get(
    "/registrations/:registrationId/people/:memberId/pass",
    requirePermission("registrations.view"),
    passFor
  );

  /**
   * @openapi
   * /attendance/check-in:
   *   post:
   *     summary: Count a person in on an event day
   *     description: >
   *       The gate scanner's call. Give the scanned `token`, or the number printed
   *       on the pass as `code`. The day is today in India, decided by the server:
   *       on any other day the answer is 409 COUNTING_CLOSED. Answers
   *       `status: "counted"` the first time and `"already"` (with `firstCountedAt`)
   *       after that, and a repeat is never counted twice.
   *     tags: [Attendance]
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               token: { type: string }
   *               code: { type: string }
   *     responses:
   *       200: { description: "`{ status, attendance, person }`" }
   *       400: { description: VALIDATION_ERROR }
   *       404: { description: NOT_FOUND — no such pass or number }
   *       409: { description: COUNTING_CLOSED — today is not an event day }
   *       403: { description: NO_PERMISSION — needs attendance.scan }
   */
  router.post("/check-in", requirePermission("attendance.scan"), checkIn);

  /**
   * @openapi
   * /attendance/summary:
   *   get:
   *     summary: The count for every event day
   *     tags: [Attendance]
   *     responses:
   *       200: { description: "`{ days: [...], registeredPeople }`" }
   *       403: { description: NO_PERMISSION — needs attendance.view }
   */
  router.get("/summary", requirePermission("attendance.view"), summary);

  /**
   * @openapi
   * /attendance:
   *   get:
   *     summary: Who was counted on one day, newest first
   *     tags: [Attendance]
   *     parameters:
   *       - { in: query, name: day, required: true, schema: { type: string } }
   *     responses:
   *       200: { description: "The day's rows, at most 1000" }
   *       403: { description: NO_PERMISSION — needs attendance.view }
   */
  router.get("/", requirePermission("attendance.view"), day);

  /**
   * @openapi
   * /attendance/{id}:
   *   delete:
   *     summary: Undo a count (a mistake at the gate)
   *     tags: [Attendance]
   *     parameters:
   *       - { in: path, name: id, required: true, schema: { type: string } }
   *     responses:
   *       200: { description: Removed }
   *       404: { description: NOT_FOUND }
   *       403: { description: NO_PERMISSION — needs attendance.scan }
   */
  router.delete("/:id", requirePermission("attendance.scan"), undo);

  return router;
}
