import express from "express";
import { adminController } from "../controllers/adminController";
import { adminUsersController } from "../controllers/adminUsersController";
import { adminInvitesController } from "../controllers/adminInvitesController";
import { adminSampleDataController } from "../controllers/adminSampleDataController";
import { registrationChangesController } from "../controllers/registrationChangesController";
import { assistantController } from "../controllers/assistantController";
import { adminWhatsAppController } from "../controllers/adminWhatsAppController";
import { adminBroadcastsController } from "../controllers/adminBroadcastsController";
import { accessController } from "../controllers/accessController";
import { liveReportController } from "../controllers/liveReportController";
import { protect, requirePermission, requireSuperAdmin, requireTeam } from "../middlewares/authMiddleware";

export const adminRouter = express.Router();

const { getMe } = adminController;

/**
 * @openapi
 * tags:
 *   name: Admin
 *   description: Admin-only endpoints, gated by an admin role on the caller
 */

// Every route below requires a valid session AND a team role (Super Admin,
// Admin or Sanchalak), then its own permission (lib/permissions.ts). There is
// no self-serve way to acquire a role — see the comment on `User.role` in
// schema.prisma.
adminRouter.use(protect, requireTeam);

/**
 * @openapi
 * /admin/me:
 *   get:
 *     summary: The signed-in admin's own record
 *     description: >
 *       Cheap way for the admin panel to confirm the session it holds is both
 *       valid and actually admin — a 403 here means the account is signed in
 *       but not promoted, distinct from a 401 meaning not signed in at all.
 *     tags: [Admin]
 *     responses:
 *       200:
 *         description: The admin user
 *       401:
 *         description: Not signed in
 *       403:
 *         description: Signed in but not an admin
 */
adminRouter.get("/me", getMe);

/**
 * @openapi
 * tags:
 *   name: Admin Users
 *   description: Read-only user list and detail — accounts, status and activity history
 */
const { listAll: listUsers, getOne: getUser } = adminUsersController;

/**
 * @openapi
 * /admin/users:
 *   get:
 *     summary: List users, filterable and paginated
 *     tags: [Admin Users]
 *     parameters:
 *       - in: query
 *         name: q
 *         schema: { type: string }
 *         description: Matches name or email, case-insensitive
 *       - in: query
 *         name: role
 *         schema: { type: string, enum: [user, admin] }
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [active, deleted] }
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *       - in: query
 *         name: pageSize
 *         schema: { type: integer, default: 20 }
 *     responses:
 *       200:
 *         description: A page of users
 */
adminRouter.get("/users", requirePermission("team.view"), listUsers);

/**
 * @openapi
 * /admin/users/{id}:
 *   get:
 *     summary: One user's profile and account activity history
 *     tags: [Admin Users]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: The user
 *       404:
 *         description: Unknown user id (`UNKNOWN_USER`)
 */
adminRouter.get("/users/:id", requirePermission("team.view"), getUser);

/**
 * @openapi
 * tags:
 *   name: Admin Team
 *   description: Who is on the team, and inviting more people
 */
const { listTeam, createInvite, revokeInvite, getInvitePermissions, setInvitePermissions } = adminInvitesController;

/**
 * @openapi
 * /admin/team:
 *   get:
 *     summary: The team and pending invites
 *     tags: [Admin Team]
 *     responses:
 *       200:
 *         description: "`{ admins, invites, delivery }` — every team member (Super Admin first, then oldest first, each with `hasExceptions`), pending invites newest first, and whether email and WhatsApp sending are configured"
 */
adminRouter.get("/team", requirePermission("team.view"), listTeam);

/**
 * @openapi
 * /admin/invites:
 *   post:
 *     summary: Invite someone as an admin (Super Admin only) or a sanchalak, by email or mobile
 *     description: >
 *       Creates a single-use link that expires in 7 days and revokes any earlier
 *       pending link for the same address, then sends it — by email (Resend)
 *       or on WhatsApp (Meta Cloud API). The `url` is always returned so the admin can
 *       share it themselves; `sent` says whether the server delivered it and
 *       `notSentReason` (not_configured | failed) why not.
 *     tags: [Admin Team]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             oneOf:
 *               - type: object
 *                 properties:
 *                   channel: { type: string, enum: [email] }
 *                   email: { type: string }
 *                   name: { type: string }
 *               - type: object
 *                 properties:
 *                   channel: { type: string, enum: [mobile] }
 *                   mobile: { type: string, description: "E.164, e.g. +919876543210" }
 *                   name: { type: string }
 *     responses:
 *       201:
 *         description: "`{ invite, url, sent, notSentReason? }`"
 *       400:
 *         description: VALIDATION_ERROR
 *       409:
 *         description: ALREADY_ADMIN — that email already belongs to an admin
 *       403:
 *         description: NOT_SUPER_ADMIN (inviting an admin) or NO_PERMISSION (a sanchalak, without `team.sanchalaks`)
 */
