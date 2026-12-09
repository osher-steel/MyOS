import assert from "node:assert/strict";
import test from "node:test";
import {
  IncomeSource,
  ledgerMarks,
  LineEntryStatus,
  monthReport,
  PlaidTransactionStatus,
  REIMBURSED_TAG,
  settlementContextMonths,
  settleLedger,
  type LineEntryView,
} from "@myos/shared";

function entry(overrides: Partial<LineEntryView> & Pick<LineEntryView, "id" | "amount">): LineEntryView {
  return {
    name: "Purchase",
    date: "2026-09-10",
    monthYear: "2026-09",
    currency: "USD",
    plaidStatus: PlaidTransactionStatus.POSTED,
    osStatus: overrides.label ? LineEntryStatus.LABELLED : LineEntryStatus.NOT_LABELLED,
    ...overrides,
  };
}

test("a reimbursement nets the matching expense to zero and is not income", () => {
  const flight = entry({ id: "flight", amount: 18000, name: "United", label: "Travel", date: "2026-09-02" });
  const back = entry({ id: "back", amount: -18000, name: "Venmo from Sam", label: IncomeSource.REIMBURSEMENT, date: "2026-09-20" });
  const paycheck = entry({ id: "pay", amount: -250000, name: "DIBS ACH", label: IncomeSource.DIBS_PAY });
  const report = monthReport("2026-09", null, [flight, back, paycheck]);

  assert.equal(flight.amount, 18000);
  assert.equal(report.spent, 0);
  assert.equal(report.entry, 250000);
  assert.equal(report.net, 250000);
  assert.deepEqual(report.breakdowns.byLabel.Travel, { count: 1, amount: 0 });
  assert.equal(report.breakdowns.byLabel[IncomeSource.REIMBURSEMENT], undefined);
  assert.deepEqual(report.breakdowns.byLabel[IncomeSource.DIBS_PAY], { count: 1, amount: -250000 });
  assert.deepEqual(ledgerMarks(flight, settleLedger([flight, back])), [REIMBURSED_TAG]);
});

test("an unmatched reimbursement is not income and leaves the expense alone", () => {
  const dinner = entry({ id: "dinner", amount: 6400, label: "Fun" });
  const back = entry({ id: "back", amount: -4000, label: IncomeSource.REIMBURSEMENT });
  const report = monthReport("2026-09", null, [dinner, back]);
  assert.equal(report.spent, 6400);
  assert.equal(report.entry, 0);
  assert.deepEqual(ledgerMarks(back, settleLedger([dinner, back])), ["reimbursement, unmatched"]);
});

test("the same amount within 60 days matches the closest earlier expense, and a tie does not guess", () => {
  const early = entry({ id: "early", amount: 2000, label: "Fun", date: "2026-09-01" });
  const late = entry({ id: "late", amount: 2000, label: "Fun", date: "2026-09-10" });
  const back = entry({ id: "back", amount: -2000, label: IncomeSource.REIMBURSEMENT, date: "2026-09-12" });
  const settlement = settleLedger([early, late, back]);
  assert.equal(settlement.reimburses.get("back"), "late");
  assert.equal(settlement.countedSpend(early), 2000);
  assert.equal(settlement.countedSpend(late), 0);

  const twinA = entry({ id: "a", amount: 2000, label: "Fun", date: "2026-09-01" });
  const twinB = entry({ id: "b", amount: 2000, label: "Fun", date: "2026-09-01" });
  const ambiguous = entry({ id: "amb", amount: -2000, tags: ["reimbursement"], date: "2026-09-01" });
  const tied = settleLedger([twinA, twinB, ambiguous]);
  assert.equal(tied.reimburses.has("amb"), false);
  assert.equal(tied.countedSpend(twinA), 2000);
  assert.equal(tied.countedSpend(twinB), 2000);
  assert.equal(tied.countsAsIncome(ambiguous), false);
});

test("an explicit link overrides the closer expense and can cancel only part of it", () => {
  const early = entry({ id: "early", amount: 10000, label: "Fun", date: "2026-09-01" });
  const late = entry({ id: "late", amount: 10000, label: "Fun", date: "2026-09-10" });
  const back = entry({
    id: "back",
    amount: -4000,
    label: IncomeSource.REIMBURSEMENT,
    date: "2026-09-12",
    reimbursesId: "early",
  });
  const settlement = settleLedger([early, late, back]);
  assert.equal(settlement.reimburses.get("back"), "early");
  assert.equal(settlement.canceled.get("early"), 4000);
  assert.equal(settlement.countedSpend(early), 6000);
  assert.equal(settlement.countedSpend(late), 10000);
  assert.equal(early.amount, 10000);
});

test("skipReimbursementMatch keeps the credit out of income without touching an expense", () => {
  const dinner = entry({ id: "dinner", amount: 6400, label: "Fun", date: "2026-09-10" });
  const back = entry({
    id: "back",
    amount: -6400,
    label: IncomeSource.REIMBURSEMENT,
    date: "2026-09-11",
    skipReimbursementMatch: true,
  });
  const report = monthReport("2026-09", null, [dinner, back]);
  assert.equal(report.spent, 6400);
  assert.equal(report.entry, 0);
});

