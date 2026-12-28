/**
 * Roles and permissions (2026-12-10). The first block is the one that matters
 * most: with nothing changed on the Roles & permissions screen, every role can
 * do exactly what it could when the roles were hard-coded (minus "staff",
 * which the owner removed). If a default moves, this says which.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../utils/db", () => ({ prisma: {} }));

import {
  DEFAULT_ROLE_PERMISSIONS,
  PERMISSIONS,
  PERMISSION_KEYS,
  type Permission,
  allowedFor,
  effectivePermissions,
  normalise,
} from "./permissions";

/** Who passed each gate before permissions: requireStaff / requireReviewer / IN_PERSON_ROLES / requireAdmin. */
const BEFORE: Record<Permission, ("admin" | "sanchalak")[]> = {
  "registrations.view": ["admin", "sanchalak"],
  "registrations.create": ["admin", "sanchalak"],
  "registrations.edit": ["admin", "sanchalak"],
  "registrations.status": ["admin"],
  "registrations.vouch": ["admin", "sanchalak"],
  // Added 2026-12-18 with VIP guests; there was no "before", so admins only.
  "vip.manage": ["admin"],
  // Added 2026-12-28 with Guests, the same way.
  "guests.manage": ["admin"],
  "attendance.scan": ["admin"],
  "attendance.view": ["admin"],
  // Added 2026-12-10 with the outfits form; there was no "before", so admins only.
  "vastra.view": ["admin"],
  "vastra.delete": ["admin"],
  "accommodation.view": ["admin", "sanchalak"],
  "accommodation.occupancy": ["admin", "sanchalak"],
  "accommodation.rooms": ["admin"],
  "accommodation.places": ["admin"],
  "ids.view": ["admin"],
  "reports.view": ["admin"],
  "assistant.use": ["admin"],
  "schedule.edit": ["admin"],
  "logs.view": ["admin"],
  "whatsapp.view": ["admin"],
  "messages.send": ["admin"],
  "dummy.manage": ["admin"],
  "team.view": ["admin"],
  "team.sanchalaks": ["admin"],
};

describe("the defaults reproduce the access before permissions", () => {
  it("covers every permission", () => {
    expect(Object.keys(BEFORE).sort()).toEqual([...PERMISSION_KEYS].sort());
  });

  for (const role of ["admin", "sanchalak"] as const) {
    it(role, () => {
      const now = new Set(effectivePermissions(role, null, null));
      for (const key of PERMISSION_KEYS) expect([key, now.has(key)]).toEqual([key, BEFORE[key].includes(role)]);
    });
  }

  it("the defaults are already normalised (nothing silently dropped)", () => {
    for (const role of ["admin", "sanchalak"] as const) {
      expect(normalise(role, DEFAULT_ROLE_PERMISSIONS[role])).toEqual(
        PERMISSION_KEYS.filter(k => DEFAULT_ROLE_PERMISSIONS[role].includes(k))
      );
    }
  });
});

describe("roles", () => {
  it("the Super Admin has everything, whatever is stored", () => {
    expect(effectivePermissions("super_admin", [], { grants: [], revokes: [...PERMISSION_KEYS] })).toEqual([
      ...PERMISSION_KEYS,
    ]);
  });

  it("a plain user, the removed staff role, and no role at all have nothing", () => {
    for (const role of ["user", "staff", "", null, undefined]) {
      expect(effectivePermissions(role, [...PERMISSION_KEYS], { grants: [...PERMISSION_KEYS], revokes: [] })).toEqual([]);
    }
  });

  it("a stored set replaces the defaults", () => {
    expect(effectivePermissions("admin", ["registrations.view"], null)).toEqual(["registrations.view"]);
    expect(effectivePermissions("admin", [], null)).toEqual([]);
  });
});

describe("a sanchalak is never given what is not scoped to their mandal", () => {
  const unscoped = PERMISSIONS.filter(p => !p.sanchalak).map(p => p.key);

  it("the list of unscoped permissions is what we think it is", () => {
    expect(unscoped).toEqual([
      // VIPs and guests are the whole event's, not one mandal's.
      "vip.manage",
      "guests.manage",
      // The gate is the whole event's, not one mandal's.
      "attendance.scan",
      "attendance.view",
      // Outfit answers carry no mandal (the form is Ahmedabad's alone), so
      // there is nothing to scope a sanchalak to.
      "vastra.view",
      "vastra.delete",
      "accommodation.rooms",
      "accommodation.places",
      "ids.view",
      "logs.view",
      "whatsapp.view",
      "messages.send",
      "dummy.manage",
      "team.view",
      "team.sanchalaks",
    ]);
  });

  it("not by the role's grid", () => {
    const got = effectivePermissions("sanchalak", [...PERMISSION_KEYS], null);
    for (const key of unscoped) expect(got).not.toContain(key);
  });

  it("not by a per-person grant", () => {
    const got = effectivePermissions("sanchalak", null, { grants: [...PERMISSION_KEYS], revokes: [] });
    for (const key of unscoped) expect(got).not.toContain(key);
    expect(allowedFor("sanchalak", "ids.view")).toBe(false);
  });

  it("but may be given the scoped ones", () => {
    const got = effectivePermissions("sanchalak", null, { grants: ["registrations.status", "reports.view"], revokes: [] });
    expect(got).toContain("registrations.status");
    expect(got).toContain("reports.view");
  });
});

describe("prerequisites", () => {
  it("drop what depends on a missing permission, in a chain", () => {
    // vouch needs create needs view.
    expect(normalise("admin", ["registrations.vouch", "registrations.create"])).toEqual([]);
    expect(normalise("admin", ["registrations.view", "registrations.create", "registrations.vouch"])).toEqual([
      "registrations.view",
      "registrations.create",
      "registrations.vouch",
    ]);
  });

  it("a per-person revoke of a prerequisite takes its dependants with it", () => {
    const got = effectivePermissions("sanchalak", null, { grants: [], revokes: ["registrations.view"] });
    expect(got).not.toContain("registrations.create");
    expect(got).not.toContain("registrations.vouch");
    expect(got).toContain("accommodation.view");
  });

  it("unknown keys are ignored", () => {
    expect(normalise("admin", ["nope", "accommodation.view"])).toEqual(["accommodation.view"]);
  });
});

describe("per-person exceptions", () => {
  it("add to and take from the role", () => {
    const got = effectivePermissions("admin", ["registrations.view", "accommodation.view"], {
      grants: ["reports.view"],
      revokes: ["accommodation.view"],
    });
    expect(got).toEqual(["registrations.view", "reports.view"]);
  });
});
