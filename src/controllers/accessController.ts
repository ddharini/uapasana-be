import { Request, Response } from "express";
import { z } from "zod";
import type { Prisma } from "@prisma/client";

import { can } from "../middlewares/authMiddleware";
import { MANDALS } from "../lib/event";
import {
  DEFAULT_ROLE_PERMISSIONS,
  EDITABLE_ROLES,
  type EditableRole,
  effectivePermissions,
  forgetRole,
  forgetUser,
  isEditableRole,
  isPermission,
  loadRolePermissions,
  normalise,
  permissionCatalogue,
  permissionsFor,
  roleLabel,
} from "../lib/permissions";
import { prisma } from "../utils/db";

/**
 * Who may do what (2026-12-10): the caller's own access, changing a team
 * member's role or mandal, removing them, the Super Admin's permissions grid,
 * per-person exceptions, and the log of all of it.
 *
 * The hierarchy, enforced here and nowhere else:
 *
 * - Nobody changes or removes the Super Admin in the app. There is one (the
 *   owner), made by `pnpm grant-role`, and only that script can undo it.
 * - Admins are the Super Admin's alone: promoting, demoting, removing.
 * - Sanchalaks: the Super Admin, or anyone with `team.sanchalaks`.
 * - Nobody changes their own access — the classic way to lock yourself out.
 */

const isObjectId = (id: string) => /^[a-f\d]{24}$/i.test(id);

function validationError(res: Response, issues: { path: PropertyKey[]; message: string }[]) {
  res.status(400).json({
    success: false,
    code: "VALIDATION_ERROR",
    message: issues[0]?.message ?? "Some details are missing or invalid.",
    errors: issues.map(i => ({ path: i.path.map(String).join("."), message: i.message })),
  });
}

/** Never throws: a log that fails to write must not undo a change already made. */
export async function logChange(req: Request, entry: Omit<Prisma.AccessChangeUncheckedCreateInput, "byId" | "byName">) {
  try {
    await prisma.accessChange.create({ data: { ...entry, byId: req.user.id, byName: req.user.name } });
  } catch (error) {
    console.error("[Access] Could not log the change:", error);
  }
}

/** Signs someone out everywhere, so a change that takes access away takes it now. */
async function endSessions(userId: string) {
  await prisma.session.deleteMany({ where: { userId } });
}

/**
 * May the caller manage someone holding `role` (or make someone that role)?
 * Answers 403 and returns false otherwise.
 */
export function mayManage(req: Request, res: Response, role: string): boolean {
  if (role === "super_admin") {
    res.status(403).json({
      success: false,
      code: "NOT_ALLOWED",
      message: "The Super Admin can only be changed with the grant-role script.",
    });
    return false;
  }
  if (req.user.role === "super_admin") return true;
  if (role === "sanchalak" && can(req, "team.sanchalaks")) return true;
  res.status(403).json({
    success: false,
    code: role === "admin" ? "NOT_SUPER_ADMIN" : "NO_PERMISSION",
    message: role === "admin" ? "Only the Super Admin can manage admins." : "You do not have permission to manage sanchalaks.",
  });
  return false;
}

// ---------------------------------------------------------------------------
// The caller
// ---------------------------------------------------------------------------

/** `GET /users/me/access` — what the signed-in person may do; the frontend hides what they may not. */
const myAccess = (req: Request, res: Response): void => {
  const { role, mandal } = req.user;
  res.status(200).json({
    success: true,
    data: {
      role: role ?? "user",
      mandal: role === "sanchalak" ? (mandal ?? null) : null,
      label: roleLabel(role, mandal),
      permissions: [...(req.permissions ?? [])],
    },
  });
};

// ---------------------------------------------------------------------------
// One team member
// ---------------------------------------------------------------------------

const updateMemberSchema = z
  .object({
    role: z.enum(EDITABLE_ROLES).optional(),
    mandal: z.enum(MANDALS, { error: "Select a mandal" }).optional(),
  })
  .refine(v => v.role || v.mandal, { message: "Nothing to change" });

async function findMember(res: Response, id: string) {
  const user = isObjectId(id)
    ? await prisma.user.findUnique({ where: { id }, select: { id: true, name: true, role: true, mandal: true } })
    : null;
  if (!user || user.role === "user") {
    res.status(404).json({ success: false, code: "NOT_FOUND", message: "That person is not on the team." });
    return null;
  }
  return user;
}

