import { describe, expect, it } from "vitest";

import { nameKeyOf, vastraOrderSchema } from "./vastra";

const ok = { name: "Ramesh  Patel", mobile: "+919876543210", wants: true };

describe("vastraOrderSchema", () => {
  it("takes a name, an Indian mobile and an answer; collapses spaces", () => {
    const parsed = vastraOrderSchema.parse(ok);
    expect(parsed).toEqual({ name: "Ramesh Patel", mobile: "+919876543210", wants: true });
  });

  it("takes no as an answer, and refuses a missing one", () => {
    expect(vastraOrderSchema.parse({ ...ok, wants: false }).wants).toBe(false);
    expect(vastraOrderSchema.safeParse({ ...ok, wants: undefined }).success).toBe(false);
    expect(vastraOrderSchema.safeParse({ ...ok, wants: "yes" }).success).toBe(false);
  });

  it("refuses a name in Gujarati script, an empty name and a bad number", () => {
    expect(vastraOrderSchema.safeParse({ ...ok, name: "રમેશ પટેલ" }).success).toBe(false);
    expect(vastraOrderSchema.safeParse({ ...ok, name: "   " }).success).toBe(false);
    expect(vastraOrderSchema.safeParse({ ...ok, mobile: "9876543210" }).success).toBe(false);
    expect(vastraOrderSchema.safeParse({ ...ok, mobile: "+915876543210" }).success).toBe(false);
  });

  it("keys a person by name whatever the capitals", () => {
    expect(nameKeyOf("Ramesh Patel")).toBe(nameKeyOf("RAMESH PATEL"));
  });
});
