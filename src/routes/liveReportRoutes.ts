import express from "express";

import { liveReportController } from "../controllers/liveReportController";

export const liveReportRouter = express.Router();

/**
 * @openapi
 * tags:
 *   name: Live report
 *   description: >
 *     The daily registration reports as a read-only page at one link that never
 *     changes (lib/report-link.ts). No account: anyone with the link can read it,
 *     by the owner's choice; the key in it is 128 bits and retired by
 *     REPORT_LINK_VERSION.
 */

/**
 * @openapi
 * /live-report/{key}/{report}:
 *   get:
 *     summary: One report's sheets, exactly as in its Excel file
 *     description: >
 *       `report` is `registrations` or `youth`. Every sheet of the workbook, each
 *       row with its kind (title, note, blank, band, header, data, total) and its
 *       cells, plus the day's numbers. Read from the database at most once a
 *       minute. Gzipped when the client accepts it. Never cached.
 *     tags: [Live report]
 *     parameters:
 *       - { in: path, name: key, required: true, schema: { type: string } }
 *       - { in: path, name: report, required: true, schema: { type: string, enum: [registrations, youth] } }
 *     responses:
 *       200:
 *         description: "`{ report, title, asOf, asOfText, stats[], sheets[] }`"
 *       404:
 *         description: REPORT_LINK_NOT_FOUND — wrong or retired key, or no such report
 */
liveReportRouter.get("/:key/:report", liveReportController.sheets);

/**
 * @openapi
 * /live-report/{key}/{report}/xlsx:
 *   get:
 *     summary: The same report as an Excel file, built now
 *     tags: [Live report]
 *     parameters:
 *       - { in: path, name: key, required: true, schema: { type: string } }
 *       - { in: path, name: report, required: true, schema: { type: string, enum: [registrations, youth] } }
 *     responses:
 *       200:
 *         description: The .xlsx file
 *       404:
 *         description: REPORT_LINK_NOT_FOUND
 */
liveReportRouter.get("/:key/:report/xlsx", liveReportController.workbook);