/** `PATCH /admin/team/:id` — `{ role?, mandal? }`: make an admin a sanchalak or back, or move a sanchalak to another mandal. */
const updateMember = async (req: Request, res: Response): Promise<void> => {
  const id = String(req.params.id);
  const parsed = updateMemberSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed.error.issues);
  if (id === req.user.id) {
    res.status(403).json({ success: false, code: "NOT_ALLOWED", message: "You cannot change your own access." });
    return;
  }

  const member = await findMember(res, id);
  if (!member) return;
  const role: EditableRole = parsed.data.role ?? (member.role as EditableRole);
  // Both sides: who they are now, and what they would become.
  if (!mayManage(req, res, member.role) || !mayManage(req, res, role)) return;

  const mandal = role === "sanchalak" ? (parsed.data.mandal ?? member.mandal) : null;
  if (role === "sanchalak" && !mandal) {
    validationError(res, [{ path: ["mandal"], message: "Select the mandal they will coordinate" }]);
    return;
  }
  if (role === member.role && mandal === member.mandal) {
    res.status(200).json({ success: true, data: { id, role, mandal } });
    return;
  }

  await prisma.user.update({ where: { id }, data: { role, mandal } });
  if (role !== member.role) {
    // An exception made for an admin should not follow them into being a sanchalak.
    await prisma.userPermissions.deleteMany({ where: { userId: id } });
    forgetUser(id);
  }
  await logChange(req, {
    kind: role !== member.role ? "role" : "mandal",
    targetUserId: id,
    targetName: member.name,
    role,
    before: { role: member.role, mandal: member.mandal },
    after: { role, mandal },
  });

  res.status(200).json({ success: true, data: { id, role, mandal } });
};

/** `DELETE /admin/team/:id` — takes away all access and signs them out. Their account stays; an invite brings them back. */
const removeMember = async (req: Request, res: Response): Promise<void> => {
  const id = String(req.params.id);
  if (id === req.user.id) {
    res.status(403).json({ success: false, code: "NOT_ALLOWED", message: "You cannot remove yourself." });
    return;
  }
  const member = await findMember(res, id);
  if (!member) return;
  if (!mayManage(req, res, member.role)) return;

  await prisma.user.update({ where: { id }, data: { role: "user", mandal: null } });
  await prisma.userPermissions.deleteMany({ where: { userId: id } });
  forgetUser(id);
  await endSessions(id);
  await logChange(req, {
    kind: "removed",
    targetUserId: id,
    targetName: member.name,
    role: member.role,
    before: { role: member.role, mandal: member.mandal },
    after: { role: "user", mandal: null },
  });

  res.status(200).json({ success: true, data: { id } });
};

// ---------------------------------------------------------------------------
// The permissions grid (Super Admin only)
// ---------------------------------------------------------------------------

/** `GET /admin/permissions` — the list of permissions, and each editable role's set. */
const getPermissions = async (_req: Request, res: Response): Promise<void> => {
  const stored = await prisma.rolePermissions.findMany();
  const roles = EDITABLE_ROLES.map(role => {
    const row = stored.find(r => r.role === role);
    return {
      role,
      permissions: effectivePermissions(role, row?.permissions ?? null, null),
      defaults: [...DEFAULT_ROLE_PERMISSIONS[role]],
      isDefault: !row,
      updatedByName: row?.updatedByName ?? null,
      updatedAt: row?.updatedAt ?? null,
    };
  });
  res.status(200).json({ success: true, data: { catalogue: permissionCatalogue(), roles } });
};

const permissionListSchema = z.object({ permissions: z.array(z.string()).max(100) });

function roleParam(req: Request, res: Response): EditableRole | null {
  const role = String(req.params.role);
  if (isEditableRole(role)) return role;
  res.status(404).json({ success: false, code: "NOT_FOUND", message: "Only Admin and Sanchalak permissions can be changed." });
  return null;
}

/**
 * `PUT /admin/permissions/:role` — `{ permissions }`, the whole set. Keys the
 * role may not hold, and anything missing its prerequisite, are dropped
 * rather than refused: the answer is the set that was actually saved.
 */
const setRolePermissions = async (req: Request, res: Response): Promise<void> => {
  const role = roleParam(req, res);
  if (!role) return;
  const parsed = permissionListSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed.error.issues);

  const before = effectivePermissions(role, await loadRolePermissions(role), null);
  const permissions = normalise(role, parsed.data.permissions);
  const who = { updatedById: req.user.id, updatedByName: req.user.name };
  await prisma.rolePermissions.upsert({
    where: { role },
    create: { role, permissions, ...who },
    update: { permissions, ...who },
  });
  forgetRole(role);
  await logChange(req, { kind: "role_permissions", role, before: { permissions: before }, after: { permissions } });

  res.status(200).json({ success: true, data: { role, permissions } });
};

