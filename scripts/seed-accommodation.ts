/**
 * Adds the confirmed guest houses and hotels from the accommodation sheet
 * ("hotels - latest data.xlsx", the "Accommodation Costs" tab, as of
 * 2026-12-22). The sheet's "Identified as stand by" places are left out.
 *
 *   pnpm seed:accommodation    adds the places not already there (by name),
 *                              and brings the ones that are up to the sheet
 *
 * The sheet gives each place's number of rooms and the most people it takes,
 * not the rooms themselves. So the rooms here are made up to match those
 * totals — numbered 1 to N, beds spread as evenly as they go, about 40% family
 * rooms and the rest split between gents and ladies, all on the 1st floor until
 * someone says which are on the ground floor.
 * A place already in the database keeps every room it has (mandal stays and
 * allotments point at them); only the missing rooms are added after them, and
 * its map link is set from the sheet. The exception is a place whose rooms are
 * still the made-up ones and whose totals the sheet has since changed: its
 * rooms are remade to the new totals, unless a mandal stay or allotment already
 * uses it, in which case it is left alone and the script says so.
 * Admins correct them from the place's Edit screen once the places send
 * their real room lists.
 */
import "../src/env";

import { withRoomIds } from "../src/lib/accommodation";
import { prisma } from "../src/utils/db";

type Seed = {
  name: string;
  /** Names it was saved under before, from the older sheet. */
  formerNames?: string[];
  kind: "guest_house" | "hotel";
  address: string;
  area: string;
  mapUrl: string;
  rooms: number;
  beds: number;
  /** A dormitory: every room is "general" (anyone, beds only), not gents/ladies/family. */
  dorm?: boolean;
  /** Kept in the place's notes. */
  remark?: string;
};

const PLACES: Seed[] = [
  { name: "Guj University Guest House", kind: "guest_house", address: "University Campus, Navrangpura", area: "Navrangpura", mapUrl: "https://maps.app.goo.gl/aezxTgHpgMzWwtor8", rooms: 40, beds: 160 },
  { name: "Sahakar Bhavan", formerNames: ["Sahkar Bhavan"], kind: "guest_house", address: "Ankur Char Rasta, Naranpura", area: "Naranpura", mapUrl: "https://maps.app.goo.gl/Qcp1Ub8npT6TAmFs9", rooms: 12, beds: 60 },
  { name: "Swaminarayan Gurukul - Memnagar", formerNames: ["Gurukul – Memnagar"], kind: "guest_house", address: "Memnagar", area: "Memnagar", mapUrl: "https://maps.app.goo.gl/jx7Ke1Mgae3M6Jsu6", rooms: 40, beds: 100 },
  { name: "Hotel Page One (NRI)", kind: "hotel", address: "Sandesh Press Road, Lad Society", area: "Lad Society", mapUrl: "https://maps.app.goo.gl/XCHke1jhesDxLcKU9", rooms: 15, beds: 30 },
  { name: "Hotel Treat-O-Tel (NRI)", kind: "hotel", address: "Sterling Hospital Lane, Memnagar", area: "Memnagar", mapUrl: "https://maps.app.goo.gl/VreoQrubWdCA6y426", rooms: 30, beds: 75 },
  { name: "Hotel S N Blu", kind: "hotel", address: "Near SAL Hospital, Thaltej", area: "Thaltej", mapUrl: "https://maps.app.goo.gl/pA8yqiMdYuK6LUMJ7", rooms: 25, beds: 70 },
  { name: "Hotel Pragati Grand", kind: "hotel", address: "Near Zydus Hospital, Thaltej", area: "S G Highway", mapUrl: "https://maps.app.goo.gl/jhihZWwom7oLirLX7", rooms: 40, beds: 100, remark: "Booked for 30/01 – 31/01 only." },
  { name: "Hotel Maruti", kind: "hotel", address: "Madalpur, Paldi", area: "Paldi", mapUrl: "https://maps.app.goo.gl/5f7HABNqtYYEX9PSA", rooms: 25, beds: 75, remark: "Available 30/01 – 01/02 only (nights of 30 and 31 Jan; not the night of 29 Jan)." },
  { name: "Hotel Vice President", formerNames: ["Hotel Vise President"], kind: "hotel", address: "Times of India, Ashram Road", area: "Navrangpura", mapUrl: "https://maps.app.goo.gl/Cbo9igSJYDzD1ofP9", rooms: 25, beds: 60 },
  { name: "Hotel Shital Inn", kind: "hotel", address: "Vastrapur Fountain, Vastrapur", area: "Vastrapur", mapUrl: "https://maps.app.goo.gl/6FPPBoART3Emrpva7", rooms: 25, beds: 50 },
  { name: "Hotel Pragati PG", kind: "hotel", address: "Hindu Colony", area: "Navrangpura", mapUrl: "https://maps.app.goo.gl/e7s2gBjiTTqed4ZQ8", rooms: 15, beds: 45 },
  { name: "Trinandir Utara Vyavastha - DORM", kind: "hotel", address: "Adalaj", area: "Adalaj", mapUrl: "https://maps.app.goo.gl/ZAxk85rvRUbDzNMbA", rooms: 22, beds: 152, dorm: true },
];

