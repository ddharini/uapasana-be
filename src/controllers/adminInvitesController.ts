import { Request, Response } from "express";

import { isEmailConfigured, sendEmail } from "../lib/email";
import { adminInviteEmail } from "../lib/email-templates";
import { EVENT_NAME, roleDescription } from "../lib/event";
import {
  INVITE_TTL_DAYS,
  createInviteSchema,
  inviteState,
  inviteUrl,
  newInviteToken,
  toInviteDto,
} from "../lib/invites";
import { effectivePermissions, isEditableRole, loadRolePermissions, minimalExceptions, readExceptions } from "../lib/permissions";
import { WHATSAPP_TEMPLATES, isWhatsAppConfigured, sendWhatsAppTemplate } from "../lib/whatsapp";
import { prisma } from "../utils/db";
import { logChange, mayManage, overridesSchema } from "./accessController";

/**
 * The team: who is on it, who has been invited, and sending and revoking
 * invites. Everything here runs behind `protect` + `requireTeam` +
 * `team.view`. Inviting or revoking an admin is the Super Admin's alone; a
 * sanchalak, the Super Admin's or anyone's with `team.sanchalaks`
 * (`mayManage`).
 *
 * The other side — opening the link and accepting it — is inviteController.ts.
 */

/** Same 400 shape as registrationController, so the frontend reads both the same way. */
function validationError(res: Response, issues: { path: PropertyKey[]; message: string }[]) {
  res.status(400).json({
    success: false,
    code: "VALIDATION_ERROR",
    message: issues[0]?.message ?? "Some details are missing or invalid.",
    errors: issues.map((i) => ({ path: i.path.map(String).join("."), message: i.message })),
  });
}

/**
 * The team, Super Admin first and then oldest first, every invite still
 * waiting to be accepted, and which channels the server can deliver on — so
 * the screen can say "we send it" or "you send it" before the admin picks one.
 * `hasExceptions` marks people with their own permission exceptions.
 */
const listTeam = async (_req: Request, res: Response): Promise<void> => {
  const [members, invites, exceptions] = await Promise.all([
    prisma.user.findMany({
      where: { role: { in: ["super_admin", "admin", "sanchalak"] } },
      select: { id: true, name: true, email: true, image: true, role: true, mandal: true, createdAt: true },
      orderBy: { createdAt: "asc" },
    }),
    prisma.adminInvite.findMany({
      where: { status: "pending" },
      orderBy: { createdAt: "desc" },
    }),
    prisma.userPermissions.findMany({ select: { userId: true } }),
  ]);
  const withExceptions = new Set(exceptions.map(e => e.userId));
  const rank = (role: string) => (role === "super_admin" ? 0 : 1);
  const admins = members
    .sort((a, b) => rank(a.role) - rank(b.role))
    .map(m => ({ ...m, hasExceptions: withExceptions.has(m.id) }));

  res.status(200).json({
    success: true,
    data: {
      admins,
      invites: invites.map(toInviteDto),
      delivery: { email: isEmailConfigured(), whatsapp: isWhatsAppConfigured() },
    },
  });
};

/**
 * Creates an invite and sends it: by email through Resend, or on WhatsApp
 * through Meta's Cloud API.
 *
 * The link is returned to the admin either way. A send that fails — the
 * provider is down, not configured yet, or refuses the number — should not
 * cost the admin the invite they just made; they can still share the link
 * themselves. `sent` says whether the server delivered it, and `notSentReason`
 * why not.
 */
