import type { MonthYear } from "../types/interfaces/common.js";
import { IncomeSource, LineEntryStatus, PlaidTransactionStatus, type LineEntryView } from "../types/interfaces/finance.js";
import { nextMonthYear, previousMonthYear } from "./monthYear.js";

/** Tag or label an inflow with these to keep it out of income and match an expense. */
export const REIMBURSEMENT_TAG = "reimbursement";
export const REIMBURSED_TAG = "reimbursed";
/** Tag an entry to force it out of income and spending, or to keep a false transfer in. */
export const TRANSFER_TAG = "transfer";
export const NOT_TRANSFER_TAG = "not_transfer";
/** Tag a Stripe payout to ignore it, or to count one the detector would ignore. */
export const STRIPE_PAYOUT_TAG = "stripe_payout";
export const COUNT_STRIPE_TAG = "count_stripe";

export const REIMBURSEMENT_WINDOW_DAYS = 60;
export const TRANSFER_WINDOW_DAYS = 5;
const CONTEXT_MONTHS = 2;

const INCOME_LABELS: ReadonlySet<string> = new Set(Object.values(IncomeSource));
const STRIPE_PAYOUT_LABEL = "Stripe payouts";
const INTERNAL_TRANSFER_LABEL = "Internal transfer";

export type LedgerSettlement = {
  transfers: ReadonlySet<string>;
  stripePayouts: ReadonlySet<string>;
  /** Reimbursement id → expense id. */
  reimburses: ReadonlyMap<string, string>;
  /** Expense id → reimbursement id. The expense's stored amount is unchanged. */
  reimbursedBy: ReadonlyMap<string, string>;
  /** Expense id → cents canceled, so spending counts `amount - canceled`. */
  canceled: ReadonlyMap<string, number>;
  /** Plaid sign, with reimbursed spend reduced and ignored rows at 0. */
  signedAmount: (entry: LineEntryView) => number;
  countedSpend: (entry: LineEntryView) => number;
  countsAsIncome: (entry: LineEntryView) => boolean;
  countsInBreakdown: (entry: LineEntryView) => boolean;
  /** Transfers, payouts, and reimbursement inflows stay on the list but are not "needs a label". */
  outsideReview: (entry: LineEntryView) => boolean;
};

const hasTag = (entry: LineEntryView, tag: string) => entry.tags?.includes(tag) ?? false;

const live = (entry: LineEntryView) => entry.plaidStatus !== PlaidTransactionStatus.REMOVED;

const textOf = (entry: LineEntryView): string =>
  [entry.name, entry.merchantName, entry.originalDescription, entry.descriptionKey, ...(entry.counterparties ?? []).map((party) => party.name)]
    .filter((part): part is string => Boolean(part))
    .join(" ")
    .toUpperCase();

const dayNumber = (iso: string): number => {
  const [year, month, day] = iso.split("-").map(Number) as [number, number, number];
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
};

const daysBetween = (a: string, b: string) => Math.abs(dayNumber(a) - dayNumber(b));

const isIncomeLabel = (label: string | undefined) => label !== undefined && INCOME_LABELS.has(label);

const paymentApp = (entry: LineEntryView) => (entry.counterparties ?? []).some((party) => party.type === "payment_app");

/** Card charges that settle through Stripe (`STRIPE * MERCHANT`), including their refunds. */
const isStripeCardCharge = (entry: LineEntryView) => /\bSTRIPE\s*\*/.test(textOf(entry));

/**
 * An inflow labelled or tagged as a reimbursement, or one with an explicit
 * `reimbursesId`. Business payback stays on the `business` flag instead.
 */
export function isReimbursementInflow(entry: LineEntryView): boolean {
  if (!live(entry) || entry.amount >= 0 || entry.osStatus === LineEntryStatus.EXCLUDED || entry.business) return false;
  if (entry.reimbursesId) return true;
  return entry.label === IncomeSource.REIMBURSEMENT || hasTag(entry, REIMBURSEMENT_TAG);
}

/**
 * A payout from Stripe into a bank (or the matching debit on a Stripe
 * balance). Purchase charges shaped `STRIPE * …` and Stripe fees still count.
 * `stripePayout: false` or the `count_stripe` tag keeps the row in the totals.
 */
export function isStripePayout(entry: LineEntryView): boolean {
  if (!live(entry) || entry.osStatus === LineEntryStatus.EXCLUDED || entry.business) return false;
  if (entry.stripePayout === false) return false;
  if (entry.stripePayout === true) return true;
  if (hasTag(entry, COUNT_STRIPE_TAG)) return false;
  if (hasTag(entry, STRIPE_PAYOUT_TAG) || entry.label === STRIPE_PAYOUT_LABEL) return true;
  if (isStripeCardCharge(entry) || entry.paymentChannel === "in store") return false;
  const text = textOf(entry);
  if (!/\bSTRIPE\b/.test(text) || /\bFEES?\b/.test(text)) return false;
  if (entry.amount < 0) return true;
  return (
    /\b(PAYOUT|TRANSFER|ACH)\b/.test(text) ||
    /\bDIBS\b/.test(text) ||
    entry.categoryPrimary === "TRANSFER_IN" ||
    entry.categoryPrimary === "TRANSFER_OUT" ||
    (entry.categoryDetailed ?? "").includes("ACCOUNT_TRANSFER")
  );
}

