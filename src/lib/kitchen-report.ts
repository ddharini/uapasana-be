import { STAY_DATES, TIME_SLOTS } from "./event";
import { type ReportRegistration, type ReportSheet, type SheetRow, workbook } from "./daily-report";

/**
 * The kitchen report: how many plates of breakfast, lunch and dinner the
 * kitchen cooks each day, as the live page's fourth tab and its Excel file.
 *
 *   - "Summary": per mandal and day, the breakfasts, lunches and dinners.
 *   - One tab per day (28 Jan to 2 Feb): the people eating that day, by mandal,
 *     with a tick against each meal.
 *
 * The meal rule is the one the kitchen desk and the assistant already use
 * (features/reports/model.ts takesMeal): every day from arrival to departure
 * counts all three meals, except that the arrival and departure slots follow
 * the time they arrive and leave, and a meal the person said they would not
 * take is left out. Counted in code, never by a model. Local mandals are
 * counted too, since they eat here on the days they attend.
 */

export const MEALS = ["breakfast", "lunch", "dinner"] as const;
export type Meal = (typeof MEALS)[number];
const MEAL_LABEL: Record<Meal, string> = { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner" };
/** The meal served in each time slot (src/lib/event.ts SLOT_MEALS). */
const MEAL_OF_SLOT: Record<string, Meal> = { morning: "breakfast", afternoon: "lunch", evening: "dinner" };
const SLOTS: readonly string[] = TIME_SLOTS;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const longDay = (iso: string) => {
  const [y, m, d] = iso.split("-");
  return y && m && d ? `${Number(d)} ${MONTHS[Number(m) - 1]} ${y}` : iso;
};
const shortDay = (iso: string) => {
  const [, m, d] = iso.split("-");
  return m && d ? `${Number(d)} ${MONTHS[Number(m) - 1]}` : iso;
};
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

interface StayPoint {
  date: string;
  slot: string;
  meal?: boolean | null;
}

/** Whether a person takes `meal` on `day`, given when they arrive and leave. */
export function takesMeal(stay: { arrival: StayPoint; departure: StayPoint }, day: string, meal: Meal): boolean {
  const { arrival, departure } = stay;
  if (day < arrival.date || day > departure.date) return false;
  const slot = SLOTS.findIndex(s => MEAL_OF_SLOT[s] === meal);
  if (day === arrival.date) {
    const from = SLOTS.indexOf(arrival.slot);
    if (slot < from || (slot === from && arrival.meal === false)) return false;
  }
  if (day === departure.date) {
    const to = SLOTS.indexOf(departure.slot);
    if (slot > to || (slot === to && departure.meal === false)) return false;
  }
  return true;
}

/** One person who eats here on at least one day of the kitchen's range. */
export interface Eater {
  regCode: string;
  sequence: number;
  memberIndex: number;
  mandal: string;
  fullName: string;
  age: number;
  mobile: string;
  relation: string;
  isPrimary: boolean;
  contactName: string;
  contactMobile: string;
  /** Each kitchen day (ISO) and the meals taken that day. Empty on days not here. */
  meals: Record<string, Meal[]>;
}

/** The people who eat here: active registrations, each person counted once. */
export function eatersOf(all: ReportRegistration[]): Eater[] {
  const eaters: Eater[] = [];
  for (const r of all) {
    if (r.status === "cancelled") continue;
    const primary = r.members.find(m => m.isPrimary) ?? r.members[0];
    r.members.forEach((m, memberIndex) => {
      const stay = { arrival: m.arrival ?? r.arrival, departure: m.departure ?? r.departure };
      const meals: Record<string, Meal[]> = {};
      let any = false;
      for (const day of STAY_DATES) {
        meals[day] = MEALS.filter(meal => takesMeal(stay, day, meal));
        if (meals[day].length > 0) any = true;
      }
      if (!any) return;
      eaters.push({
        regCode: r.code,
        sequence: r.sequence,
        memberIndex,
        mandal: r.mandal,
        fullName: m.fullName,
        age: m.age,
        mobile: m.mobile ?? "",
        relation: m.isPrimary ? "Primary contact" : (m.relation ?? ""),
        isPrimary: m.isPrimary,
        contactName: primary?.fullName ?? "",
        contactMobile: r.contactMobile ?? primary?.mobile ?? "",
        meals,
      });
    });
  }
  return eaters;
}

const byRegistration = (a: Eater, b: Eater) => a.sequence - b.sequence || a.memberIndex - b.memberIndex;
const eats = (e: Eater, day: string, meal: Meal) => e.meals[day]?.includes(meal) ?? false;

/** Mandals biggest first, then by name. */
function mandalsBiggestFirst(eaters: Eater[]): string[] {
  const count = new Map<string, number>();
  for (const e of eaters) count.set(e.mandal, (count.get(e.mandal) ?? 0) + 1);
  return [...count.keys()].sort(
    (a, b) => (count.get(b) ?? 0) - (count.get(a) ?? 0) || a.toLowerCase().localeCompare(b.toLowerCase())
  );
}

function summarySheet(eaters: Eater[]): ReportSheet {
  const mandals = mandalsBiggestFirst(eaters);
  const width = 1 + STAY_DATES.length * MEALS.length + 1;
  const total = width - 1;

  // Header rows 1–2: the day over its three meals, the meal under it.
  const dayRow: (string | null)[] = ["Mandal"];
  const mealRow: (string | null)[] = [null];
  const dayMerges: Record<number, { rows?: number; cols?: number; edge?: true }> = { 0: { rows: 2 } };
  for (const day of STAY_DATES) {
    const start = dayRow.length;
    dayRow.push(longDay(day), null, null);
    dayMerges[start] = { cols: MEALS.length, edge: true };
    mealRow.push(...MEALS.map(meal => MEAL_LABEL[meal]));
  }
  dayRow.push("Total plates");
  mealRow.push(null);
  dayMerges[total] = { rows: 2 };

  const rows: SheetRow[] = [
    { kind: "title", cells: ["Dashabdi Mahotsav — kitchen: plates by day, meal and mandal"], span: true },
    { kind: "header", cells: dayRow, merges: dayMerges },
    { kind: "header", cells: mealRow },
  ];

  const countsFor = (keep: (e: Eater) => boolean): number[] => {
    const out: number[] = [];
    for (const day of STAY_DATES) {
      for (const meal of MEALS) out.push(eaters.filter(e => keep(e) && eats(e, day, meal)).length);
    }
    return out;
  };
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

  for (const mandal of mandals) {
    const counts = countsFor(e => e.mandal === mandal);
    rows.push({ kind: "data", cells: [mandal, ...counts, sum(counts)] });
  }
  const totals = countsFor(() => true);
  rows.push({ kind: "total", cells: ["Total", ...totals, sum(totals)] });

  return {
    name: "Summary",
    widths: [26, ...Array(width - 2).fill(11), 14],
    rows,
    // The title and the two header rows stay in view.
    frozenRows: 3,
  };
}

function daySheet(eaters: Eater[], day: string): ReportSheet {
  const people = eaters.filter(e => e.meals[day]?.length).sort(byRegistration);
  const count = (meal: Meal) => people.filter(e => eats(e, day, meal)).length;
  const head = ["Sr", "Registration no.", "Full name", "Age", "Mobile", "Relation", "Primary contact", "Contact mobile", ...MEALS.map(m => MEAL_LABEL[m])];
  const rows: SheetRow[] = [
    {
      kind: "title",
      cells: [
        `Plates on ${longDay(day)}: ${people.length} ${plural(people.length, "person", "people")} · breakfast ${count("breakfast")} · lunch ${count("lunch")} · dinner ${count("dinner")}`,
      ],
      span: true,
    },
    { kind: "header", cells: head },
  ];

  let seq = 0;
  for (const mandal of mandalsBiggestFirst(people)) {
    const here = people.filter(e => e.mandal === mandal);
    rows.push({
      kind: "band",
      cells: [`${mandal} — ${plural(here.length, "person", "people")}`],
      span: true,
    });
    for (const e of here) {
      seq++;
      rows.push({
        kind: "data",
        cells: [
          seq,
          e.regCode,
          e.fullName,
          e.age,
          e.mobile || null,
          e.isPrimary ? "Primary contact" : e.relation || null,
          e.contactName || null,
          e.contactMobile || null,
          ...MEALS.map(meal => (eats(e, day, meal) ? "✓" : null)),
        ],
      });
    }
  }

  return {
    name: shortDay(day),
    widths: [5, 16, 30, 6, 15, 16, 28, 16, 12, 12, 12],
    rows,
    // The title and the header row stay in view.
    frozenRows: 2,
  };
}

/** The kitchen report's sheets, as the live page and the Excel file draw them. */
export function kitchenSheets(all: ReportRegistration[]): ReportSheet[] {
  const eaters = eatersOf(all);
  return [summarySheet(eaters), ...STAY_DATES.map(day => daySheet(eaters, day))];
}

/** The kitchen report's Excel file. */
export const kitchenWorkbook = (all: ReportRegistration[]) => workbook(kitchenSheets(all));

/** The three numbers the strip above the page carries: plates over all the days. */
export function kitchenStats(all: ReportRegistration[]) {
  const eaters = eatersOf(all);
  const count = (meal: Meal) =>
    eaters.reduce((n, e) => n + STAY_DATES.filter(day => eats(e, day, meal)).length, 0);
  return {
    breakfast: count("breakfast"),
    lunch: count("lunch"),
    dinner: count("dinner"),
  };
}
