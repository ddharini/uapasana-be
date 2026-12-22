import { EVENT_DAYS, NIGHTS, isLocalMandal } from "./event";
import { wantsBed } from "./registrations";
import { type ReportRegistration, type ReportSheet, type SheetRow, workbook } from "./daily-report";

/**
 * The accommodation report: who needs a bed on each night of the event, by
 * mandal and gender, as the live page's third tab and its Excel file.
 *
 *   - "Summary": per mandal and night, the men and women who are here,
 *     split into existing (here the night before too), new (arrived that
 *     night) and leaving (here the night before, gone this morning).
 *   - One tab per night: the people who arrive that night, each listed once.
 *     The first night's tab also lists anyone who came before it.
 *   - "Public transport": event-day arrivals who come by train or public bus.
 *
 * Counted in code, never by a model. Local mandals, cancelled registrations
 * and people who do not need a bed are left out, as everywhere in the report.
 */

const SLOT = { morning: "Morning", afternoon: "Afternoon", evening: "Evening" } as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2027-01-29" → "29 Jan 2027". */
const longDay = (iso: string) => {
  const [y, m, d] = iso.split("-");
  return y && m && d ? `${Number(d)} ${MONTHS[Number(m) - 1]} ${y}` : iso;
};
/** "2027-01-29" → "29 Jan": the tab names. */
const shortDay = (iso: string) => {
  const [, m, d] = iso.split("-");
  return m && d ? `${Number(d)} ${MONTHS[Number(m) - 1]}` : iso;
};
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** One person who needs a bed on at least one night. */
export interface Bed {
  regCode: string;
  sequence: number;
  memberIndex: number;
  mandal: string;
  fullName: string;
  female: boolean;
  age: number;
  mobile: string;
  relation: string;
  isPrimary: boolean;
  contactName: string;
  contactMobile: string;
  /** "personal_vehicle" | "train" | "public_bus" | "mandal_bus" | ..., or "" when not filled in. */
  travel: string;
  /** The travel details the person filled in, as one line: "Train no: T123, Station: Sabarmati, Arrival time: 9:00 am". Null when none. */
  travelDetails: string | null;
  arrival: string;
  departure: string;
  /** The nights (ISO dates) this person sleeps over. */
  nights: string[];
}

/** "09:00" → "9:00 am". Anything else is returned as typed. */
const clock = (hhmm: string) => {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return hhmm.trim();
  const hours = Number(match[1]);
  return `${hours % 12 === 0 ? 12 : hours % 12}:${match[2]} ${hours < 12 ? "am" : "pm"}`;
};

/**
 * The details a person gave for their travel, one comma-separated line.
 * Personal vehicles and mandal buses have none to give; a train has its
 * number, station and arrival time; a bus or flight its number.
 */
function travelDetailsOf(t: { mode: string; reference?: string | null; station?: string | null; arrivalTime?: string | null } | null | undefined): string | null {
  if (!t || t.mode === "personal_vehicle" || t.mode === "mandal_bus") return null;
  const label = t.mode === "train" ? "Train no" : t.mode === "flight" ? "Flight no" : t.mode === "public_bus" ? "Bus" : "Details";
  const parts = [
    t.reference?.trim() && `${label}: ${t.reference.trim()}`,
    t.station?.trim() && `Station: ${t.station.trim()}`,
    t.arrivalTime?.trim() && `Arrival time: ${clock(t.arrivalTime)}`,
  ].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(", ") : null;
}

