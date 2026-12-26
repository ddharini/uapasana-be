import { accommodationSheets, accommodationStats, accommodationWorkbook } from "./accommodation-report";
import { kitchenSheets, kitchenStats, kitchenWorkbook } from "./kitchen-report";
import {
  formatIst,
  istClock,
  loadRegistrations,
  mandalMovers,
  reportSheets,
  reportWorkbook,
  summarise,
  youthSheets,
  youthTemplateValues,
  youthWorkbook,
  type ReportSheet,
} from "./daily-report";

/**
 * What the live report page shows (`GET /live-report/:key/:report`): the very
 * sheets of the daily Excel files (lib/daily-report.ts builds both from one
 * model), plus the numbers the daily message carries.
 */

export const REPORT_VIEWS = ["registrations", "youth", "accommodation", "kitchen"] as const;
export type ReportView = (typeof REPORT_VIEWS)[number];

export const isReportView = (value: unknown): value is ReportView =>
  typeof value === "string" && (REPORT_VIEWS as readonly string[]).includes(value);

export interface ReportViewData {
  report: ReportView;
  title: string;
  /** When the database was read, ISO. */
  asOf: string;
  /** The same, as the message writes it: "16 Dec 2026, 4:00 pm". */
  asOfText: string;
  /** The day's numbers, the message's, for the strip above the sheet. */
  stats: { label: string; value: string }[];
  sheets: ReportSheet[];
}

/**
 * The link is public, so a burst of opens (a forwarded message, a refresh
 * held down) must not each read every registration. One read serves every
 * request for a minute; the page says when it was read.
 */
const FRESH_FOR_MS = 60 * 1000;
let cached: { at: Date; registrations: ReturnType<typeof loadRegistrations> } | null = null;

function registrationsNow() {
  const now = Date.now();
  if (!cached || now - cached.at.getTime() > FRESH_FOR_MS) {
    const registrations = loadRegistrations();
    cached = { at: new Date(now), registrations };
    // A failed read must not be served for a minute.
    registrations.catch(() => {
      if (cached?.registrations === registrations) cached = null;
    });
  }
  return cached;
}

/** Forget the cached read. For tests. */
export const forgetReportCache = () => {
  cached = null;
};

export async function reportView(report: ReportView): Promise<ReportViewData> {
  const { at, registrations: pending } = registrationsNow();
  const registrations = await pending;
  const asOf = { asOf: at.toISOString(), asOfText: formatIst(at) };

  if (report === "accommodation") {
    const stats = accommodationStats(registrations);
    return {
      report,
      title: "Accommodation",
      ...asOf,
      stats: [
        { label: "Need a bed", value: String(stats.needBed) },
        { label: "Public transport", value: String(stats.publicTransport) },
      ],
      sheets: accommodationSheets(registrations),
    };
  }

  if (report === "kitchen") {
    const stats = kitchenStats(registrations);
    return {
      report,
      title: "Kitchen",
      ...asOf,
      stats: [
        { label: "Breakfasts", value: String(stats.breakfast) },
        { label: "Lunches", value: String(stats.lunch) },
        { label: "Dinners", value: String(stats.dinner) },
      ],
      sheets: kitchenSheets(registrations),
    };
  }

  if (report === "youth") {
    const [, attending = "0", fresh = "0 devotees"] = youthTemplateValues(registrations, at);
    return {
      report,
      title: "Youth Convention",
      ...asOf,
      stats: [
        { label: "Devotees attending", value: attending },
        { label: "New in the last 24 hours", value: fresh },
      ],
      sheets: youthSheets(registrations, at),
    };
  }

  const summary = summarise(registrations, at);
  return {
    report,
    title: "All registrations",
    ...asOf,
    stats: [
      { label: "Registrations", value: String(summary.registrations) },
      { label: "People", value: String(summary.people) },
      {
        label: "New in the last 24 hours",
        value: `${summary.newPeople} ${summary.newPeople === 1 ? "person" : "people"} in ${
          summary.newRegistrations
        } ${summary.newRegistrations === 1 ? "registration" : "registrations"}`,
      },
      { label: "Mandals that grew most", value: mandalMovers(registrations, at) },
    ],
    sheets: reportSheets(registrations, at),
  };
}

/** The same report as the Excel file the message used to carry, built now. */
export async function reportViewWorkbook(report: ReportView) {
  const { at, registrations: pending } = registrationsNow();
  const registrations = await pending;
  const day = istClock(at).date;
  if (report === "accommodation")
    return { bytes: await accommodationWorkbook(registrations), filename: `accommodation-report-${day}.xlsx` };
  if (report === "kitchen")
    return { bytes: await kitchenWorkbook(registrations), filename: `kitchen-report-${day}.xlsx` };
  return report === "youth"
    ? { bytes: await youthWorkbook(registrations, at), filename: `youth-convention-report-${day}.xlsx` }
    : { bytes: await reportWorkbook(registrations, at), filename: `registration-report-${day}.xlsx` };
}