adminRouter.post("/invites", requirePermission("team.view"), createInvite);

/**
 * @openapi
 * /admin/invites/{id}:
 *   delete:
 *     summary: Revoke a pending invite
 *     tags: [Admin Team]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Revoked
 *       404:
 *         description: NOT_FOUND — no pending invite with that id
 */
adminRouter.delete("/invites/:id", requirePermission("team.view"), revokeInvite);

/**
 * @openapi
 * /admin/invites/{id}/permissions:
 *   get:
 *     summary: The permissions a pending invite will give — from its role, its exceptions, and the result (Super Admin)
 *     tags: [Access]
 *     responses:
 *       200:
 *         description: "`{ role, fromRole, grants, revokes, permissions }`"
 *       403:
 *         description: NOT_SUPER_ADMIN
 *       404:
 *         description: NOT_FOUND — no such invite, or it was accepted, revoked or has expired
 *   put:
 *     summary: Set a pending invite's exceptions, applied when it is accepted (Super Admin)
 *     description: >
 *       `{ grants, revokes }`, stored minimal like a member's; both empty
 *       clears them. A fresh link to the same address for the same role keeps
 *       them. Logged.
 *     tags: [Access]
 *     responses:
 *       200:
 *         description: "`{ grants, revokes, permissions }`"
 *       403:
 *         description: NOT_SUPER_ADMIN
 *       404:
 *         description: NOT_FOUND — the invite is no longer pending
 */
adminRouter.get("/invites/:id/permissions", requireSuperAdmin, getInvitePermissions);
adminRouter.put("/invites/:id/permissions", requireSuperAdmin, setInvitePermissions);

const {
  status: sampleDataStatus,
  add: addSampleData,
  remove: removeSampleData,
} = adminSampleDataController;

/**
 * @openapi
 * /admin/sample-data:
 *   get:
 *     summary: How many dummy registrations are loaded
 *     tags: [Admin]
 *     responses:
 *       200:
 *         description: "`{ count, total }`"
 *   post:
 *     summary: Load the dummy registrations
 *     description: Adds any of the 64 samples that are missing. Real registrations are not touched.
 *     tags: [Admin]
 *     responses:
 *       201:
 *         description: "`{ added, count }`"
 *       409:
 *         description: SAMPLE_CODES_TAKEN — a real registration holds a sample code
 *   delete:
 *     summary: Remove the dummy registrations
 *     description: Deletes only registrations flagged as samples.
 *     tags: [Admin]
 *     responses:
 *       200:
 *         description: "`{ removed, count }`"
 */
adminRouter.get("/sample-data", requirePermission("dummy.manage"), sampleDataStatus);
adminRouter.post("/sample-data", requirePermission("dummy.manage"), addSampleData);
adminRouter.delete("/sample-data", requirePermission("dummy.manage"), removeSampleData);

/**
 * @openapi
 * /admin/registration-changes:
 *   get:
 *     summary: The change log — edits to registrations after they were submitted
 *     description: >
 *       Newest first, 50 a page. Each entry has who made the edit (`by`:
 *       devotee or team, with `byName`), the status at the time, and the
 *       registration's details `before` and `after`.
 *     tags: [Admin]
 *     parameters:
 *       - in: query
 *         name: by
 *         schema: { type: string, enum: [devotee, team] }
 *       - in: query
 *         name: q
 *         schema: { type: string }
 *         description: Matches the registration code or name, case-insensitive
 *       - in: query
 *         name: registration
 *         schema: { type: string }
 *         description: One registration's id
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *     responses:
 *       200:
 *         description: "`{ changes, total, page, pageSize }`"
 */
adminRouter.get("/registration-changes", requirePermission("logs.view"), registrationChangesController.list);

/**
 * @openapi
 * /admin/whatsapp/messages:
 *   get:
 *     summary: WhatsApp messages we sent, and what became of each
 *     description: >
 *       Newest first, 50 a page. Only sends Meta accepted are here; `status`
 *       moves accepted → sent → delivered → read, or to failed with Meta's
 *       `errorCode` / `errorMessage`, as the webhook reports.
 *     tags: [Admin]
 *     parameters:
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [accepted, sent, delivered, read, failed] }
 *       - in: query
 *         name: q
 *         schema: { type: string }
 *         description: Part of the number; non-digits are ignored
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *     responses:
 *       200:
 *         description: "`{ messages, total, page, pageSize }`"
 */
