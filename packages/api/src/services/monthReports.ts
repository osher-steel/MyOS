import {
  LINE_ENTRIES_COLLECTION,
  MONTH_REPORTS_COLLECTION,
  monthRange,
  monthReport,
  monthReportId,
  previousMonthYear,
  settlementContextMonths,
  toMonthYear,
  type LineEntryView,
  type MonthYear,
} from "@myos/shared";
import { db } from "../config/firebase.js";
import { currentBookId, bookCollection  } from "../core/books/bookContext.js";
import type { MonthReportEntity } from "../domains/monthReports/monthReports.types.js";
import { effectiveBudget } from "./budgets.js";

const MAX_BACKFILL_MONTHS = 24;
const GET_ALL_LIMIT = 100;

const lineEntries = () => bookCollection(LINE_ENTRIES_COLLECTION);
const reports = () => bookCollection(MONTH_REPORTS_COLLECTION);

const toView = (doc: FirebaseFirestore.DocumentSnapshot): LineEntryView => ({ ...(doc.data() as LineEntryView), id: doc.id });

/** This month, its neighbors, and any expense an explicit reimbursement points at outside that window. */
async function loadReportContext(monthYear: MonthYear): Promise<{ rows: LineEntryView[]; context: LineEntryView[] }> {
  const snaps = await Promise.all(settlementContextMonths(monthYear).map((month) => lineEntries().where("monthYear", "==", month).get()));
  const context = snaps.flatMap((snap) => snap.docs.map(toView));
  const known = new Set(context.map((entry) => entry.id));
  const missing = [
    ...new Set(context.flatMap((entry) => (entry.reimbursesId && !known.has(entry.reimbursesId) ? [entry.reimbursesId] : []))),
  ];
  for (let i = 0; i < missing.length; i += GET_ALL_LIMIT) {
    const docs = await db.getAll(...missing.slice(i, i + GET_ALL_LIMIT).map((id) => lineEntries().doc(id)));
    for (const doc of docs) if (doc.exists) context.push(toView(doc));
  }
  return { rows: context.filter((entry) => entry.monthYear === monthYear), context };
}

export async function generateMonthReport(monthYear: MonthYear): Promise<MonthReportEntity> {
  const ownerUid = currentBookId();
  const [budget, loaded] = await Promise.all([effectiveBudget(ownerUid, monthYear), loadReportContext(monthYear)]);
  const { rows, context } = loaded;

  const record = { ...monthReport(monthYear, budget, rows, { context }), generatedAt: new Date() };
  const id = monthReportId(ownerUid, monthYear);
  await reports().doc(id).set(record);
  return { ...record, id };
}

/** The open month is always computed on read, so only finished months are stored. */
export async function regeneratePastReports(months: Iterable<MonthYear>): Promise<MonthYear[]> {
  const past = [...new Set(months)].filter((month) => month < toMonthYear()).sort();
  for (const month of past) await generateMonthReport(month);
  return past;
}

export async function generateMissingReports(): Promise<MonthYear[]> {
  const earliest = await lineEntries().orderBy("date").limit(1).get();
  if (earliest.empty) return [];

  const ownerUid = currentBookId();
  const lastClosed = previousMonthYear(toMonthYear());
  const months = monthRange((earliest.docs[0]!.get("date") as string).slice(0, 7), lastClosed).slice(
    -MAX_BACKFILL_MONTHS,
  );
  if (months.length === 0) return [];

  const existing = await db.getAll(...months.map((month) => reports().doc(monthReportId(ownerUid, month))));
  const missing = months.filter((_, i) => !existing[i]!.exists);
  return regeneratePastReports(missing);
}
