import { Request, Response, NextFunction } from "express";
import { auth } from "../lib/auth";
import { type Permission, isTeamRole, permissionsFor } from "../lib/permissions";

declare global {
  namespace Express {
    interface Request {
      user?: any;
      /**
       * What `req.user` may do, worked out once per request by `protect` /
       * `optionalSession` (lib/permissions.ts). Empty when signed out.
       */
      permissions?: ReadonlySet<Permission>;
    }
  }
}

async function attach(req: Request, user: any) {
  req.user = user;
  req.permissions = new Set(await permissionsFor(user));
}

export const protect = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const session = await auth.api.getSession({
      headers: req.headers as any,
    });

    if (!session) {
      res.status(401).json({ success: false, message: "Not authorized to access this route" });
      return;
    }

    await attach(req, session.user);
    next();
  } catch (error) {
    console.error("Auth Middleware Error:", error);
    res.status(401).json({ success: false, message: "Not authorized to access this route" });
  }
};

/**
 * Attaches `req.user` when a session exists, and carries on either way.
 *
 * For the public endpoints (registering, walk-in guests) that a devotee uses
 * signed out and the team uses signed in: what the caller may do decides the
 * entry's `source` and whether the public caps apply.
 */
export const optionalSession = async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
  try {
    const session = await auth.api.getSession({ headers: req.headers as any });
    if (session) await attach(req, session.user);
  } catch {
    // An unreadable session is treated as no session; the route is public.
  }
  next();
};

/** May the caller do this? Reads what `protect` / `optionalSession` worked out. */
export function can(req: Request, permission: Permission): boolean {
  return req.permissions?.has(permission) ?? false;
}

/**
 * The first gate on every team route: Super Admin, Admin or Sanchalak. Must
 * run after `protect`.
 *
 * Registrations hold devotees' names, ages and mobile numbers, so being signed
 * in is not enough: anyone can create an account from the login screen. A new
 * account is "user" and is refused here until it is given a role — by an
 * invite, or `pnpm grant-role`. Each route then asks for its own permission.
 */
export const requireTeam = (req: Request, res: Response, next: NextFunction): void => {
  if (!isTeamRole(req.user?.role)) {
    res.status(403).json({
      success: false,
      code: "NOT_STAFF",
      message: "Your account does not have access to registrations yet.",
    });
    return;
  }
  next();
};

/**
 * Gates one action. Must run after `protect`. Answers 403 NO_PERMISSION,
 * naming the permission, so the screen can say what is missing.
 */
export function requirePermission(permission: Permission) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!can(req, permission)) {
      res.status(403).json({
        success: false,
        code: "NO_PERMISSION",
        permission,
        message: "You do not have permission to do this. Ask the Super Admin if you need it.",
      });
      return;
    }
    next();
  };
}

/**
 * Only the Super Admin: the permissions grid, per-person exceptions, and
 * everything about Admins. Not a permission, on purpose — nothing on the grid
 * can hand these out.
 */
export const requireSuperAdmin = (req: Request, res: Response, next: NextFunction): void => {
  if (req.user?.role !== "super_admin") {
    res.status(403).json({ success: false, code: "NOT_SUPER_ADMIN", message: "Only the Super Admin can do this." });
    return;
  }
  next();
};

/**
 * The registrations a signed-in team member may see and change, as a Prisma
 * filter: everything for admins, one mandal for a sanchalak. A sanchalak with
 * no mandal set sees nothing rather than everything.
 *
 * Tied to the role, not to a permission: no checkbox may widen it.
 */
export function registrationScope(user: { role?: string; mandal?: string | null } | undefined) {
  if (user?.role !== "sanchalak") return {};
  return { mandal: user.mandal ?? "\u0000no-mandal" };
}