const createInvite = async (req: Request, res: Response): Promise<void> => {
  const parsed = createInviteSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed.error.issues);
  const input = parsed.data;
  if (!mayManage(req, res, input.role)) return;

  if (input.channel === "email") {
    const existing = await prisma.user.findUnique({
      where: { email: input.email },
      select: { role: true, mandal: true },
    });
    // An admin is never invited down to sanchalak, and nobody is invited to
    // what they already are.
    if (existing?.role === "admin" || existing?.role === "super_admin") {
      res.status(409).json({ success: false, code: "ALREADY_ADMIN", message: `${input.email} is already an admin.` });
      return;
    }
    if (existing?.role === "sanchalak" && input.role === "sanchalak" && existing.mandal === input.mandal) {
      res.status(409).json({
        success: false,
        code: "ALREADY_MEMBER",
        message: `${input.email} is already the sanchalak for ${input.mandal}.`,
      });
      return;
    }
  }
  const mandal = input.role === "sanchalak" ? input.mandal! : null;
  const roleText = roleDescription(input.role, mandal);

  // Only the newest link for an address works. Re-inviting is how an admin
  // recovers from a lost message, and the old link should die with it.
  const target = input.channel === "email" ? { email: input.email } : { mobile: input.mobile };
  // The exceptions set on the link being replaced come along, so a fresh link
  // does not quietly undo them — unless the role changed, which clears them,
  // as changing a member's role does.
  const previous = await prisma.adminInvite.findFirst({
    where: { ...target, status: "pending" },
    orderBy: { createdAt: "desc" },
    select: { role: true, exceptions: true },
  });
  const carried = previous?.role === input.role ? readExceptions(previous.exceptions) : null;
  await prisma.adminInvite.updateMany({
    where: { ...target, status: "pending" },
    data: { status: "revoked" },
  });

  const { token, tokenHash } = newInviteToken();
  const invite = await prisma.adminInvite.create({
    data: {
      tokenHash,
      channel: input.channel,
      email: input.channel === "email" ? input.email : null,
      mobile: input.channel === "mobile" ? input.mobile : null,
      name: input.name || null,
      role: input.role,
      mandal,
      ...(carried ? { exceptions: carried } : {}),
      expiresAt: new Date(Date.now() + INVITE_TTL_DAYS * 24 * 60 * 60 * 1000),
      invitedById: req.user.id,
      invitedByName: req.user.name,
    },
  });

  await logChange(req, {
    kind: "invite",
    targetName: input.name || (input.channel === "email" ? input.email : input.mobile),
    role: input.role,
    after: { role: input.role, mandal, channel: input.channel },
  });

  const url = inviteUrl(token);
  let notSentReason: "not_configured" | "failed" | undefined;

  if (input.channel === "email") {
    if (!isEmailConfigured()) {
      notSentReason = "not_configured";
    } else {
      try {
        const { subject, html } = adminInviteEmail({
          inviterName: req.user.name,
          name: input.name,
          roleText,
          url,
          expiresAt: invite.expiresAt,
        });
        await sendEmail({ to: input.email, subject, html });
      } catch (error) {
        console.error(`[Email] Admin invite to ${input.email} failed:`, error);
        notSentReason = "failed";
      }
    }
  } else {
    if (!isWhatsAppConfigured()) {
      notSentReason = "not_configured";
    } else {
      try {
        // The template's button URL is fixed as <site>/invite/{{1}} when it is
        // created in WhatsApp Manager, so only the token travels here.
        await sendWhatsAppTemplate({
          to: input.mobile,
          template: WHATSAPP_TEMPLATES.teamInvite(),
          body: [req.user.name, EVENT_NAME, roleText],
          buttonUrl: token,
          usage: { endpoint: "whatsapp:admin_invite", userId: req.user.id },
        });
      } catch (error) {
        console.error(`[WhatsApp] Admin invite to ${input.mobile} failed:`, error);
        notSentReason = "failed";
      }
    }
  }

  res.status(201).json({
    success: true,
    data: { invite: toInviteDto(invite), url, sent: !notSentReason, notSentReason },
  });
};

