"use client";

import {
  budgetUsage,
  groupLineEntries,
  monthReport,
  osStatusOf,
  settlementContextMonths,
  settleLedger,
  toMonthYear,
  totalLineEntries,
  LabelSource,
  type LineEntry,
  type LineEntryView,
  type MonthReport,
  type MonthYear,
  GoalStatus,
  type BusinessSummary,
  type Goal,
  type SavingsSummary,
} from "@myos/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchBudget } from "@/lib/budgetsClient";
import { fetchGoals, fetchSavings } from "@/lib/goalsClient";
import { fetchPastReports, regenerateReport } from "@/lib/reportsClient";
import {
  fetchBusinessSummary,
  fetchLineEntries,
  patchLineEntry,
  syncTransactions,
  type LineEntryEdit,
} from "@/lib/transactionsClient";
import useMonthlySource from "./useMonthlySource";

export type SyncState = {
  syncing: boolean;
  error: string | null;
  version: number;
  institutions: string[];
  syncedAt: Date | null;
  autoLabelled: number;
};

/**
 * The ledger renders straight away while a bank sync runs in the background;
 * if the sync changed anything, the ledger and history are fetched again.
 */
export default function useFinance({ historyMonths = 6, initialMonth }: { historyMonths?: number; initialMonth?: MonthYear } = {}) {
  const [monthYear, setMonthYear] = useState<MonthYear>(() => initialMonth ?? toMonthYear());
  const isCurrent = monthYear === toMonthYear();
  const isOpen = monthYear >= toMonthYear();
  const [sync, setSync] = useState<SyncState>({
    syncing: true,
    error: null,
    version: 0,
    institutions: [],
    syncedAt: null,
    autoLabelled: 0,
  });
  const budget = useMonthlySource(monthYear, fetchBudget);
  const stored = useMonthlySource(monthYear, fetchLineEntries, sync.version);
  const [neighborLoad, setNeighborLoad] = useState<{ monthYear: MonthYear; rows: LineEntryView[] } | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [past, setPast] = useState<{ reports: MonthReport[]; error: string | null } | null>(null);
  const [savings, setSavings] = useState<SavingsSummary | null>(null);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [business, setBusiness] = useState<BusinessSummary | null>(null);
  const [businessVersion, setBusinessVersion] = useState(0);

  useEffect(() => {
    let ignore = false;
    fetchBusinessSummary()
      .then((summary) => {
        if (!ignore) setBusiness(summary);
      })
      .catch(() => {});
    return () => {
      ignore = true;
    };
  }, [sync.version, businessVersion]);
  const [reportsVersion, setReportsVersion] = useState(0);
  const [regenerating, setRegenerating] = useState(false);
  const [regenerateError, setRegenerateError] = useState<string | null>(null);

  useEffect(() => {
    let ignore = false;
    syncTransactions()
      .then(({ items, reports }) => {
        if (ignore) return;
        const changed = reports.length > 0 || items.some((item) => item.months.length > 0);
        setSync((prev) => ({
          syncing: false,
          error: null,
          version: changed ? prev.version + 1 : prev.version,
          institutions: items.map((item) => item.institution),
          syncedAt: new Date(),
          autoLabelled: items.reduce((sum, item) => sum + (item.autoLabelled ?? 0), 0),
        }));
      })
      .catch((err: Error) => {
        if (!ignore) setSync((prev) => ({ ...prev, syncing: false, error: err.message }));
      });
    return () => {
      ignore = true;
    };
  }, []);

  useEffect(() => {
    let ignore = false;
    fetchPastReports(historyMonths)
      .then((reports) => ({ reports, error: null }))
      .catch((err: Error) => ({ reports: [], error: err.message }))
      .then((result) => {
        if (!ignore) setPast(result);
      });
    return () => {
      ignore = true;
    };
  }, [historyMonths, sync.version, reportsVersion]);

  useEffect(() => {
    let ignore = false;
    Promise.all([fetchSavings(), fetchGoals()])
      .then(([summary, loadedGoals]) => {
        if (ignore) return;
        setSavings(summary);
        setGoals(loadedGoals.filter((goal) => goal.status === GoalStatus.ACTIVE));
      })
      .catch(() => {});
    return () => {
      ignore = true;
    };
  }, [sync.version, reportsVersion]);

  const regenerate = useCallback(async () => {
    setRegenerating(true);
    setRegenerateError(null);
    try {
      await regenerateReport(monthYear);
      setReportsVersion((v) => v + 1);
    } catch (err) {
      setRegenerateError((err as Error).message);
    } finally {
      setRegenerating(false);
    }
  }, [monthYear]);

  useEffect(() => {
    const months = settlementContextMonths(monthYear).filter((month) => month !== monthYear);
    let ignore = false;
    Promise.all(months.map((month) => fetchLineEntries(month).catch(() => [] as LineEntry[])))
      .then((lists) => {
        if (!ignore) setNeighborLoad({ monthYear, rows: lists.flat() });
      })
      .catch(() => {
        if (!ignore) setNeighborLoad({ monthYear, rows: [] });
      });
    return () => {
      ignore = true;
    };
  }, [monthYear, sync.version]);

  const monthRows = useMemo(() => stored.data ?? [], [stored.data]);
  const neighbors = useMemo(
    () => (neighborLoad?.monthYear === monthYear ? neighborLoad.rows : []),
    [neighborLoad, monthYear],
  );
  const context = useMemo(() => [...monthRows, ...neighbors], [monthRows, neighbors]);
  const settlement = useMemo(() => settleLedger(context), [context]);
  const groups = useMemo(() => groupLineEntries(monthRows, settlement), [monthRows, settlement]);
  const totals = useMemo(() => totalLineEntries(groups, settlement), [groups, settlement]);
  const report = useMemo(
    () => monthReport(monthYear, budget.data, monthRows, { projected: isCurrent, context }),
    [monthYear, budget.data, monthRows, isCurrent, context],
  );
  const usage = useMemo(() => {
    if (!budget.data) return null;
    const entry = isOpen ? Math.max(report.entry, budget.data.income) : report.entry;
    return budgetUsage(budget.data, totals.usedByLabel, { unlabelledSpent: totals.spentUnlabelled, entry });
  }, [budget.data, totals, report.entry, isOpen]);

  const updateStored = stored.update;
  // The latest edit per entry: a slower, older save must not overwrite a newer one
  const pending = useRef(new Map<string, number>());
  const saveEntry = useCallback(
    async (entry: LineEntryView, patch: LineEntryEdit) => {
      setSaveError(null);
      const seq = (pending.current.get(entry.id) ?? 0) + 1;
      pending.current.set(entry.id, seq);
      const latest = () => pending.current.get(entry.id) === seq;
      // Moving a transaction to another month waits for the server; everything else shows at once
      const optimistic = patch.bookedMonth === undefined;
      let before: LineEntry | undefined;
      if (optimistic) {
        updateStored((rows) =>
          rows.map((row) => {
            if (row.id !== entry.id) return row;
            before = row;
            const next: LineEntry = { ...row, ...patch } as LineEntry;
            if (patch.reimbursesId === null) delete next.reimbursesId;
            if (patch.ownTransfer === null) delete next.ownTransfer;
            if (patch.stripePayout === null) delete next.stripePayout;
            if (patch.skipReimbursementMatch === false) delete next.skipReimbursementMatch;
            return patch.label !== undefined ? { ...next, osStatus: osStatusOf(patch.label), labelSource: LabelSource.MANUAL, ruleId: undefined } : next;
          }),
        );
      }
      try {
        const saved = await patchLineEntry(entry, patch);
        if (!latest()) return;
        updateStored((rows) => [
          ...rows.filter((row) => row.id !== saved.id),
          ...(saved.monthYear === entry.monthYear ? [saved] : []),
        ]);
      } catch (err) {
        if (!latest()) return;
        if (optimistic && before) {
          const original = before;
          updateStored((rows) => rows.map((row) => (row.id === original.id ? original : row)));
        }
        setSaveError(`Couldn't save ${entry.name}: ${(err as Error).message}`);
      }
    },
    [updateStored],
  );
  const labelEntry = useCallback((entry: LineEntryView, label: string) => saveEntry(entry, { label }), [saveEntry]);
  const tagEntry = useCallback((entry: LineEntryView, tags: string[]) => saveEntry(entry, { tags }), [saveEntry]);
  const markBusiness = useCallback(
    async (entry: LineEntryView, isBusiness: boolean) => {
      await saveEntry(entry, { business: isBusiness });
      setBusinessVersion((v) => v + 1);
    },
    [saveEntry],
  );
  const bookEntry = useCallback(
    (entry: LineEntryView, bookedMonth: MonthYear | null) => saveEntry(entry, { bookedMonth }),
    [saveEntry],
  );

  const history = useMemo(() => {
    if (!past) return null;
    return isCurrent ? past.reports.map((r) => (r.monthYear === monthYear ? report : r)) : past.reports;
  }, [past, isCurrent, monthYear, report]);

  return {
    monthYear,
    setMonthYear,
    sync,
    budget: { usage, projected: isOpen, loading: budget.loading, error: budget.error },
    transactions: {
      groups,
      totals,
      context,
      budget: budget.data,
      labelEntry,
      tagEntry,
      bookEntry,
      markBusiness,
      editEntry: saveEntry,
      loading: stored.loading,
      sync,
      errors: { api: stored.error, sync: sync.error, save: saveError },
    },
    report: {
      report,
      inProgress: isCurrent,
      regenerate,
      regenerating,
      regenerateError,
      goals,
      businessOwed: business?.owed ?? null,
      onAssigned: () => setReportsVersion((v) => v + 1),
      savingsMonth: savings?.months.find((month) => month.monthYear === monthYear) ?? null,
      loading: budget.loading || stored.loading,
    },
    history: { reports: history, loading: past === null, error: past?.error ?? null },
  };
}
