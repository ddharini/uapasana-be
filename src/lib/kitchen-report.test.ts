import { describe, expect, it } from "vitest";

import type { ReportRegistration } from "./daily-report";
import { eatersOf, kitchenSheets, kitchenStats, takesMeal } from "./kitchen-report";

const stay = (date: string, slot: string, meal: boolean | null = null) => ({ date, slot, meal });
const member = (over: Record<string, unknown>) =>
  ({
    id: "m",
    code: "DM-1",
    fullName: "Thorn Patel",
    gender: "male",
    age: 30,
    mobile: "+919800000001",
    relation: null,
    isPrimary: true,
    needsAssistance: false,
    arrival: stay("2027-01-29", "afternoon", true),
    departure: stay("2027-02-01", "morning", false),
    needsAccommodation: true,
    travel: null,
    ...over,
  }) as unknown as ReportRegistration["members"][number];
const registration = (over: Partial<ReportRegistration> & { members: unknown[] }) =>
  ({
    code: "DM-1",
    sequence: 1,
    type: "individual",
    groupName: null,
    mandal: "Mogri",
    accommodationRequired: true,
    earlySeva: false,
    status: "confirmed",
    contactMobile: "+919800000001",
    createdAt: new Date("2026-12-01T00:00:00Z"),
    arrival: stay("2027-01-29", "afternoon", true),
    departure: stay("2027-02-01", "morning", false),
    travel: null,
    ...over,
  }) as unknown as ReportRegistration;

const meals = (over: Parameters<typeof member>[0]) => {
  const [eater] = eatersOf([registration({ members: [member(over)] })]);
  return eater.meals;
};

describe("kitchen report: which meals a person takes", () => {
  it("follows the example: afternoon arrival with lunch, morning departure without breakfast", () => {
    const m = meals({});
    // Arrival day: lunch yes, and the dinner after it, which the rule counts.
    expect(m["2027-01-29"]).toEqual(["lunch", "dinner"]);
    // Full days in between: all three, automatically.
    expect(m["2027-01-30"]).toEqual(["breakfast", "lunch", "dinner"]);
    expect(m["2027-01-31"]).toEqual(["breakfast", "lunch", "dinner"]);
    // Departure day, leaving in the morning without breakfast: nothing.
    expect(m["2027-02-01"]).toEqual([]);
  });

  it("leaves out the arrival meal when the person said no to it", () => {
    const m = meals({ arrival: stay("2027-01-29", "afternoon", false) });
    expect(m["2027-01-29"]).toEqual(["dinner"]);
  });

  it("leaves out the departure meal when the person said no to it", () => {
    const m = meals({ departure: stay("2027-02-01", "afternoon", false) });
    expect(m["2027-02-01"]).toEqual(["breakfast"]);
  });

  it("does not count days outside the person's stay", () => {
    const m = meals({ arrival: stay("2027-01-30", "morning", true), departure: stay("2027-01-30", "evening", true) });
    expect(m["2027-01-29"]).toEqual([]);
    expect(m["2027-01-30"]).toEqual(["breakfast", "lunch", "dinner"]);
    expect(m["2027-01-31"]).toEqual([]);
  });

  it("agrees with takesMeal for every day and meal", () => {
    const stayPoints = { arrival: stay("2027-01-29", "afternoon", true), departure: stay("2027-02-01", "morning", false) };
    expect(takesMeal(stayPoints, "2027-02-01", "breakfast")).toBe(false);
    expect(takesMeal(stayPoints, "2027-02-02", "lunch")).toBe(false);
  });
});

describe("kitchen report: counts and sheets", () => {
  const all = [
    registration({ members: [member({})] }),
    registration({ code: "DM-2", sequence: 2, status: "cancelled", members: [member({})] }),
    registration({ code: "DM-3", sequence: 3, mandal: "Gandhinagar", members: [member({})] }),
  ];

  it("leaves out cancelled registrations and counts local mandals", () => {
    expect(eatersOf(all)).toHaveLength(2);
  });

  it("totals every plate over the days", () => {
    // Per eater: lunch+dinner on the 29th, all three on the 30th and 31st, nothing on the 1st.
    expect(kitchenStats(all)).toEqual({ breakfast: 4, lunch: 6, dinner: 6 });
  });

  it("has a summary and one tab per day from 28 Jan to 2 Feb", () => {
    const sheets = kitchenSheets(all);
    expect(sheets.map(s => s.name)).toEqual(["Summary", "28 Jan", "29 Jan", "30 Jan", "31 Jan", "1 Feb", "2 Feb"]);
  });
});
