import { prisma } from "../utils/db";

/**
 * Roles and permissions (2026-12-10).
 *
 * Two separate questions, answered in two separate places:
 *
 * - **What may this person do?** A permission key below. Each role has a set,
 *   which the Super Admin edits on the Roles & permissions screen; one person
 *   may also have exceptions (grants and revokes) on top of their role.
 * - **Which rows may they see?** Not a permission. A sanchalak sees their own
 *   mandal's rows and nothing else, always — `registrationScope`
 *   in authMiddleware.ts, tied to the role. A checkbox must never
 *   be able to widen that, so a permission whose endpoint is not scoped by
 *   mandal is simply not offered to a sanchalak (`sanchalak: false`).
 *
 * The defaults reproduce, exactly, what each role could do when the roles
 * were hard-coded, so switching to this changed nobody's access.
 */

/** Roles that are part of the team. "user" is everyone else: signed up, no access. */
export const TEAM_ROLES = ["super_admin", "admin", "sanchalak"] as const;
export type TeamRole = (typeof TEAM_ROLES)[number];

/** The roles whose permissions are edited on the grid. The Super Admin's are fixed: everything. */
export const EDITABLE_ROLES = ["admin", "sanchalak"] as const;
export type EditableRole = (typeof EDITABLE_ROLES)[number];

export function isTeamRole(role: unknown): role is TeamRole {
  return typeof role === "string" && (TEAM_ROLES as readonly string[]).includes(role);
}

export function isEditableRole(role: unknown): role is EditableRole {
  return typeof role === "string" && (EDITABLE_ROLES as readonly string[]).includes(role);
}

type PermissionDef = {
  key: string;
  area: string;
  label: string;
  hint?: string;
  /** Shown with a warning on the screen: personal data, or spends money. */
  sensitive?: boolean;
  /** May a sanchalak be given this at all? Only where the endpoint is scoped to their mandal. */
  sanchalak: boolean;
  /** Meaningless without these — dropped from the effective set when they are missing. */
  requires?: string[];
};

/**
 * Every permission, in the order the screen shows them. Add one here, gate
 * its route with `requirePermission`, and mirror the key in the frontend's
 * `lib/access.ts` (`Permission`).
 */
export const PERMISSIONS = [
  // The desk
  {
    key: "registrations.view",
    area: "Registrations",
    label: "See devotees and the overview",
    hint: "Includes the CSV and PDF exports.",
    sanchalak: true,
  },
  { key: "registrations.create", area: "Registrations", label: "Register devotees", sanchalak: true, requires: ["registrations.view"] },
  { key: "registrations.edit", area: "Registrations", label: "Edit registrations", sanchalak: true, requires: ["registrations.view"] },
  {
    key: "registrations.status",
    area: "Registrations",
    label: "Check in, cancel and restore",
    sanchalak: true,
    requires: ["registrations.view"],
  },
  {
    key: "registrations.vouch",
    area: "Registrations",
    label: "Verify a number in person (no OTP)",
    sanchalak: true,
    requires: ["registrations.create"],
  },


  {
    key: "vip.manage",
    area: "VIP guests",
    label: "Add VIP guests and print their passes",
    hint: "A VIP is a name and a phone number, numbered VIP-001, with a red pass and a QR code.",
    // Not scoped by mandal: a VIP is the whole event's guest.
    sanchalak: false,
  },
  {
    key: "guests.manage",
    area: "Guests",
    label: "Add guests and print their passes",
    hint: "A guest is a name and a phone number, numbered GUEST-001, with a blue pass and a QR code.",
    // Not scoped by mandal, like VIPs.
    sanchalak: false,
  },

  {
    key: "attendance.scan",
    area: "Attendance",
    label: "Scan entry passes at the gate and count people in",
    hint: "Also undoes a mistaken count. A scanner needs an account with this permission.",
    // Counting is not mandal-scoped: the gate is for the whole event.
    sanchalak: false,
  },
  {
    key: "attendance.view",
    area: "Attendance",
    label: "See the count of people per day",
    sanchalak: false,
  },

  {
    key: "vastra.view",
    area: "Outfits (Ahmedabad)",
    label: "See who wants the Dashabdi outfits tailored",
    hint: "Names and mobile numbers, with the CSV.",
    sanchalak: false,
  },
  {
    key: "vastra.delete",
    area: "Outfits (Ahmedabad)",
    label: "Remove an outfit answer",
    sanchalak: false,
    requires: ["vastra.view"],
  },

  { key: "accommodation.view", area: "Accommodation", label: "See accommodation", sanchalak: true },
  {
    key: "accommodation.occupancy",
    area: "Accommodation",
    label: "Update how many are in each room",
    sanchalak: true,
    requires: ["accommodation.view"],
  },
  {
    key: "accommodation.rooms",
    area: "Accommodation",
    label: "Give rooms to mandals and take them back",
    hint: "Also sees and copies the coordinators' links.",
    sanchalak: false,
    requires: ["accommodation.view"],
  },
  {
    key: "accommodation.places",
    area: "Accommodation",
    label: "Add and edit places and rooms",
    sanchalak: false,
    requires: ["accommodation.view"],
  },
  {
    key: "ids.view",
    area: "Accommodation",
    label: "Open devotees' ID documents",
    sensitive: true,
    sanchalak: false,
    requires: ["registrations.view"],
  },

  {
    key: "reports.view",
    area: "Tools",
    label: "Reports",
    hint: "A sanchalak's reports cover their own mandal only.",
    sanchalak: true,
    requires: ["registrations.view"],
  },
  {
    key: "assistant.use",
    area: "Tools",
    label: "AI Assistant",
    hint: "Each question costs a little.",
    sensitive: true,
    sanchalak: true,
    requires: ["registrations.view"],
  },
  { key: "schedule.edit", area: "Tools", label: "Edit and publish the events schedule", sanchalak: true },
  { key: "logs.view", area: "Tools", label: "Change log of registrations", sanchalak: false },
  { key: "whatsapp.view", area: "WhatsApp", label: "WhatsApp messages and replies", sanchalak: false },
  {
    key: "messages.send",
    area: "WhatsApp",
    label: "Send WhatsApp messages to devotees",
    hint: "Every message is paid for.",
    sensitive: true,
    sanchalak: false,
  },
  { key: "dummy.manage", area: "Tools", label: "Add and remove dummy data", sanchalak: false },

  { key: "team.view", area: "Team", label: "See the team", sanchalak: false },
  {
    key: "team.sanchalaks",
    area: "Team",
    label: "Invite, move and remove sanchalaks",
    sanchalak: false,
    requires: ["team.view"],
  },
] as const satisfies readonly PermissionDef[];

