import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Guest } from "@prisma/client";

vi.mock("../utils/db", () => ({ prisma: {} }));

import { formatGuestCode, formatVipCode } from "./event";
import {
  GUEST_KINDS,
  guestCreateSchema,
  guestPassToken,
  guestUpdateSchema,
  idFromGuestPassToken,
  toGuestPassDto,
} from "./guests";

const ID = "65a1b2c3d4e5f60718293a4b";

describe("numbers", () => {
  it("are VIP- and three digits, then grow", () => {
    expect(formatVipCode(1)).toBe("VIP-001");
    expect(formatVipCode(42)).toBe("VIP-042");
    expect(formatVipCode(1234)).toBe("VIP-1234");
  });

  it("guests have their own series, so the two lists never share a number", () => {
    expect(formatGuestCode(1)).toBe("GUEST-001");
    expect(GUEST_KINDS.vip.counter).not.toBe(GUEST_KINDS.guest.counter);
    expect(GUEST_KINDS.vip.formatCode(7)).not.toBe(GUEST_KINDS.guest.formatCode(7));
  });

  it("each list has its own permission", () => {
    expect(GUEST_KINDS.vip.permission).toBe("vip.manage");
    expect(GUEST_KINDS.guest.permission).toBe("guests.manage");
  });
});

describe("pass tokens", () => {
  const before = process.env.BETTER_AUTH_SECRET;
  beforeEach(() => {
    process.env.BETTER_AUTH_SECRET = "test-secret";
  });
  afterEach(() => {
    process.env.BETTER_AUTH_SECRET = before;
  });

  it("opens the VIP it was made for", () => {
    expect(idFromGuestPassToken(guestPassToken(ID)!)).toBe(ID);
  });

  it("refuses a changed id, another secret, or a made-up signature", () => {
    const token = guestPassToken(ID)!;
    expect(idFromGuestPassToken(token.replace("4b-", "4c-"))).toBeNull();
    expect(idFromGuestPassToken(`${ID}-${"0".repeat(32)}`)).toBeNull();
    process.env.BETTER_AUTH_SECRET = "another";
    expect(idFromGuestPassToken(token)).toBeNull();
  });

  it("makes nothing without a secret", () => {
    process.env.BETTER_AUTH_SECRET = "replace-me";
    expect(guestPassToken(ID)).toBeNull();
  });
});

describe("adding and editing", () => {
  it("asks for a name and a phone number, nothing else", () => {
    expect(guestCreateSchema.parse({ name: "  Ramesh   Shah ", mobile: "+919876543210" })).toEqual({
      name: "Ramesh Shah",
      mobile: "+919876543210",
    });
    expect(guestCreateSchema.safeParse({ name: "", mobile: "+919876543210" }).success).toBe(false);
    expect(guestCreateSchema.safeParse({ name: "Ramesh Shah" }).success).toBe(false);
    expect(guestCreateSchema.safeParse({ name: "Ramesh Shah", mobile: "98765" }).success).toBe(
      false
    );
    expect(guestCreateSchema.safeParse({ name: "રમેશ શાહ", mobile: "+919876543210" }).success).toBe(
      false
    );
  });

  it("arrangements are optional; blanks become null; a bad escort number is refused", () => {
    expect(
      guestUpdateSchema.parse({
        name: "A B",
        mobile: "+919876543210",
        escortName: " ",
        seating: "Row 1",
      })
    ).toMatchObject({ escortName: null, escortMobile: null, seating: "Row 1", notes: null });
    expect(
      guestUpdateSchema.safeParse({ name: "A B", mobile: "+919876543210", escortMobile: "123" })
        .success
    ).toBe(false);
  });
});

describe("what the scan page is told", () => {
  it("never the guest's own phone number", () => {
    const pass = toGuestPassDto({
      id: ID,
      code: "VIP-001",
      name: "Ramesh Shah",
      mobile: "+919800000000",
      escortName: "Mehul",
      escortMobile: "+919855555555",
      seating: "Front row",
      notes: null,
      arrivedAt: null,
    } as Guest);
    expect(pass).toMatchObject({
      code: "VIP-001",
      name: "Ramesh Shah",
      escortName: "Mehul",
      seating: "Front row",
    });
    expect(JSON.stringify(pass)).not.toContain("+919800000000");
  });
});
