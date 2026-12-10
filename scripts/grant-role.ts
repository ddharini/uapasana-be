/**
 * Gives an account a role, or takes it away.
 *
 *   pnpm grant-role <email> super_admin           everything, and the only one who manages admins and permissions
 *   pnpm grant-role <email> admin                 what the Admin role is given on the Roles & permissions screen
 *   pnpm grant-role <email> sanchalak "<mandal>"  the same for the Sanchalak role, for one mandal
 *   pnpm grant-role <email> user                  back to no access
 *
 * The account has to exist first: the person signs up on the login screen,
 * sees "waiting for access", and is let in by this.
 *
 * This is the ONLY way to make or unmake the Super Admin — the app cannot —
 * and there is one at a time: granting it while someone else holds it is
 * refused until they are changed first. After that, the Super Admin invites
 * admins and sanchalaks from the app's Team screen. ("staff" was removed on
 * 2026-12-10.)
 */
import "../src/env";

import { MANDALS } from "../src/lib/event";
import { prisma } from "../src/utils/db";

const ROLES = ["user", "sanchalak", "admin", "super_admin"];

async function main() {
  const [email, role, mandal] = process.argv.slice(2);
  if (!email || !role || !ROLES.includes(role)) {
    console.error(`Usage: pnpm grant-role <email> <${ROLES.join("|")}> ["<mandal>" for sanchalak]`);
    process.exitCode = 1;
    return;
  }
  if (role === "sanchalak" && !(MANDALS as readonly string[]).includes(mandal ?? "")) {
    console.error(`A sanchalak needs one of these mandals, in quotes:\n  ${MANDALS.join("\n  ")}`);
    process.exitCode = 1;
    return;
  }

  // Print the target before writing: .env's DATABASE_URL has pointed at
  // several clusters over time (code context §2).
  const target = (process.env.DATABASE_URL ?? "").replace(/^.*@/, "").replace(/[?].*$/, "");
  console.log(`Database: ${target || "(DATABASE_URL is empty)"}`);

  const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });
  if (!user) {
    console.error(`No account for ${email}. They need to sign up on the login screen first.`);
    process.exitCode = 1;
    return;
  }

  if (role === "super_admin") {
    const other = await prisma.user.findFirst({ where: { role: "super_admin", id: { not: user.id } } });
    if (other) {
      console.error(
        `${other.name} <${other.email}> is already the Super Admin. There is one at a time: change them first.`
      );
      process.exitCode = 1;
      return;
    }
  }
  if (user.role === "super_admin" && role !== "super_admin") {
    console.warn("Warning: this leaves no Super Admin. Nobody can manage admins or permissions until one is granted.");
  }

  await prisma.user.update({
    where: { id: user.id },
    data: { role, mandal: role === "sanchalak" ? mandal : null },
  });
  if (role !== user.role) {
    // Exceptions belong to the old role; and "user" signs out everywhere, so it takes effect now.
    await prisma.userPermissions.deleteMany({ where: { userId: user.id } });
    if (role === "user") await prisma.session.deleteMany({ where: { userId: user.id } });
  }
  console.log(
    `${user.name} <${user.email}> is now "${role}"${role === "sanchalak" ? ` for ${mandal}` : ""} (was "${user.role}").`
  );
  console.log("It takes effect on their next page load.");
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