export type Permission = (typeof PERMISSIONS)[number]["key"];

export const PERMISSION_KEYS: readonly Permission[] = PERMISSIONS.map(p => p.key);

const DEF = new Map<string, PermissionDef>(PERMISSIONS.map(p => [p.key, p]));

export function isPermission(key: unknown): key is Permission {
  return typeof key === "string" && DEF.has(key);
}

/** Whether a role may hold this permission at all. */
export function allowedFor(role: string, key: Permission): boolean {
  if (role === "super_admin" || role === "admin") return true;
  if (role === "sanchalak") return DEF.get(key)!.sanchalak;
  return false;
}

/**
 * What each role could do before permissions existed, and what it gets until
 * the Super Admin changes it. Admin: everything on the grid (inviting admins
 * and editing permissions were never on it — they are the Super Admin's).
 * Sanchalak: the desk for their own mandal, minus status changes, plus vouching for a number in person.
 */
export const DEFAULT_ROLE_PERMISSIONS: Record<EditableRole, readonly Permission[]> = {
  admin: PERMISSION_KEYS,
  sanchalak: [
    "registrations.view",
    "registrations.create",
    "registrations.edit",
    "registrations.vouch",
    "accommodation.view",
    "accommodation.occupancy",
  ],
};

/**
 * Cleans a set: unknown keys out, keys the role may not hold out, and anything
 * whose prerequisite is missing out — repeatedly, since removing one can strand
 * another (vouch needs create needs view).
 */
export function normalise(role: string, keys: Iterable<string>): Permission[] {
  const set = new Set<Permission>();
  for (const key of keys) if (isPermission(key) && allowedFor(role, key)) set.add(key);
  let changed = true;
  while (changed) {
    changed = false;
    for (const key of [...set]) {
      const needs = DEF.get(key)!.requires ?? [];
      if (needs.some(n => !set.has(n as Permission))) {
        set.delete(key);
        changed = true;
      }
    }
  }
  return PERMISSION_KEYS.filter(k => set.has(k));
}

/** A role's set plus one person's exceptions. Pure, so the rules can be tested without a database. */
export function effectivePermissions(
  role: string | null | undefined,
  roleSet: readonly string[] | null,
  overrides?: { grants: readonly string[]; revokes: readonly string[] } | null
): Permission[] {
  if (role === "super_admin") return [...PERMISSION_KEYS];
  if (!isEditableRole(role)) return [];
  const base = new Set<string>(roleSet ?? DEFAULT_ROLE_PERMISSIONS[role]);
  for (const key of overrides?.grants ?? []) base.add(key);
  for (const key of overrides?.revokes ?? []) base.delete(key);
  return normalise(role, base);
}

