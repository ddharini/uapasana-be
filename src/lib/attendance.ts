import { createHmac, timingSafeEqual } from "crypto";
import { z } from "zod";

import { EVENT_DAYS, statusOf } from "./event";

/**
 * Attendance at the gate (2026-12-28): one entry pass per registered person,
 * and a count of who came on each event day.
 *
 * The QR code carries only a signed reference — `<registrationId>-<memberId>-
 * <signature>` — never the person's details. Every time the pass is shown or
 * scanned, the server reads the person's record as it is then. So a name, a
 * mandal or an arrangement changed later shows on the next scan with no
 * reprint; the printed code is fixed, what it points to is not. (Changing
 * where the QR's URL points, or rotating BETTER_AUTH_SECRET, does need a
 * reprint.)
 *
 * The signature is an HMAC under BETTER_AUTH_SECRET with its own prefix, like
 * the guest passes, so a VIP or guest token is never an entry pass.
 */

/** The days a volunteer can count people in on: the event days, nothing else. */
export const ATTENDANCE_DAYS = EVENT_DAYS;
export const attendanceDay = z.enum(ATTENDANCE_DAYS, {
  error: "Choose one of the event days",
});

/**
 * The event day a count is made on, from the server's clock in India time, or
 * null when today is not an event day. The volunteer never picks the day: a
 * scan counts on the day it happens, and on no other day.
 */
export function attendanceDayFor(now: Date = new Date()): (typeof ATTENDANCE_DAYS)[number] | null {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  return (ATTENDANCE_DAYS as readonly string[]).includes(today)
    ? (today as (typeof ATTENDANCE_DAYS)[number])
    : null;
}

/**
 * A number typed off a pass, put in the form the server stores: capitals, no
 * spaces, and the hyphen put back — "dm 0142", "DM0142" and "dm-0142" are all
 * "DM-0142". Anything else is returned as typed, so a family number ("DM-F-0524")
 * or a wrong one still reaches the lookup and is refused there.
 */
export function normaliseTypedCode(typed: string): string {
  const compact = typed.trim().toUpperCase().replace(/\s+/g, "");
  const match = /^(DM)-?(\d{4})$/.exec(compact);
  return match ? `${match[1]}-${match[2]}` : compact;
}

const signature = (registrationId: string, memberId: string, secret: string) =>
  createHmac("sha256", secret)
    .update(`attend-pass:${registrationId}:${memberId}`)
    .digest("hex")
    .slice(0, 32);

const passSecret = () => {
  const secret = process.env.BETTER_AUTH_SECRET;
  return secret && secret !== "replace-me" ? secret : null;
};

/**
 * The token a person's QR code carries, or null without a secret to sign
 * with. `memberId` is "m1a2b3c4d" for new people and "m0", "m1" for older
 * registrations, so the pattern allows any short alphanumeric id.
 */
export function entryPassToken(registrationId: string, memberId: string): string | null {
  const secret = passSecret();
  if (!secret) return null;
  return `${registrationId}-${memberId}-${signature(registrationId, memberId, secret)}`;
}

/** Who a token was signed for, or null when it was not signed here or is malformed. */
export function entryPassFromToken(
  token: string
): { registrationId: string; memberId: string } | null {
  const secret = passSecret();
  const match = /^([0-9a-f]{24})-([A-Za-z0-9]{1,16})-([0-9a-f]{32})$/.exec(token);
  if (!secret || !match) return null;
  const expected = Buffer.from(signature(match[1], match[2], secret));
  const given = Buffer.from(match[3]);
  if (!timingSafeEqual(expected, given)) return null;
  return { registrationId: match[1], memberId: match[2] };
}

/**
 * A registration whose people may be counted: not cancelled, and not dummy
 * data. A cancelled registration's passes stop working at the gate at once.
 */
export function isCountable(registration: { status: string; isSample: boolean }): boolean {
  return statusOf(registration.status) !== "cancelled" && !registration.isSample;
}

/** The person's pass, read as it is now. What the scan page is allowed to show. */
export function toEntryPassDto(
  registration: { id: string; mandal: string },
  member: { id: string; code: string | null; fullName: string }
) {
  return {
    registrationId: registration.id,
    memberId: member.id,
    code: member.code,
    name: member.fullName,
    mandal: registration.mandal,
  };
}

/** One row of the day's list. */
export function toAttendanceDto(v: {
  id: string;
  day: string;
  personCode: string | null;
  name: string;
  mandal: string;
  gender: string | null;
  scannedAt: Date;
  scannedByName: string | null;
}) {
  return {
    id: v.id,
    day: v.day,
    code: v.personCode,
    name: v.name,
    mandal: v.mandal,
    gender: v.gender,
    scannedAt: v.scannedAt.toISOString(),
    scannedByName: v.scannedByName,
  };
}

export type CountRow = { day: string; mandal: string; gender: string | null; scannedAt: Date };

export type DayCount = {
  day: string;
  /** People counted in on this day — one per person, however often they were scanned. */
  counted: number;
  male: number;
  female: number;
  /** Mandals with the most people first. */
  byMandal: { mandal: string; counted: number }[];
  lastScanAt: string | null;
};

/**
 * The count for every event day, in the order of EVENT_DAYS, including days
 * nobody has been counted on yet. Rows are counted as given: the database's
 * unique index already keeps one row per person per day.
 */
export function summariseDays(rows: CountRow[]): DayCount[] {
  return ATTENDANCE_DAYS.map(day => {
    const mine = rows.filter(r => r.day === day);
    const byMandal = new Map<string, number>();
    let male = 0;
    let female = 0;
    let last: Date | null = null;
    for (const r of mine) {
      byMandal.set(r.mandal, (byMandal.get(r.mandal) ?? 0) + 1);
      if (r.gender === "male") male++;
      if (r.gender === "female") female++;
      if (!last || r.scannedAt > last) last = r.scannedAt;
    }
    return {
      day,
      counted: mine.length,
      male,
      female,
      byMandal: [...byMandal.entries()]
        .map(([mandal, counted]) => ({ mandal, counted }))
        .sort((a, b) => b.counted - a.counted || a.mandal.localeCompare(b.mandal)),
      lastScanAt: last ? last.toISOString() : null,
    };
  });
}