/** Kills a pending link. Accepted invites are history and stay as they are. */
const revokeInvite = async (req: Request, res: Response): Promise<void> => {
  const id = String(req.params.id);
  if (!/^[a-f0-9]{24}$/.test(id)) {
    res.status(404).json({ success: false, code: "NOT_FOUND", message: "No such invite" });
    return;
  }

  const invite = await prisma.adminInvite.findFirst({ where: { id, status: "pending" } });
  if (!invite) {
    res.status(404).json({ success: false, code: "NOT_FOUND", message: "No pending invite with that id" });
    return;
  }
  if (!mayManage(req, res, invite.role)) return;

  const { count } = await prisma.adminInvite.updateMany({
    where: { id, status: "pending" },
    data: { status: "revoked" },
  });
  if (count === 0) {
    res.status(404).json({ success: false, code: "NOT_FOUND", message: "No pending invite with that id" });
    return;
  }
  await logChange(req, {
    kind: "invite_revoked",
    targetName: invite.name || invite.email || invite.mobile,
    role: invite.role,
    before: { role: invite.role, mandal: invite.mandal, channel: invite.channel },
  });

  res.status(200).json({ success: true, data: { id } });
};

// ---------------------------------------------------------------------------
// Exceptions on an invite (Super Admin only)
//
// The same editor as a member's, for someone who has not accepted yet. Held on
// the invite and copied onto the account by acceptInvite (inviteController).
// ---------------------------------------------------------------------------

/** A pending, unexpired invite whose role takes exceptions — or null, with the 404/409 already sent. */
async function findOpenInvite(res: Response, id: string) {
  const invite = /^[a-f0-9]{24}$/.test(id) ? await prisma.adminInvite.findUnique({ where: { id } }) : null;
  if (!invite || inviteState(invite) !== "pending") {
    res.status(404).json({ success: false, code: "NOT_FOUND", message: "That invite is no longer waiting to be accepted." });
    return null;
  }
  if (!isEditableRole(invite.role)) {
    res.status(409).json({ success: false, code: "NOT_ALLOWED", message: "This invite's role has no exceptions." });
    return null;
  }
  return { ...invite, role: invite.role };
}

/** `GET /admin/invites/:id/permissions` — what they will get: their role's set, the exceptions, and the result. */
const getInvitePermissions = async (req: Request, res: Response): Promise<void> => {
  const invite = await findOpenInvite(res, String(req.params.id));
  if (!invite) return;
  const roleSet = await loadRolePermissions(invite.role);
  const exceptions = readExceptions(invite.exceptions);
  res.status(200).json({
    success: true,
    data: {
      role: invite.role,
      fromRole: effectivePermissions(invite.role, roleSet, null),
      grants: exceptions?.grants ?? [],
      revokes: exceptions?.revokes ?? [],
      permissions: effectivePermissions(invite.role, roleSet, exceptions),
    },
  });
};

/**
 * `PUT /admin/invites/:id/permissions` — `{ grants, revokes }`, stored
 * minimal like a member's; both empty clears them. Logged against the name
 * the invite was sent to.
 */
const setInvitePermissions = async (req: Request, res: Response): Promise<void> => {
  const parsed = overridesSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed.error.issues);
  const invite = await findOpenInvite(res, String(req.params.id));
  if (!invite) return;

  const roleSet = await loadRolePermissions(invite.role);
  const before = effectivePermissions(invite.role, roleSet, readExceptions(invite.exceptions));
  const { grants, revokes } = minimalExceptions(invite.role, roleSet, parsed.data);
  const exceptions = grants.length || revokes.length ? { grants, revokes } : null;

  // Conditional on still pending, so a save racing the acceptance cannot land
  // on an invite that has already been copied onto an account.
  const { count } = await prisma.adminInvite.updateMany({
    where: { id: invite.id, status: "pending" },
    data: { exceptions },
  });
  if (count === 0) {
    res.status(404).json({ success: false, code: "NOT_FOUND", message: "That invite is no longer waiting to be accepted." });
    return;
  }

  const permissions = effectivePermissions(invite.role, roleSet, exceptions);
  await logChange(req, {
    kind: "user_permissions",
    targetName: invite.name || invite.email || invite.mobile,
    role: invite.role,
    before: { permissions: before },
    after: { permissions, grants, revokes, invite: invite.id },
  });

  res.status(200).json({ success: true, data: { grants, revokes, permissions } });
};

export const adminInvitesController = {
  listTeam,
  createInvite,
  revokeInvite,
  getInvitePermissions,
  setInvitePermissions,
};