test("a match can cross months when the other month is in context, and stops at the window", () => {
  const flight = entry({ id: "flight", amount: 18000, label: "Travel", date: "2026-08-28", monthYear: "2026-08" });
  const back = entry({ id: "back", amount: -18000, label: IncomeSource.REIMBURSEMENT, date: "2026-09-03", monthYear: "2026-09" });
  const context = [flight, back];
  assert.equal(monthReport("2026-08", null, [flight], { context }).spent, 0);
  assert.equal(monthReport("2026-09", null, [back], { context }).entry, 0);
  assert.equal(monthReport("2026-08", null, [flight]).spent, 18000);

  const old = entry({ id: "old", amount: 5000, label: "Fun", date: "2026-07-01", monthYear: "2026-07" });
  const late = entry({ id: "late", amount: -5000, label: IncomeSource.REIMBURSEMENT, date: "2026-09-01", monthYear: "2026-09" });
  assert.equal(monthReport("2026-07", null, [old], { context: [old, late] }).spent, 5000);
  assert.equal(settleLedger([{ ...late, reimbursesId: "old" }, old]).countedSpend(old), 0);
});

test("own-account transfers leave income and spending, including an unpaired transfer category", () => {
  const out = entry({
    id: "out",
    amount: 50000,
    accountId: "chk",
    name: "Online Transfer to SAV ...1111",
    categoryPrimary: "TRANSFER_OUT",
    categoryDetailed: "TRANSFER_OUT_ACCOUNT_TRANSFER",
  });
  const inn = entry({
    id: "inn",
    amount: -50000,
    accountId: "sav",
    name: "Deposit",
    categoryPrimary: "TRANSFER_IN",
  });
  const paycheck = entry({ id: "pay", amount: -200000, name: "DIBS ACH", label: IncomeSource.DIBS_PAY });
  const rent = entry({ id: "rent", amount: 150000, label: "Rent" });
  const alone = entry({
    id: "alone",
    amount: 112000,
    name: "Online Transfer to CHK ...8672",
    categoryPrimary: "TRANSFER_OUT",
    categoryDetailed: "TRANSFER_OUT_ACCOUNT_TRANSFER",
  });
  const report = monthReport("2026-09", null, [out, inn, paycheck, rent, alone]);
  assert.equal(report.entry, 200000);
  assert.equal(report.spent, 150000);
  assert.equal(report.unlabelledCount, 0);
  assert.equal(report.breakdowns.byMerchant[out.name], undefined);
});

test("a payment app is not a transfer between your accounts, and not_transfer keeps a real one", () => {
  const zelle = entry({
    id: "zelle",
    amount: 4000,
    accountId: "chk",
    name: "Zelle payment to Jane",
    categoryPrimary: "TRANSFER_OUT",
    counterparties: [{ name: "Zelle", type: "payment_app" }],
  });
  const deposit = entry({ id: "deposit", amount: -4000, accountId: "sav", name: "Deposit", categoryPrimary: "TRANSFER_IN" });
  const kept = entry({
    id: "kept",
    amount: 9000,
    name: "Online Transfer to CHK ...8672",
    categoryDetailed: "TRANSFER_OUT_ACCOUNT_TRANSFER",
    categoryPrimary: "TRANSFER_OUT",
    tags: ["not_transfer"],
  });
  const forced = entry({ id: "forced", amount: 1200, name: "Coffee", ownTransfer: true });
  const report = monthReport("2026-09", null, [zelle, deposit, kept, forced]);
  assert.equal(report.spent, 4000 + 9000);
  assert.equal(report.entry, 4000);
  assert.equal(settleLedger([forced]).countedSpend(forced), 0);
  assert.equal(settleLedger([{ ...kept, tags: undefined, ownTransfer: false }]).countedSpend({ ...kept, tags: undefined, ownTransfer: false }), 9000);
});

test("DIBS Stripe payouts are ignored and card charges and fees still count", () => {
  const payout = entry({ id: "payout", amount: -800000, name: "STRIPE PAYOUT", originalDescription: "ORIG CO NAME:STRIPE DIBS", categoryPrimary: "TRANSFER_IN" });
  const fee = entry({ id: "fee", amount: 300, name: "STRIPE FEE", label: "Fees" });
  const card = entry({ id: "card", amount: 1299, name: "STRIPE * NETFLIX", label: "Fun" });
  const paycheck = entry({ id: "pay", amount: -250000, name: "DIBS ACH", label: IncomeSource.DIBS_PAY });
  const report = monthReport("2026-09", null, [payout, fee, card, paycheck]);
  assert.equal(report.entry, 250000);
  assert.equal(report.spent, 300 + 1299);
  assert.deepEqual(ledgerMarks(payout, settleLedger([payout])), ["stripe payout"]);

  const forced = monthReport("2026-09", null, [{ ...payout, stripePayout: false }, paycheck]);
  assert.equal(forced.entry, 800000 + 250000);
});

test("settlement context covers two months on either side", () => {
  assert.deepEqual(settlementContextMonths("2026-09"), ["2026-09", "2026-08", "2026-10", "2026-07", "2026-11"]);
});