/** `DELETE /admin/permissions/:role` — back to the defaults. */
const resetRolePermissions = async (req: Request, res: Response): Promise<void> => {
  const role = roleParam(req, res);
  if (!role) return;
  const before = effectivePermissions(role, await loadRolePermissions(role), null);
  await prisma.rolePermissions.deleteMany({ where: { role } });
  forgetRole(role);
  const permissions = [...DEFAULT_ROLE_PERMISSIONS[role]];
  await logChange(req, {
    kind: "role_permissions",
    role,
    before: { permissions: before },
    after: { permissions, reset: true },
  });
  res.status(200).json({ success: true, data: { role, permissions } });
};

// ---------------------------------------------------------------------------
// One person's exceptions (Super Admin only)
// ---------------------------------------------------------------------------

/** `GET /admin/team/:id/permissions` — their role's set, their exceptions, and the result. */
const getMemberPermissions = async (req: Request, res: Response): Promise<void> => {
  const member = await findMember(res, String(req.params.id));
  if (!member) return;
  if (!isEditableRole(member.role)) {
    res.status(409).json({ success: false, code: "NOT_ALLOWED", message: "The Super Admin always has every permission." });
    return;
  }
  const row = await prisma.userPermissions.findUnique({ where: { userId: member.id } });
  const roleSet = effectivePermissions(member.role, await loadRolePermissions(member.role), null);
  res.status(200).json({
    success: true,
    data: {
      role: member.role,
      fromRole: roleSet,
      grants: row?.grants ?? [],
      revokes: row?.revokes ?? [],
      permissions: await permissionsFor(member),
      updatedByName: row?.updatedByName ?? null,
      updatedAt: row?.updatedAt ?? null,
    },
  });
};

const overridesSchema = z.object({
  grants: z.array(z.string()).max(100),
  revokes: z.array(z.string()).max(100),
});

/**
 * `PUT /admin/team/:id/permissions` — `{ grants, revokes }`. Stored minimal:
 * a grant the role already gives, or a revoke of something it does not, is
 * dropped, so a later change to the role's grid still reaches this person.
 * Both empty deletes the exceptions.
 */
const setMemberPermissions = async (req: Request, res: Response): Promise<void> => {
  const parsed = overridesSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed.error.issues);
  const member = await findMember(res, String(req.params.id));
  if (!member) return;
  if (!isEditableRole(member.role)) {
    res.status(409).json({ success: false, code: "NOT_ALLOWED", message: "The Super Admin always has every permission." });
    return;
  }

  const fromRole = new Set(effectivePermissions(member.role, await loadRolePermissions(member.role), null));
  const before = await permissionsFor(member);
  // Checked together with what the role already gives: a grant's prerequisite
  // usually comes from the role, not from another grant.
  const grants = normalise(member.role, [...fromRole, ...parsed.data.grants]).filter(k => !fromRole.has(k));
  // `normalise` would drop a revoke whose prerequisite is not also revoked; revokes are plain keys.
  const revokes = [...new Set(parsed.data.revokes)].filter(isPermission).filter(k => fromRole.has(k));

  if (grants.length === 0 && revokes.length === 0) {
    await prisma.userPermissions.deleteMany({ where: { userId: member.id } });
  } else {
    const who = { updatedById: req.user.id, updatedByName: req.user.name };
    await prisma.userPermissions.upsert({
      where: { userId: member.id },
      create: { userId: member.id, grants, revokes, ...who },
      update: { grants, revokes, ...who },
    });
  }
  forgetUser(member.id);
  const permissions = await permissionsFor(member);
  await logChange(req, {
    kind: "user_permissions",
    targetUserId: member.id,
    targetName: member.name,
    role: member.role,
    before: { permissions: before },
    after: { permissions, grants, revokes },
  });

  res.status(200).json({ success: true, data: { grants, revokes, permissions } });
};

// ---------------------------------------------------------------------------
// The log (Super Admin only)
// ---------------------------------------------------------------------------

/** `GET /admin/access-changes?page` — newest first, 50 a page. */
const listChanges = async (req: Request, res: Response): Promise<void> => {
  const page = Math.max(1, Number.parseInt(String(req.query.page ?? "1"), 10) || 1);
  const take = 50;
  const [items, total] = await Promise.all([
    prisma.accessChange.findMany({ orderBy: { createdAt: "desc" }, skip: (page - 1) * take, take }),
    prisma.accessChange.count(),
  ]);
  res.status(200).json({ success: true, data: { items, total, page, pageSize: take } });
};

export const accessController = {
  myAccess,
  updateMember,
  removeMember,
  getPermissions,
  setRolePermissions,
  resetRolePermissions,
  getMemberPermissions,
  setMemberPermissions,
  listChanges,
};
