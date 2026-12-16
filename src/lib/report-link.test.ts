/**
 * The live report's link is public — anyone holding it reads every devotee's
 * name and mobile — so these pin what keeps it safe: a key nobody can guess,
 * the same every day, and gone the moment REPORT_LINK_VERSION moves.
 */
import { afterEach, describe, expect, it } from "vitest";

import { isReportLinkKey, reportLinkKey, reportLinkUrl } from "./report-link";

afterEach(() => {
  delete process.env.REPORT_LINK_VERSION;
  delete process.env.FRONTEND_URL;
});

describe("the live report link", () => {
  it("is 22 url-safe characters, the same on every call", () => {
    expect(reportLinkKey()).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(reportLinkKey()).toBe(reportLinkKey());
  });

  it("opens only with the current key", () => {
    const key = reportLinkKey();
    expect(isReportLinkKey(key)).toBe(true);
    expect(isReportLinkKey(key.slice(0, 21) + (key.endsWith("A") ? "B" : "A"))).toBe(false);
    expect(isReportLinkKey(key.slice(0, 21))).toBe(false);
    expect(isReportLinkKey(undefined)).toBe(false);
    expect(isReportLinkKey(`${key}/../x`)).toBe(false);
  });

  it("is retired by a new REPORT_LINK_VERSION", () => {
    const first = reportLinkKey();
    process.env.REPORT_LINK_VERSION = "2";
    expect(reportLinkKey()).not.toBe(first);
    expect(isReportLinkKey(first)).toBe(false);
    process.env.REPORT_LINK_VERSION = "1";
    expect(reportLinkKey()).toBe(first);
  });

  it("is on the frontend's origin", () => {
    process.env.FRONTEND_URL = "https://registration.anoopam.org/";
    expect(reportLinkUrl()).toBe(`https://registration.anoopam.org/live-report/${reportLinkKey()}`);
  });
});