adminRouter.get("/whatsapp/messages", requirePermission("whatsapp.view"), adminWhatsAppController.listMessages);

/**
 * @openapi
 * /admin/whatsapp/replies:
 *   get:
 *     summary: Messages devotees sent to our WhatsApp number
 *     description: >
 *       Newest first, 50 a page, with the registration whose contact the
 *       number is when one matches. The number is not on any phone, so this is
 *       the only place replies can be read.
 *     tags: [Admin]
 *     parameters:
 *       - in: query
 *         name: q
 *         schema: { type: string }
 *         description: Part of the number; non-digits are ignored
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *     responses:
 *       200:
 *         description: "`{ replies, total, page, pageSize }`"
 */
adminRouter.get("/whatsapp/replies", requirePermission("whatsapp.view"), adminWhatsAppController.listReplies);

/**
 * @openapi
 * /admin/report-link:
 *   get:
 *     summary: The live report's link, for the team to copy
 *     description: >
 *       The one link the daily WhatsApp message carries (lib/report-link.ts).
 *       It shows every mandal, so it is behind `whatsapp.view`, which a
 *       sanchalak can never hold (invariant 8). `message` is REPORT_LINK_MESSAGE:
 *       off, both or only.
 *     tags: [Admin]
 *     responses:
 *       200:
 *         description: "`{ url, version, message }`"
 */
adminRouter.get("/report-link", requirePermission("whatsapp.view"), liveReportController.adminLink);

/**
 * @openapi
 * tags:
 *   name: Send messages
 *   description: One WhatsApp template to many registered devotees (admin only)
 */

/**
 * @openapi
 * /admin/broadcasts/templates:
 *   get:
 *     summary: Templates that can be sent from Send messages, with prices and limits
 *     description: >
 *       Approved Utility and Marketing templates whose blanks are in the body
 *       only, grouped by name with each language's body and blank count. Also
 *       `announcement` (the free-text template's name), `sources` (what can fill
 *       a blank), `priceInr` per category, `dailyLimit`, `maxRecipients`,
 *       `maxTextLength`.
 *     tags: [Send messages]
 *     responses:
 *       200: { description: The templates }
 *       502: { description: TEMPLATES_UNAVAILABLE — Meta did not answer }
 *       503: { description: WHATSAPP_NOT_CONFIGURED }
 */
adminRouter.get("/broadcasts/templates", requirePermission("messages.send"), adminBroadcastsController.templates);

/**
 * @openapi
 * /admin/broadcasts:
 *   get:
 *     summary: Past sends, newest first, 50 a page
 *     tags: [Send messages]
 *     parameters:
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *     responses:
 *       200: { description: "`{ broadcasts, total, page, pageSize }`" }
 *   post:
 *     summary: Send a template to the people picked — or, with dryRun, only count them
 *     description: >
 *       Numbers are read from the registrations on the server; dummy
 *       registrations, people without a number and repeated numbers are left
 *       out (`skipped`). Sending happens in the background, ~6 a second, and
 *       pauses after 10 failures in a row.
 *     tags: [Send messages]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [template, language, variables, picks]
 *             properties:
 *               template: { type: string }
 *               language: { type: string, example: en }
 *               variables:
 *                 type: array
 *                 description: "One per blank: `{ source: name | firstName | dmNumber | registrationNumber | mandal }` or `{ source: text, text }`"
 *               picks:
 *                 type: array
 *                 items: { type: object, properties: { registrationId: { type: string }, memberId: { type: string } } }
 *               summary: { type: string }
 *               dryRun: { type: boolean }
 *     responses:
 *       200: { description: "dryRun: `{ total, skipped, category, costInr, dailyLimit, preview, previewFor }`" }
 *       201: { description: "Started: the same, plus `id`" }
 *       400: { description: VALIDATION_ERROR, TEMPLATE_UNAVAILABLE, NO_RECIPIENTS, TOO_MANY_RECIPIENTS, MESSAGE_TOO_LONG }
 */
adminRouter.get("/broadcasts", requirePermission("messages.send"), adminBroadcastsController.list);
adminRouter.post("/broadcasts", requirePermission("messages.send"), adminBroadcastsController.create);

/**
 * @openapi
 * /admin/broadcasts/{id}:
 *   get:
 *     summary: One send, with `delivery` — counts by Meta's latest status
 *     tags: [Send messages]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: The send }
 *       404: { description: NOT_FOUND }
 */
