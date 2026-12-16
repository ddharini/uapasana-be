/**
 * The live report answers anyone holding the link, so what it answers to
 * anyone else matters as much: a wrong or retired key gets the same 404 as a
 * report that does not exist, and no answer may be cached or indexed.
 */
import { gunzipSync } from "zlib";
import { describe, expect, it, vi } from "vitest";

const view = vi.hoisted(() => ({
  reportView: vi.fn(async (report: string) => ({ report, sheets: [] })),
  reportViewWorkbook: vi.fn(async () => ({ bytes: Buffer.from("PK"), filename: "r.xlsx" })),
}));
vi.mock("../lib/report-view", async importOriginal => ({
  ...(await importOriginal<typeof import("../lib/report-view")>()),
  ...view,
}));
vi.mock("../utils/db", () => ({ prisma: {} }));

import { liveReportController } from "./liveReportController";
import { reportLinkKey } from "../lib/report-link";

function fakeRes() {
  const res = {
    statusCode: 0,
    headers: {} as Record<string, string>,
    body: undefined as unknown,
    setHeader(name: string, value: string) {
      res.headers[name.toLowerCase()] = value;
    },
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(body: unknown) {
      res.body = body;
    },
    end(body: unknown) {
      res.body = body;
    },
  };
  return res;
}

const call = async (
  handler: (req: never, res: never) => Promise<void>,
  params: object,
  headers: object = {}
) => {
  const res = fakeRes();
  await handler({ params, headers } as never, res as never);
  return res;
};

describe("GET /live-report/:key/:report", () => {
  it("refuses a wrong key with 404, uncached, and never reads the database", async () => {
    const res = await call(liveReportController.sheets, { key: "A".repeat(22), report: "registrations" });
    expect(res.statusCode).toBe(404);
    expect(res.body).toMatchObject({ code: "REPORT_LINK_NOT_FOUND" });
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(view.reportView).not.toHaveBeenCalled();
  });

  it("refuses a report that does not exist the same way", async () => {
    const res = await call(liveReportController.sheets, { key: reportLinkKey(), report: "secrets" });
    expect(res.statusCode).toBe(404);
  });

  it("answers the right key gzipped, not cached, not indexed, no referrer", async () => {
    const res = await call(
      liveReportController.sheets,
      { key: reportLinkKey(), report: "youth" },
      { "accept-encoding": "gzip, deflate, br" }
    );
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-encoding"]).toBe("gzip");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["x-robots-tag"]).toBe("noindex, nofollow");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    expect(JSON.parse(gunzipSync(res.body as Buffer).toString())).toEqual({
      success: true,
      data: { report: "youth", sheets: [] },
    });
  });

  it("downloads the Excel file only with the right key", async () => {
    const wrong = await call(liveReportController.workbook, { key: "x", report: "registrations" });
    expect(wrong.statusCode).toBe(404);
    const right = await call(liveReportController.workbook, { key: reportLinkKey(), report: "registrations" });
    expect(right.statusCode).toBe(200);
    expect(right.headers["content-disposition"]).toBe('attachment; filename="r.xlsx"');
  });
});