/** The people who need a bed: active registrations outside the local mandals, with a bed asked for. */
export function bedsOf(all: ReportRegistration[]): Bed[] {
  const beds: Bed[] = [];
  for (const r of all) {
    if (r.status === "cancelled" || isLocalMandal(r.mandal)) continue;
    const primary = r.members.find(m => m.isPrimary) ?? r.members[0];
    r.members.forEach((m, memberIndex) => {
      if (!wantsBed(r, m)) return;
      const arrival = (m.arrival ?? r.arrival).date;
      const departure = (m.departure ?? r.departure).date;
      const nights = NIGHTS.filter(night => night >= arrival && night < departure);
      if (nights.length === 0) return;
      beds.push({
        regCode: r.code,
        sequence: r.sequence,
        memberIndex,
        mandal: r.mandal,
        fullName: m.fullName,
        female: m.gender !== "male",
        age: m.age,
        mobile: m.mobile ?? "",
        relation: m.isPrimary ? "Primary contact" : (m.relation ?? ""),
        isPrimary: m.isPrimary,
        contactName: primary?.fullName ?? "",
        contactMobile: r.contactMobile ?? primary?.mobile ?? "",
        travel: (m.travel ?? r.travel)?.mode ?? "",
        travelDetails: travelDetailsOf(m.travel ?? r.travel),
        arrival,
        departure,
        nights,
      });
    });
  }
  return beds;
}

const byRegistration = (a: Bed, b: Bed) => a.sequence - b.sequence || a.memberIndex - b.memberIndex;

/** Mandals biggest first, then by name. */
function mandalsBiggestFirst(beds: Bed[]): string[] {
  const count = new Map<string, number>();
  for (const b of beds) count.set(b.mandal, (count.get(b.mandal) ?? 0) + 1);
  return [...count.keys()].sort(
    (a, b) => (count.get(b) ?? 0) - (count.get(a) ?? 0) || a.toLowerCase().localeCompare(b.toLowerCase())
  );
}

/** Existing, new and leaving on one night, for the people `keep` selects. */
function split(beds: Bed[], night: string, keep: (b: Bed) => boolean) {
  const i = (NIGHTS as readonly string[]).indexOf(night);
  const prev = i > 0 ? NIGHTS[i - 1] : undefined;
  let existing = 0;
  let fresh = 0;
  let leaving = 0;
  for (const b of beds) {
    if (!keep(b)) continue;
    if (b.nights.includes(night)) {
      if (b.arrival === night) fresh++;
      else existing++;
    } else if (prev && b.nights.includes(prev) && b.departure === night) {
      leaving++;
    }
  }
  return { existing, fresh, leaving };
}

/** The people listed on a night's tab: arrivals that night, and on the first tab, anyone earlier. */
function listedOn(beds: Bed[], night: string): Bed[] {
  const first = night === NIGHTS[0];
  return beds.filter(
    b => b.nights.includes(night) && (b.arrival === night || (first && b.arrival < night))
  );
}

/**
 * Rows for people in registration order, one family's shared columns merged
 * down its rows. `shared` are the column indexes that repeat per family;
 * `vehicle`, when given, is the column of the tick, merged only when the
 * family agrees on it.
 */
function personRows(
  people: Bed[],
  cells: (b: Bed, sr: number) => (string | number | null)[],
  shared: number[],
  tickCol?: number,
  tick?: (b: Bed) => boolean
): SheetRow[] {
  const rows: SheetRow[] = [];
  let sr = 0;
  let i = 0;
  while (i < people.length) {
    const reg = people[i].regCode;
    let j = i;
    while (j < people.length && people[j].regCode === reg) j++;
    const block = people.slice(i, j);
    const merged = block.length > 1;
    const agree = tick ? new Set(block.map(tick)).size === 1 : false;
    const cols = [...shared, ...(tickCol !== undefined && agree ? [tickCol] : [])];
    block.forEach((b, k) => {
      sr++;
      const row: SheetRow = { kind: "data", cells: cells(b, sr) };
      if (merged && k === 0) {
        row.merges = Object.fromEntries(cols.map(c => [c, { rows: block.length }]));
      }
      if (merged && k > 0) {
        // Covered by the merge above: left empty, as Excel leaves them.
        for (const c of cols) row.cells[c] = null;
      }
      rows.push(row);
    });
    i = j;
  }
  return rows;
}