const optedOutOfTransfer = (entry: LineEntryView) => entry.ownTransfer === false || (entry.ownTransfer !== true && hasTag(entry, NOT_TRANSFER_TAG));

const blockedByIncomeLabel = (entry: LineEntryView) =>
  isIncomeLabel(entry.label) && entry.ownTransfer !== true && !hasTag(entry, TRANSFER_TAG);

/**
 * Own-account movement: the Internal transfer label, the `transfer` tag,
 * Plaid's ACCOUNT_TRANSFER category, or an online-transfer description.
 * `ownTransfer: false` or the `not_transfer` tag opts out.
 */
function strongTransferSignal(entry: LineEntryView): boolean {
  if (!live(entry) || entry.business || entry.osStatus === LineEntryStatus.EXCLUDED || isStripePayout(entry)) return false;
  if (optedOutOfTransfer(entry) || isReimbursementInflow(entry) || blockedByIncomeLabel(entry)) return false;
  if (entry.ownTransfer === true || hasTag(entry, TRANSFER_TAG) || entry.label === INTERNAL_TRANSFER_LABEL) return true;
  if (paymentApp(entry)) return false;
  if ((entry.categoryDetailed ?? "").includes("ACCOUNT_TRANSFER")) return true;
  const text = textOf(entry);
  return /\bONLINE TRANSFER\b/.test(text) || /\bACCOUNT TRANSFER\b/.test(text) || /\bTRANSFER (TO|FROM) (CHK|SAV|CHECKING|SAVINGS|ACCT|ACCOUNT)\b/.test(text);
}

/** The other leg of a pair: a transfer category, without a payment app or an income category. Explicit overrides still count. */
function weakTransferSignal(entry: LineEntryView): boolean {
  if (!live(entry) || entry.business || entry.osStatus === LineEntryStatus.EXCLUDED || isStripePayout(entry)) return false;
  if (optedOutOfTransfer(entry) || isReimbursementInflow(entry) || blockedByIncomeLabel(entry)) return false;
  if (strongTransferSignal(entry)) return true;
  if (paymentApp(entry) || entry.categoryPrimary === "INCOME") return false;
  const primary = entry.categoryPrimary ?? "";
  return primary === "TRANSFER_IN" || primary === "TRANSFER_OUT";
}

function dedupe(entries: LineEntryView[]): LineEntryView[] {
  const byId = new Map<string, LineEntryView>();
  for (const entry of entries) byId.set(entry.id, entry);
  return [...byId.values()];
}

function findTransfers(entries: LineEntryView[]): Set<string> {
  const transfers = new Set<string>();
  const candidates: LineEntryView[] = [];
  for (const entry of entries) {
    if (entry.amount === 0 || !weakTransferSignal(entry)) continue;
    candidates.push(entry);
    if (strongTransferSignal(entry)) transfers.add(entry.id);
  }

  const inflowsByAmount = new Map<number, LineEntryView[]>();
  for (const entry of candidates) {
    if (entry.amount < 0) inflowsByAmount.set(entry.amount, [...(inflowsByAmount.get(entry.amount) ?? []), entry]);
  }

  const pairs: Array<{ out: LineEntryView; inn: LineEntryView; distance: number }> = [];
  for (const out of candidates) {
    if (out.amount <= 0 || !out.accountId) continue;
    for (const inn of inflowsByAmount.get(-out.amount) ?? []) {
      if (!inn.accountId || inn.accountId === out.accountId) continue;
      if (!transfers.has(out.id) && !transfers.has(inn.id)) continue;
      const distance = daysBetween(out.date, inn.date);
      if (distance <= TRANSFER_WINDOW_DAYS) pairs.push({ out, inn, distance });
    }
  }
  pairs.sort((a, b) => a.distance - b.distance || a.out.id.localeCompare(b.out.id) || a.inn.id.localeCompare(b.inn.id));

  const used = new Set<string>();
  for (const pair of pairs) {
    if (used.has(pair.out.id) || used.has(pair.inn.id)) continue;
    used.add(pair.out.id);
    used.add(pair.inn.id);
    transfers.add(pair.out.id);
    transfers.add(pair.inn.id);
  }
  return transfers;
}

