"use client";

import {
  formatMonthYear,
  isReimbursementInflow,
  LabelSource,
  labelSourceOf,
  PlaidTransactionStatus,
  type Budget,
  type LedgerSettlement,
  type LineEntry,
  type LineEntryView,
  type MonthYear,
} from "@myos/shared";
import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, type ReactNode } from "react";
import { day, money } from "@/lib/format";
import type { LineEntryEdit } from "@/lib/transactionsClient";
import { LabelPicker } from "./LabelPicker";
import { TagEditor } from "./TagEditor";
import type { TagVocabulary } from "./useTags";

export type CardEntry = LineEntryView & Partial<Pick<LineEntry, "createdAt" | "updatedAt">>;

const STATUS_LABELS: Record<PlaidTransactionStatus, string> = {
  [PlaidTransactionStatus.POSTED]: "Posted",
  [PlaidTransactionStatus.PENDING]: "Pending",
  [PlaidTransactionStatus.REMOVED]: "Removed by the bank",
};

const humanize = (code: string) => code.toLowerCase().replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

function stamp(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return new Date(value).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-4 sm:grid-cols-[8.5rem_minmax(0,1fr)] border-b border-rule py-2.5 last:border-b-0">
      <dt className="entry-meta uppercase tracking-[0.18em] pt-0.5">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="section-label">{label}</h3>
      <dl>{children}</dl>
    </section>
  );
}