const NIGHT_HEAD = ["Sr", "Registration no.", "Full name", "Age", "Mobile", "Relation", "Primary contact", "Contact mobile", "Personal vehicle", "Travel details"];
const NIGHT_WIDTHS = [5, 16, 30, 6, 15, 16, 28, 16, 16, 44];
const NIGHT_SHARED = [1, 6, 7];
const VEHICLE = 8;
const isOwnVehicle = (b: Bed) => b.travel === "personal_vehicle";

function nightSheet(beds: Bed[], night: string): ReportSheet {
  const people = listedOn(beds, night);
  const males = people.filter(b => !b.female).length;
  const rows: SheetRow[] = [
    {
      kind: "title",
      cells: [`Night of ${longDay(night)} — new devotees needing accommodation: ${people.length}`],
      span: true,
    },
  ];
  for (const mandal of mandalsBiggestFirst(people)) {
    const here = people.filter(b => b.mandal === mandal);
    const men = here.filter(b => !b.female).sort(byRegistration);
    const women = here.filter(b => b.female).sort(byRegistration);
    rows.push({ kind: "blank", cells: [] });
    rows.push({
      kind: "band",
      cells: [`${mandal} — ${here.length} people · ${men.length} male · ${women.length} female`],
      span: true,
    });
    for (const [label, group] of [["Male", men], ["Female", women]] as const) {
      if (group.length === 0) continue;
      rows.push({ kind: "total", cells: [`${label} — ${group.length}`] });
      rows.push({ kind: "header", cells: NIGHT_HEAD });
      rows.push(
        ...personRows(
          group,
          (b, sr) => [
            sr,
            b.regCode,
            b.fullName,
            b.age,
            b.mobile || null,
            b.relation || null,
            b.contactName || null,
            b.contactMobile || null,
            isOwnVehicle(b) ? "✓" : null,
            b.travelDetails,
          ],
          NIGHT_SHARED,
          VEHICLE,
          isOwnVehicle
        )
      );
    }
  }
  return { name: `Night of ${shortDay(night)}`, widths: NIGHT_WIDTHS, rows, frozenRows: 0 };
}

function summarySheet(beds: Bed[]): ReportSheet {
  const mandals = mandalsBiggestFirst(beds);
  const genders = [
    { label: "Male", keep: (b: Bed) => !b.female },
    { label: "Female", keep: (b: Bed) => b.female },
  ];
  const subs = ["Existing", "New", "Leaving"];
  const width = 1 + NIGHTS.length * genders.length * subs.length + 1;
  const total = width - 1;

  // Header rows 1–3: night over the two genders, gender over its three columns.
  const nightRow: (string | null)[] = ["Mandal"];
  const genderRow: (string | null)[] = [null];
  const subRow: (string | null)[] = [null];
  const nightMerges: Record<number, { rows?: number; cols?: number; edge?: true }> = { 0: { rows: 3 } };
  for (const night of NIGHTS) {
    const start = nightRow.length;
    nightRow.push(longDay(night), ...Array(genders.length * subs.length - 1).fill(null));
    // A night's columns are one group: a dark line at either side of it on the live page.
    nightMerges[start] = { cols: genders.length * subs.length, edge: true };
    for (const g of genders) {
      genderRow.push(g.label, null, null);
      subRow.push(...subs);
    }
  }
  nightRow.push("Total people (any night)");
  genderRow.push(null);
  subRow.push(null);
  nightMerges[total] = { rows: 3 };
  const genderMerges: Record<number, { cols?: number }> = {};
  for (let c = 1; c < width - 1; c += subs.length) genderMerges[c] = { cols: subs.length };

  const rows: SheetRow[] = [
    { kind: "title", cells: ["Dashabdi Mahotsav — devotees needing accommodation, by mandal, night and gender"], span: true },
    { kind: "header", cells: nightRow, merges: nightMerges },
    { kind: "header", cells: genderRow, merges: genderMerges },
    { kind: "header", cells: subRow },
  ];

  const countsFor = (keepMandal: (b: Bed) => boolean): (number | null)[] => {
    const out: (number | null)[] = [];
    for (const night of NIGHTS) {
      for (const g of genders) {
        const { existing, fresh, leaving } = split(beds, night, b => keepMandal(b) && g.keep(b));
        out.push(existing, fresh, leaving);
      }
    }
    return out;
  };
  for (const mandal of mandals) {
    const here = beds.filter(b => b.mandal === mandal);
    rows.push({
      kind: "data",
      cells: [mandal, ...countsFor(b => b.mandal === mandal), here.length],
    });
  }
  rows.push({ kind: "total", cells: ["Total", ...countsFor(() => true), beds.length] });

  return {
    name: "Summary",
    widths: [26, ...Array(width - 2).fill(11), 16],
    rows,
    // The title and the three header rows stay in view.
    frozenRows: 4,
  };
}