function findReimbursements(entries: LineEntryView[], transfers: ReadonlySet<string>, stripePayouts: ReadonlySet<string>) {
  const reimburses = new Map<string, string>();
  const reimbursedBy = new Map<string, string>();
  const canceled = new Map<string, number>();
  const remaining = new Map<string, number>();
  const expenses = entries.filter(
    (entry) =>
      entry.amount > 0 &&
      live(entry) &&
      !entry.business &&
      entry.osStatus !== LineEntryStatus.EXCLUDED &&
      !transfers.has(entry.id) &&
      !stripePayouts.has(entry.id),
  );
  for (const expense of expenses) remaining.set(expense.id, expense.amount);

  const claim = (inflow: LineEntryView, expense: LineEntryView): boolean => {
    const open = remaining.get(expense.id) ?? 0;
    if (open <= 0) return false;
    const take = Math.min(open, Math.abs(inflow.amount));
    remaining.set(expense.id, open - take);
    canceled.set(expense.id, (canceled.get(expense.id) ?? 0) + take);
    reimburses.set(inflow.id, expense.id);
    if (!reimbursedBy.has(expense.id)) reimbursedBy.set(expense.id, inflow.id);
    return true;
  };

  const inflows = entries.filter(isReimbursementInflow).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const claimed = new Set<string>();
  for (const inflow of inflows) {
    if (!inflow.reimbursesId) continue;
    const expense = expenses.find((entry) => entry.id === inflow.reimbursesId);
    if (expense && claim(inflow, expense)) claimed.add(inflow.id);
  }

  for (const inflow of inflows) {
    if (claimed.has(inflow.id) || inflow.skipReimbursementMatch || inflow.reimbursesId) continue;
    const want = Math.abs(inflow.amount);
    const ranked = expenses
      .filter((expense) => remaining.get(expense.id) === want && expense.amount === want && daysBetween(expense.date, inflow.date) <= REIMBURSEMENT_WINDOW_DAYS)
      .map((expense) => ({ expense, distance: daysBetween(expense.date, inflow.date), onOrBefore: expense.date <= inflow.date }))
      .sort((a, b) => a.distance - b.distance || Number(b.onOrBefore) - Number(a.onOrBefore) || a.expense.id.localeCompare(b.expense.id));
    const best = ranked[0];
    const next = ranked[1];
    if (!best || (next && next.distance === best.distance && next.onOrBefore === best.onOrBefore)) continue;
    claim(inflow, best.expense);
  }

  return { reimburses, reimbursedBy, canceled };
}

/**
 * How a set of entries counts. Pass neighboring months in `entries` so a
 * reimbursement or transfer that lands in the next month still nets the
 * original row. Rows are never mutated: a reimbursed expense keeps `amount`.
 */
export function settleLedger(entries: LineEntryView[]): LedgerSettlement {
  const unique = dedupe(entries);
  const stripePayouts = new Set(unique.filter(isStripePayout).map((entry) => entry.id));
  const transfers = findTransfers(unique.filter((entry) => !stripePayouts.has(entry.id)));
  const { reimburses, reimbursedBy, canceled } = findReimbursements(unique, transfers, stripePayouts);

  const signedAmount = (entry: LineEntryView): number => {
    if (transfers.has(entry.id) || stripePayouts.has(entry.id) || isReimbursementInflow(entry)) return 0;
    const taken = canceled.get(entry.id) ?? 0;
    return taken > 0 && entry.amount > 0 ? Math.max(0, entry.amount - taken) : entry.amount;
  };

  return {
    transfers,
    stripePayouts,
    reimburses,
    reimbursedBy,
    canceled,
    signedAmount,
    countedSpend: (entry) => Math.max(0, signedAmount(entry)),
    countsAsIncome: (entry) => entry.amount < 0 && signedAmount(entry) !== 0,
    countsInBreakdown: (entry) => !transfers.has(entry.id) && !stripePayouts.has(entry.id) && !isReimbursementInflow(entry),
    outsideReview: (entry) => transfers.has(entry.id) || stripePayouts.has(entry.id) || isReimbursementInflow(entry),
  };
}

/** Marks for the transaction list. Reimbursed expenses keep their original amount beside this. */
export function ledgerMarks(entry: LineEntryView, settlement: LedgerSettlement): string[] {
  const marks: string[] = [];
  if (settlement.reimbursedBy.has(entry.id)) marks.push(REIMBURSED_TAG);
  if (isReimbursementInflow(entry)) marks.push(settlement.reimburses.has(entry.id) ? "reimbursement" : "reimbursement, unmatched");
  if (settlement.transfers.has(entry.id)) marks.push("transfer");
  if (settlement.stripePayouts.has(entry.id)) marks.push("stripe payout");
  return marks;
}

/** This month plus two on either side, enough for the reimbursement window. */
export function settlementContextMonths(monthYear: MonthYear): MonthYear[] {
  const months = [monthYear];
  let earlier = monthYear;
  let later = monthYear;
  for (let i = 0; i < CONTEXT_MONTHS; i += 1) {
    earlier = previousMonthYear(earlier);
    later = nextMonthYear(later);
    months.push(earlier, later);
  }
  return months;
}
