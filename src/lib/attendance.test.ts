import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../utils/db", () => ({ prisma: {} }));

import {
  attendanceDay,
  entryPassFromToken,
  entryPassToken,
  isCountable,
  summariseDays,
  toEntryPassDto,
} from "./attendance";

const REG = "65a1b2c3d4e5f60718293a4b";
const OTHER = "65a1b2c3d4e5f60718293a4c";

describe("entry pass token", () => {
  beforeEach(() => {
    vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-of-some-length");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("round-trips to the person it was made for", () => {
    const token = entryPassToken(REG, "m1a2b3c4d");
    expect(token).toMatch(/^[0-9a-f]{24}-m1a2b3c4d-[0-9a-f]{32}$/);
    expect(entryPassFromToken(token!)).toEqual({ registrationId: REG, memberId: "m1a2b3c4d" });
  });

  it("accepts the older member ids (m0, m1)", () => {
    const token = entryPassToken(REG, "m0");
    expect(entryPassFromToken(token!)?.memberId).toBe("m0");
  });

  it("refuses a changed id, a changed person, and a forged signature", () => {
    const token = entryPassToken(REG, "m1a2b3c4d")!;
    const [, , sig] = token.split("-");
    expect(entryPassFromToken(token.replace(REG, OTHER))).toBeNull();
    expect(entryPassFromToken(`${REG}-m9999999-${sig}`)).toBeNull();
    expect(entryPassFromToken(`${REG}-m1a2b3c4d-${"0".repeat(32)}`)).toBeNull();
  });

  it("is refused without a secret, and on malformed input", () => {
    vi.stubEnv("BETTER_AUTH_SECRET", "replace-me");
    expect(entryPassToken(REG, "m0")).toBeNull();
    expect(entryPassFromToken("not-a-token")).toBeNull();
  });
});

describe("the day a count is made on", () => {
  it("is one of the event days only", () => {
    expect(attendanceDay.safeParse("2027-01-29").success).toBe(true);
    expect(attendanceDay.safeParse("2027-01-28").success).toBe(false);
    expect(attendanceDay.safeParse("2027-02-02").success).toBe(false);
  });
});

describe("who may be counted", () => {
  it("excludes cancelled and dummy registrations, and reads old 'pending' as confirmed", () => {
    expect(isCountable({ status: "confirmed", isSample: false })).toBe(true);
    expect(isCountable({ status: "pending", isSample: false })).toBe(true);
    expect(isCountable({ status: "checked_in", isSample: false })).toBe(true);
    expect(isCountable({ status: "cancelled", isSample: false })).toBe(false);
    expect(isCountable({ status: "confirmed", isSample: true })).toBe(false);
  });
});

describe("the pass shows the person as they are now", () => {
  it("takes name and number from the person and mandal from the registration", () => {
    const dto = toEntryPassDto(
      { id: REG, mandal: "Ahmedabad Central" },
      { id: "m1", code: "DM-0142", fullName: "Ramesh Patel" }
    );
    expect(dto).toEqual({
      registrationId: REG,
      memberId: "m1",
      code: "DM-0142",
      name: "Ramesh Patel",
      mandal: "Ahmedabad Central",
    });
  });
});

describe("the count", () => {
  const at = (h: number) => new Date(`2027-01-29T${String(h).padStart(2, "0")}:00:00+05:30`);

  it("lists every event day, empty days included, in order", () => {
    const days = summariseDays([]);
    expect(days.map(d => d.day)).toEqual([
      "2027-01-29",
      "2027-01-30",
      "2027-01-31",
      "2027-02-01",
    ]);
    expect(days[0]).toMatchObject({ counted: 0, male: 0, female: 0, byMandal: [], lastScanAt: null });
  });

  it("counts people per day, by gender and mandal, largest mandal first", () => {
    const rows = [
      { day: "2027-01-29", mandal: "Surat", gender: "male", scannedAt: at(9) },
      { day: "2027-01-29", mandal: "Surat", gender: "female", scannedAt: at(11) },
      { day: "2027-01-29", mandal: "Ahmedabad Central", gender: "male", scannedAt: at(10) },
      { day: "2027-01-30", mandal: "Surat", gender: null, scannedAt: at(8) },
    ];
    const [d29, d30, d31] = summariseDays(rows);
    expect(d29).toMatchObject({
      counted: 3,
      male: 2,
      female: 1,
      byMandal: [
        { mandal: "Surat", counted: 2 },
        { mandal: "Ahmedabad Central", counted: 1 },
      ],
      lastScanAt: at(11).toISOString(),
    });
    expect(d30).toMatchObject({ counted: 1, male: 0, female: 0 });
    expect(d31.counted).toBe(0);
  });
});