const PUBLIC: Record<string, string> = { train: "Train", public_bus: "Public bus" };
const isEventDay = (iso: string) => (EVENT_DAYS as readonly string[]).includes(iso);
/** Event-day arrivals who come by train or public bus, in the order the tab shows them. */
function transportBeds(beds: Bed[]): Bed[] {
  return beds
    .filter(b => PUBLIC[b.travel] && isEventDay(b.arrival))
    .sort(
      (a, b) =>
        a.arrival.localeCompare(b.arrival) ||
        a.mandal.toLowerCase().localeCompare(b.mandal.toLowerCase()) ||
        byRegistration(a, b)
    );
}

function transportSheet(beds: Bed[]): ReportSheet {
  const people = transportBeds(beds);
  const head = ["Sr", "Date", "Mandal", "Registration no.", "Full name", "Age", "Mobile", "Relation", "Primary contact", "Contact mobile", "Mode of transport", "Travel details"];
  const rows: SheetRow[] = [
    { kind: "title", cells: [`Devotees needing accommodation travelling by public transport: ${people.length}`], span: true },
    { kind: "header", cells: head },
  ];
  let seq = 0;
  let i = 0;
  while (i < people.length) {
    const group = people[i];
    let j = i;
    while (
      j < people.length &&
      people[j].arrival === group.arrival &&
      people[j].mandal === group.mandal
    ) j++;
    const here = people.slice(i, j);
    rows.push({
      kind: "band",
      cells: [`${group.mandal} — ${longDay(group.arrival)} · ${plural(here.length, "person", "people")}`],
      span: true,
      collapsible: true,
    });
    rows.push(
      ...personRows(
        here,
        (b) => {
          seq++;
          return [
            seq,
            longDay(b.arrival),
            b.mandal,
            b.regCode,
            b.fullName,
            b.age,
            b.mobile || null,
            b.isPrimary ? "Primary contact" : b.relation || null,
            b.contactName || null,
            b.contactMobile || null,
            PUBLIC[b.travel],
            b.travelDetails,
          ];
        },
        [3, 8, 9]
      )
    );
    i = j;
  }
  return {
    name: "Public transport",
    widths: [5, 14, 16, 16, 30, 6, 15, 16, 28, 16, 16, 44],
    rows,
    // The title and the header row stay in view.
    frozenRows: 2,
  };
}

/** The accommodation report's sheets, as the live page and the Excel file draw them. */
export function accommodationSheets(all: ReportRegistration[]): ReportSheet[] {
  const beds = bedsOf(all);
  return [
    summarySheet(beds),
    ...NIGHTS.map(night => nightSheet(beds, night)),
    transportSheet(beds),
  ];
}

/** The accommodation report's Excel file. */
export const accommodationWorkbook = (all: ReportRegistration[]) => workbook(accommodationSheets(all));

/** The three numbers the strip above the page carries. */
export function accommodationStats(all: ReportRegistration[]) {
  const beds = bedsOf(all);
  return {
    needBed: beds.length,
    publicTransport: transportBeds(beds).length,
  };
}
