import crypto from "crypto";
import type { MandalStay } from "@prisma/client";

import { prisma } from "../utils/db";
import { hashToken } from "./otp";
import { ID_DELETE_AFTER } from "./stay-ids";

/**
 * Mandal coordinators' links. A coordinator is whoever a `MandalStay` names — the person a
 * mandal's rooms at a place were handed to. One link per coordinator, not per mandal or per
 * place (the owner, 2026-12-10): a mandal can have rooms at several places, each with its own
 * coordinator, and one person may look after more than one.
 *
 * **The link is derived, not stored.** Its key is an HMAC of the coordinator's number with the
 * server secret, so the team can copy it again whenever they like, the database holds nothing
 * that opens anything (invariant 13), and there is no link to create, lose or forget to revoke.
 * The key alone grants nothing either: opening it sends a WhatsApp code to that number, and only
 * the code starts a session. What a forwarded link reveals is the coordinator's first name and
 * the last digits of their number.
 *
 * **Access follows the stays, live.** Every request re-reads which stays name this number, so
 * taking someone off as coordinator ends their access on their next tap, and giving them another
 * mandal's rooms adds it without a new link.
 */

/** How long a signed-in coordinator stays signed in, capped at the ID deletion date. */
export const COORDINATOR_SESSION_DAYS = 30;
/** `lastSeenAt` is written at most this often, not on every request. */
const SEEN_EVERY_MS = 5 * 60 * 1000;

const secret = () => process.env.BETTER_AUTH_SECRET || "dev-secret";

/** The `<key>` in `/coordinator/<key>`: 22 url-safe characters (128 bits). */
export function coordinatorKey(mobile: string) {
  return crypto
    .createHmac("sha256", secret())
    .update(`coordinator-link:${mobile}`)
    .digest("base64url")
    .slice(0, 22);
}

export const COORDINATOR_KEY = /^[A-Za-z0-9_-]{22}$/;

/** "••••• 43210": enough for the coordinator to recognise their number, not enough to call it. */
export function maskMobile(mobile: string) {
  const digits = mobile.replace(/\D/g, "");
  return `••••• ${digits.slice(-5)}`;
}

/** The name the team gave them most recently; first word only on the public page. */
const latestName = (stays: readonly MandalStay[]) =>
  [...stays].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0]?.coordinatorName ??
  "";

export type Coordinator = {
  mobile: string;
  name: string;
  stays: MandalStay[];
  mandals: string[];
};

function asCoordinator(mobile: string, stays: MandalStay[]): Coordinator | null {
  if (stays.length === 0) return null;
  return {
    mobile,
    name: latestName(stays),
    stays,
    mandals: [...new Set(stays.map(s => s.mandal))],
  };
}

export async function coordinatorByMobile(mobile: string) {
  const stays = await prisma.mandalStay.findMany({
    where: { coordinatorMobile: mobile },
    orderBy: { mandal: "asc" },
  });
  return asCoordinator(mobile, stays);
}

/**
 * The coordinator a link's key belongs to, or null. The numbers are few (one per coordinator,
 * a few dozen), so it hashes each rather than keeping a lookup table that could go stale.
 * Compared in constant time, though at 128 bits a timing leak would hardly matter.
 */
export async function coordinatorByKey(key: string) {
  if (!COORDINATOR_KEY.test(key)) return null;
  const mobiles: string[] = (
    await prisma.mandalStay.findMany({
      select: { coordinatorMobile: true },
      distinct: ["coordinatorMobile"],
    })
  ).map(s => s.coordinatorMobile);
  const wanted = Buffer.from(key);
  const mobile = mobiles.find(m => {
    const candidate = Buffer.from(coordinatorKey(m));
    return candidate.length === wanted.length && crypto.timingSafeEqual(candidate, wanted);
  });
  return mobile ? coordinatorByMobile(mobile) : null;
}

/** Starts a session for a coordinator whose code was just accepted. */
export async function startCoordinatorSession(mobile: string, now = new Date()) {
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(
    Math.min(now.getTime() + COORDINATOR_SESSION_DAYS * 86_400_000, ID_DELETE_AFTER.getTime())
  );
  await prisma.coordinatorSession.create({
    data: { mobile, tokenHash: hashToken(token), expiresAt, lastSeenAt: now },
  });
  return { token, expiresAt };
}

/**
 * The coordinator behind a session token, with their stays as they are now — or null when the
 * token is unknown or expired, or the number no longer coordinates anything.
 */
export async function coordinatorBySession(token: string, now = new Date()) {
  if (!token || token.length > 100) return null;
  const session = await prisma.coordinatorSession.findUnique({
    where: { tokenHash: hashToken(token) },
  });
  if (!session || session.expiresAt <= now) return null;
  const coordinator = await coordinatorByMobile(session.mobile);
  if (!coordinator) return null;
  if (now.getTime() - session.lastSeenAt.getTime() > SEEN_EVERY_MS) {
    // Best effort: a missed write only makes "last opened" a few minutes stale.
    await prisma.coordinatorSession
      .update({ where: { id: session.id }, data: { lastSeenAt: now } })
      .catch(() => undefined);
  }
  return { ...coordinator, sessionId: session.id };
}

export async function endCoordinatorSession(sessionId: string) {
  await prisma.coordinatorSession.delete({ where: { id: sessionId } }).catch(() => undefined);
}

/** When each coordinator last used their link, for the team's screen. */
export async function coordinatorsLastSeen(mobiles: readonly string[]) {
  if (mobiles.length === 0) return new Map<string, Date>();
  const sessions = await prisma.coordinatorSession.findMany({
    where: { mobile: { in: [...mobiles] } },
    select: { mobile: true, lastSeenAt: true },
  });
  const seen = new Map<string, Date>();
  for (const s of sessions) {
    const prev = seen.get(s.mobile);
    if (!prev || s.lastSeenAt > prev) seen.set(s.mobile, s.lastSeenAt);
  }
  return seen;
}
