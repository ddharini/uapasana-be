import { describe, expect, it, vi } from "vitest";

vi.mock("../utils/db", () => ({ prisma: {} }));

import {
  ID_DELETE_AFTER,
  MAX_ID_PHOTO_BYTES,
  decodeIdPhoto,
  idUploadSchema,
  listable,
  needsId,
} from "./stay-ids";
import { COORDINATOR_KEY, coordinatorKey, maskMobile } from "./coordinators";

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
const webp = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.from([0, 0, 0, 0]),
  Buffer.from("WEBPVP8 "),
]);
const dataUrl = (bytes: Buffer, type = "image/jpeg") =>
  `data:${type};base64,${bytes.toString("base64")}`;

describe("decodeIdPhoto", () => {
  it("reads the type from the bytes, not the label", () => {
    expect(decodeIdPhoto(dataUrl(jpeg))).toMatchObject({ contentType: "image/jpeg", ext: "jpg" });
    // A PNG labelled as a JPEG is stored, and served, as the PNG it is.
    expect(decodeIdPhoto(dataUrl(png, "image/jpeg"))).toMatchObject({ contentType: "image/png" });
    expect(decodeIdPhoto(dataUrl(webp, "image/webp"))).toMatchObject({ contentType: "image/webp" });
  });

  it("refuses anything that is not an image it knows", () => {
    expect(
      decodeIdPhoto(dataUrl(Buffer.from("<svg onload=alert(1)>"), "image/svg+xml"))
    ).toHaveProperty("error");
    expect(decodeIdPhoto(dataUrl(Buffer.from("%PDF-1.7"), "image/jpeg"))).toHaveProperty("error");
    expect(decodeIdPhoto("data:text/html;base64,PGgxPg==")).toHaveProperty("error");
    expect(decodeIdPhoto("https://example.com/id.jpg")).toHaveProperty("error");
    expect(decodeIdPhoto("data:image/jpeg;base64,")).toHaveProperty("error");
  });

  it("refuses a photo over the size limit", () => {
    const big = Buffer.concat([jpeg, Buffer.alloc(MAX_ID_PHOTO_BYTES)]);
    expect(decodeIdPhoto(dataUrl(big))).toHaveProperty("error");
  });
});

describe("idUploadSchema", () => {
  const photo = dataUrl(jpeg);
  it("takes a type and one or two photos", () => {
    expect(idUploadSchema.safeParse({ docType: "aadhaar", photos: [photo] }).success).toBe(true);
    expect(idUploadSchema.safeParse({ docType: "passport", photos: [photo, photo] }).success).toBe(
      true
    );
  });
  it("refuses no photo, three photos, or an unknown type", () => {
    expect(idUploadSchema.safeParse({ docType: "aadhaar", photos: [] }).success).toBe(false);
    expect(
      idUploadSchema.safeParse({ docType: "aadhaar", photos: [photo, photo, photo] }).success
    ).toBe(false);
    expect(idUploadSchema.safeParse({ docType: "ration_card", photos: [photo] }).success).toBe(
      false
    );
  });
});

describe("needsId", () => {
  const asked = { accommodationRequired: true };
  it("is adults who asked for a bed", () => {
    expect(needsId(asked, { age: 18, needsAccommodation: true })).toBe(true);
    expect(needsId(asked, { age: 17, needsAccommodation: true })).toBe(false);
    expect(needsId(asked, { age: 40, needsAccommodation: false })).toBe(false);
  });
  it("reads an older row's missing answer as the registration's", () => {
    expect(needsId(asked, { age: 40, needsAccommodation: null })).toBe(true);
    expect(needsId({ accommodationRequired: false }, { age: 40, needsAccommodation: null })).toBe(
      false
    );
  });
});

describe("listable", () => {
  it("leaves out cancelled and dummy registrations", () => {
    expect(listable({ status: "confirmed", isSample: false })).toBe(true);
    expect(listable({ status: "checked_in", isSample: false })).toBe(true);
    expect(listable({ status: "cancelled", isSample: false })).toBe(false);
    expect(listable({ status: "confirmed", isSample: true })).toBe(false);
  });
});

it("deletes IDs after the event, never before its last day", () => {
  expect(ID_DELETE_AFTER > new Date("2027-02-01T23:59:59+05:30")).toBe(true);
});

describe("coordinator links", () => {
  it("are the same every time for a number, and differ between numbers", () => {
    const a = coordinatorKey("+919876543210");
    expect(coordinatorKey("+919876543210")).toBe(a);
    expect(coordinatorKey("+919876543211")).not.toBe(a);
    expect(a).toMatch(COORDINATOR_KEY);
  });

  it("never carry the number", () => {
    expect(coordinatorKey("+919876543210")).not.toContain("9876543210");
  });

  it("change with the server secret", () => {
    const before = coordinatorKey("+919876543210");
    const saved = process.env.BETTER_AUTH_SECRET;
    process.env.BETTER_AUTH_SECRET = "another-secret";
    try {
      expect(coordinatorKey("+919876543210")).not.toBe(before);
    } finally {
      process.env.BETTER_AUTH_SECRET = saved;
    }
  });

  it("show only the last five digits of the number", () => {
    expect(maskMobile("+919876543210")).toBe("••••• 43210");
  });
});
