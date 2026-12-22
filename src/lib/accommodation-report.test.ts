import { describe, expect, it } from "vitest";

import type { ReportRegistration } from "./daily-report";
import { accommodationSheets, accommodationStats, bedsOf } from "./accommodation-report";

const stay = (date: string) => ({ date, slot: "morning", meal: null });
const member = (over: Record<string, unknown>) => ({
  id: "m",
  code: "DM-1",
  fullName: "Someone",
  gender: "female",
  age: 30,
  mobile: "+919800000001",
  relation: null,
  isPrimary: true,
  needsAssistance: false,
  arrival: stay("2027-01-29"),
  departure: stay("2027-02-01"),
  needsAccommodation: true,
  travel: null,
  ...over,
}) as unknown as ReportRegistration["members"][number];
const registration = (over: Partial<ReportRegistration> & { members: unknown[] }) =>
  ({
    code: "DM-F-1",
    sequence: 1,
    type: "family",
    groupName: "Patel family",
    mandal: "Mogri",
    accommodationRequired: true,
    earlySeva: false,
    status: "confirmed",
    contactMobile: "+919800000001",
    createdAt: new Date("2026-12-01T00:00:00Z"),
    arrival: stay("2027-01-29"),
    departure: stay("2027-02-01"),
    travel: { mode: "train", vehicleCount: null, vehicleNumbers: [], needsPickup: true },
    ...over,
  }) as unknown as ReportRegistration;

describe("accommodation report", () => {
  it("counts a person on every night they sleep over, and only those", () => {
    const beds = bedsOf([
      registration({
        members: [member({ arrival: stay("2027-01-29"), departure: stay("2027-01-31") })],
      }),
    ]);
    expect(beds[0].nights).toEqual(["2027-01-29", "2027-01-30"]);
  });

  it("leaves out local mandals, cancelled registrations and people who asked for no bed", () => {
    const all = [
      registration({ mandal: "Gandhinagar", members: [member({})] }),
      registration({ status: "cancelled", members: [member({})] }),
      registration({ members: [member({ needsAccommodation: false })] }),
      registration({ members: [member({})] }),
    ];
    expect(bedsOf(all)).toHaveLength(1);
    expect(accommodationStats(all)).toEqual({ needBed: 1, publicTransport: 1 });
  });

  it("lists a family's shared columns once, merged down its rows", () => {
    const all = [
      registration({
        members: [
          member({ code: "DM-1", fullName: "Head", isPrimary: true }),
          member({ code: "DM-2", fullName: "Spouse", isPrimary: false, relation: "Spouse" }),
        ],
      }),
    ];
    const sheets = accommodationSheets(all);
    const night = sheets.find(s => s.name === "Night of 29 Jan");
    const data = night!.rows.filter(r => r.kind === "data");
    expect(data).toHaveLength(2);
    expect(data[0].merges).toMatchObject({ 1: { rows: 2 }, 6: { rows: 2 }, 7: { rows: 2 } });
    expect(data[1].cells[1]).toBeNull();
  });

  it("writes the travel details a person filled in as one comma-separated line", () => {
    const all = [
      registration({
        members: [
          member({
            code: "DM-1",
            arrival: stay("2027-01-29"),
            travel: { mode: "train", reference: "T123", station: "Sabarmati", arrivalTime: "09:00" },
          }),
          member({ code: "DM-2", fullName: "Kid", arrival: stay("2027-01-29"), travel: { mode: "public_bus" } }),
        ],
      }),
    ];
    const transport = accommodationSheets(all).find(s => s.name === "Public transport")!;
    const people = transport.rows.filter(r => typeof r.cells[0] === "number");
    expect(people.map(r => r.cells[11])).toEqual(["Train no: T123, Station: Sabarmati, Arrival time: 9:00 am", null]);
  });

  it("puts a devotee on the tab of the night they arrive, and lists public transport on event days only", () => {
    const all = [
      registration({
        members: [
          member({ code: "DM-1", arrival: stay("2027-01-28"), travel: { mode: "train" } }),
          member({ code: "DM-2", fullName: "Late", arrival: stay("2027-01-30"), travel: { mode: "public_bus" } }),
        ],
      }),
    ];
    const sheets = accommodationSheets(all);
    const titleOf = (name: string) => sheets.find(s => s.name === name)!.rows[0].cells[0];
    expect(titleOf("Night of 28 Jan")).toContain("new devotees needing accommodation: 1");
    expect(titleOf("Night of 30 Jan")).toContain("new devotees needing accommodation: 1");
    const transport = sheets.find(s => s.name === "Public transport")!;
    const people = transport.rows.filter(r => typeof r.cells[0] === "number");
    expect(people).toHaveLength(1);
    expect(people[0].cells[4]).toBe("Late");
  });

});
