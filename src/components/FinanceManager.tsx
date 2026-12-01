import React, { useState, useEffect, useMemo } from "react";
import {
  TrendingUp,
  TrendingDown,
  ArrowLeftRight,
  Plus,
  Trash2,
  Pencil,
  CheckCircle2,
  Calendar,
  Printer,
  FileText,
  Download,
  Search,
  X,
  Wallet,
  Scale,
  AlertTriangle,
  Banknote,
  CreditCard,
  Smartphone,
  Layers,
  RotateCcw,
} from "lucide-react";
import { useAuth } from "./AuthContext";
import { useCurrency } from "../App";
import { formatPaymentMethodLabel } from "./POS";
import { getLocalDateString } from "../lib/licenseStatus";
import {
  exportReportToCsv,
  exportReportToPdf,
  printReportDocument,
} from "../lib/reportExport";
import {
  getCacheItem,
  setCacheItem,
  queueOfflineMutation,
} from "../lib/offlineSync";

interface Expense {
  id: number;
  description: string;
  category: string;
  amount: number;
  supplier?: string;
  invoiceNumber?: string;
  quantityPurchased?: number;
  unitCost?: number;
  date: string;
}

interface FinancialReport {
  revenue: {
    pos: number;
    mealsRevenue: number;
    drinksRevenue: number;
    orders: number;
    total: number;
  };
  cogs: {
    pos: number;
    drinkCogs: number;
    mealCogs: number;
    ingredientPurchases: number;
    drinkRestockPurchases: number;
    orders: number;
    total: number;
  };
  grossProfit: number;
  expenses: number;
  operatingExpenses: number;
  netProfit: number;
  netProfitAfterOverhead: number;
}

interface CashFlowEntry {
  id: string;
  type: "INFLOW" | "OUTFLOW";
  timestamp: number;
  dateStr: string;
  shortDateStr: string;
  reference: string;
  description: string;
  subtext: string;
  categoryOrMethod: string;
  rawCategoryOrMethod: string;
  amount: number;
  signedAmount: number;
  runningBalance: number;
}

type DatePreset = "ALL" | "TODAY" | "YESTERDAY" | "LAST_7" | "MTD" | "CUSTOM";

const CATEGORY_META: Record<
  string,
  { label: string; short: string; bar: string; text: string; bg: string }
> = {
  RAW_INGREDIENTS: {
    label: "Raw Ingredients",
    short: "Ingredients",
    bar: "bg-red-500",
    text: "text-red-600 dark:text-red-400",
    bg: "bg-red-500/10",
  },
  DRINK_RESTOCK: {
    label: "Drink Restock",
    short: "Drinks",
    bar: "bg-amber-500",
    text: "text-amber-600 dark:text-amber-400",
    bg: "bg-amber-500/10",
  },
  SNACK_RESTOCK: {
    label: "Snack & Sweets",
    short: "Snacks",
    bar: "bg-orange-500",
    text: "text-orange-600 dark:text-orange-400",
    bg: "bg-orange-500/10",
  },
  PACKAGING: {
    label: "Packaging",
    short: "Packaging",
    bar: "bg-sky-500",
    text: "text-sky-600 dark:text-sky-400",
    bg: "bg-sky-500/10",
  },
  UTILITIES: {
    label: "Utilities",
    short: "Utilities",
    bar: "bg-violet-500",
    text: "text-violet-600 dark:text-violet-400",
    bg: "bg-violet-500/10",
  },
  LABOR: {
    label: "Staff Wages",
    short: "Wages",
    bar: "bg-emerald-500",
    text: "text-emerald-600 dark:text-emerald-400",
    bg: "bg-emerald-500/10",
  },
  OVERHEAD: {
    label: "Overhead",
    short: "Overhead",
    bar: "bg-slate-500",
    text: "text-slate-600 dark:text-zinc-400",
    bg: "bg-slate-500/10",
  },
};

function getEmptyForm() {
  return {
    description: "",
    category: "RAW_INGREDIENTS",
    supplier: "",
    invoiceNumber: "",
    quantityPurchased: "1",
    unitCost: "",
    amount: "",
    date: getLocalDateString(),
  };
}

interface FinanceManagerProps {
  isSidebarCollapsed?: boolean;
}

