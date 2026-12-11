/**
 * Permission exceptions on a pending invite (2026-12-11, the owner's ask): the
 * Super Admin sets them before the person accepts, a fresh link for the same
 * role keeps them, a change of role drops them, and accepting copies them onto
 * the account — re-minimised against the role's grid as it is by then.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  adminInvite: { findFirst: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
  user: { findUnique: vi.fn(), update: vi.fn() },
  userPermissions: { deleteMany: vi.fn(), upsert: vi.fn() },
  accessChange: { create: vi.fn() },
  rolePermissions: { findUnique: vi.fn() },
}));
vi.mock("../utils/db", () => ({ prisma: db }));
// The middleware imports Better Auth, which these tests never reach.
vi.mock("../lib/auth", () => ({ auth: {} }));
vi.mock("../lib/whatsapp", () => ({
  WHATSAPP_TEMPLATES: {},
  isWhatsAppConfigured: () => false,
  sendWhatsAppTemplate: vi.fn(),
}));

import { hashInviteToken } from "../lib/invites";
import { forgetRole } from "../lib/permissions";
import { adminInvitesController } from "./adminInvitesController";
import { inviteController } from "./inviteController";

const ids = { me: "a".repeat(24), invite: "c".repeat(24), invitee: "d".repeat(24) };
const later = () => new Date(Date.now() + 86_400_000);

function res() {
  const r: any = { statusCode: 0, body: undefined };
  r.status = (code: number) => ((r.statusCode = code), r);
  r.json = (body: unknown) => ((r.body = body), r);
  return r;
}

const superAdmin = (extra: object = {}) =>
  ({ user: { id: ids.me, name: "Harit", role: "super_admin" }, permissions: new Set(), params: {}, body: {}, ...extra }) as any;

const invite = (extra: object = {}) => ({
  id: ids.invite,
  tokenHash: hashInviteToken("tok"),
  channel: "mobile",
  email: null,
  mobile: "+919800000000",
  name: "Neti",
  role: "sanchalak",
  mandal: "Surat",
  exceptions: null,
  status: "pending",
  expiresAt: later(),
  invitedById: ids.me,
  invitedByName: "Harit",
  createdAt: new Date(),
  ...extra,
});

beforeEach(() => {
  for (const model of Object.values(db)) for (const fn of Object.values(model)) (fn as any).mockReset();
  db.accessChange.create.mockResolvedValue({});
  db.rolePermissions.findUnique.mockResolvedValue(null);
  db.adminInvite.updateMany.mockResolvedValue({ count: 1 });
  // The role grid is cached for a few seconds; each test sets its own.
  forgetRole("sanchalak");
});

describe("setInvitePermissions", () => {
  it("stores the exceptions minimal, as a member's are", async () => {
    db.adminInvite.findUnique.mockResolvedValue(invite());
    const r = res();
    await adminInvitesController.setInvitePermissions(
      superAdmin({
        params: { id: ids.invite },
        body: { grants: ["registrations.status", "ids.view"], revokes: ["accommodation.view", "logs.view"] },
      }),
      r
    );
    expect(r.statusCode).toBe(200);
    const { where, data } = db.adminInvite.updateMany.mock.calls[0][0];
    // Only while it is still pending: a save racing the acceptance must not land.
    expect(where).toEqual({ id: ids.invite, status: "pending" });
    expect(data.exceptions).toEqual({ grants: ["registrations.status"], revokes: ["accommodation.view"] });
    expect(db.accessChange.create).toHaveBeenCalled();
  });

  it("both empty clears them", async () => {
    db.adminInvite.findUnique.mockResolvedValue(invite({ exceptions: { grants: ["registrations.status"], revokes: [] } }));
    await adminInvitesController.setInvitePermissions(
      superAdmin({ params: { id: ids.invite }, body: { grants: [], revokes: [] } }),
      res()
    );
    expect(db.adminInvite.updateMany.mock.calls[0][0].data.exceptions).toBeNull();
  });

  it("refuses an invite that is no longer waiting", async () => {
    for (const gone of [invite({ status: "accepted" }), invite({ expiresAt: new Date(Date.now() - 1000) }), null]) {
      db.adminInvite.findUnique.mockResolvedValue(gone);
      const r = res();
      await adminInvitesController.setInvitePermissions(
        superAdmin({ params: { id: ids.invite }, body: { grants: [], revokes: [] } }),
        r
      );
      expect(r.statusCode).toBe(404);
    }
    expect(db.adminInvite.updateMany).not.toHaveBeenCalled();
  });
});

describe("createInvite, sending a fresh link", () => {
  const body = { channel: "mobile", mobile: "+919800000000", name: "Neti", role: "sanchalak", mandal: "Surat" };
  const kept = { grants: ["registrations.status"], revokes: [] };

  it("keeps the exceptions of the link it replaces, for the same role", async () => {
    db.adminInvite.findFirst.mockResolvedValue({ role: "sanchalak", exceptions: kept });
    db.adminInvite.create.mockImplementation(({ data }: any) => invite(data));
    const r = res();
    await adminInvitesController.createInvite(superAdmin({ body }), r);
    expect(r.statusCode).toBe(201);
    expect(db.adminInvite.create.mock.calls[0][0].data.exceptions).toEqual(kept);
    expect(r.body.data.invite.hasExceptions).toBe(true);
  });

  it("drops them when the role changes", async () => {
    db.adminInvite.findFirst.mockResolvedValue({ role: "admin", exceptions: kept });
    db.adminInvite.create.mockImplementation(({ data }: any) => invite(data));
    await adminInvitesController.createInvite(superAdmin({ body }), res());
    expect(db.adminInvite.create.mock.calls[0][0].data.exceptions).toBeUndefined();
  });
});

describe("acceptInvite", () => {
  const invitee = (role = "user") =>
    ({ user: { id: ids.invitee, name: "Neti", email: "n@x.in", role }, params: { token: "tok" } }) as any;

  it("copies the invite's exceptions onto the account", async () => {
    db.adminInvite.findUnique.mockResolvedValue(
      invite({ exceptions: { grants: ["registrations.status"], revokes: ["accommodation.view"] } })
    );
    const r = res();
    await inviteController.acceptInvite(invitee(), r);
    expect(r.statusCode).toBe(200);
    const { where, create } = db.userPermissions.upsert.mock.calls[0][0];
    expect(where).toEqual({ userId: ids.invitee });
    expect(create).toMatchObject({ grants: ["registrations.status"], revokes: ["accommodation.view"], updatedByName: "Harit" });
    expect(db.userPermissions.deleteMany).not.toHaveBeenCalled();
  });

  it("re-minimises them: what the role has come to give since is not stored again", async () => {
    // The Sanchalak grid now includes registrations.status itself.
    db.rolePermissions.findUnique.mockResolvedValue({
      role: "sanchalak",
      permissions: ["registrations.view", "registrations.status"],
    });
    db.adminInvite.findUnique.mockResolvedValue(invite({ exceptions: { grants: ["registrations.status"], revokes: [] } }));
    await inviteController.acceptInvite(invitee(), res());
    expect(db.userPermissions.upsert).not.toHaveBeenCalled();
    // Nothing left to apply: a new role starts clean, as before.
    expect(db.userPermissions.deleteMany).toHaveBeenCalledWith({ where: { userId: ids.invitee } });
  });

  it("without exceptions, a new role still starts from the role alone", async () => {
    db.adminInvite.findUnique.mockResolvedValue(invite());
    await inviteController.acceptInvite(invitee(), res());
    expect(db.userPermissions.upsert).not.toHaveBeenCalled();
    expect(db.userPermissions.deleteMany).toHaveBeenCalledWith({ where: { userId: ids.invitee } });
  });
});