/** `count` rooms holding `beds` between them, the bigger rooms first, numbered from `first`. */
function rooms(count: number, beds: number, first = 1, dorm = false) {
  const base = Math.floor(beds / count);
  const bigger = beds % count;
  const family = Math.round(count * 0.4);
  const gents = Math.round((count - family) / 2);
  const kind = (index: number): "family" | "gents" | "ladies" | "general" =>
    dorm ? "general" : index < family ? "family" : index < family + gents ? "gents" : "ladies";
  return Array.from({ length: count }, (_, index) => ({
    label: String(first + index),
    beds: base + (index < bigger ? 1 : 0),
    extraBeds: 0,
    kind: kind(index),
    floor: 1,
  }));
}

const placeholderNote = (seed: Seed) =>
  [seed.remark, `Rooms are placeholders made from the sheet's totals (${seed.rooms} rooms, ${seed.beds} people). Replace them with the real room list.`]
    .filter(Boolean)
    .join(" ");

async function main() {
  // Atlas's multi-host form (mongodb://a,b,c/db) is not a valid URL, so take the host list by hand.
  const target = (process.env.DATABASE_URL ?? "").match(/@([^/]+)\/([^?]+)/);
  console.log(`Writing to ${target?.[1].split(",")[0] ?? "(no DATABASE_URL)"}, db ${target?.[2] ?? "?"}`);

  const last = await prisma.accommodationPlace.findFirst({ orderBy: { sortOrder: "desc" } });
  let order = last?.sortOrder ?? 0;

  for (const seed of PLACES) {
    const existing = await prisma.accommodationPlace.findFirst({
      where: { name: { in: [seed.name, ...(seed.formerNames ?? [])] } },
    });

    if (!existing) {
      await prisma.accommodationPlace.create({
        data: {
          name: seed.name,
          kind: seed.kind,
          address: seed.address,
          area: seed.area,
          mapUrl: seed.mapUrl,
          notes: placeholderNote(seed),
          sortOrder: ++order,
          rooms: withRoomIds(rooms(seed.rooms, seed.beds, 1, seed.dorm)),
        },
      });
      console.log(`${seed.name}: added, ${seed.rooms} rooms, ${seed.beds} beds.`);
      continue;
    }

    const haveBeds = existing.rooms.reduce((sum, room) => sum + room.beds, 0);
    // The notes start with the place's own remark, when it has one, so look for the placeholder sentence anywhere.
    const placeholder = !existing.notes || existing.notes.includes("Rooms are placeholders");

    // The sheet changed a placeholder place's totals. Its rooms are still made
    // up, so they can be remade to the new totals — but only while no mandal
    // stay or allotment points at them, since those keep room ids.
    if (placeholder && (existing.rooms.length !== seed.rooms || haveBeds !== seed.beds)) {
      const inUse =
        (await prisma.mandalStay.count({ where: { placeId: existing.id } })) +
        (await prisma.roomAllotment.count({ where: { placeId: existing.id } }));
      if (!inUse) {
        await prisma.accommodationPlace.update({
          where: { id: existing.id },
          data: {
            name: seed.name,
            kind: seed.kind,
            address: seed.address,
            area: seed.area,
            mapUrl: seed.mapUrl,
            notes: placeholderNote(seed),
            rooms: withRoomIds(rooms(seed.rooms, seed.beds, 1, seed.dorm)),
            version: { increment: 1 },
          },
        });
        console.log(
          `${seed.name}: remade its placeholder rooms to ${seed.rooms} rooms, ${seed.beds} beds (was ${existing.rooms.length} rooms, ${haveBeds} beds).`
        );
        continue;
      }
      console.log(
        `${seed.name}: NOT changed — its rooms are in use by a mandal stay or allotment; change its rooms from the place's Edit screen.`
      );
      continue;
    }

    const missingRooms = Math.max(0, seed.rooms - existing.rooms.length);
    const missingBeds = Math.max(missingRooms, seed.beds - haveBeds);
    const labels = new Set(existing.rooms.map((room) => room.label.toLowerCase()));
    let first = existing.rooms.length + 1;
    while (Array.from({ length: missingRooms }, (_, i) => String(first + i)).some((label) => labels.has(label))) first++;
    const added = missingRooms ? withRoomIds(rooms(missingRooms, missingBeds, first), existing.rooms.map((room) => room.id)) : [];

    await prisma.accommodationPlace.update({
      where: { id: existing.id },
      data: {
        name: seed.name,
        address: seed.address,
        area: seed.area,
        mapUrl: seed.mapUrl,
        ...(placeholder && { notes: placeholderNote(seed) }),
        ...(added.length && { rooms: [...existing.rooms, ...added], version: { increment: 1 } }),
      },
    });
    const renamed = existing.name !== seed.name ? ` (was "${existing.name}")` : "";
    console.log(
      added.length
        ? `${seed.name}${renamed}: kept its ${existing.rooms.length} rooms (${haveBeds} beds), added ${added.length} rooms with ${missingBeds} beds.`
        : `${seed.name}${renamed}: rooms already match, map link and address updated.`
    );
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
