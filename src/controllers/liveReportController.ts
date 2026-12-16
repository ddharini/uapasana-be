import { gzipSync } from "zlib";
import { Request, Response } from "express";

import { linkMessageMode } from "../lib/daily-report";
import { isReportLinkKey, reportLinkUrl, reportLinkVersion } from "../lib/report-link";
import { isReportView, reportView, reportViewWorkbook } from "../lib/report-view";

/**
 * The live report (lib/report-link.ts): the daily Excel reports as a read-only
 * page, at one link that never changes.
 *
 *   GET /live-report/:key/:report        public  the sheets, as JSON (registrations | youth)
 *   GET /live-report/:key/:report/xlsx   public  the same report as an Excel file, built now
 *   GET /admin/report-link               admin   the link, for the team to copy
 *
 * The key is the only thing between the page and every devotee's name and
 * mobile, so a wrong one gets the same 404 as a wrong report, and nothing here
 * is cached by a browser, a proxy or a search engine.
 */

const NOT_FOUND =
  "This report link is not active. Ask the registration team for the current link.";

/** Headers for a page that must not outlive the request or be indexed. */
function private_(res: Response) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  // The key is in the URL; it must not travel to another site as a Referer.
  res.setHeader("Referrer-Policy", "no-referrer");
}

function notFound(res: Response) {
  private_(res);
  res.status(404).json({ success: false, code: "REPORT_LINK_NOT_FOUND", message: NOT_FOUND });
}

const sheets = async (req: Request, res: Response): Promise<void> => {
  const { key, report } = req.params;
  if (!isReportLinkKey(key) || !isReportView(report)) return notFound(res);

  const body = JSON.stringify({ success: true, data: await reportView(report) });
  private_(res);
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Vary", "Accept-Encoding");
  // ~1,000 people across three sheet kinds is about half a megabyte of JSON and
  // a tenth of that gzipped — the difference that matters on a phone. The app
  // has no compression middleware, so this one response does its own.
  if (/\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""))) {
    res.setHeader("Content-Encoding", "gzip");
    res.status(200).end(gzipSync(body));
    return;
  }
  res.status(200).end(body);
};

const workbook = async (req: Request, res: Response): Promise<void> => {
  const { key, report } = req.params;
  if (!isReportLinkKey(key) || !isReportView(report)) return notFound(res);

  const { bytes, filename } = await reportViewWorkbook(report);
  private_(res);
  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  );
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.status(200).end(bytes);
};

/** For the team: the link to copy, and which messages go at the day's hour. */
const adminLink = (_req: Request, res: Response): void => {
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json({
    success: true,
    data: { url: reportLinkUrl(), version: reportLinkVersion(), message: linkMessageMode() },
  });
};

export const liveReportController = { sheets, workbook, adminLink };