adminRouter.get("/broadcasts/:id", requirePermission("messages.send"), adminBroadcastsController.getOne);

/**
 * @openapi
 * /admin/broadcasts/{id}/recipients:
 *   get:
 *     summary: Who a send went to, in order, 100 a page, each with where it got to
 *     tags: [Send messages]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *       - { in: query, name: status, schema: { type: string, enum: [pending, accepted, failed, delivered, read, undelivered] } }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *     responses:
 *       200: { description: "`{ recipients, total, page, pageSize }`" }
 */
adminRouter.get("/broadcasts/:id/recipients", requirePermission("messages.send"), adminBroadcastsController.recipients);

/**
 * @openapi
 * /admin/broadcasts/{id}/stop:
 *   post:
 *     summary: Stop a send; messages already sent stay sent
 *     tags: [Send messages]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: Stopped }
 * /admin/broadcasts/{id}/resume:
 *   post:
 *     summary: Carry on with a paused send
 *     tags: [Send messages]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: Sending again }
 *       409: { description: NOT_PAUSED }
 */
adminRouter.post("/broadcasts/:id/stop", requirePermission("messages.send"), adminBroadcastsController.stop);
adminRouter.post("/broadcasts/:id/resume", requirePermission("messages.send"), adminBroadcastsController.resume);

/**
 * @openapi
 * /admin/assistant:
 *   get:
 *     summary: Whether the Assistant is set up, and whether it counts dummy data
 *     tags: [Admin]
 *     responses:
 *       200:
 *         description: "`{ configured, includeDummy }`"
 *   post:
 *     summary: One turn of an Assistant chat
 *     description: >
 *       Adds what is new (`messages`: a question, or the browser's tool
 *       results with their cards) to the stored chat `chatId`, sends the whole
 *       conversation to Claude, stores and returns the reply — an answer, or
 *       `tool_use` blocks for the browser to run. Shareable cards are also kept
 *       for "Recently asked by the team". See src/lib/assistant.ts.
 *     tags: [Admin]
 *     responses:
 *       200:
 *         description: "`{ content, stopReason }`"
 *       400:
 *         description: VALIDATION_ERROR
 *       404:
 *         description: CHAT_NOT_FOUND — not the caller's, deleted or expired
 *       409:
 *         description: CHAT_TOO_LONG — start a new chat
 *       502:
 *         description: AI_FAILED — the model call failed
 *       503:
 *         description: AI_NOT_CONFIGURED — ANTHROPIC_API_KEY is not set
 */
adminRouter.get("/assistant", requirePermission("assistant.use"), assistantController.status);
adminRouter.post("/assistant", requirePermission("assistant.use"), assistantController.turn);

/**
 * @openapi
 * /admin/assistant/chats:
 *   get:
 *     summary: The caller's Assistant chats, last used first (kept 30 days)
 *     tags: [Admin]
 *     responses:
 *       200:
 *         description: "`[{ id, title, questions, updatedAt }]`"
 *   post:
 *     summary: Start an empty chat
 *     tags: [Admin]
 *     responses:
 *       201:
 *         description: "`{ id }`"
 * /admin/assistant/chats/{id}:
 *   get:
 *     summary: One of the caller's chats, for redrawing it
 *     tags: [Admin]
 *     responses:
 *       200:
 *         description: "`{ id, title, updatedAt, messages }` — text, tool calls and cards; no thinking or result rows"
 *       404:
 *         description: CHAT_NOT_FOUND
 *   delete:
 *     summary: Delete one of the caller's chats
 *     tags: [Admin]
 *     responses:
 *       200:
 *         description: Deleted (or already gone)
 * /admin/assistant/team:
 *   get:
 *     summary: Recently asked by the team — shareable cards from the last 30 days
 *     tags: [Admin]
 *     responses:
 *       200:
 *         description: "`[{ id, question, title, card, askedByName, askedAt, timesAsked }]`"
 */
adminRouter.get("/assistant/chats", requirePermission("assistant.use"), assistantController.listChats);
adminRouter.post("/assistant/chats", requirePermission("assistant.use"), assistantController.createChat);
adminRouter.get("/assistant/chats/:id", requirePermission("assistant.use"), assistantController.getChat);
adminRouter.delete("/assistant/chats/:id", requirePermission("assistant.use"), assistantController.deleteChat);
adminRouter.get("/assistant/team", requirePermission("assistant.use"), assistantController.team);