/**
 * One person's exceptions, stored minimal: a grant the role already gives, or
 * a revoke of something it does not, is dropped, so a later change to the
 * role's grid still reaches them. Used for a team member and for a pending
 * invite alike, and again when an invite is accepted — the grid may have
 * moved since the invite was made.
 */
export function minimalExceptions(
  role: EditableRole,
  roleSet: readonly string[] | null,
  wanted: { grants: readonly string[]; revokes: readonly string[] }
): { grants: Permission[]; revokes: Permission[] } {
  const fromRole = new Set<string>(effectivePermissions(role, roleSet, null));
  // Checked together with what the role already gives: a grant's prerequisite
  // usually comes from the role, not from another grant.
  const grants = normalise(role, [...fromRole, ...wanted.grants]).filter(k => !fromRole.has(k));
  // `normalise` would drop a revoke whose prerequisite is not also revoked; revokes are plain keys.
  const revokes = [...new Set(wanted.revokes)].filter(isPermission).filter(k => fromRole.has(k));
  return { grants, revokes };
}

/** An invite's stored exceptions (`AdminInvite.exceptions`, JSON), read defensively; null when there are none. */
export function readExceptions(value: unknown): { grants: string[]; revokes: string[] } | null {
  if (!value || typeof value !== "object") return null;
  const { grants, revokes } = value as { grants?: unknown; revokes?: unknown };
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((k): k is string => typeof k === "string") : []);
  const out = { grants: list(grants), revokes: list(revokes) };
  return out.grants.length || out.revokes.length ? out : null;
}

// ---------------------------------------------------------------------------
// Loading, with a short cache
//
// Every signed-in request needs the caller's permissions, and they change a
// handful of times in the whole event. Both reads are cached for a few seconds
// and dropped the moment this process writes them; the TTL is only there for a
// second API process, should there ever be one.
// ---------------------------------------------------------------------------

const TTL_MS = 15_000;
type Cached<T> = { value: T; at: number };
const roleCache = new Map<string, Cached<string[] | null>>();
const userCache = new Map<string, Cached<{ grants: string[]; revokes: string[] } | null>>();

const fresh = <T>(entry: Cached<T> | undefined): entry is Cached<T> =>
  !!entry && Date.now() - entry.at < TTL_MS;

/** The stored set for a role, or null when the Super Admin never changed it (the defaults apply). */
export async function loadRolePermissions(role: EditableRole): Promise<string[] | null> {
  const hit = roleCache.get(role);
  if (fresh(hit)) return hit.value;
  const row = await prisma.rolePermissions.findUnique({ where: { role } });
  const value = row ? row.permissions : null;
  roleCache.set(role, { value, at: Date.now() });
  return value;
}

export async function loadUserOverrides(userId: string) {
  const hit = userCache.get(userId);
  if (fresh(hit)) return hit.value;
  const row = await prisma.userPermissions.findUnique({ where: { userId } });
  const value = row ? { grants: row.grants, revokes: row.revokes } : null;
  userCache.set(userId, { value, at: Date.now() });
  return value;
}

export function forgetRole(role: string) {
  roleCache.delete(role);
}

export function forgetUser(userId: string) {
  userCache.delete(userId);
}

/** Everything this user may do right now. A "user" (no role) may do nothing. */
export async function permissionsFor(
  user: { id?: string; role?: string | null } | null | undefined
): Promise<Permission[]> {
  const role = user?.role;
  if (role === "super_admin") return [...PERMISSION_KEYS];
  if (!isEditableRole(role) || !user?.id) return [];
  const [roleSet, overrides] = await Promise.all([loadRolePermissions(role), loadUserOverrides(user.id)]);
  return effectivePermissions(role, roleSet, overrides);
}

/** The list the screen draws, without the internal fields. */
export function permissionCatalogue() {
  return PERMISSIONS.map(p => ({
    key: p.key,
    area: p.area,
    label: p.label,
    hint: "hint" in p ? p.hint : undefined,
    sensitive: "sensitive" in p ? p.sensitive : false,
    sanchalak: p.sanchalak,
    requires: "requires" in p ? [...p.requires] : [],
  }));
}

/** "Super Admin", "Admin", "Sanchalak · Surat". */
export function roleLabel(role: string | null | undefined, mandal?: string | null) {
  if (role === "super_admin") return "Super Admin";
  if (role === "admin") return "Admin";
  if (role === "sanchalak") return mandal ? `Sanchalak · ${mandal}` : "Sanchalak";
  return "No access";
}
