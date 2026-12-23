import crypto from "crypto";

/**
 * The live report's link: `/live-report/<key>` on the frontend, sent with the
 * day's numbers instead of Excel files (owner, 2026-12-16 — a downloaded
 * workbook can be edited by mistake and then forwarded as if it were the
 * report; the link always shows the database as it is now).
 *
 * **Anyone with the link can read it — the owner's choice**, asked and given on
 * 2026-12-16 over a WhatsApp code per reader. It lists every devotee's name and
 * mobile, so the key is what protects it:
 *
 * - **Derived, not stored**, like a coordinator's link (lib/coordinators.ts): an
 *   HMAC of `live-report:<version>` with the server secret. 128 bits, so it
 *   cannot be guessed; nothing in the database opens it (invariant 13).
 * - **One link for everyone**, the same every day, so the message can keep
 *   pointing at it.
 * - **Retired by `REPORT_LINK_VERSION`**: bump it (1 → 2) and restart, and the
 *   old link answers 404 at once, every copy of it. The next day's message
 *   carries the new one. Rotating `BETTER_AUTH_SECRET` retires it too.
 *
 * No imports from the report itself: lib/daily-report.ts needs the key for the
 * message's button, and lib/report-view.ts builds what the page shows.
 */

const secret = () => process.env.BETTER_AUTH_SECRET || "dev-secret";

/** `REPORT_LINK_VERSION`, "1" when unset. Anything but letters and digits is ignored. */
export const reportLinkVersion = () =>
  (process.env.REPORT_LINK_VERSION ?? "").trim().replace(/[^A-Za-z0-9]/g, "") || "1";

/** The `<key>` in `/live-report/<key>`: 22 url-safe characters (128 bits). */
export function reportLinkKey() {
  return crypto
    .createHmac("sha256", secret())
    .update(`live-report:${reportLinkVersion()}`)
    .digest("base64url")
    .slice(0, 22);
}

/** Whether `candidate` is today's key, compared in constant time. */
export function isReportLinkKey(candidate: unknown): boolean {
  if (typeof candidate !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(candidate)) return false;
  return crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(reportLinkKey()));
}

/** The whole link, on the frontend's origin. */
export function reportLinkUrl() {
  const base = (process.env.FRONTEND_URL || "http://localhost:5173").replace(/\/+$/, "");
  return `${base}/live-report/${reportLinkKey()}`;
}

/**
 * The whole link as the team's WhatsApp message carries it: always the public
 * address, whatever FRONTEND_URL says on this machine (a laptop's is localhost).
 * `REPORT_LINK_BASE` overrides it.
 */
export function publicReportLinkUrl() {
  const base = (process.env.REPORT_LINK_BASE || "https://registration.anoopam.org").replace(/\/+$/, "");
  return `${base}/live-report/${reportLinkKey()}`;
}