/**
 * @openapi
 * tags:
 *   name: Access
 *   description: >
 *     Roles and permissions. Admins are managed by the Super Admin only;
 *     sanchalaks also by anyone with `team.sanchalaks`. Nobody changes their
 *     own access or the Super Admin's.
 */
const {
  updateMember,
  removeMember,
  getPermissions,
  setRolePermissions,
  resetRolePermissions,
  getMemberPermissions,
  setMemberPermissions,
  listChanges,
} = accessController;

/**
 * @openapi
 * /admin/team/{id}:
 *   patch:
 *     summary: Change a team member's role or mandal
 *     description: >
 *       `{ role?: "admin" | "sanchalak", mandal? }`. Changing the role clears
 *       the person's own permission exceptions. Logged.
 *     tags: [Access]
 *     responses:
 *       200:
 *         description: "`{ id, role, mandal }`"
 *       400:
 *         description: VALIDATION_ERROR
 *       403:
 *         description: NOT_ALLOWED (yourself, or the Super Admin), NOT_SUPER_ADMIN (an admin), NO_PERMISSION
 *       404:
 *         description: NOT_FOUND — not on the team
 *   delete:
 *     summary: Remove a team member's access
 *     description: Back to no access, exceptions cleared, signed out everywhere. Logged.
 *     tags: [Access]
 *     responses:
 *       200:
 *         description: "`{ id }`"
 *       403:
 *         description: NOT_ALLOWED, NOT_SUPER_ADMIN or NO_PERMISSION
 *       404:
 *         description: NOT_FOUND
 */
adminRouter.patch("/team/:id", requirePermission("team.view"), updateMember);
adminRouter.delete("/team/:id", requirePermission("team.view"), removeMember);

/**
 * @openapi
 * /admin/team/{id}/permissions:
 *   get:
 *     summary: One person's permissions — from their role, their exceptions, and the result (Super Admin)
 *     tags: [Access]
 *     responses:
 *       200:
 *         description: "`{ role, fromRole, grants, revokes, permissions, updatedByName, updatedAt }`"
 *       403:
 *         description: NOT_SUPER_ADMIN
 *   put:
 *     summary: Set one person's exceptions (Super Admin)
 *     description: >
 *       `{ grants, revokes }`. Grants the role already gives and revokes of
 *       what it does not are dropped; both empty removes the exceptions. Logged.
 *     tags: [Access]
 *     responses:
 *       200:
 *         description: "`{ grants, revokes, permissions }`"
 *       403:
 *         description: NOT_SUPER_ADMIN
 *       409:
 *         description: NOT_ALLOWED — the Super Admin has no exceptions
 */
adminRouter.get("/team/:id/permissions", requireSuperAdmin, getMemberPermissions);
adminRouter.put("/team/:id/permissions", requireSuperAdmin, setMemberPermissions);

/**
 * @openapi
 * /admin/permissions:
 *   get:
 *     summary: Every permission, and what Admin and Sanchalak hold (Super Admin)
 *     tags: [Access]
 *     responses:
 *       200:
 *         description: "`{ catalogue, roles: [{ role, permissions, defaults, isDefault, updatedByName, updatedAt }] }`"
 *       403:
 *         description: NOT_SUPER_ADMIN
 */
adminRouter.get("/permissions", requireSuperAdmin, getPermissions);

/**
 * @openapi
 * /admin/permissions/{role}:
 *   put:
 *     summary: Set a role's permissions (Super Admin)
 *     description: >
 *       `{ permissions }`, the whole set, for "admin" or "sanchalak". Keys the
 *       role may not hold and keys missing a prerequisite are dropped; the
 *       answer is what was saved. Takes effect on everyone's next request. Logged.
 *     tags: [Access]
 *     responses:
 *       200:
 *         description: "`{ role, permissions }`"
 *       404:
 *         description: NOT_FOUND — not an editable role
 *   delete:
 *     summary: Reset a role to its default permissions (Super Admin)
 *     tags: [Access]
 *     responses:
 *       200:
 *         description: "`{ role, permissions }`"
 */
adminRouter.put("/permissions/:role", requireSuperAdmin, setRolePermissions);
adminRouter.delete("/permissions/:role", requireSuperAdmin, resetRolePermissions);

/**
 * @openapi
 * /admin/access-changes:
 *   get:
 *     summary: Who changed whose access, newest first, 50 a page (Super Admin)
 *     tags: [Access]
 *     parameters:
 *       - in: query
 *         name: page
 *         schema: { type: integer }
 *     responses:
 *       200:
 *         description: "`{ items, total, page, pageSize }`"
 */
adminRouter.get("/access-changes", requireSuperAdmin, listChanges);
