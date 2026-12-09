import { LineEntryStatus, PlaidTransactionStatus, type LineEntryView } from "../types/interfaces/finance.js";
import type { LedgerSettlement } from "./settlement.js";

export type Tally = { count: number; amount: number };

export interface LineEntryBreakdowns {
  byLabel: Record<string, Tally>;
  byTag: Record<string, Tally>;
  byCategory: Record<string, Tally>;
  byMerchant: Record<string, Tally>;
}

function add(tallies: Record<string, Tally>, key: string | undefined, amount: number): void {
  if (!key) return;
  const tally = (tallies[key] ??= { count: 0, amount: 0 });
  tally.count += 1;
  tally.amount += amount;
}

/**
 * Amounts keep Plaid's sign: refunds net out of their tally, and income labels
 * tally negative. A settlement nets reimbursed spend to what is left and drops
 * transfers, Stripe payouts, and reimbursement inflows.
 */
export function lineEntryBreakdowns(rows: LineEntryView[], settlement?: LedgerSettlement): LineEntryBreakdowns {
  const breakdowns: LineEntryBreakdowns = { byLabel: {}, byTag: {}, byCategory: {}, byMerchant: {} };
  for (const row of rows) {
    if (row.plaidStatus === PlaidTransactionStatus.REMOVED || row.osStatus === LineEntryStatus.EXCLUDED || row.business) continue;
    if (settlement && !settlement.countsInBreakdown(row)) continue;
    const amount = settlement ? settlement.signedAmount(row) : row.amount;
    add(breakdowns.byLabel, row.label, amount);
    add(breakdowns.byCategory, row.categoryDetailed, amount);
    add(breakdowns.byMerchant, row.merchantName ?? row.descriptionKey ?? row.name, amount);
    for (const tag of row.tags ?? []) add(breakdowns.byTag, tag, amount);
  }
  return breakdowns;
}