export default function FinanceManager({ isSidebarCollapsed = false }: FinanceManagerProps) {
  const { fetchWithAuth } = useAuth();
  const { currency, formatCurrency, zarRate } = useCurrency();

  const [report, setReport] = useState<FinancialReport | null>(null);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [recentInflows, setRecentInflows] = useState<any[]>([]);
  const [activeLedgerTab, setActiveLedgerTab] = useState<"OUTFLOW" | "INFLOW" | "CASH_FLOW">(
    "CASH_FLOW",
  );
  const [datePreset, setDatePreset] = useState<DatePreset>("ALL");
  const [startDate, setStartDate] = useState<string>("");
  const [endDate, setEndDate] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [categoryFilter, setCategoryFilter] = useState<string>("ALL");
  const [paymentFilter, setPaymentFilter] = useState<string>("ALL");
  const [cashFlowTypeFilter, setCashFlowTypeFilter] = useState<"ALL" | "INFLOW" | "OUTFLOW">("ALL");

  const [form, setForm] = useState(getEmptyForm);
  const [entryCurrency, setEntryCurrency] = useState<"USD" | "ZAR">(currency);
  const [editingExpenseId, setEditingExpenseId] = useState<number | null>(null);
  const [pendingDeleteExpense, setPendingDeleteExpense] = useState<Expense | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [toastMsg, setToastMsg] = useState<{ text: string; type: "success" | "error" } | null>(
    null,
  );

  const showToast = (text: string, type: "success" | "error" = "success") => {
    setToastMsg({ text, type });
    setTimeout(() => setToastMsg(null), 3200);
  };

  const applyDatePreset = (preset: DatePreset) => {
    setDatePreset(preset);
    const now = new Date();
    const todayStr = getLocalDateString(now);
    if (preset === "ALL") {
      setStartDate("");
      setEndDate("");
    } else if (preset === "TODAY") {
      setStartDate(todayStr);
      setEndDate(todayStr);
    } else if (preset === "YESTERDAY") {
      const y = new Date(now);
      y.setDate(y.getDate() - 1);
      const yStr = getLocalDateString(y);
      setStartDate(yStr);
      setEndDate(yStr);
    } else if (preset === "LAST_7") {
      const s = new Date(now);
      s.setDate(s.getDate() - 6);
      setStartDate(getLocalDateString(s));
      setEndDate(todayStr);
    } else if (preset === "MTD") {
      const first = new Date(now.getFullYear(), now.getMonth(), 1);
      setStartDate(getLocalDateString(first));
      setEndDate(todayStr);
    }
  };

  useEffect(() => {
    if (!startDate && !endDate) {
      Promise.all([
        getCacheItem<FinancialReport>("financial_report").catch(() => null),
        getCacheItem<Expense[]>("expenses").catch(() => null),
        getCacheItem<any[]>("pos_sales").catch(() => null),
      ]).then(([cachedRep, cachedExp, cachedSales]) => {
        if (cachedRep) setReport((prev) => prev ?? cachedRep);
        if (Array.isArray(cachedExp) && cachedExp.length > 0) {
          setExpenses((prev) => (prev.length === 0 ? cachedExp : prev));
        }
        if (Array.isArray(cachedSales) && cachedSales.length > 0) {
          setRecentInflows((prev) => (prev.length === 0 ? cachedSales : prev));
        }
      });
    }
    fetchFinancialData();
    const onSynced = (evt: Event) => {
      const detail = evt instanceof CustomEvent ? evt.detail : null;
      if (
        !startDate &&
        !endDate &&
        detail &&
        Array.isArray(detail.refreshedCaches) &&
        detail.refreshedCaches.includes("financial_report") &&
        detail.refreshedCaches.includes("expenses") &&
        detail.refreshedCaches.includes("pos_sales")
      ) {
        Promise.all([
          getCacheItem<FinancialReport>("financial_report").catch(() => null),
          getCacheItem<Expense[]>("expenses").catch(() => null),
          getCacheItem<any[]>("pos_sales").catch(() => null),
        ]).then(([cachedRep, cachedExp, cachedSales]) => {
          if (cachedRep) setReport(cachedRep);
          if (Array.isArray(cachedExp)) setExpenses(cachedExp);
          if (Array.isArray(cachedSales)) setRecentInflows(cachedSales);
        });
        return;
      }
      fetchFinancialData();
    };
    window.addEventListener("kota-data-synced", onSynced);
    return () => window.removeEventListener("kota-data-synced", onSynced);
  }, [startDate, endDate]);

  const fetchFinancialData = async () => {
    try {
      const params = new URLSearchParams();
      if (startDate) params.set("startDate", startDate);
      if (endDate) params.set("endDate", endDate);

      const [repRes, expRes, salesRes] = await Promise.all([
        fetchWithAuth(`/api/financial/report?${params.toString()}`),
        fetchWithAuth("/api/expenses"),
        fetchWithAuth("/api/pos/sales"),
      ]);

      if (repRes.ok) {
        const repData = await repRes.json();
        setReport(repData);
        if (!startDate && !endDate) setCacheItem("financial_report", repData).catch(() => {});
      }
      if (expRes.ok) {
        const expData = await expRes.json();
        setExpenses(expData);
        setCacheItem("expenses", expData).catch(() => {});
      }
      if (salesRes.ok) {
        const salesData = await salesRes.json();
        setRecentInflows(salesData);
        setCacheItem("pos_sales", salesData).catch(() => {});
      }
      return;
    } catch {
      // Offline — load from local IndexedDB cache
    }
    const [cachedRep, cachedExp, cachedSales] = await Promise.all([
      getCacheItem<FinancialReport>("financial_report"),
      getCacheItem<Expense[]>("expenses"),
      getCacheItem<any[]>("pos_sales"),
    ]);
    if (cachedRep) setReport(cachedRep);
    if (Array.isArray(cachedExp)) setExpenses(cachedExp);
    if (Array.isArray(cachedSales)) setRecentInflows(cachedSales);
  };

  const handleEntryCurrencySwitch = (nextCurrency: "USD" | "ZAR") => {
    if (nextCurrency === entryCurrency) return;
    const rate = zarRate || 18.5;
    const convertValue = (raw: string) => {
      const num = parseFloat(raw);
      if (Number.isNaN(num) || num <= 0) return raw;
      const converted = nextCurrency === "ZAR" ? num * rate : num / rate;
      return converted.toFixed(2);
    };
    setForm((prev) => ({
      ...prev,
      unitCost: convertValue(prev.unitCost),
      amount: convertValue(prev.amount),
    }));
    setEntryCurrency(nextCurrency);
  };

  const handleQtyOrUnitCostChange = (qtyStr: string, unitCostStr: string) => {
    const q = parseFloat(qtyStr);
    const u = parseFloat(unitCostStr);
    const calculatedAmount = !isNaN(q) && !isNaN(u) ? (q * u).toFixed(2) : form.amount;
    setForm({
      ...form,
      quantityPurchased: qtyStr,
      unitCost: unitCostStr,
      amount: calculatedAmount,
    });
  };

  const startEditExpense = (exp: Expense) => {
    setEditingExpenseId(exp.id);
    setEntryCurrency("USD");
    const parsedDate = exp.date ? new Date(exp.date) : new Date();
    const dateVal = !Number.isNaN(parsedDate.getTime())
      ? getLocalDateString(parsedDate)
      : getLocalDateString();
    setForm({
      description: exp.description || "",
      category: exp.category || "RAW_INGREDIENTS",
      supplier: exp.supplier || "",
      invoiceNumber: exp.invoiceNumber || "",
      quantityPurchased: String(exp.quantityPurchased || 1),
      unitCost: exp.unitCost ? String(Number(exp.unitCost)) : "",
      amount: String(Number(exp.amount || 0).toFixed(2)),
      date: dateVal,
    });
  };

  const cancelEditExpense = () => {
    setEditingExpenseId(null);
    setEntryCurrency(currency);
    setForm(getEmptyForm());
  };

  const handleSubmitExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    const rawTotal = parseFloat(form.amount);
    if (!rawTotal || rawTotal <= 0) {
      showToast("Enter a valid amount greater than 0", "error");
      return;
    }

    const rateDivisor = entryCurrency === "ZAR" ? zarRate || 18.5 : 1;
    const totalUsd = Number((rawTotal / rateDivisor).toFixed(2));
    const qtyNum = parseFloat(form.quantityPurchased) || 1;
    const rawUnit = parseFloat(form.unitCost);
    const unitUsd =
      !isNaN(rawUnit) && rawUnit > 0
        ? Number((rawUnit / rateDivisor).toFixed(4))
        : Number((totalUsd / qtyNum).toFixed(4));

    const payload = {
      description: form.description.trim(),
      category: form.category,
      supplier: form.supplier.trim(),
      invoiceNumber: form.invoiceNumber.trim(),
      quantityPurchased: qtyNum,
      unitCost: unitUsd,
      amount: totalUsd,
      date: form.date ? new Date(`${form.date}T12:00:00`).toISOString() : new Date().toISOString(),
    };

    setIsSubmitting(true);
    try {
      if (editingExpenseId !== null) {
        if (editingExpenseId < 0) {
          // Editing a locally queued offline entry
          const next = expenses.map((ex) =>
            ex.id === editingExpenseId ? { ...ex, ...payload } : ex,
          );
          setExpenses(next);
          setCacheItem("expenses", next).catch(() => {});
          cancelEditExpense();
          showToast("Updated local offline expense");
          return;
        }
        try {
          const res = await fetchWithAuth(`/api/expenses/${editingExpenseId}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          if (res.ok) {
            showToast("Expense entry updated");
            cancelEditExpense();
            fetchFinancialData();
          } else {
            const err = await res.json().catch(() => ({}));
            showToast(err.error || "Failed to update expense", "error");
          }
        } catch {
          await queueOfflineMutation({
            method: "PUT",
            url: `/api/expenses/${editingExpenseId}`,
            body: payload,
            description: `Update expense: ${payload.description}`,
          });
          const next = expenses.map((ex) =>
            ex.id === editingExpenseId ? { ...ex, ...payload } : ex,
          );
          setExpenses(next);
          setCacheItem("expenses", next).catch(() => {});
          cancelEditExpense();
          showToast("Updated offline — will auto-sync when online");
        }
        return;
      }

      try {
        const res = await fetchWithAuth("/api/expenses", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });

        if (res.ok) {
          showToast("Outflow recorded in Financial Ledger");
          setForm(getEmptyForm());
          fetchFinancialData();
        } else {
          const err = await res.json().catch(() => ({}));
          showToast(err.error || "Failed to record expense", "error");
        }
      } catch {
        await queueOfflineMutation({
          method: "POST",
          url: "/api/expenses",
          body: payload,
          description: `Expense: ${payload.description}`,
        });
        const localExp: Expense = { id: -Date.now(), ...payload };
        const next = [localExp, ...expenses];
        setExpenses(next);
        setCacheItem("expenses", next).catch(() => {});
        setForm(getEmptyForm());
        showToast("Saved offline — will auto-sync when online");
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmDeleteExpense = async () => {
    if (!pendingDeleteExpense) return;
    const id = pendingDeleteExpense.id;
    setPendingDeleteExpense(null);
    if (editingExpenseId === id) cancelEditExpense();
    try {
      const res = await fetchWithAuth(`/api/expenses/${id}`, { method: "DELETE" });
      if (res.ok) {
        showToast("Expense entry removed");
        fetchFinancialData();
      } else {
        showToast("Failed to remove expense", "error");
      }
    } catch {
      if (id > 0) {
        await queueOfflineMutation({
          method: "DELETE",
          url: `/api/expenses/${id}`,
          description: `Delete expense #${id}`,
        });
      }
      const next = expenses.filter((e) => e.id !== id);
      setExpenses(next);
      setCacheItem("expenses", next).catch(() => {});
      showToast("Removed offline — will auto-sync when online");
    }
  };

  const grossSales = report?.revenue.pos || 0;
  const mealsRev = report?.revenue.mealsRevenue || 0;
  const drinksRev = report?.revenue.drinksRevenue || 0;
  const ingredientPurchases = report?.cogs.ingredientPurchases || 0;
  const directDrinkCogs = report?.cogs.drinkCogs || 0;
  const netProfitFormula = grossSales - (ingredientPurchases + directDrinkCogs);
  const marginPct = grossSales > 0 ? (netProfitFormula / grossSales) * 100 : 0;
  const mealsShare = grossSales > 0 ? Math.min(100, Math.round((mealsRev / grossSales) * 100)) : 0;
  const drinksShare = grossSales > 0 ? Math.max(0, 100 - mealsShare) : 0;

  const {
    dateFilteredExpenses,
    dateFilteredInflows,
    visibleExpenses,
    visibleInflows,
    visibleCashFlow,
    cashFlowTotals,
    categoryBreakdown,
    paymentBreakdown,
  } = useMemo(() => {
    const minTs = startDate ? new Date(`${startDate}T00:00:00`).getTime() : null;
    const maxTs = endDate ? new Date(`${endDate}T23:59:59.999`).getTime() : null;
    const withinRange = (rawDate: string) => {
      const ts = new Date(rawDate).getTime();
      if (Number.isNaN(ts)) return true;
      if (minTs !== null && ts < minTs) return false;
      if (maxTs !== null && ts > maxTs) return false;
      return true;
    };

    const nextExpenses = expenses.filter((e) => withinRange(e.date));
    const nextInflows = recentInflows.filter((tx) => withinRange(tx.timestamp));

    // Category spend mix for visual breakdown
    const catTotals: Record<string, number> = {};
    let totalOutflow = 0;
    for (const exp of nextExpenses) {
      const amt = Number(exp.amount || 0);
      totalOutflow += amt;
      const key = exp.category || "OVERHEAD";
      catTotals[key] = (catTotals[key] || 0) + amt;
    }
    const catList = Object.entries(catTotals)
      .map(([key, total]) => ({
        key,
        total,
        pct: totalOutflow > 0 ? (total / totalOutflow) * 100 : 0,
        meta: CATEGORY_META[key] || CATEGORY_META.OVERHEAD,
      }))
      .sort((a, b) => b.total - a.total);

    // Payment method split for POS inflows
    const payTotals = { CASH: 0, CARD: 0, ECOCASH: 0 };
    let totalInflow = 0;
    for (const tx of nextInflows) {
      const amt = Number(tx.totalAmount || 0);
      totalInflow += amt;
      const m = (tx.paymentMethod || "CASH").toUpperCase();
      if (m === "CARD") payTotals.CARD += amt;
      else if (m === "MOBILE_MONEY" || m === "ECOCASH") payTotals.ECOCASH += amt;
      else payTotals.CASH += amt;
    }

    // Build chronological running balance for full Cash Flow statement
    const rawMixed: Omit<CashFlowEntry, "runningBalance">[] = [
      ...nextInflows.map((tx) => {
        const amt = Number(tx.totalAmount || 0);
        const dt = new Date(tx.timestamp);
        const itemsText = (tx.items || [])
          .map((i: any) => `${i.quantity}x ${i.itemName}`)
          .join(", ");
        const normalizedMethod =
          (tx.paymentMethod || "CASH").toUpperCase() === "MOBILE_MONEY"
            ? "ECOCASH"
            : (tx.paymentMethod || "CASH").toUpperCase();
        return {
          id: `in-${tx.id}`,
          type: "INFLOW" as const,
          timestamp: dt.getTime() || 0,
          dateStr: dt.toLocaleString(),
          shortDateStr: dt.toLocaleString(undefined, {
            day: "2-digit",
            month: "short",
            hour: "2-digit",
            minute: "2-digit",
            hour12: false,
          }),
          reference: tx.ticketNumber || `#ORD-${1000 + tx.id}`,
          description: itemsText || "POS Sale",
          subtext: tx.cashierName ? `Cashier: ${tx.cashierName}` : "",
          categoryOrMethod: formatPaymentMethodLabel(tx.paymentMethod),
          rawCategoryOrMethod: normalizedMethod,
          amount: amt,
          signedAmount: amt,
        };
      }),
      ...nextExpenses.map((exp) => {
        const amt = Number(exp.amount || 0);
        const dt = new Date(exp.date);
        const meta = CATEGORY_META[exp.category] || CATEGORY_META.OVERHEAD;
        return {
          id: `out-${exp.id}`,
          type: "OUTFLOW" as const,
          timestamp: dt.getTime() || 0,
          dateStr: dt.toLocaleDateString(),
          shortDateStr: dt.toLocaleDateString(undefined, {
            day: "2-digit",
            month: "short",
            year: "2-digit",
          }),
          reference: exp.invoiceNumber || "EXP",
          description: exp.description,
          subtext: exp.supplier || "",
          categoryOrMethod: meta.label,
          rawCategoryOrMethod: exp.category,
          amount: amt,
          signedAmount: -amt,
        };
      }),
    ];

    const asc = [...rawMixed].sort((a, b) => a.timestamp - b.timestamp);
    let balance = 0;
    const withBalance: CashFlowEntry[] = asc.map((entry) => {
      balance += entry.signedAmount;
      return { ...entry, runningBalance: balance };
    });
    withBalance.reverse();

    const q = searchQuery.trim().toLowerCase();

    const filteredOut = nextExpenses.filter((exp) => {
      if (categoryFilter !== "ALL" && exp.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        (exp.description || "").toLowerCase().includes(q) ||
        (exp.supplier || "").toLowerCase().includes(q) ||
        (exp.invoiceNumber || "").toLowerCase().includes(q) ||
        (exp.category || "").toLowerCase().includes(q)
      );
    });

    const filteredIn = nextInflows.filter((tx) => {
      const m = (tx.paymentMethod || "CASH").toUpperCase();
      const normM = m === "MOBILE_MONEY" ? "ECOCASH" : m;
      if (paymentFilter !== "ALL" && normM !== paymentFilter) return false;
      if (!q) return true;
      const itemsText = (tx.items || []).map((i: any) => i.itemName).join(" ").toLowerCase();
      return (
        (tx.ticketNumber || "").toLowerCase().includes(q) ||
        (tx.cashierName || "").toLowerCase().includes(q) ||
        itemsText.includes(q) ||
        formatPaymentMethodLabel(tx.paymentMethod).toLowerCase().includes(q)
      );
    });

    const filteredMixed = withBalance.filter((entry) => {
      if (cashFlowTypeFilter !== "ALL" && entry.type !== cashFlowTypeFilter) return false;
      if (!q) return true;
      return (
        entry.description.toLowerCase().includes(q) ||
        entry.reference.toLowerCase().includes(q) ||
        entry.subtext.toLowerCase().includes(q) ||
        entry.categoryOrMethod.toLowerCase().includes(q)
      );
    });

    return {
      dateFilteredExpenses: nextExpenses,
      dateFilteredInflows: nextInflows,
      visibleExpenses: filteredOut,
      visibleInflows: filteredIn,
      visibleCashFlow: filteredMixed,
      cashFlowTotals: {
        totalInflow,
        totalOutflow,
        netCashFlow: totalInflow - totalOutflow,
      },
      categoryBreakdown: catList,
      paymentBreakdown: payTotals,
    };
  }, [
    expenses,
    recentInflows,
    startDate,
    endDate,
    searchQuery,
    categoryFilter,
    paymentFilter,
    cashFlowTypeFilter,
  ]);

  const buildReportConfig = () => {
    const period =
      startDate || endDate ? `${startDate || "Start"} to ${endDate || "Today"}` : "All Time";
    const summary = [
      { label: "Gross Sales", value: formatCurrency(grossSales) },
      { label: "Ingredients", value: formatCurrency(ingredientPurchases) },
      { label: "Drink COGS", value: formatCurrency(directDrinkCogs) },
      {
        label: "Net Profit",
        value: `${formatCurrency(netProfitFormula)} (${marginPct.toFixed(1)}%)`,
      },
    ];

    if (activeLedgerTab === "OUTFLOW") {
      return {
        title: "Financial Ledger — Outflow Report",
        subtitle: period,
        filename: `kota-nation-finance-outflow-${getLocalDateString()}`,
        summary,
        headers: ["Date", "Invoice", "Description", "Supplier", "Category", "Qty", "Amount"],
        rows: visibleExpenses.map((e) => [
          new Date(e.date).toLocaleDateString(),
          e.invoiceNumber || "—",
          e.description,
          e.supplier || "—",
          (CATEGORY_META[e.category] || CATEGORY_META.OVERHEAD).label,
          String(e.quantityPurchased || 1),
          formatCurrency(e.amount),
        ]),
      };
    }

    if (activeLedgerTab === "CASH_FLOW") {
      return {
        title: "Financial Ledger — Cash Flow Statement (Inflow & Outflow)",
        subtitle: period,
        filename: `kota-nation-cash-flow-${getLocalDateString()}`,
        summary: [
          { label: "Total POS Inflow", value: `+${formatCurrency(cashFlowTotals.totalInflow)}` },
          { label: "Total Outflow", value: `-${formatCurrency(cashFlowTotals.totalOutflow)}` },
          {
            label: "Net Cash Flow",
            value: `${cashFlowTotals.netCashFlow >= 0 ? "+" : "-"}${formatCurrency(Math.abs(cashFlowTotals.netCashFlow))}`,
          },
          { label: "Entries", value: String(visibleCashFlow.length) },
        ],
        headers: [
          "Date",
          "Type",
          "Reference",
          "Description",
          "Method / Category",
          "Inflow",
          "Outflow",
          "Balance",
        ],
        rows: visibleCashFlow.map((entry) => [
          entry.dateStr,
          entry.type === "INFLOW" ? "POS Inflow" : "Outflow",
          entry.reference,
          entry.subtext ? `${entry.description} (${entry.subtext})` : entry.description,
          entry.categoryOrMethod,
          entry.type === "INFLOW" ? formatCurrency(entry.amount) : "—",
          entry.type === "OUTFLOW" ? formatCurrency(entry.amount) : "—",
          `${entry.runningBalance >= 0 ? "" : "-"}${formatCurrency(Math.abs(entry.runningBalance))}`,
        ]),
      };
    }

    return {
      title: "Financial Ledger — POS Inflow Report",
      subtitle: period,
      filename: `kota-nation-finance-inflow-${getLocalDateString()}`,
      summary,
      headers: ["Ticket #", "Date", "Cashier", "Items", "Payment", "Revenue"],
      rows: visibleInflows.map((tx) => [
        tx.ticketNumber || `#ORD-${1000 + tx.id}`,
        new Date(tx.timestamp).toLocaleString(),
        tx.cashierName || "CASHIER",
        (tx.items || []).map((i: any) => `${i.quantity}x ${i.itemName}`).join(", "),
        formatPaymentMethodLabel(tx.paymentMethod),
        formatCurrency(tx.totalAmount),
      ]),
    };
  };

  const totalFlowVolume = cashFlowTotals.totalInflow + cashFlowTotals.totalOutflow;
  const inflowSharePct =
    totalFlowVolume > 0 ? Math.round((cashFlowTotals.totalInflow / totalFlowVolume) * 100) : 0;

  const parsedFormAmount = parseFloat(form.amount);
  const activeCurrencySymbol = entryCurrency === "ZAR" ? "R" : "$";
  const convertedPreviewText =
    !Number.isNaN(parsedFormAmount) && parsedFormAmount > 0
      ? entryCurrency === "ZAR"
        ? `≈ $${(parsedFormAmount / (zarRate || 18.5)).toFixed(2)} USD`
        : `≈ R ${(parsedFormAmount * (zarRate || 18.5)).toFixed(2)} ZAR`
      : null;

  return (
    <div className="h-full min-h-0 w-full flex flex-col gap-2.5 overflow-hidden transition-all duration-300 ease-in-out">
      {toastMsg && (
        <div
          className={`fixed top-4 right-4 z-50 flex items-center gap-2 px-3.5 py-2.5 rounded-xl shadow-xl border text-xs font-bold ${
            toastMsg.type === "error"
              ? "bg-red-950/95 text-red-200 border-red-700"
              : "bg-emerald-950/95 text-emerald-200 border-emerald-700"
          }`}
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{toastMsg.text}</span>
        </div>
      )}

      {/* Header, Quick Date Presets, Date Range & Report Exports */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-extrabold text-slate-900 dark:text-white tracking-tight leading-tight">
            Financial Ledger
          </h2>
          <p className="text-[11px] text-slate-500 dark:text-zinc-400">
            Cash flow statement, expense tracking, payment mix &amp; live profit margin
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="inline-flex p-0.5 rounded-lg bg-white dark:bg-[#121214] border border-slate-200 dark:border-zinc-800">
            {(
              [
                { id: "ALL", label: "All" },
                { id: "TODAY", label: "Today" },
                { id: "YESTERDAY", label: "Yesterday" },
                { id: "LAST_7", label: "7D" },
                { id: "MTD", label: "MTD" },
              ] as const
            ).map((btn) => (
              <button
                key={btn.id}
                type="button"
                onClick={() => applyDatePreset(btn.id)}
                className={`px-2 py-1 rounded-md text-[11px] font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  datePreset === btn.id
                    ? "bg-gradient-to-r from-[#DC2626] to-[#EA580C] text-white shadow-xs"
                    : "text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white"
                }`}
              >
                {btn.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 bg-white dark:bg-[#121214] px-2 py-1 rounded-lg border border-slate-200 dark:border-zinc-800">
            <Calendar className="w-3.5 h-3.5 text-red-600 shrink-0" />
            <input
              type="date"
              value={startDate}
              onChange={(e) => {
                setDatePreset("CUSTOM");
                setStartDate(e.target.value);
              }}
              aria-label="Start date"
              className="text-[11px] font-mono bg-transparent text-slate-900 dark:text-white focus:outline-none"
            />
            <span className="text-xs text-slate-400">-</span>
            <input
              type="date"
              value={endDate}
              onChange={(e) => {
                setDatePreset("CUSTOM");
                setEndDate(e.target.value);
              }}
              aria-label="End date"
              className="text-[11px] font-mono bg-transparent text-slate-900 dark:text-white focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={() => printReportDocument(buildReportConfig())}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-200 text-xs font-bold hover:border-red-500 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5 text-red-600" />
            <span>Print</span>
          </button>
          <button
            type="button"
            onClick={() => exportReportToPdf(buildReportConfig())}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-200 text-xs font-bold hover:border-red-500 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FileText className="w-3.5 h-3.5 text-orange-500" />
            <span>PDF</span>
          </button>
          <button
            type="button"
            onClick={() => exportReportToCsv(buildReportConfig())}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 dark:bg-zinc-800 text-white text-xs font-bold hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>CSV</span>
          </button>
        </div>
      </div>

      {/* Executive 4-Card Live Financial Overview */}
      <div className="shrink-0 grid grid-cols-2 md:grid-cols-4 gap-2">
        {/* 1. POS Revenue */}
        <div className="p-2.5 rounded-xl bg-white dark:bg-[#121214] border border-slate-200 dark:border-zinc-800/80 shadow-xs space-y-1.5">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] font-bold text-slate-500 dark:text-zinc-400">
              POS Sales Inflow
            </span>
            <TrendingUp className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
          </div>
          <p className="text-base lg:text-lg font-extrabold font-mono tabular-nums text-slate-900 dark:text-white leading-none">
            {formatCurrency(grossSales)}
          </p>
          <div className="space-y-1">
            <div className="w-full h-1.5 rounded-full bg-slate-100 dark:bg-zinc-800 overflow-hidden flex">
              <div
                className="bg-gradient-to-r from-[#DC2626] to-[#EA580C] h-full"
                style={{ width: `${mealsShare}%` }}
              />
              <div className="bg-amber-400 h-full" style={{ width: `${drinksShare}%` }} />
            </div>
            <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-slate-500 dark:text-zinc-400">
              <span>Meals {formatCurrency(mealsRev)}</span>
              <span>Drinks {formatCurrency(drinksRev)}</span>
            </div>
          </div>
        </div>

        {/* 2. Outflow & COGS */}
        <div className="p-2.5 rounded-xl bg-white dark:bg-[#121214] border border-slate-200 dark:border-zinc-800/80 shadow-xs space-y-1.5">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] font-bold text-slate-500 dark:text-zinc-400">
              Purchases &amp; COGS
            </span>
            <TrendingDown className="w-3.5 h-3.5 text-red-500 shrink-0" />
          </div>
          <p className="text-base lg:text-lg font-extrabold font-mono tabular-nums text-red-600 dark:text-red-400 leading-none">
            {formatCurrency(ingredientPurchases + directDrinkCogs)}
          </p>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] font-mono tabular-nums text-slate-500 dark:text-zinc-400">
            <span>Ingr. {formatCurrency(ingredientPurchases)}</span>
            <span>&middot;</span>
            <span>Drinks {formatCurrency(directDrinkCogs)}</span>
          </div>
        </div>

        {/* 3. Live Net Profit & Margin */}
        <div className="p-2.5 rounded-xl bg-[#121214] text-white border border-zinc-800 shadow-xs space-y-1.5">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] font-bold text-zinc-400">Live Net Margin</span>
            <span
              className={`text-[10px] font-mono font-extrabold tabular-nums ${
                marginPct >= 30
                  ? "text-emerald-400"
                  : marginPct >= 0
                    ? "text-amber-400"
                    : "text-red-400"
              }`}
            >
              {marginPct.toFixed(1)}%
            </span>
          </div>
          <p
            className={`text-base lg:text-lg font-extrabold font-mono tabular-nums leading-none ${
              netProfitFormula >= 0 ? "text-emerald-400" : "text-red-400"
            }`}
          >
            {netProfitFormula < 0 ? "-" : ""}
            {formatCurrency(Math.abs(netProfitFormula))}
          </p>
          <div className="w-full h-1.5 rounded-full bg-zinc-800 overflow-hidden">
            <div
              className={`h-full transition-all duration-300 ${
                netProfitFormula >= 0
                  ? "bg-gradient-to-r from-emerald-500 to-teal-400"
                  : "bg-red-500"
              }`}
              style={{ width: `${Math.max(0, Math.min(100, Math.abs(marginPct)))}%` }}
            />
          </div>
        </div>

        {/* 4. Period Net Cash Flow */}
        <div className="p-2.5 rounded-xl bg-white dark:bg-[#121214] border border-slate-200 dark:border-zinc-800/80 shadow-xs space-y-1.5">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] font-bold text-slate-500 dark:text-zinc-400">
              Net Cash Flow
            </span>
            <Scale className="w-3.5 h-3.5 text-orange-500 shrink-0" />
          </div>
          <p
            className={`text-base lg:text-lg font-extrabold font-mono tabular-nums leading-none ${
              cashFlowTotals.netCashFlow >= 0
                ? "text-emerald-600 dark:text-emerald-400"
                : "text-red-600 dark:text-red-400"
            }`}
          >
            {cashFlowTotals.netCashFlow >= 0 ? "+" : "-"}
            {formatCurrency(Math.abs(cashFlowTotals.netCashFlow))}
          </p>
          <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-slate-500 dark:text-zinc-400">
            <span className="text-emerald-600 dark:text-emerald-400">
              +{formatCurrency(cashFlowTotals.totalInflow)}
            </span>
            <span className="text-red-600 dark:text-red-400">
              -{formatCurrency(cashFlowTotals.totalOutflow)}
            </span>
          </div>
        </div>
      </div>

      {/* Outflow Form + Ledger Workspace (3-panel layout on tablet & desktop, 1-panel on phone) */}
      <div className="flex-1 min-h-0 flex flex-col md:flex-row gap-2.5 lg:gap-3 overflow-y-auto md:overflow-hidden">
        {/* Panel 2: Record / Edit Expense Form (Expands smoothly when left sidebar collapses) */}
        <div
          className={`w-full shrink-0 bg-white dark:bg-[#121214] rounded-xl border border-slate-200 dark:border-zinc-800/80 p-2.5 lg:p-3.5 shadow-xs h-fit md:h-full md:overflow-y-auto transition-[width,padding] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
            isSidebarCollapsed
              ? "md:w-[260px] lg:w-[305px] xl:w-[345px]"
              : "md:w-[235px] lg:w-[280px] xl:w-[320px]"
          }`}
        >
          <div className="flex items-center justify-between gap-2 border-b border-slate-200 dark:border-zinc-800 pb-2 mb-2.5">
            <div className="flex items-center gap-2 min-w-0">
              <div
                className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 transition-colors ${
                  editingExpenseId !== null
                    ? "bg-orange-500/15 text-orange-600 dark:text-orange-400"
                    : "bg-red-600/10 text-red-600 dark:text-orange-400"
                }`}
              >
                {editingExpenseId !== null ? (
                  <Pencil className="w-3.5 h-3.5" />
                ) : (
                  <Wallet className="w-3.5 h-3.5" />
                )}
              </div>
              <div className="min-w-0">
                <h3 className="text-xs font-extrabold text-slate-900 dark:text-white truncate">
                  {editingExpenseId !== null ? "Edit Expense Entry" : "Record Outflow"}
                </h3>
                <p className="text-[10px] text-slate-500 dark:text-zinc-400 truncate">
                  {editingExpenseId !== null
                    ? "Update details & save changes"
                    : "Log purchases, stock & overhead"}
                </p>
              </div>
            </div>

            {editingExpenseId !== null && (
              <button
                type="button"
                onClick={cancelEditExpense}
                title="Cancel edit"
                className="p-1 rounded-md text-slate-400 hover:text-slate-800 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <form onSubmit={handleSubmitExpense} className="space-y-2.5">
            <div>
              <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300 mb-1">
                Category
              </label>
              <select
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                className="w-full px-2.5 py-1.5 text-xs font-bold bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-red-600"
              >
                <option value="RAW_INGREDIENTS">Raw Ingredients (Potatoes, Russians, Oil)</option>
                <option value="DRINK_RESTOCK">Drink Restock (Mirinda, Sodas, Water)</option>
                <option value="SNACK_RESTOCK">Snack &amp; Sweets Restock</option>
                <option value="PACKAGING">Takeaway Packaging</option>
                <option value="UTILITIES">Utilities (Electricity, Gas, Water)</option>
                <option value="LABOR">Staff Wages</option>
                <option value="OVERHEAD">Operational Overhead</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300 mb-1">
                Description
              </label>
              <input
                type="text"
                required
                placeholder="e.g. 5x Potato Sacks, 20L Oil"
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                className="w-full px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-red-600"
              />
            </div>

            <div className="grid grid-cols-2 gap-1.5 lg:gap-2">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300 mb-1">
                  Supplier
                </label>
                <input
                  type="text"
                  placeholder="Supplier name"
                  value={form.supplier}
                  onChange={(e) => setForm({ ...form, supplier: e.target.value })}
                  className="w-full px-2 lg:px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-red-600"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300 mb-1">
                  Invoice #
                </label>
                <input
                  type="text"
                  placeholder="INV-1001"
                  value={form.invoiceNumber}
                  onChange={(e) => setForm({ ...form, invoiceNumber: e.target.value })}
                  className="w-full px-2 lg:px-2.5 py-1.5 text-xs font-mono bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-red-600"
                />
              </div>
            </div>

            {/* Optimised Entry Currency Switcher (Auto-converts entered values & shows live rate) */}
            <div>
              <div className="flex items-center justify-between gap-1 mb-1">
                <label className="text-[11px] font-bold text-slate-700 dark:text-zinc-300">
                  Currency
                </label>
                <span className="text-[10px] font-mono tabular-nums text-slate-400 dark:text-zinc-500">
                  $1 = R{zarRate}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800">
                {(["USD", "ZAR"] as const).map((cur) => (
                  <button
                    key={cur}
                    type="button"
                    onClick={() => handleEntryCurrencySwitch(cur)}
                    className={`py-1.5 rounded-md text-[11px] font-mono font-extrabold transition-all duration-200 cursor-pointer ${
                      entryCurrency === cur
                        ? "bg-gradient-to-r from-[#DC2626] to-[#EA580C] text-white shadow-xs"
                        : "text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white"
                    }`}
                  >
                    {cur === "USD" ? "$ USD" : "R ZAR"}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1.5 lg:gap-2">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300 mb-1">
                  Qty
                </label>
                <input
                  type="number"
                  step="0.01"
                  required
                  value={form.quantityPurchased}
                  onChange={(e) => handleQtyOrUnitCostChange(e.target.value, form.unitCost)}
                  className="w-full px-2 lg:px-2.5 py-1.5 text-xs font-mono tabular-nums bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-red-600"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300 mb-1">
                  Unit Cost
                </label>
                <div className="relative">
                  <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[11px] font-mono font-bold text-slate-400 dark:text-zinc-500">
                    {activeCurrencySymbol}
                  </span>
                  <input
                    type="number"
                    step="0.01"
                    placeholder="0.00"
                    value={form.unitCost}
                    onChange={(e) =>
                      handleQtyOrUnitCostChange(form.quantityPurchased, e.target.value)
                    }
                    className="w-full pl-5 pr-2 py-1.5 text-xs font-mono tabular-nums bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-red-600"
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-1 lg:grid-cols-2 gap-1.5 lg:gap-2">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300 mb-1">
                  Total ({entryCurrency})
                </label>
                <div className="relative">
                  <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[11px] font-mono font-extrabold text-red-600 dark:text-orange-400">
                    {activeCurrencySymbol}
                  </span>
                  <input
                    type="number"
                    step="0.01"
                    required
                    placeholder="0.00"
                    value={form.amount}
                    onChange={(e) => setForm({ ...form, amount: e.target.value })}
                    className="w-full pl-5 pr-2 py-1.5 text-xs font-mono tabular-nums font-bold bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-red-600"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300 mb-1">
                  Date
                </label>
                <input
                  type="date"
                  required
                  value={form.date}
                  onChange={(e) => setForm({ ...form, date: e.target.value })}
                  className="w-full px-2 lg:px-2.5 py-1.5 text-xs font-mono bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-red-600"
                />
              </div>
            </div>

            {convertedPreviewText && (
              <div className="flex items-center justify-between px-2 py-1 rounded-md bg-slate-50 dark:bg-zinc-900/90 border border-slate-200/80 dark:border-zinc-800 text-[10px] font-mono tabular-nums">
                <span className="text-slate-500 dark:text-zinc-400">Equivalent</span>
                <span className="font-bold text-orange-600 dark:text-orange-400">
                  {convertedPreviewText}
                </span>
              </div>
            )}

            <div className="flex gap-1.5 pt-1">
              {editingExpenseId !== null && (
                <button
                  type="button"
                  onClick={cancelEditExpense}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-300 text-xs font-bold hover:bg-slate-100 dark:hover:bg-zinc-900 transition-colors cursor-pointer"
                >
                  Cancel
                </button>
              )}
              <button
                type="submit"
                disabled={isSubmitting}
                className="flex-1 py-2.5 rounded-lg bg-gradient-to-r from-[#DC2626] to-[#EA580C] hover:from-[#B91C1C] hover:to-[#C2410C] disabled:opacity-60 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 shadow-sm transition-all cursor-pointer"
              >
                {editingExpenseId !== null ? (
                  <CheckCircle2 className="w-3.5 h-3.5" />
                ) : (
                  <Plus className="w-3.5 h-3.5" />
                )}
                <span>
                  {isSubmitting
                    ? "Saving..."
                    : editingExpenseId !== null
                      ? "Save Changes"
                      : "Record Outflow"}
                </span>
              </button>
            </div>
          </form>
        </div>

        {/* Panel 3: Interactive Financial Ledger */}
        <div className="flex-1 min-w-0 bg-white dark:bg-[#121214] rounded-xl border border-slate-200 dark:border-zinc-800/80 shadow-xs overflow-hidden flex flex-col min-h-[340px] md:min-h-0 md:h-full transition-all duration-300 ease-in-out">
          {/* Top Ledger Toolbar: View Switcher + Search + Contextual Filter */}
          <div className="shrink-0 p-2 lg:p-2.5 border-b border-slate-200 dark:border-zinc-800 space-y-2 bg-slate-50/70 dark:bg-[#0B0B0C]/60">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center p-0.5 lg:p-1 rounded-lg bg-slate-200/80 dark:bg-zinc-900 border border-slate-300/60 dark:border-zinc-800 overflow-x-auto no-scrollbar max-w-full">
                <button
                  type="button"
                  onClick={() => setActiveLedgerTab("CASH_FLOW")}
                  className={`flex items-center gap-1 lg:gap-1.5 px-2 lg:px-2.5 py-1 lg:py-1.5 rounded-md text-[11px] lg:text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer ${
                    activeLedgerTab === "CASH_FLOW"
                      ? "bg-gradient-to-r from-[#DC2626] to-[#EA580C] text-white shadow-xs"
                      : "text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white"
                  }`}
                >
                  <ArrowLeftRight className="w-3.5 h-3.5 shrink-0" />
                  <span>Cash Flow ({dateFilteredInflows.length + dateFilteredExpenses.length})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveLedgerTab("OUTFLOW")}
                  className={`flex items-center gap-1 lg:gap-1.5 px-2 lg:px-2.5 py-1 lg:py-1.5 rounded-md text-[11px] lg:text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer ${
                    activeLedgerTab === "OUTFLOW"
                      ? "bg-red-600 text-white shadow-xs"
                      : "text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white"
                  }`}
                >
                  <TrendingDown className="w-3.5 h-3.5 shrink-0" />
                  <span>Outflow ({dateFilteredExpenses.length})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveLedgerTab("INFLOW")}
                  className={`flex items-center gap-1 lg:gap-1.5 px-2 lg:px-2.5 py-1 lg:py-1.5 rounded-md text-[11px] lg:text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer ${
                    activeLedgerTab === "INFLOW"
                      ? "bg-emerald-600 text-white shadow-xs"
                      : "text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white"
                  }`}
                >
                  <TrendingUp className="w-3.5 h-3.5 shrink-0" />
                  <span>POS Inflow ({dateFilteredInflows.length})</span>
                </button>
              </div>

              {/* Search & Contextual Filter */}
              <div className="flex items-center gap-1.5 flex-1 min-w-[180px] lg:flex-initial justify-end">
                <div className="relative flex-1 lg:w-44">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    placeholder="Search ledger..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full pl-7 pr-6 py-1 text-xs bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-red-600"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery("")}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>

                {activeLedgerTab === "OUTFLOW" && (
                  <select
                    value={categoryFilter}
                    onChange={(e) => setCategoryFilter(e.target.value)}
                    aria-label="Filter expenses by category"
                    className="px-2 py-1 text-[11px] font-bold bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-700 dark:text-zinc-200 focus:outline-none focus:ring-2 focus:ring-red-600"
                  >
                    <option value="ALL">All Categories</option>
                    {Object.entries(CATEGORY_META).map(([key, meta]) => (
                      <option key={key} value={key}>
                        {meta.label}
                      </option>
                    ))}
                  </select>
                )}

                {activeLedgerTab === "INFLOW" && (
                  <select
                    value={paymentFilter}
                    onChange={(e) => setPaymentFilter(e.target.value)}
                    aria-label="Filter POS sales by payment method"
                    className="px-2 py-1 text-[11px] font-bold bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-700 dark:text-zinc-200 focus:outline-none focus:ring-2 focus:ring-red-600"
                  >
                    <option value="ALL">All Methods</option>
                    <option value="CASH">Cash</option>
                    <option value="CARD">Card</option>
                    <option value="ECOCASH">EcoCash</option>
                  </select>
                )}

                {activeLedgerTab === "CASH_FLOW" && (
                  <div className="inline-flex p-0.5 rounded-lg bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 shrink-0">
                    {(
                      [
                        { id: "ALL", label: "Both" },
                        { id: "INFLOW", label: "In" },
                        { id: "OUTFLOW", label: "Out" },
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setCashFlowTypeFilter(f.id)}
                        className={`px-2 py-0.5 rounded text-[10px] font-bold cursor-pointer ${
                          cashFlowTypeFilter === f.id
                            ? "bg-slate-900 dark:bg-white text-white dark:text-zinc-950"
                            : "text-slate-500 dark:text-zinc-400"
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Contextual Live Visual Breakdown Strip */}
            {activeLedgerTab === "OUTFLOW" && categoryBreakdown.length > 0 && (
              <div className="space-y-1.5 pt-0.5">
                <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-zinc-800 overflow-hidden flex">
                  {categoryBreakdown.map((item) => (
                    <div
                      key={item.key}
                      className={`${item.meta.bar} h-full transition-all`}
                      style={{ width: `${Math.max(2, item.pct)}%` }}
                      title={`${item.meta.label}: ${formatCurrency(item.total)} (${item.pct.toFixed(0)}%)`}
                    />
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] font-mono tabular-nums">
                  {categoryBreakdown.slice(0, 5).map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() =>
                        setCategoryFilter((prev) => (prev === item.key ? "ALL" : item.key))
                      }
                      className={`inline-flex items-center gap-1 cursor-pointer transition-opacity ${
                        categoryFilter !== "ALL" && categoryFilter !== item.key
                          ? "opacity-45"
                          : "opacity-100"
                      }`}
                    >
                      <span className={`w-2 h-2 rounded-xs ${item.meta.bar} shrink-0`} />
                      <span className="font-sans font-bold text-slate-700 dark:text-zinc-300">
                        {item.meta.short}
                      </span>
                      <span className="text-slate-500 dark:text-zinc-400">
                        {formatCurrency(item.total)} ({item.pct.toFixed(0)}%)
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {activeLedgerTab === "INFLOW" && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums pt-0.5">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="inline-flex items-center gap-1 text-slate-700 dark:text-zinc-300">
                    <Banknote className="w-3.5 h-3.5 text-emerald-500" />
                    <span className="font-sans font-bold text-slate-500 dark:text-zinc-400">
                      Cash:
                    </span>
                    <strong className="text-slate-900 dark:text-white">
                      {formatCurrency(paymentBreakdown.CASH)}
                    </strong>
                  </span>
                  <span className="inline-flex items-center gap-1 text-slate-700 dark:text-zinc-300">
                    <CreditCard className="w-3.5 h-3.5 text-sky-500" />
                    <span className="font-sans font-bold text-slate-500 dark:text-zinc-400">
                      Card:
                    </span>
                    <strong className="text-slate-900 dark:text-white">
                      {formatCurrency(paymentBreakdown.CARD)}
                    </strong>
                  </span>
                  <span className="inline-flex items-center gap-1 text-slate-700 dark:text-zinc-300">
                    <Smartphone className="w-3.5 h-3.5 text-orange-500" />
                    <span className="font-sans font-bold text-slate-500 dark:text-zinc-400">
                      EcoCash:
                    </span>
                    <strong className="text-slate-900 dark:text-white">
                      {formatCurrency(paymentBreakdown.ECOCASH)}
                    </strong>
                  </span>
                </div>
                <span className="text-[10px] text-slate-500 dark:text-zinc-400">
                  {visibleInflows.length} order{visibleInflows.length === 1 ? "" : "s"} shown
                </span>
              </div>
            )}

            {activeLedgerTab === "CASH_FLOW" && (
              <div className="space-y-1.5 pt-0.5">
                <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-zinc-800 overflow-hidden flex">
                  <div
                    className="bg-emerald-500 h-full transition-all"
                    style={{ width: `${inflowSharePct}%` }}
                  />
                  <div
                    className="bg-red-500 h-full transition-all"
                    style={{ width: `${totalFlowVolume > 0 ? 100 - inflowSharePct : 0}%` }}
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
                  <div className="flex items-center gap-2.5">
                    <span className="font-bold text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                      Inflow +{formatCurrency(cashFlowTotals.totalInflow)}
                    </span>
                    <span className="text-slate-300 dark:text-zinc-700">/</span>
                    <span className="font-bold text-red-600 dark:text-red-400 whitespace-nowrap">
                      Outflow -{formatCurrency(cashFlowTotals.totalOutflow)}
                    </span>
                  </div>
                  <span
                    className={`font-extrabold whitespace-nowrap ${
                      cashFlowTotals.netCashFlow >= 0
                        ? "text-emerald-700 dark:text-emerald-300"
                        : "text-red-700 dark:text-red-300"
                    }`}
                  >
                    Net {cashFlowTotals.netCashFlow >= 0 ? "+" : "-"}
                    {formatCurrency(Math.abs(cashFlowTotals.netCashFlow))}
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Ledger Table Body */}
          <div className="flex-1 min-h-0 overflow-auto">
            {activeLedgerTab === "OUTFLOW" ? (
              <table className="w-full text-left border-collapse">
                <thead className="sticky top-0 z-10 bg-slate-50 dark:bg-zinc-900">
                  <tr className="border-b border-slate-200 dark:border-zinc-800 text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
                    <th className="py-2.5 px-2.5 w-px whitespace-nowrap">Date</th>
                    <th className="py-2.5 px-3 w-full">Description &amp; Supplier</th>
                    <th className="py-2.5 px-2.5 whitespace-nowrap">Category</th>
                    <th className="py-2.5 px-2.5 text-right whitespace-nowrap">Amount</th>
                    <th className="py-2.5 px-2.5 text-right whitespace-nowrap">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/70 dark:divide-zinc-800/70 text-xs">
                  {visibleExpenses.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-slate-400">
                        <Layers className="w-6 h-6 mx-auto mb-1.5 opacity-40" />
                        <p className="font-bold text-xs">No outflow entries match your filters.</p>
                        {(searchQuery || categoryFilter !== "ALL" || startDate || endDate) && (
                          <button
                            type="button"
                            onClick={() => {
                              setSearchQuery("");
                              setCategoryFilter("ALL");
                              applyDatePreset("ALL");
                            }}
                            className="mt-2 inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-100 dark:bg-zinc-800 text-slate-700 dark:text-zinc-200 text-[11px] font-bold cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Reset Filters</span>
                          </button>
                        )}
                      </td>
                    </tr>
                  ) : (
                    visibleExpenses.map((exp) => {
                      const meta = CATEGORY_META[exp.category] || CATEGORY_META.OVERHEAD;
                      const isEditing = editingExpenseId === exp.id;
                      return (
                        <tr
                          key={exp.id}
                          className={`transition-colors ${
                            isEditing
                              ? "bg-orange-500/10"
                              : "hover:bg-slate-50/80 dark:hover:bg-zinc-900/40"
                          }`}
                        >
                          <td className="py-2.5 px-2.5 font-mono text-[11px] whitespace-nowrap align-top">
                            <div className="font-bold text-slate-800 dark:text-zinc-200">
                              {new Date(exp.date).toLocaleDateString()}
                            </div>
                            <div className="text-[10px] text-slate-400">
                              {exp.invoiceNumber || "—"}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 align-top">
                            <div className="font-bold text-slate-900 dark:text-white leading-snug">
                              {exp.description}
                            </div>
                            <div className="text-[10px] text-slate-500 dark:text-zinc-400 flex flex-wrap items-center gap-1.5 mt-0.5">
                              {exp.supplier && <span>{exp.supplier}</span>}
                              {exp.supplier && Number(exp.quantityPurchased || 0) > 1 && (
                                <span>&middot;</span>
                              )}
                              {Number(exp.quantityPurchased || 0) > 1 && (
                                <span className="font-mono tabular-nums">
                                  Qty {exp.quantityPurchased}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-2.5 px-2.5 whitespace-nowrap align-top">
                            <span
                              className={`text-[11px] font-bold ${meta.text}`}
                            >
                              {meta.short}
                            </span>
                          </td>
                          <td className="py-2.5 px-2.5 text-right font-mono font-bold tabular-nums text-red-600 dark:text-red-400 whitespace-nowrap align-top">
                            -{formatCurrency(exp.amount)}
                          </td>
                          <td className="py-2.5 px-2.5 text-right whitespace-nowrap align-top">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => startEditExpense(exp)}
                                title="Edit expense"
                                className="p-1.5 rounded-md text-slate-500 hover:text-orange-600 hover:bg-orange-500/10 cursor-pointer"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setPendingDeleteExpense(exp)}
                                title="Delete expense"
                                className="p-1.5 rounded-md text-slate-400 hover:text-red-600 hover:bg-red-500/10 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            ) : activeLedgerTab === "INFLOW" ? (
              <table className="w-full text-left border-collapse">
                <thead className="sticky top-0 z-10 bg-slate-50 dark:bg-zinc-900">
                  <tr className="border-b border-slate-200 dark:border-zinc-800 text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
                    <th className="py-2.5 px-2.5 whitespace-nowrap">Ticket</th>
                    <th className="py-2.5 px-2.5 whitespace-nowrap">Date</th>
                    <th className="py-2.5 px-3 w-full">Order Items</th>
                    <th className="py-2.5 px-2.5 whitespace-nowrap">Method</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">Inflow</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/70 dark:divide-zinc-800/70 text-xs">
                  {visibleInflows.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-slate-400">
                        No POS sales match your current filters.
                      </td>
                    </tr>
                  ) : (
                    visibleInflows.map((tx) => (
                      <tr key={tx.id} className="hover:bg-slate-50/80 dark:hover:bg-zinc-900/40">
                        <td className="py-2.5 px-2.5 whitespace-nowrap align-top">
                          <span className="font-mono font-extrabold text-emerald-600 dark:text-emerald-400 text-[11px]">
                            {tx.ticketNumber || `#ORD-${1000 + tx.id}`}
                          </span>
                        </td>
                        <td className="py-2.5 px-2.5 font-mono text-[11px] text-slate-500 dark:text-zinc-400 whitespace-nowrap align-top">
                          {new Date(tx.timestamp).toLocaleString(undefined, {
                            day: "2-digit",
                            month: "short",
                            hour: "2-digit",
                            minute: "2-digit",
                            hour12: false,
                          })}
                        </td>
                        <td className="py-2.5 px-3 text-slate-800 dark:text-zinc-200 align-top">
                          <div className="font-semibold leading-snug">
                            {(tx.items || [])
                              .map((i: any) => `${i.quantity}x ${i.itemName}`)
                              .join(", ")}
                          </div>
                          {tx.cashierName && (
                            <div className="text-[10px] text-slate-400 mt-0.5">
                              Cashier: {tx.cashierName}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-2.5 font-bold text-slate-600 dark:text-zinc-400 whitespace-nowrap align-top">
                          {formatPaymentMethodLabel(tx.paymentMethod)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-bold tabular-nums text-emerald-600 dark:text-emerald-400 whitespace-nowrap align-top">
                          +{formatCurrency(tx.totalAmount)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            ) : (
              <table className="w-full text-left border-collapse">
                <thead className="sticky top-0 z-10 bg-slate-50 dark:bg-zinc-900">
                  <tr className="border-b border-slate-200 dark:border-zinc-800 text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
                    <th className="py-2.5 px-2.5 w-px whitespace-nowrap">Date</th>
                    <th className="py-2.5 px-3 w-full min-w-[150px] lg:min-w-[200px]">Details</th>
                    <th className="py-2.5 px-2.5 w-px text-right whitespace-nowrap">Amount</th>
                    <th className="py-2.5 px-3 w-px text-right whitespace-nowrap">Balance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/70 dark:divide-zinc-800/70 text-xs">
                  {visibleCashFlow.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-10 text-center text-slate-400">
                        No cash flow transactions recorded for this period.
                      </td>
                    </tr>
                  ) : (
                    visibleCashFlow.map((entry) => (
                      <tr key={entry.id} className="hover:bg-slate-50/80 dark:hover:bg-zinc-900/40">
                        <td className="py-2.5 px-2.5 font-mono text-[11px] whitespace-nowrap align-top">
                          <div className="font-bold text-slate-800 dark:text-zinc-200">
                            {entry.shortDateStr}
                          </div>
                          <div className="text-[10px] text-slate-400">{entry.reference}</div>
                        </td>
                        <td className="py-2.5 px-3 w-full min-w-[150px] lg:min-w-[200px] align-top">
                          <div className="font-bold text-slate-900 dark:text-white leading-snug">
                            {entry.description}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500 dark:text-zinc-400">
                            <span
                              className={`font-bold ${
                                entry.type === "INFLOW"
                                  ? "text-emerald-600 dark:text-emerald-400"
                                  : "text-red-600 dark:text-red-400"
                              }`}
                            >
                              {entry.type === "INFLOW" ? "POS Inflow" : "Outflow"}
                            </span>
                            <span>&middot;</span>
                            <span className="font-semibold text-slate-700 dark:text-zinc-300">
                              {entry.categoryOrMethod}
                            </span>
                            {entry.subtext && (
                              <>
                                <span>&middot;</span>
                                <span>{entry.subtext}</span>
                              </>
                            )}
                          </div>
                        </td>
                        <td
                          className={`py-2.5 px-2.5 text-right font-mono font-bold tabular-nums whitespace-nowrap align-top ${
                            entry.type === "INFLOW"
                              ? "text-emerald-600 dark:text-emerald-400"
                              : "text-red-600 dark:text-red-400"
                          }`}
                        >
                          {entry.type === "INFLOW" ? "+" : "-"}
                          {formatCurrency(entry.amount)}
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right font-mono font-bold tabular-nums whitespace-nowrap align-top ${
                            entry.runningBalance >= 0
                              ? "text-slate-900 dark:text-zinc-100"
                              : "text-red-600 dark:text-red-400"
                          }`}
                        >
                          {entry.runningBalance >= 0 ? "" : "-"}
                          {formatCurrency(Math.abs(entry.runningBalance))}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>

      {/* Delete Expense Confirmation Modal */}
      {pendingDeleteExpense && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#121214] border border-red-500/40 rounded-2xl max-w-sm w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-red-500/15 border border-red-500/30 text-red-600 dark:text-red-400 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  Delete Expense Entry?
                </h3>
                <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                  This removes{" "}
                  <strong className="text-slate-900 dark:text-white">
                    {pendingDeleteExpense.description}
                  </strong>{" "}
                  from the Financial Ledger and recalculates cash flow totals.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPendingDeleteExpense(null)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 p-3 flex items-center justify-between text-xs">
              <span className="font-bold text-slate-700 dark:text-zinc-300 truncate pr-2">
                {(CATEGORY_META[pendingDeleteExpense.category] || CATEGORY_META.OVERHEAD).label}
              </span>
              <span className="font-mono font-extrabold tabular-nums text-red-600 dark:text-red-400 shrink-0">
                -{formatCurrency(pendingDeleteExpense.amount)}
              </span>
            </div>

            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={() => setPendingDeleteExpense(null)}
                className="flex-1 py-2 rounded-xl border border-slate-200 dark:border-zinc-800 text-xs font-bold text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-900 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDeleteExpense}
                className="flex-1 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Confirm Delete</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
