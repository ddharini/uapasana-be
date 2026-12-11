/**
 * The hierarchy (2026-12-10, the owner's rules): the Super Admin is the
 * owner alone and the app never changes it; admins are managed by the Super
 * Admin only; sanchalaks also by anyone with `team.sanchalaks`; nobody changes
 * their own access. Removing someone signs them out.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), update: vi.fn() },
  userPermissions: { deleteMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn() },
  session: { deleteMany: vi.fn() },
  accessChange: { create: vi.fn() },
  rolePermissions: { findUnique: vi.fn() },
}));
vi.mock("../utils/db", () => ({ prisma: db }));
// The middleware imports Better Auth, which these tests never reach.
vi.mock("../lib/auth", () => ({ auth: {} }));

import { accessController, mayManage } from "./accessController";

const ids = { me: "a".repeat(24), other: "b".repeat(24) };

function res() {
  const r: any = { statusCode: 0, body: undefined };
  r.status = (code: number) => ((r.statusCode = code), r);
  r.json = (body: unknown) => ((r.body = body), r);
  return r;
}

const req = (role: string, permissions: string[] = [], extra: object = {}) =>
  ({
    user: { id: ids.me, name: "Me", role },
    permissions: new Set(permissions),
    params: {},
    body: {},
    ...extra,
  }) as any;

beforeEach(() => {
  for (const model of Object.values(db)) for (const fn of Object.values(model)) (fn as any).mockReset();
  db.accessChange.create.mockResolvedValue({});
  db.rolePermissions.findUnique.mockResolvedValue(null);
});

describe("mayManage", () => {
  it("nobody manages the Super Admin, not even the Super Admin", () => {
    const r = res();
    expect(mayManage(req("super_admin"), r, "super_admin")).toBe(false);
    expect(r.statusCode).toBe(403);
  });

  it("only the Super Admin manages admins", () => {
    expect(mayManage(req("super_admin"), res(), "admin")).toBe(true);
    const r = res();
    expect(mayManage(req("admin", ["team.view", "team.sanchalaks"]), r, "admin")).toBe(false);
    expect(r.body.code).toBe("NOT_SUPER_ADMIN");
  });

  it("sanchalaks: the Super Admin, or team.sanchalaks", () => {
    expect(mayManage(req("super_admin"), res(), "sanchalak")).toBe(true);
    expect(mayManage(req("admin", ["team.view", "team.sanchalaks"]), res(), "sanchalak")).toBe(true);
    const r = res();
    expect(mayManage(req("admin", ["team.view"]), r, "sanchalak")).toBe(false);
    expect(r.body.code).toBe("NO_PERMISSION");
  });
});

describe("updateMember", () => {
  it("refuses changing yourself", async () => {
    const r = res();
    await accessController.updateMember(req("super_admin", [], { params: { id: ids.me }, body: { role: "admin" } }), r);
    expect(r.statusCode).toBe(403);
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it("an admin with team.sanchalaks cannot make a sanchalak an admin", async () => {
    db.user.findUnique.mockResolvedValue({ id: ids.other, name: "S", role: "sanchalak", mandal: "Surat" });
    const r = res();
    await accessController.updateMember(
      req("admin", ["team.view", "team.sanchalaks"], { params: { id: ids.other }, body: { role: "admin" } }),
      r
    );
    expect(r.statusCode).toBe(403);
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it("but can move them to another mandal, and it is logged", async () => {
    db.user.findUnique.mockResolvedValue({ id: ids.other, name: "S", role: "sanchalak", mandal: "Surat" });
    const r = res();
    await accessController.updateMember(
      req("admin", ["team.view", "team.sanchalaks"], { params: { id: ids.other }, body: { mandal: "Baroda" } }),
      r
    );
    expect(r.statusCode).toBe(200);
    expect(db.user.update).toHaveBeenCalledWith({ where: { id: ids.other }, data: { role: "sanchalak", mandal: "Baroda" } });
    expect(db.userPermissions.deleteMany).not.toHaveBeenCalled();
    expect(db.accessChange.create.mock.calls[0][0].data.kind).toBe("mandal");
  });

  it("the Super Admin making an admin a sanchalak needs a mandal, and clears their exceptions", async () => {
    db.user.findUnique.mockResolvedValue({ id: ids.other, name: "A", role: "admin", mandal: null });
    const missing = res();
    await accessController.updateMember(req("super_admin", [], { params: { id: ids.other }, body: { role: "sanchalak" } }), missing);
    expect(missing.statusCode).toBe(400);

    const r = res();
    await accessController.updateMember(
      req("super_admin", [], { params: { id: ids.other }, body: { role: "sanchalak", mandal: "Baroda" } }),
      r
    );
    expect(r.statusCode).toBe(200);
    expect(db.userPermissions.deleteMany).toHaveBeenCalledWith({ where: { userId: ids.other } });
  });

  it("the Super Admin's account cannot be changed in the app", async () => {
    db.user.findUnique.mockResolvedValue({ id: ids.other, name: "Owner", role: "super_admin", mandal: null });
    const r = res();
    await accessController.updateMember(req("super_admin", [], { params: { id: ids.other }, body: { role: "admin" } }), r);
    expect(r.statusCode).toBe(403);
  });
});

describe("removeMember", () => {
  it("takes the role away and signs them out", async () => {
    db.user.findUnique.mockResolvedValue({ id: ids.other, name: "A", role: "admin", mandal: null });
    const r = res();
    await accessController.removeMember(req("super_admin", [], { params: { id: ids.other } }), r);
    expect(r.statusCode).toBe(200);
    expect(db.user.update).toHaveBeenCalledWith({ where: { id: ids.other }, data: { role: "user", mandal: null } });
    expect(db.session.deleteMany).toHaveBeenCalledWith({ where: { userId: ids.other } });
    expect(db.accessChange.create.mock.calls[0][0].data.kind).toBe("removed");
  });

  it("an admin cannot remove another admin", async () => {
    db.user.findUnique.mockResolvedValue({ id: ids.other, name: "A", role: "admin", mandal: null });
    const r = res();
    await accessController.removeMember(req("admin", ["team.view", "team.sanchalaks"], { params: { id: ids.other } }), r);
    expect(r.statusCode).toBe(403);
    expect(db.session.deleteMany).not.toHaveBeenCalled();
  });

  it("someone with no role is not on the team", async () => {
    db.user.findUnique.mockResolvedValue({ id: ids.other, name: "U", role: "user", mandal: null });
    const r = res();
    await accessController.removeMember(req("super_admin", [], { params: { id: ids.other } }), r);
    expect(r.statusCode).toBe(404);
  });
});

describe("setMemberPermissions", () => {
  it("a grant whose prerequisite comes from the role is kept; unscoped ones are not", async () => {
    db.user.findUnique.mockResolvedValue({ id: ids.other, name: "S", role: "sanchalak", mandal: "Surat" });
    db.userPermissions.findUnique.mockResolvedValue(null);
    const r = res();
    await accessController.setMemberPermissions(
      req("super_admin", [], {
        params: { id: ids.other },
        body: { grants: ["registrations.status", "ids.view"], revokes: ["accommodation.view", "logs.view"] },
      }),
      r
    );
    expect(r.statusCode).toBe(200);
    const saved = db.userPermissions.upsert.mock.calls[0][0].create;
    expect(saved.grants).toEqual(["registrations.status"]);
    // A revoke of something the role does not give is meaningless and dropped.
    expect(saved.revokes).toEqual(["accommodation.view"]);
  });
});