export default function TransactionCard({
  entry,
  budget,
  vocabulary,
  onClose,
  onLabel,
  onTags,
  onBook,
  onBusiness,
  onEdit,
  context,
  settlement,
}: {
  entry: CardEntry;
  budget: Budget | null;
  vocabulary: TagVocabulary;
  onClose: () => void;
  onLabel: (entry: LineEntryView, label: string) => void;
  onTags: (entry: LineEntryView, tags: string[]) => void;
  onBook: (entry: LineEntryView, bookedMonth: MonthYear | null) => void;
  onBusiness: (entry: LineEntryView, business: boolean) => void;
  onEdit: (entry: LineEntryView, patch: LineEntryEdit) => void;
  context: LineEntryView[];
  settlement: LedgerSettlement;
}) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const inflow = entry.amount < 0;
  const source = labelSourceOf(entry);
  const counted = settlement.countedSpend(entry);
  const countsIncome = settlement.countsAsIncome(entry);
  const matchedExpenseId = settlement.reimburses.get(entry.id);
  const matchedExpense = matchedExpenseId ? context.find((row) => row.id === matchedExpenseId) : undefined;
  const paidById = settlement.reimbursedBy.get(entry.id);
  const paidBy = paidById ? context.find((row) => row.id === paidById) : undefined;
  const linkChoices = context
    .filter((row) => row.amount > 0 && row.id !== entry.id && row.plaidStatus !== PlaidTransactionStatus.REMOVED)
    .map((row) => ({ row, gap: Math.abs(row.amount - Math.abs(entry.amount)) }))
    .sort((a, b) => a.gap - b.gap || b.row.date.localeCompare(a.row.date))
    .slice(0, 40)
    .map((choice) => choice.row);
  if (matchedExpense && !linkChoices.some((row) => row.id === matchedExpense.id)) linkChoices.unshift(matchedExpense);
  const place = [entry.city, entry.region].filter(Boolean).join(", ");
  const charge = entry.originalDescription ?? entry.name;

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) dialog.current?.close();
      }}
      aria-labelledby="transaction-card-title"
      className="m-auto max-h-[calc(100dvh-4rem)] w-[min(40rem,calc(100vw-2rem))] overflow-y-auto border border-rule bg-paper p-0 text-ink backdrop:bg-black/60"
    >
      <div className="flex flex-col gap-8 p-5 sm:p-8">
        <header className="flex items-start gap-4">
          {entry.logoUrl ? (
            <Image src={entry.logoUrl} alt="" width={44} height={44} className="shrink-0 rounded-sm" />
          ) : null}
          <div className="min-w-0 flex-1">
            <p className="entry-meta uppercase tracking-[0.18em]">
              {day(entry.date)} · {STATUS_LABELS[entry.plaidStatus]}
            </p>
            <h2 id="transaction-card-title" className="entry-title mt-1 text-[length:var(--text-month)] leading-tight">
              {entry.merchantName ?? entry.name}
            </h2>
          </div>
          <button type="button" className="entry-meta shrink-0 hover:text-accent" onClick={() => dialog.current?.close()}>
            close ×
          </button>
        </header>

        <div className="flex items-end justify-between gap-4 border-y border-rule py-5">
          <span className={`font-display text-[length:var(--text-figure)] leading-none ${inflow ? "text-positive" : ""}`}>
            {inflow ? "+" : ""}
            {money(Math.abs(entry.amount), { currency: entry.currency, cents: true })}
          </span>
          <span className="entry-meta">{inflow ? "money in" : "money out"} · {entry.currency}</span>
        </div>
        {settlement.reimbursedBy.has(entry.id) || (inflow && !countsIncome) || settlement.transfers.has(entry.id) || settlement.stripePayouts.has(entry.id) ? (
          <p className="entry-meta -mt-4">
            {settlement.reimbursedBy.has(entry.id)
              ? `Reimbursed${paidBy ? ` by ${paidBy.merchantName ?? paidBy.name}` : ""}. Original amount stays; spending counts ${money(counted, { currency: entry.currency, cents: true })}.`
              : null}
            {inflow && isReimbursementInflow(entry)
              ? matchedExpense
                ? ` Reimburses ${matchedExpense.merchantName ?? matchedExpense.name} on ${day(matchedExpense.date)}. Not counted as income.`
                : " Reimbursement, not counted as income. No expense matched yet."
              : null}
            {settlement.transfers.has(entry.id) ? " Transfer between your accounts. Left out of income and spending." : null}
            {settlement.stripePayouts.has(entry.id) ? " Stripe payout. Left out of income and spending." : null}
          </p>
        ) : null}

        <Group label="Counting">
          {inflow ? (
            <Row label="Reimburses">
              <select
                aria-label={`Expense ${entry.merchantName ?? entry.name} reimburses`}
                value={entry.reimbursesId ? entry.reimbursesId : entry.skipReimbursementMatch ? "none" : "auto"}
                onChange={(event) => {
                  const value = event.target.value;
                  if (value === "auto") onEdit(entry, { reimbursesId: null, skipReimbursementMatch: false });
                  else if (value === "none") onEdit(entry, { reimbursesId: null, skipReimbursementMatch: true });
                  else onEdit(entry, { reimbursesId: value, skipReimbursementMatch: false });
                }}
                className="entry-meta max-w-full bg-transparent border-b border-rule outline-none"
              >
                <option value="auto">Automatic, when this is a reimbursement</option>
                <option value="none">Do not match an expense</option>
                {linkChoices.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.merchantName ?? row.name} · {day(row.date)} · {money(row.amount, { currency: row.currency, cents: true })}
                  </option>
                ))}
              </select>
              <span className="entry-meta block">
                Label it Reimbursement, or tag it reimbursement. Picking an expense here does the same and overrides the match.
              </span>
            </Row>
          ) : null}
          <Row label="Transfer">
            <select
              aria-label={`Transfer override for ${entry.merchantName ?? entry.name}`}
              value={entry.ownTransfer === true ? "yes" : entry.ownTransfer === false ? "no" : "auto"}
              onChange={(event) => {
                const value = event.target.value;
                onEdit(entry, { ownTransfer: value === "auto" ? null : value === "yes" });
              }}
              className="entry-meta bg-transparent border-b border-rule outline-none"
            >
              <option value="auto">Detect</option>
              <option value="yes">My own accounts, leave it out</option>
              <option value="no">Count it</option>
            </select>
            <span className="entry-meta block">Or tag it transfer / not_transfer. A transfer category is left out even without the other leg.</span>
          </Row>
          <Row label="Stripe">
            <select
              aria-label={`Stripe payout override for ${entry.merchantName ?? entry.name}`}
              value={entry.stripePayout === true ? "yes" : entry.stripePayout === false ? "no" : "auto"}
              onChange={(event) => {
                const value = event.target.value;
                onEdit(entry, { stripePayout: value === "auto" ? null : value === "yes" });
              }}
              className="entry-meta bg-transparent border-b border-rule outline-none"
            >
              <option value="auto">Detect</option>
              <option value="yes">DIBS Stripe payout, leave it out</option>
              <option value="no">Count it</option>
            </select>
            <span className="entry-meta block">Or tag it stripe_payout / count_stripe. Card charges that start with “STRIPE *” still count.</span>
          </Row>
        </Group>

        <Group label="Labelling">
          <Row label="Label">
            {entry.goalId ? (
              "Paid from a goal"
            ) : budget || inflow ? (
              <LabelPicker entry={entry} budget={budget} onLabel={onLabel} />
            ) : (
              (entry.label ?? "Unlabelled")
            )}
          </Row>
          {source ? (
            <Row label="Labelled by">
              {source === LabelSource.RULE ? (
                <>
                  a rule{" "}
                  <Link href="/settings" className="entry-link">
                    view rules →
                  </Link>
                  {entry.ruleId ? <span className="entry-meta block truncate">{entry.ruleId}</span> : null}
                </>
              ) : (
                "you"
              )}
            </Row>
          ) : null}
          <Row label="Business">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={Boolean(entry.business)} onChange={(event) => onBusiness(entry, event.target.checked)} />
              {inflow ? "DIBS paying me back" : "paid for DIBS"}
            </label>
            <span className="entry-meta block">left out of entry and spending, tallied as what DIBS owes you</span>
          </Row>
          <Row label="Booked to">
            <input
              type="month"
              className="figure bg-transparent"
              value={entry.monthYear}
              onChange={(event) => {
                if (event.target.value && event.target.value !== entry.monthYear) onBook(entry, event.target.value);
              }}
            />
            {entry.bookedMonth ? (
              <button type="button" className="entry-meta ml-3 hover:text-accent" onClick={() => onBook(entry, null)}>
                back to {formatMonthYear(entry.date.slice(0, 7))}
              </button>
            ) : (
              <span className="entry-meta block">the month this counts toward; defaults to the date</span>
            )}
          </Row>
          <Row label="Tags">
            <TagEditor entry={entry} vocabulary={vocabulary} onTags={onTags} />
            {entry.tags?.length && entry.tagSource === LabelSource.RULE ? (
              <span className="entry-meta block">added by rules · editing makes them yours</span>
            ) : null}
          </Row>
        </Group>

        <Group label="Merchant">
          {entry.merchantName ? <Row label="Name">{entry.merchantName}</Row> : null}
          {entry.website ? (
            <Row label="Website">
              <a className="entry-link" href={`https://${entry.website.replace(/^https?:\/\//, "")}`} target="_blank" rel="noreferrer">
                {entry.website}
              </a>
            </Row>
          ) : null}
          {place ? <Row label="Location">{place}</Row> : null}
          {entry.counterparties?.length ? (
            <Row label="Counterparties">
              {entry.counterparties.map((party) => (
                <span key={`${party.name}-${party.type}`} className="block">
                  {party.name} <span className="entry-meta">· {humanize(party.type)}</span>
                </span>
              ))}
            </Row>
          ) : null}
          <Row label="Bank text">
            <span className="figure text-[length:var(--text-small)]">{charge}</span>
          </Row>
        </Group>

        <Group label="Plaid">
          {entry.categoryPrimary ? (
            <Row label="Category">
              {humanize(entry.categoryPrimary)}
              {entry.categoryDetailed ? (
                <span className="entry-meta block">{humanize(entry.categoryDetailed.replace(`${entry.categoryPrimary}_`, ""))}</span>
              ) : null}
            </Row>
          ) : null}
          {entry.categoryConfidence ? <Row label="Confidence">{humanize(entry.categoryConfidence)}</Row> : null}
          {entry.paymentChannel ? <Row label="Channel">{humanize(entry.paymentChannel)}</Row> : null}
          {entry.authorizedDate && entry.authorizedDate !== entry.date ? <Row label="Authorized">{day(entry.authorizedDate)}</Row> : null}
          <Row label="Posted">{day(entry.date)}</Row>
        </Group>

        <Group label="Record">
          <Row label="Transaction">
            <span className="figure text-[length:var(--text-small)]">{entry.id}</span>
          </Row>
          {entry.pendingTransactionId ? (
            <Row label="Was pending as">
              <span className="figure text-[length:var(--text-small)]">{entry.pendingTransactionId}</span>
            </Row>
          ) : null}
          {entry.accountId ? (
            <Row label="Account">
              <span className="figure text-[length:var(--text-small)]">{entry.accountId}</span>
            </Row>
          ) : null}
          {stamp(entry.createdAt) ? <Row label="First synced">{stamp(entry.createdAt)}</Row> : null}
          {stamp(entry.updatedAt) ? <Row label="Last updated">{stamp(entry.updatedAt)}</Row> : null}
        </Group>
      </div>
    </dialog>
  );
}
