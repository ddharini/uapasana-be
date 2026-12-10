import express from "express";

import { vastraController } from "../controllers/vastraController";
import {
  optionalSession,
  protect,
  requirePermission,
  requireTeam,
} from "../middlewares/authMiddleware";

export const vastraRouter = express.Router();

const { submit, list, remove } = vastraController;

/**
 * @openapi
 * tags:
 *   name: Vastra
 *   description: Dashabdi Mahotsav outfits — Ahmedabad mandal members' yes / no to tailoring (₹3,150 a person)
 */

/**
 * @openapi
 * /vastra:
 *   post:
 *     summary: Answer yes or no to the tailored outfits
 *     description: >
 *       Public: the shared /vastra/register link, no account. `{ name, mobile, wants,
 *       verificationToken }` — the token from POST /otp/verify for that mobile; it
 *       is checked, not spent, so family members on one phone answer with one code.
 *       The same name on the same number replaces that person's earlier answer
 *       (200, `updated: true`, `previous`); a new person is 201. The public link
 *       takes at most 10 names per number.
 *     tags: [Vastra]
 *     responses:
 *       200:
 *         description: An earlier answer replaced
 *       201:
 *         description: A new answer
 *       400:
 *         description: VALIDATION_ERROR, with every field problem in `errors`; MOBILE_NOT_VERIFIED
 *       429:
 *         description: TOO_MANY_ENTRIES
 */
vastraRouter.post("/", optionalSession, submit);

vastraRouter.use(protect, requireTeam);

/**
 * @openapi
 * /vastra:
 *   get:
 *     summary: Every answer, most recent first
 *     tags: [Vastra]
 *     responses:
 *       200:
 *         description: All answers
 */
vastraRouter.get("/", requirePermission("vastra.view"), list);

/**
 * @openapi
 * /vastra/{id}:
 *   delete:
 *     summary: Remove an answer
 *     tags: [Vastra]
 *     responses:
 *       200:
 *         description: "`{ id }`"
 *       404:
 *         description: NOT_FOUND
 */
vastraRouter.delete("/:id", requirePermission("vastra.delete"), remove);
