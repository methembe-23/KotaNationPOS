import React, { useState, useEffect } from "react";
import {
  BarChart3,
  TrendingUp,
  CupSoda,
  UtensilsCrossed,
  Calendar,
  ShoppingBag,
  Award,
  Clock,
  CreditCard,
  LineChart as LineChartIcon,
  Download,
  Printer,
  FileText,
  HardDrive,
  RefreshCw,
  Ban,
  CheckCircle2,
  Share2,
  Loader2,
  X,
  Wallet,
  Scale,
  Save,
  AlertTriangle,
} from "lucide-react";
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from "recharts";
import { useAuth } from "./AuthContext";
import { useCurrency } from "../App";
import { formatPaymentMethodLabel } from "./POS";
import {
  exportReportToCsv,
  exportReportToPdf,
  printReportDocument,
  exportDailyTransactionsPdf,
  printDailyTransactionsPdf,
  shareDailyTransactionsPdf,
  type DailyTransactionPdfRow,
  type DailyTransactionsPdfConfig,
} from "../lib/reportExport";
import {
  getCacheItem,
  setCacheItem,
  saveDailyEodSummaryToCache,
  getAllCachedEodSummaries,
  computeAndCacheDailyEodFromLocal,
  getOfflineSales,
  queueOfflineMutation,
  type DailyEodSummary,
  type TillShiftSnapshot,
} from "../lib/offlineSync";
import { getLocalDateString } from "../lib/licenseStatus";
import { safeStorage } from "../lib/safeStorage";

type DatePreset = "TODAY" | "YESTERDAY" | "LAST_7" | "MTD" | "ALL" | "CUSTOM";

interface AnalyticsData {
  summary: {
    totalRevenue: number;
    totalOrdersCount: number;
    averageBasketValue: number;
    mealsRevenue: number;
    drinksRevenue: number;
  };
  topMeals: {
    name: string;
    category: string;
    quantity: number;
    revenue: number;
  }[];
  topDrinks: {
    name: string;
    category: string;
    quantity: number;
    revenue: number;
  }[];
  salesByDay: {
    day: string;
    total: number;
    ordersCount: number;
  }[];
  orderAuditTable: {
    id: number;
    ticketNumber: string;
    timestamp: string;
    cashierName: string;
    paymentMethod: string;
    orderType: string;
    kitchenStatus: string;
    totalAmount: number;
    itemsCount: number;
    itemsSummary: string;
  }[];
  projections: {
    avgDailyRev7: number;
    avgDailyRev30: number;
    projected7DayRevenue: number;
    projected30DayRevenue: number;
    projectedProfitMargin: number;
    dailyIngredientBurnRate: number;
  };
}

export default function Analytics() {
  const [preset, setPreset] = useState<DatePreset>("LAST_7");
  const [startDate, setStartDate] = useState<string>(() => {
    const d7 = new Date();
    d7.setDate(d7.getDate() - 6);
    return getLocalDateString(d7);
  });
  const [endDate, setEndDate] = useState<string>(() => getLocalDateString(new Date()));
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [loading, setLoading] = useState(true);

  // Daily End of Day (EOD) summary state + offline cache history
  const [eodDate, setEodDate] = useState<string>(() => getLocalDateString());
  const [eodSummary, setEodSummary] = useState<DailyEodSummary | null>(null);
  const [cachedEodList, setCachedEodList] = useState<DailyEodSummary[]>([]);
  const [eodLoading, setEodLoading] = useState(false);

  // Shift Opening Float & EOD Till Count (Over/Short) inline inputs
  const [eodFloatInput, setEodFloatInput] = useState<string>("");
  const [eodClosingInput, setEodClosingInput] = useState<string>("");
  const [eodTillNotes, setEodTillNotes] = useState<string>("");
  const [savingTill, setSavingTill] = useState(false);

  // Daily Summary PDF Export / Share / Print Modal state
  const [dailyPdfOpen, setDailyPdfOpen] = useState(false);
  const [dailyPdfLoading, setDailyPdfLoading] = useState(false);
  const [dailyPdfRows, setDailyPdfRows] = useState<DailyTransactionPdfRow[]>([]);
  const [dailyPdfBusy, setDailyPdfBusy] = useState(false);
  const [toastMsg, setToastMsg] = useState<{ text: string; type: "success" | "error" } | null>(
    null,
  );

  const { fetchWithAuth, user } = useAuth();
  const { formatCurrency, currency, zarRate } = useCurrency();

  const showToast = (text: string, type: "success" | "error" = "success") => {
    setToastMsg({ text, type });
    setTimeout(() => setToastMsg(null), 3200);
  };

  const applyPreset = (p: DatePreset) => {
    setPreset(p);
    const now = new Date();
    const todayStr = getLocalDateString(now);

    if (p === "TODAY") {
      setStartDate(todayStr);
      setEndDate(todayStr);
      setEodDate(todayStr);
    } else if (p === "YESTERDAY") {
      const y = new Date(now);
      y.setDate(y.getDate() - 1);
      const yStr = getLocalDateString(y);
      setStartDate(yStr);
      setEndDate(yStr);
      setEodDate(yStr);
    } else if (p === "LAST_7") {
      const d7 = new Date(now);
      d7.setDate(d7.getDate() - 6);
      setStartDate(getLocalDateString(d7));
      setEndDate(todayStr);
    } else if (p === "MTD") {
      const firstOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
      setStartDate(getLocalDateString(firstOfMonth));
      setEndDate(todayStr);
    } else if (p === "ALL") {
      setStartDate("");
      setEndDate("");
    }
  };

  const loadDailyEod = async (targetDate: string) => {
    let hydrated = false;
    try {
      const cachedList = await getAllCachedEodSummaries();
      if (cachedList.length > 0) {
        setCachedEodList(cachedList);
        const match = cachedList.find((s) => s.date === targetDate);
        if (match) {
          setEodSummary(match);
          hydrated = true;
        }
      }
    } catch {
      // ignore cache error
    }
    if (!hydrated) {
      setEodLoading(true);
    }
    try {
      const res = await fetchWithAuth(
        `/api/eod/summary?date=${encodeURIComponent(targetDate)}`,
      );
      if (res.ok) {
        const serverEod: DailyEodSummary = await res.json();
        await saveDailyEodSummaryToCache(serverEod);
        setEodSummary(serverEod);
        const allCached = await getAllCachedEodSummaries();
        setCachedEodList(allCached);
        setEodLoading(false);
        return;
      }
    } catch {
      // Offline — calculate from local IndexedDB cache and persist
    }
    const offlineEod = await computeAndCacheDailyEodFromLocal(targetDate);
    setEodSummary(offlineEod);
    const allCached = await getAllCachedEodSummaries();
    setCachedEodList(allCached);
    setEodLoading(false);
  };

  useEffect(() => {
    // Hydrate cached analytics & EOD summaries immediately on mount for instant charts
    getCacheItem<AnalyticsData>("analytics")
      .then((cached) => {
        if (cached) {
          setData((prev) => prev ?? cached);
          setLoading(false);
        }
      })
      .catch(() => {});
    getAllCachedEodSummaries()
      .then((list) => {
        if (list.length > 0) {
          setCachedEodList(list);
          const match = list.find((s) => s.date === eodDate);
          if (match) setEodSummary((prev) => prev ?? match);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const activeRate = currency === "ZAR" ? zarRate : 1;
    const shift = eodSummary?.tillShift;
    if (shift) {
      setEodFloatInput((Number(shift.openingFloat || 0) * activeRate).toFixed(2));
      setEodClosingInput(
        shift.closingCount !== null && shift.closingCount !== undefined
          ? (Number(shift.closingCount) * activeRate).toFixed(2)
          : "",
      );
      setEodTillNotes(shift.notes || "");
    } else {
      setEodFloatInput("");
      setEodClosingInput("");
      setEodTillNotes("");
    }
  }, [eodSummary?.date, eodSummary?.tillShift?.updatedAt, eodSummary?.tillShift?.openingFloat, eodSummary?.tillShift?.closingCount, currency, zarRate]);

  useEffect(() => {
    loadDailyEod(eodDate);
    const onSynced = () => loadDailyEod(eodDate);
    const onTillUpdated = () => loadDailyEod(eodDate);
    const onEodUpdated = () => {
      getAllCachedEodSummaries().then(setCachedEodList).catch(() => {});
    };
    window.addEventListener("kota-data-synced", onSynced);
    window.addEventListener("kota-till-updated", onTillUpdated);
    window.addEventListener("kota-eod-updated", onEodUpdated);
    return () => {
      window.removeEventListener("kota-data-synced", onSynced);
      window.removeEventListener("kota-till-updated", onTillUpdated);
      window.removeEventListener("kota-eod-updated", onEodUpdated);
    };
  }, [eodDate]);

  const handleSaveEodTillCount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingTill) return;

    const activeRate = currency === "ZAR" ? zarRate : 1;
    const parsedFloatDisplay = eodFloatInput.trim() === "" ? 0 : parseFloat(eodFloatInput);
    if (!Number.isFinite(parsedFloatDisplay) || parsedFloatDisplay < 0) {
      showToast("Opening float must be 0 or greater", "error");
      return;
    }

    let parsedClosingUSD: number | null = null;
    if (eodClosingInput.trim() !== "") {
      const parsedClosingDisplay = parseFloat(eodClosingInput);
      if (!Number.isFinite(parsedClosingDisplay) || parsedClosingDisplay < 0) {
        showToast("Counted drawer cash must be 0 or greater", "error");
        return;
      }
      parsedClosingUSD = Number((parsedClosingDisplay / activeRate).toFixed(2));
    }

    const openingFloatUSD = Number((parsedFloatDisplay / activeRate).toFixed(2));
    const notesClean = eodTillNotes.trim();
    const payload = {
      date: eodDate,
      openingFloat: openingFloatUSD,
      closingCount: parsedClosingUSD,
      notes: notesClean,
    };

    setSavingTill(true);
    try {
      const res = await fetchWithAuth("/api/till/shift", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const saved = await res.json();
        const snapshot: TillShiftSnapshot = {
          date: saved.date,
          openingFloat: saved.openingFloat,
          openingFloatSetBy: saved.openingFloatSetBy,
          openingFloatSetAt: saved.openingFloatSetAt,
          closingCount: saved.closingCount,
          closingCountedBy: saved.closingCountedBy,
          closingCountedAt: saved.closingCountedAt,
          notes: saved.notes,
          updatedAt: new Date().toISOString(),
        };
        await setCacheItem(`till_shift_${eodDate}`, snapshot).catch(() => {});
        await loadDailyEod(eodDate);
        window.dispatchEvent(new Event("kota-till-updated"));

        if (saved.variance !== null && saved.variance !== undefined) {
          const varianceTxt =
            Math.abs(saved.variance) < 0.01
              ? "Drawer balanced"
              : saved.variance > 0
                ? `OVER +${formatCurrency(saved.variance)}`
                : `SHORT -${formatCurrency(Math.abs(saved.variance))}`;
          showToast(`EOD Till Count saved — ${varianceTxt}`);
        } else {
          showToast(`Opening float saved (${formatCurrency(saved.openingFloat)})`);
        }
        return;
      }
      const err = await res.json().catch(() => ({}));
      showToast(err.error || "Failed to save till count", "error");
    } catch {
      const actor = user?.username || "Staff";
      const nowIso = new Date().toISOString();
      const snapshot: TillShiftSnapshot = {
        date: eodDate,
        openingFloat: openingFloatUSD,
        openingFloatSetBy: actor,
        openingFloatSetAt: nowIso,
        closingCount: parsedClosingUSD,
        closingCountedBy: parsedClosingUSD !== null ? actor : null,
        closingCountedAt: parsedClosingUSD !== null ? nowIso : null,
        notes: notesClean,
        updatedAt: nowIso,
      };
      await setCacheItem(`till_shift_${eodDate}`, snapshot).catch(() => {});
      await queueOfflineMutation({
        method: "POST",
        url: "/api/till/shift",
        body: payload,
        description: `Save EOD till count for ${eodDate}`,
      });
      const updatedOffline = await computeAndCacheDailyEodFromLocal(eodDate);
      setEodSummary(updatedOffline);
      const allCached = await getAllCachedEodSummaries();
      setCachedEodList(allCached);
      window.dispatchEvent(new Event("kota-till-updated"));
      showToast("Till count saved offline — will auto-sync when online");
    } finally {
      setSavingTill(false);
    }
  };

  useEffect(() => {
    fetchAnalytics();
    const onSynced = (evt: Event) => {
      const detail = evt instanceof CustomEvent ? evt.detail : null;
      if (
        !startDate &&
        !endDate &&
        detail &&
        Array.isArray(detail.refreshedCaches) &&
        detail.refreshedCaches.includes("analytics")
      ) {
        getCacheItem<AnalyticsData>("analytics")
          .then((cached) => {
            if (cached) {
              setData(cached);
              setLoading(false);
            }
          })
          .catch(() => {});
        return;
      }
      fetchAnalytics();
    };
    window.addEventListener("kota-data-synced", onSynced);
    return () => window.removeEventListener("kota-data-synced", onSynced);
  }, [startDate, endDate]);

  const fetchAnalytics = async () => {
    if (!data) setLoading(true);
    try {
      const params = new URLSearchParams();
      if (startDate) params.set("startDate", startDate);
      if (endDate) params.set("endDate", endDate);
      const res = await fetchWithAuth(`/api/analytics?${params.toString()}`);
      if (res.ok) {
        const fetched = await res.json();
        setData(fetched);
        setCacheItem("analytics", fetched).catch(() => {});
        setLoading(false);
        return;
      }
    } catch {
      // Offline — load cached analytics
    }
    const cached = await getCacheItem<AnalyticsData>("analytics");
    if (cached) setData(cached);
    setLoading(false);
  };

  const formatVarianceText = (variance: number | null | undefined) => {
    if (variance === null || variance === undefined) return "Not Counted";
    if (Math.abs(variance) < 0.01) return `BALANCED (${formatCurrency(0)})`;
    if (variance > 0) return `OVER +${formatCurrency(variance)}`;
    return `SHORT -${formatCurrency(Math.abs(variance))}`;
  };

  const buildDailyEodPrintConfig = () => {
    const eod = eodSummary;
    const openingFloat = Number(eod?.tillShift?.openingFloat ?? 0);
    const cashSales = Number(eod?.paymentBreakdown.cash ?? 0);
    const cashTendered = Number(eod?.cashTenderedTotal ?? cashSales);
    const cashChange = Number(eod?.cashChangeTotal ?? 0);
    const expectedCash = Number(eod?.expectedCashInDrawer ?? openingFloat + cashSales);
    const closingCount = eod?.tillShift?.closingCount ?? null;
    const variance =
      eod?.cashVariance !== undefined
        ? eod.cashVariance
        : closingCount !== null
          ? Number((closingCount - expectedCash).toFixed(2))
          : null;

    return {
      title: `Daily End of Day (EOD) Summary — ${eod?.date || eodDate}`,
      subtitle: `Calculated ${eod ? new Date(eod.calculatedAt).toLocaleString() : new Date().toLocaleString()} (${eod?.source === "offline_cache" ? "Offline Cache" : "Synced"})`,
      filename: `kota-nation-daily-eod-${eod?.date || eodDate}`,
      summary: [
        { label: "Total Sales (Gross)", value: formatCurrency(eod?.totalSales || 0) },
        {
          label: `Voids (${eod?.voidCount || 0})`,
          value: `-${formatCurrency(eod?.voidedAmount || 0)}`,
        },
        { label: "Net Revenue", value: formatCurrency(eod?.netRevenue || 0) },
        { label: "Till Over / Short", value: formatVarianceText(variance) },
      ],
      headers: ["Category", "Orders / Detail", "Amount"],
      rows: [
        ["Total Gross Sales", `${eod?.totalOrdersCount || 0} total orders`, formatCurrency(eod?.totalSales || 0)],
        ["Voided Orders", `${eod?.voidCount || 0} voided`, `-${formatCurrency(eod?.voidedAmount || 0)}`],
        ["Net Revenue", `${eod?.completedCount || 0} completed`, formatCurrency(eod?.netRevenue || 0)],
        ["Cash Payments", "Net Cash Sales", formatCurrency(cashSales)],
        ["Card Payments", "Completed Card", formatCurrency(eod?.paymentBreakdown.card || 0)],
        ["EcoCash Payments", "Completed EcoCash", formatCurrency(eod?.paymentBreakdown.ecocash || 0)],
        ["Opening Float", eod?.tillShift?.openingFloatSetBy ? `Set by ${eod.tillShift.openingFloatSetBy}` : "Starting Drawer Cash", formatCurrency(openingFloat)],
        ["Cash Tendered", "Cash Received from Customers", formatCurrency(cashTendered)],
        ["Change Given", "Cash Change Returned", `-${formatCurrency(cashChange)}`],
        ["Expected Cash in Drawer", "Opening Float + Net Cash Sales", formatCurrency(expectedCash)],
        [
          "Counted Drawer Cash",
          closingCount !== null
            ? eod?.tillShift?.closingCountedBy
              ? `Counted by ${eod.tillShift.closingCountedBy}`
              : "Physical EOD Count"
            : "Awaiting EOD Count",
          closingCount !== null ? formatCurrency(closingCount) : "Not Counted",
        ],
        ["Till Over / Short", eod?.tillShift?.notes || "Variance (Counted - Expected)", formatVarianceText(variance)],
        ...(eod?.voidedOrders || []).map((v) => [
          `Voided ${v.ticketNumber}`,
          `Voided by ${v.voidedBy}`,
          `-${formatCurrency(v.totalAmount)}`,
        ]),
      ],
    };
  };

  const fetchDailyTransactionsForDate = async (
    targetDate: string,
  ): Promise<DailyTransactionPdfRow[]> => {
    const normalizeStatus = (s?: string) => {
      const up = (s || "COMPLETED").toUpperCase();
      if (up === "PENDING" || up === "IN_PREPARATION") return "Prep";
      if (up === "READY") return "Ready";
      return "Done";
    };

    const mapRawTx = (tx: any): DailyTransactionPdfRow => {
      const itemsList = Array.isArray(tx.items) ? tx.items : [];
      const itemsSummary =
        tx.itemsSummary ||
        itemsList
          .map((i: any) => `${parseFloat(i.quantity || i.cartQuantity || "1")}x ${i.name || i.itemName || "Item"}`)
          .join(", ");
      const ts = tx.timestamp || tx.date || new Date().toISOString();
      return {
        ticketNumber: tx.ticketNumber || (tx.id ? `#ORD-${1000 + Number(tx.id)}` : "#OFFLINE"),
        time: new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        cashier: tx.cashierName || "Staff",
        orderType: String(tx.orderType || "TAKEAWAY").replace("_", "-"),
        itemsSummary: itemsSummary || "—",
        paymentMethod: formatPaymentMethodLabel(tx.paymentMethod),
        status: normalizeStatus(tx.kitchenStatus),
        totalFormatted: formatCurrency(Number(tx.totalAmount || 0)),
      };
    };

    try {
      const res = await fetchWithAuth(
        `/api/pos/transactions?startDate=${encodeURIComponent(targetDate)}&endDate=${encodeURIComponent(targetDate)}`,
      );
      if (res.ok) {
        const list = await res.json();
        if (Array.isArray(list)) {
          return list.map(mapRawTx);
        }
      }
    } catch {
      // Offline — assemble from local caches below
    }

    // Offline / fallback path: merge cached sales + queued offline sales + current analytics table
    const [cachedSales, queuedSales] = await Promise.all([
      getCacheItem<any[]>("sales").catch(() => null),
      getOfflineSales().catch(() => []),
    ]);

    const combined: any[] = [];
    const seenTickets = new Set<string>();
    const addIfMatch = (tx: any) => {
      const rawDate = tx.timestamp || tx.date;
      if (!rawDate) return;
      const d = new Date(rawDate);
      if (Number.isNaN(d.getTime()) || getLocalDateString(d) !== targetDate) return;
      const key = String(tx.ticketNumber || tx.id || rawDate);
      if (seenTickets.has(key)) return;
      seenTickets.add(key);
      combined.push(tx);
    };

    (Array.isArray(cachedSales) ? cachedSales : []).forEach(addIfMatch);
    (Array.isArray(queuedSales) ? queuedSales : []).forEach(addIfMatch);
    (data?.orderAuditTable || []).forEach(addIfMatch);

    return combined.map(mapRawTx);
  };

  const buildDailyTransactionsPdfConfig = (
    rows: DailyTransactionPdfRow[],
  ): DailyTransactionsPdfConfig => {
    const eod = eodSummary;
    const storeName = safeStorage.getItem("store_name") || "Kota Nation";
    const openingFloat = Number(eod?.tillShift?.openingFloat ?? 0);
    const cashSales = Number(eod?.paymentBreakdown.cash ?? 0);
    const cashTendered = Number(eod?.cashTenderedTotal ?? cashSales);
    const cashChange = Number(eod?.cashChangeTotal ?? 0);
    const expectedCash = Number(eod?.expectedCashInDrawer ?? openingFloat + cashSales);
    const closingCount = eod?.tillShift?.closingCount ?? null;
    const variance =
      eod?.cashVariance !== undefined
        ? eod.cashVariance
        : closingCount !== null
          ? Number((closingCount - expectedCash).toFixed(2))
          : null;

    return {
      date: eod?.date || eodDate,
      storeName,
      sourceLabel: eod?.source === "offline_cache" ? "Offline Cache" : "Synced Server Data",
      calculatedAt: eod?.calculatedAt,
      totals: {
        grossSales: formatCurrency(eod?.totalSales || 0),
        voidedAmount: formatCurrency(eod?.voidedAmount || 0),
        voidCount: eod?.voidCount || 0,
        netRevenue: formatCurrency(eod?.netRevenue || 0),
        completedCount: eod?.completedCount || 0,
        totalOrdersCount: eod?.totalOrdersCount || 0,
        cash: formatCurrency(cashSales),
        card: formatCurrency(eod?.paymentBreakdown.card || 0),
        ecocash: formatCurrency(eod?.paymentBreakdown.ecocash || 0),
      },
      tillReconciliation: {
        openingFloat: formatCurrency(openingFloat),
        cashTendered: formatCurrency(cashTendered),
        changeGiven: formatCurrency(cashChange),
        expectedCash: formatCurrency(expectedCash),
        countedCash: closingCount !== null ? formatCurrency(closingCount) : "Not Counted",
        varianceLabel: formatVarianceText(variance),
        notes: eod?.tillShift?.notes || undefined,
      },
      transactions: rows,
      voidedOrders: (eod?.voidedOrders || []).map((v) => ({
        ticketNumber: v.ticketNumber,
        voidedBy: v.voidedBy || "Manager",
        voidedAt: v.voidedAt,
        amountFormatted: formatCurrency(v.totalAmount),
      })),
    };
  };

  const handleOpenDailyPdfModal = async () => {
    setDailyPdfOpen(true);
    setDailyPdfLoading(true);
    try {
      const rows = await fetchDailyTransactionsForDate(eodDate);
      setDailyPdfRows(rows);
    } finally {
      setDailyPdfLoading(false);
    }
  };

  const handleDownloadDailyPdf = async () => {
    const filename = await exportDailyTransactionsPdf(buildDailyTransactionsPdfConfig(dailyPdfRows));
    showToast(`Saved ${filename}`);
  };

  const handlePrintDailyPdf = () => {
    printDailyTransactionsPdf(buildDailyTransactionsPdfConfig(dailyPdfRows));
  };

  const handleShareDailyPdf = async (rowsOverride?: DailyTransactionPdfRow[]) => {
    if (dailyPdfBusy) return;
    setDailyPdfBusy(true);
    try {
      const rows = rowsOverride ?? (await fetchDailyTransactionsForDate(eodDate));
      if (!rowsOverride) setDailyPdfRows(rows);
      const res = await shareDailyTransactionsPdf(buildDailyTransactionsPdfConfig(rows));
      if (res.method === "native_share") {
        showToast(`Shared ${res.filename}`);
      } else if (res.method === "download_and_copy") {
        showToast(`Downloaded ${res.filename} & copied daily summary to clipboard`);
      }
    } catch {
      showToast("Could not export Daily Summary PDF", "error");
    } finally {
      setDailyPdfBusy(false);
    }
  };

  const totalRev = data?.summary.totalRevenue || 0;
  const mealsRev = data?.summary.mealsRevenue || 0;
  const drinksRev = data?.summary.drinksRevenue || 0;
  const mealsShare = totalRev > 0 ? Math.round((mealsRev / totalRev) * 100) : 0;
  const drinksShare = totalRev > 0 ? 100 - mealsShare : 0;

  const buildReportConfig = () => ({
    title: "Sales Analytics & EOD Reconciliation",
    subtitle: startDate || endDate ? `${startDate || "Start"} to ${endDate || "Today"}` : "All Time",
    filename: `kota-nation-eod-report-${startDate || "all"}`,
    summary: [
      { label: "Total Revenue", value: formatCurrency(totalRev) },
      { label: "Total Orders", value: String(data?.summary.totalOrdersCount || 0) },
      { label: "Avg Basket", value: formatCurrency(data?.summary.averageBasketValue || 0) },
      { label: "Meals / Drinks", value: `${mealsShare}% / ${drinksShare}%` },
    ],
    headers: ["Ticket #", "Date", "Cashier", "Type", "Items", "Payment", "Status", "Total"],
    rows: (data?.orderAuditTable || []).map((o) => [
      o.ticketNumber,
      new Date(o.timestamp).toLocaleString(),
      o.cashierName,
      o.orderType.replace("_", "-"),
      o.itemsSummary,
      formatPaymentMethodLabel(o.paymentMethod),
      o.kitchenStatus === "IN_PREPARATION" || o.kitchenStatus === "PENDING"
        ? "Prep"
        : o.kitchenStatus === "READY"
          ? "Ready"
          : "Done",
      formatCurrency(o.totalAmount),
    ]),
  });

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

      {/* Compact Header, Date Filter & Print/Export Actions */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-extrabold text-slate-900 dark:text-white tracking-tight leading-tight">
            Analytics &amp; EOD Reports
          </h2>
          <p className="text-[11px] text-slate-500 dark:text-zinc-400">
            Sales summary, projections &amp; printable EOD reconciliation
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="inline-flex flex-wrap p-0.5 rounded-lg bg-white dark:bg-[#121214] border border-slate-200 dark:border-zinc-800">
            {[
              { id: "TODAY", label: "Today" },
              { id: "YESTERDAY", label: "Yesterday" },
              { id: "LAST_7", label: "7D" },
              { id: "MTD", label: "MTD" },
              { id: "ALL", label: "All" },
            ].map((btn) => (
              <button
                key={btn.id}
                type="button"
                onClick={() => applyPreset(btn.id as DatePreset)}
                className={`px-2.5 py-1 rounded-md text-xs font-bold cursor-pointer ${
                  preset === btn.id
                    ? "bg-gradient-to-r from-[#DC2626] to-[#EA580C] text-white"
                    : "text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white"
                }`}
              >
                {btn.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 bg-white dark:bg-[#121214] px-2 py-1 rounded-lg border border-slate-200 dark:border-zinc-800">
            <Calendar className="w-3.5 h-3.5 text-red-600" />
            <input
              type="date"
              value={startDate}
              onChange={(e) => {
                setPreset("CUSTOM");
                setStartDate(e.target.value);
              }}
              className="text-[11px] font-mono bg-transparent text-slate-900 dark:text-white focus:outline-none"
            />
            <span className="text-xs text-slate-400">-</span>
            <input
              type="date"
              value={endDate}
              onChange={(e) => {
                setPreset("CUSTOM");
                setEndDate(e.target.value);
              }}
              className="text-[11px] font-mono bg-transparent text-slate-900 dark:text-white focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={() => printReportDocument(buildReportConfig())}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-200 text-xs font-bold hover:border-red-500 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5 text-red-600" />
            <span>Print</span>
          </button>
          <button
            type="button"
            onClick={() => exportReportToPdf(buildReportConfig())}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-200 text-xs font-bold hover:border-red-500 cursor-pointer"
          >
            <FileText className="w-3.5 h-3.5 text-orange-500" />
            <span>PDF</span>
          </button>
          <button
            type="button"
            onClick={() => exportReportToCsv(buildReportConfig())}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 dark:bg-zinc-800 text-white text-xs font-bold hover:bg-slate-800 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>CSV</span>
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto pr-0.5 space-y-3 pb-1">
      {/* Daily End of Day (EOD) Summary Card — Auto-calculated & Saved to Offline Cache */}
      <div className="p-3 rounded-xl bg-white dark:bg-[#121214] border border-slate-200 dark:border-zinc-800/90 shadow-xs space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-zinc-800 pb-2">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-[#DC2626] to-[#EA580C] text-white flex items-center justify-center shrink-0">
              <HardDrive className="w-3.5 h-3.5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-xs font-extrabold text-slate-900 dark:text-white tracking-tight">
                  Daily End of Day (EOD) Summary
                </h3>
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-bold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/25">
                  <CheckCircle2 className="w-2.5 h-2.5" />
                  Saved Offline
                </span>
              </div>
              <p className="text-[10px] text-slate-500 dark:text-zinc-400">
                Auto-calculated total sales, voids &amp; net revenue cached locally for offline access
                {eodSummary?.calculatedAt
                  ? ` · Updated ${new Date(eodSummary.calculatedAt).toLocaleTimeString()}`
                  : ""}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <div className="flex items-center gap-1 bg-slate-50 dark:bg-zinc-900 px-2 py-1 rounded-lg border border-slate-200 dark:border-zinc-800">
              <Calendar className="w-3 h-3 text-red-600" />
              <input
                type="date"
                value={eodDate}
                onChange={(e) => {
                  if (e.target.value) setEodDate(e.target.value);
                }}
                aria-label="EOD Summary Date"
                className="text-[11px] font-mono bg-transparent text-slate-900 dark:text-white focus:outline-none"
              />
            </div>

            <button
              type="button"
              onClick={() => loadDailyEod(eodDate)}
              disabled={eodLoading}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-200 text-[11px] font-bold hover:border-red-500 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 text-orange-500 ${eodLoading ? "animate-spin" : ""}`} />
              <span>Recalculate</span>
            </button>

            <button
              type="button"
              onClick={handleOpenDailyPdfModal}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-gradient-to-r from-[#DC2626] to-[#EA580C] hover:from-[#B91C1C] hover:to-[#C2410C] text-white text-[11px] font-extrabold cursor-pointer whitespace-nowrap"
            >
              <FileText className="w-3 h-3" />
              <span>Daily Summary PDF</span>
            </button>

            <button
              type="button"
              onClick={() => handleShareDailyPdf()}
              disabled={dailyPdfBusy}
              title="Export & share daily transactions PDF"
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 dark:bg-zinc-800 hover:bg-slate-800 text-white text-[11px] font-bold cursor-pointer disabled:opacity-60 whitespace-nowrap"
            >
              {dailyPdfBusy ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <Share2 className="w-3 h-3 text-orange-400" />
              )}
              <span>Share</span>
            </button>

            <button
              type="button"
              onClick={() => printReportDocument(buildDailyEodPrintConfig())}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-200 hover:border-red-500 text-[11px] font-bold cursor-pointer whitespace-nowrap"
            >
              <Printer className="w-3 h-3 text-red-600" />
              <span>Print EOD</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div className="px-2.5 py-2 rounded-lg bg-slate-50 dark:bg-zinc-900/90 border border-slate-200 dark:border-zinc-800">
            <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400">
              Total Sales (Gross)
            </p>
            <p className="text-sm sm:text-base font-extrabold font-mono tabular-nums text-slate-900 dark:text-white mt-0.5 leading-tight">
              {formatCurrency(eodSummary?.totalSales || 0)}
            </p>
            <p className="text-[10px] font-mono text-slate-500 dark:text-zinc-400 mt-0.5">
              {eodSummary?.totalOrdersCount || 0} order(s)
            </p>
          </div>

          <div className="px-2.5 py-2 rounded-lg bg-red-500/5 border border-red-500/25">
            <div className="flex items-center justify-between">
              <p className="text-[9px] font-bold uppercase tracking-wider text-red-600 dark:text-red-400">
                Voids
              </p>
              <Ban className="w-3 h-3 text-red-500" />
            </div>
            <p className="text-sm sm:text-base font-extrabold font-mono tabular-nums text-red-600 dark:text-red-400 mt-0.5 leading-tight">
              -{formatCurrency(eodSummary?.voidedAmount || 0)}
            </p>
            <p className="text-[10px] font-mono text-red-600/80 dark:text-red-300/80 mt-0.5">
              {eodSummary?.voidCount || 0} voided ticket(s)
            </p>
          </div>

          <div className="px-2.5 py-2 rounded-lg bg-emerald-500/5 border border-emerald-500/30">
            <p className="text-[9px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
              Net Revenue
            </p>
            <p className="text-sm sm:text-base font-extrabold font-mono tabular-nums text-emerald-700 dark:text-emerald-400 mt-0.5 leading-tight">
              {formatCurrency(eodSummary?.netRevenue || 0)}
            </p>
            <p className="text-[10px] font-mono text-emerald-600/80 dark:text-emerald-300/80 mt-0.5">
              {eodSummary?.completedCount || 0} completed
            </p>
          </div>

          <div className="px-2.5 py-2 rounded-lg bg-slate-50 dark:bg-zinc-900/90 border border-slate-200 dark:border-zinc-800 space-y-0.5">
            <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400">
              Payment Split
            </p>
            <div className="text-[10px] font-mono tabular-nums flex items-center justify-between text-slate-700 dark:text-zinc-300">
              <span>Cash</span>
              <strong>{formatCurrency(eodSummary?.paymentBreakdown.cash || 0)}</strong>
            </div>
            <div className="text-[10px] font-mono tabular-nums flex items-center justify-between text-slate-700 dark:text-zinc-300">
              <span>Card / EcoCash</span>
              <strong>
                {formatCurrency(
                  (eodSummary?.paymentBreakdown.card || 0) +
                    (eodSummary?.paymentBreakdown.ecocash || 0),
                )}
              </strong>
            </div>
          </div>
        </div>

        {/* Shift Opening Float & Till Count (Over / Short) Reconciliation Panel */}
        {(() => {
          const activeRate = currency === "ZAR" ? zarRate : 1;
          const cashSalesUSD = Number(eodSummary?.paymentBreakdown.cash ?? 0);
          const cashTenderedUSD = Number(eodSummary?.cashTenderedTotal ?? cashSalesUSD);
          const cashChangeUSD = Number(eodSummary?.cashChangeTotal ?? 0);
          const draftFloatUSD =
            eodFloatInput.trim() === ""
              ? Number(eodSummary?.tillShift?.openingFloat ?? 0)
              : Math.max(0, (parseFloat(eodFloatInput) || 0) / activeRate);
          const expectedDrawerUSD = Number((draftFloatUSD + cashSalesUSD).toFixed(2));
          const hasDraftClosing = eodClosingInput.trim() !== "";
          const countedDrawerUSD = hasDraftClosing
            ? Math.max(0, (parseFloat(eodClosingInput) || 0) / activeRate)
            : eodSummary?.tillShift?.closingCount ?? null;
          const varianceUSD =
            countedDrawerUSD !== null
              ? Number((countedDrawerUSD - expectedDrawerUSD).toFixed(2))
              : null;

          const isBalanced = varianceUSD !== null && Math.abs(varianceUSD) < 0.01;
          const isOver = varianceUSD !== null && varianceUSD >= 0.01;
          const isShort = varianceUSD !== null && varianceUSD <= -0.01;

          return (
            <form
              onSubmit={handleSaveEodTillCount}
              className="p-2.5 rounded-xl bg-slate-50/80 dark:bg-zinc-900/70 border border-slate-200 dark:border-zinc-800 space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Scale className="w-3.5 h-3.5 text-orange-500 shrink-0" />
                  <h4 className="text-[11px] font-extrabold text-slate-900 dark:text-white tracking-tight">
                    Shift Opening Float &amp; Till Count (Over / Short)
                  </h4>
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-extrabold ${
                      varianceUSD === null
                        ? "bg-slate-200 dark:bg-zinc-800 text-slate-600 dark:text-zinc-400"
                        : isBalanced
                          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30"
                          : isOver
                            ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/35"
                            : "bg-red-500/15 text-red-700 dark:text-red-400 border border-red-500/35"
                    }`}
                  >
                    {(isOver || isShort) && <AlertTriangle className="w-2.5 h-2.5 shrink-0" />}
                    {varianceUSD === null
                      ? "Awaiting EOD Count"
                      : isBalanced
                        ? "BALANCED ($0.00)"
                        : isOver
                          ? `OVER +${formatCurrency(varianceUSD)}`
                          : `SHORT -${formatCurrency(Math.abs(varianceUSD))}`}
                  </span>
                </div>

                {(eodSummary?.tillShift?.openingFloatSetBy ||
                  eodSummary?.tillShift?.closingCountedBy) && (
                  <p className="text-[10px] text-slate-500 dark:text-zinc-400 font-mono">
                    {eodSummary.tillShift.openingFloatSetBy
                      ? `Float: ${eodSummary.tillShift.openingFloatSetBy}`
                      : ""}
                    {eodSummary.tillShift.openingFloatSetBy &&
                    eodSummary.tillShift.closingCountedBy
                      ? " · "
                      : ""}
                    {eodSummary.tillShift.closingCountedBy
                      ? `Counted: ${eodSummary.tillShift.closingCountedBy}`
                      : ""}
                  </p>
                )}
              </div>

              {/* 4-column cash accountability metrics */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                <div className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#121214] border border-slate-200 dark:border-zinc-800">
                  <p className="text-[9px] font-bold uppercase text-slate-400">Opening Float</p>
                  <p className="text-xs font-extrabold font-mono tabular-nums text-slate-900 dark:text-white mt-0.5">
                    {formatCurrency(draftFloatUSD)}
                  </p>
                </div>

                <div className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#121214] border border-slate-200 dark:border-zinc-800">
                  <p className="text-[9px] font-bold uppercase text-slate-400">
                    Cash Sales &amp; Change
                  </p>
                  <p className="text-xs font-extrabold font-mono tabular-nums text-slate-900 dark:text-white mt-0.5">
                    {formatCurrency(cashSalesUSD)}
                  </p>
                  <p className="text-[9px] font-mono text-slate-500 dark:text-zinc-400 truncate">
                    In {formatCurrency(cashTenderedUSD)} · Chg -{formatCurrency(cashChangeUSD)}
                  </p>
                </div>

                <div className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#121214] border border-orange-500/25">
                  <p className="text-[9px] font-bold uppercase text-orange-600 dark:text-orange-400">
                    Expected in Drawer
                  </p>
                  <p className="text-xs font-extrabold font-mono tabular-nums text-slate-900 dark:text-white mt-0.5">
                    {formatCurrency(expectedDrawerUSD)}
                  </p>
                  <p className="text-[9px] text-slate-500 dark:text-zinc-400">
                    Float + Net Cash
                  </p>
                </div>

                <div
                  className={`px-2.5 py-1.5 rounded-lg border ${
                    varianceUSD === null
                      ? "bg-white dark:bg-[#121214] border-slate-200 dark:border-zinc-800"
                      : isBalanced
                        ? "bg-emerald-500/10 border-emerald-500/35"
                        : isOver
                          ? "bg-amber-500/10 border-amber-500/40"
                          : "bg-red-500/10 border-red-500/40"
                  }`}
                >
                  <p className="text-[9px] font-bold uppercase text-slate-500 dark:text-zinc-400">
                    Counted Drawer
                  </p>
                  <p className="text-xs font-extrabold font-mono tabular-nums text-slate-900 dark:text-white mt-0.5">
                    {countedDrawerUSD !== null ? formatCurrency(countedDrawerUSD) : "—"}
                  </p>
                  <p
                    className={`text-[9px] font-mono font-bold ${
                      varianceUSD === null
                        ? "text-slate-400"
                        : isBalanced
                          ? "text-emerald-700 dark:text-emerald-400"
                          : isOver
                            ? "text-amber-700 dark:text-amber-300"
                            : "text-red-600 dark:text-red-400"
                    }`}
                  >
                    {formatVarianceText(varianceUSD)}
                  </p>
                </div>
              </div>

              {/* Inline Float & EOD Count Entry Bar */}
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                <div className="sm:col-span-3">
                  <label className="block text-[10px] font-bold text-slate-600 dark:text-zinc-400 mb-0.5">
                    Opening Float ({currency})
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="0.00"
                    value={eodFloatInput}
                    onChange={(e) => setEodFloatInput(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs font-mono font-bold bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-red-600"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className="block text-[10px] font-bold text-slate-600 dark:text-zinc-400 mb-0.5">
                    EOD Counted Cash ({currency})
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder={(expectedDrawerUSD * activeRate).toFixed(2)}
                    value={eodClosingInput}
                    onChange={(e) => setEodClosingInput(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs font-mono font-bold bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-red-600"
                  />
                </div>
                <div className="sm:col-span-4">
                  <label className="block text-[10px] font-bold text-slate-600 dark:text-zinc-400 mb-0.5">
                    Drawer Note (Optional)
                  </label>
                  <input
                    type="text"
                    placeholder="Variance reason or shift handover note..."
                    value={eodTillNotes}
                    onChange={(e) => setEodTillNotes(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-red-600"
                  />
                </div>
                <div className="sm:col-span-2">
                  <button
                    type="submit"
                    disabled={savingTill}
                    className="w-full flex items-center justify-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-zinc-800 hover:bg-red-600 dark:hover:bg-red-600 text-white text-xs font-extrabold transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    <Save className="w-3.5 h-3.5 shrink-0" />
                    <span>{savingTill ? "Saving..." : "Save Till"}</span>
                  </button>
                </div>
              </div>
            </form>
          );
        })()}

        {/* Voided Orders Detail Strip (if any voids occurred on this EOD date) */}
        {eodSummary && eodSummary.voidedOrders.length > 0 && (
          <div className="px-2.5 py-1.5 rounded-lg bg-red-950/10 dark:bg-red-950/30 border border-red-500/20 flex flex-wrap items-center gap-2 text-[10px]">
            <span className="font-extrabold uppercase text-red-600 dark:text-red-400">
              Voided Tickets:
            </span>
            {eodSummary.voidedOrders.map((v) => (
              <span
                key={v.id}
                className="px-1.5 py-0.5 rounded bg-white dark:bg-zinc-900 border border-red-500/25 font-mono text-slate-700 dark:text-zinc-300"
              >
                {v.ticketNumber} (-{formatCurrency(v.totalAmount)} · {v.voidedBy})
              </span>
            ))}
          </div>
        )}

        {/* Saved Offline EOD Days Switcher */}
        {cachedEodList.length > 1 && (
          <div className="flex items-center gap-1.5 overflow-x-auto pt-0.5">
            <span className="text-[9px] font-extrabold uppercase tracking-wider text-slate-400 shrink-0">
              Cached Days:
            </span>
            {cachedEodList.slice(0, 10).map((item) => (
              <button
                key={item.date}
                type="button"
                onClick={() => setEodDate(item.date)}
                className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold shrink-0 cursor-pointer border transition-colors ${
                  item.date === eodDate
                    ? "bg-red-600 text-white border-red-600"
                    : "bg-slate-100 dark:bg-zinc-900 text-slate-600 dark:text-zinc-400 border-slate-200 dark:border-zinc-800 hover:border-red-500/40"
                }`}
              >
                {item.date} ({formatCurrency(item.netRevenue)})
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Compact Tablet Grid: Period KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <div className="px-2.5 py-2 rounded-lg bg-white dark:bg-[#121214] border border-slate-200 dark:border-zinc-800/80">
          <div className="flex items-center justify-between text-[9px] font-bold uppercase tracking-wider text-slate-400">
            <span>Total Revenue</span>
            <BarChart3 className="w-3 h-3 text-red-600 shrink-0" />
          </div>
          <p className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white mt-0.5 font-mono tabular-nums leading-tight">
            {formatCurrency(totalRev)}
          </p>
        </div>

        <div className="px-2.5 py-2 rounded-lg bg-white dark:bg-[#121214] border border-slate-200 dark:border-zinc-800/80">
          <div className="flex items-center justify-between text-[9px] font-bold uppercase tracking-wider text-slate-400">
            <span>Orders</span>
            <ShoppingBag className="w-3 h-3 text-orange-500 shrink-0" />
          </div>
          <p className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white mt-0.5 font-mono tabular-nums leading-tight">
            {data?.summary.totalOrdersCount || 0}
          </p>
        </div>

        <div className="px-2.5 py-2 rounded-lg bg-white dark:bg-[#121214] border border-slate-200 dark:border-zinc-800/80">
          <div className="flex items-center justify-between text-[9px] font-bold uppercase tracking-wider text-slate-400">
            <span>Avg Basket</span>
            <TrendingUp className="w-3 h-3 text-emerald-500 shrink-0" />
          </div>
          <p className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white mt-0.5 font-mono tabular-nums leading-tight">
            {formatCurrency(data?.summary.averageBasketValue || 0)}
          </p>
        </div>

        <div className="px-2.5 py-2 rounded-lg bg-white dark:bg-[#121214] border border-slate-200 dark:border-zinc-800/80 space-y-1">
          <div className="flex items-center justify-between text-[9px] font-bold uppercase tracking-wider text-slate-400">
            <span>Meals / Drinks</span>
            <span className="font-mono text-slate-700 dark:text-zinc-300">
              {mealsShare}% / {drinksShare}%
            </span>
          </div>
          <div className="w-full h-1.5 rounded-full bg-slate-100 dark:bg-zinc-800 overflow-hidden flex">
            <div
              className="bg-gradient-to-r from-[#DC2626] to-[#EA580C] h-full"
              style={{ width: `${mealsShare}%` }}
            />
            <div className="bg-amber-400 h-full" style={{ width: `${drinksShare}%` }} />
          </div>
          <div className="flex items-center justify-between text-[10px] font-mono tabular-nums leading-none">
            <span className="flex items-center gap-0.5 font-bold text-red-600 dark:text-orange-400">
              <UtensilsCrossed className="w-2.5 h-2.5" /> {formatCurrency(mealsRev)}
            </span>
            <span className="flex items-center gap-0.5 font-bold text-amber-600 dark:text-amber-400">
              <CupSoda className="w-2.5 h-2.5" /> {formatCurrency(drinksRev)}
            </span>
          </div>
        </div>
      </div>

      {/* Compact Tablet Grid: Projections Strip */}
      <div className="px-3 py-2 rounded-lg bg-[#121214] text-white border border-zinc-800">
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 items-center">
          <div className="col-span-2 sm:col-span-1 flex items-center gap-1.5">
            <LineChartIcon className="w-3.5 h-3.5 text-orange-500 shrink-0" />
            <h3 className="text-[10px] font-extrabold uppercase tracking-wider text-zinc-300 leading-tight">
              Projections
            </h3>
          </div>

          <div className="px-2.5 py-1.5 rounded-md bg-zinc-900/90 border border-zinc-800 flex items-center justify-between sm:block">
            <p className="text-[9px] font-bold uppercase text-zinc-400">7-Day Rev</p>
            <p className="text-xs sm:text-sm font-extrabold text-orange-400 font-mono tabular-nums">
              {formatCurrency(data?.projections.projected7DayRevenue || 0)}
            </p>
          </div>
          <div className="px-2.5 py-1.5 rounded-md bg-zinc-900/90 border border-zinc-800 flex items-center justify-between sm:block">
            <p className="text-[9px] font-bold uppercase text-zinc-400">30-Day Rev</p>
            <p className="text-xs sm:text-sm font-extrabold text-emerald-400 font-mono tabular-nums">
              {formatCurrency(data?.projections.projected30DayRevenue || 0)}
            </p>
          </div>
          <div className="px-2.5 py-1.5 rounded-md bg-zinc-900/90 border border-zinc-800 flex items-center justify-between sm:block">
            <p className="text-[9px] font-bold uppercase text-zinc-400">Daily Burn</p>
            <p className="text-xs sm:text-sm font-extrabold text-red-400 font-mono tabular-nums">
              {formatCurrency(data?.projections.dailyIngredientBurnRate || 0)}
            </p>
          </div>
          <div className="px-2.5 py-1.5 rounded-md bg-red-950/40 border border-red-500/30 flex items-center justify-between sm:block">
            <p className="text-[9px] font-bold uppercase text-orange-300">Proj. Margin</p>
            <p className="text-xs sm:text-sm font-extrabold text-white font-mono tabular-nums">
              {(data?.projections.projectedProfitMargin || 0).toFixed(1)}%
            </p>
          </div>
        </div>
      </div>

      {/* Chart & Top Sellers (3-panel layout alongside sidebar on tablet & desktop) */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 lg:gap-3">
        <div className="md:col-span-2 bg-white dark:bg-[#121214] rounded-xl border border-slate-200 dark:border-zinc-800/80 p-2.5 lg:p-3 shadow-xs flex flex-col min-w-0">
          <h3 className="text-[11px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-zinc-300 mb-2">
            Daily Revenue Trend
          </h3>
          <div className="h-44 w-full">
            {!data?.salesByDay?.length ? (
              <div className="h-full flex items-center justify-center text-xs text-slate-400">
                No sales in selected date range
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.salesByDay}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#27272a" opacity={0.25} />
                  <XAxis dataKey="day" tick={{ fontSize: 10 }} />
                  <YAxis tick={{ fontSize: 10 }} />
                  <Tooltip
                    formatter={(val: any) => [formatCurrency(Number(val)), "Revenue"]}
                    contentStyle={{
                      backgroundColor: "#121214",
                      borderColor: "#27272a",
                      borderRadius: "8px",
                      color: "#fff",
                      fontSize: "11px",
                    }}
                  />
                  <Bar dataKey="total" fill="#DC2626" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        <div className="min-w-0 bg-white dark:bg-[#121214] rounded-xl border border-slate-200 dark:border-zinc-800/80 p-2.5 lg:p-3 shadow-xs space-y-2">
          <div className="flex items-center gap-1.5 border-b border-slate-200 dark:border-zinc-800 pb-1.5">
            <Award className="w-3.5 h-3.5 text-orange-500" />
            <h3 className="text-[11px] font-extrabold uppercase tracking-wider text-slate-700 dark:text-zinc-200">
              Top-Selling Meals
            </h3>
          </div>

          <div className="space-y-1.5">
            {!data?.topMeals?.length ? (
              <p className="text-xs text-slate-400 py-6 text-center">No meal sales yet.</p>
            ) : (
              data.topMeals.slice(0, 5).map((meal, index) => (
                <div
                  key={meal.name}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-zinc-900/90 border border-slate-200/70 dark:border-zinc-800 flex items-center justify-between gap-2"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="w-4 h-4 rounded bg-red-600/10 text-red-600 dark:text-orange-400 font-mono font-extrabold text-[9px] flex items-center justify-center shrink-0">
                      #{index + 1}
                    </span>
                    <div className="min-w-0">
                      <p className="text-[11px] font-bold text-slate-900 dark:text-white truncate">
                        {meal.name}
                      </p>
                      <p className="text-[9px] text-slate-500 font-mono">{meal.quantity} sold</p>
                    </div>
                  </div>
                  <span className="text-[11px] font-extrabold text-red-600 dark:text-orange-400 font-mono tabular-nums shrink-0">
                    {formatCurrency(meal.revenue)}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* EOD Audit Table */}
      <div className="bg-white dark:bg-[#121214] rounded-xl border border-slate-200 dark:border-zinc-800/80 shadow-xs overflow-hidden">
        <div className="p-3 border-b border-slate-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2 bg-slate-50/60 dark:bg-[#0B0B0C]/60">
          <h3 className="text-xs font-extrabold text-slate-900 dark:text-white">
            Order-by-Order EOD Audit Log
          </h3>
          <span className="text-[11px] font-mono text-slate-500">
            {data?.orderAuditTable?.length || 0} tickets
          </span>
        </div>

        <div className="overflow-auto max-h-[340px]">
          <table className="w-full text-left border-collapse">
            <thead className="sticky top-0 z-10 bg-slate-50 dark:bg-zinc-900">
              <tr className="border-b border-slate-200 dark:border-zinc-800 text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
                <th className="py-2.5 px-3">Ticket #</th>
                <th className="py-2.5 px-3">Date</th>
                <th className="py-2.5 px-3">Cashier</th>
                <th className="py-2.5 px-3">Items</th>
                <th className="py-2.5 px-3">Payment</th>
                <th className="py-2.5 px-3">Status</th>
                <th className="py-2.5 px-3 text-right">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/70 dark:divide-zinc-800/70 text-xs">
              {loading ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-slate-400">
                    Loading audit log...
                  </td>
                </tr>
              ) : !data?.orderAuditTable?.length ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-slate-400">
                    No POS transactions in this date range.
                  </td>
                </tr>
              ) : (
                data.orderAuditTable.map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50/80 dark:hover:bg-zinc-900/40">
                    <td className="py-2.5 px-3">
                      <span className="px-1.5 py-0.5 rounded bg-red-600/10 text-red-600 dark:text-orange-400 font-mono font-bold text-[11px]">
                        {row.ticketNumber}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {new Date(row.timestamp).toLocaleString()}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 font-bold text-slate-900 dark:text-white">
                      {row.cashierName}
                    </td>
                    <td className="py-2.5 px-3 text-slate-600 dark:text-zinc-300 max-w-xs truncate">
                      {row.itemsSummary}
                    </td>
                    <td className="py-2.5 px-3">
                      <span className="inline-flex items-center gap-1 font-bold text-slate-700 dark:text-zinc-300">
                        <CreditCard className="w-3 h-3 text-slate-400" />
                        {formatPaymentMethodLabel(row.paymentMethod)}
                      </span>
                    </td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                          row.kitchenStatus === "READY" || row.kitchenStatus === "COMPLETED"
                            ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                            : "bg-orange-500/15 text-orange-600 dark:text-orange-400"
                        }`}
                      >
                        {row.kitchenStatus === "READY"
                          ? "Ready"
                          : row.kitchenStatus === "COMPLETED"
                            ? "Done"
                            : "Prep"}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-extrabold tabular-nums text-slate-900 dark:text-white">
                      {formatCurrency(row.totalAmount)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
      </div>

      {/* Daily Transactions Summary PDF Preview, Print & Share Modal */}
      {dailyPdfOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white dark:bg-[#121214] border border-slate-200 dark:border-zinc-800 rounded-2xl max-w-3xl w-full max-h-[88vh] flex flex-col overflow-hidden shadow-2xl">
            <div className="shrink-0 px-5 py-3.5 border-b border-slate-200 dark:border-zinc-800 flex items-center justify-between gap-3 bg-slate-50/70 dark:bg-[#0B0B0C]/70">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-[#DC2626] to-[#EA580C] text-white flex items-center justify-center shrink-0">
                  <FileText className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white truncate">
                    Daily Transactions Summary PDF
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-zinc-400 font-mono">
                    {eodSummary?.date || eodDate} · {dailyPdfRows.length} completed transaction(s) ·{" "}
                    {eodSummary?.voidCount || 0} void(s)
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDailyPdfOpen(false)}
                aria-label="Close Daily Summary PDF"
                className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-zinc-800 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 space-y-4">
              {/* Summary Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800">
                  <p className="text-[10px] font-bold uppercase text-slate-400">Gross Sales</p>
                  <p className="text-sm font-extrabold font-mono tabular-nums text-slate-900 dark:text-white mt-0.5">
                    {formatCurrency(eodSummary?.totalSales || 0)}
                  </p>
                </div>
                <div className="p-2.5 rounded-xl bg-red-500/5 border border-red-500/25">
                  <p className="text-[10px] font-bold uppercase text-red-600 dark:text-red-400">
                    Voids ({eodSummary?.voidCount || 0})
                  </p>
                  <p className="text-sm font-extrabold font-mono tabular-nums text-red-600 dark:text-red-400 mt-0.5">
                    -{formatCurrency(eodSummary?.voidedAmount || 0)}
                  </p>
                </div>
                <div className="p-2.5 rounded-xl bg-emerald-500/5 border border-emerald-500/25">
                  <p className="text-[10px] font-bold uppercase text-emerald-600 dark:text-emerald-400">
                    Net Revenue
                  </p>
                  <p className="text-sm font-extrabold font-mono tabular-nums text-emerald-700 dark:text-emerald-400 mt-0.5">
                    {formatCurrency(eodSummary?.netRevenue || 0)}
                  </p>
                </div>
                <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800">
                  <p className="text-[10px] font-bold uppercase text-slate-400">Payment Split</p>
                  <p className="text-[11px] font-mono tabular-nums text-slate-700 dark:text-zinc-300 mt-0.5">
                    Cash {formatCurrency(eodSummary?.paymentBreakdown.cash || 0)} · Card/Eco{" "}
                    {formatCurrency(
                      (eodSummary?.paymentBreakdown.card || 0) +
                        (eodSummary?.paymentBreakdown.ecocash || 0),
                    )}
                  </p>
                </div>
              </div>

              {/* Till Reconciliation Preview Strip included in PDF */}
              {(() => {
                const openingFloat = Number(eodSummary?.tillShift?.openingFloat ?? 0);
                const cashSales = Number(eodSummary?.paymentBreakdown.cash ?? 0);
                const cashTendered = Number(eodSummary?.cashTenderedTotal ?? cashSales);
                const cashChange = Number(eodSummary?.cashChangeTotal ?? 0);
                const expectedCash = Number(
                  eodSummary?.expectedCashInDrawer ?? openingFloat + cashSales,
                );
                const closingCount = eodSummary?.tillShift?.closingCount ?? null;
                const variance =
                  eodSummary?.cashVariance !== undefined
                    ? eodSummary.cashVariance
                    : closingCount !== null
                      ? Number((closingCount - expectedCash).toFixed(2))
                      : null;

                return (
                  <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-700 dark:text-zinc-300">
                      <span className="inline-flex items-center gap-1 font-sans font-extrabold text-slate-900 dark:text-white">
                        <Wallet className="w-3.5 h-3.5 text-orange-500" />
                        Till Reconciliation:
                      </span>
                      <span>Float {formatCurrency(openingFloat)}</span>
                      <span>In {formatCurrency(cashTendered)}</span>
                      <span>Change -{formatCurrency(cashChange)}</span>
                      <span>Expected {formatCurrency(expectedCash)}</span>
                      <span>
                        Counted {closingCount !== null ? formatCurrency(closingCount) : "—"}
                      </span>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded font-extrabold text-[10px] ${
                        variance === null
                          ? "bg-slate-200 dark:bg-zinc-800 text-slate-500 dark:text-zinc-400"
                          : Math.abs(variance) < 0.01
                            ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                            : variance > 0
                              ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                              : "bg-red-500/15 text-red-700 dark:text-red-400"
                      }`}
                    >
                      {formatVarianceText(variance)}
                    </span>
                  </div>
                );
              })()}

              {/* Daily Transactions Table Preview */}
              <div className="rounded-xl border border-slate-200 dark:border-zinc-800 overflow-hidden">
                <div className="px-3.5 py-2 bg-slate-50 dark:bg-zinc-900/90 border-b border-slate-200 dark:border-zinc-800 flex items-center justify-between text-xs">
                  <span className="font-extrabold text-slate-900 dark:text-white">
                    Included Daily Transactions
                  </span>
                  <span className="font-mono text-[11px] text-slate-500">
                    {dailyPdfRows.length} row(s)
                  </span>
                </div>

                <div className="max-h-64 overflow-auto">
                  {dailyPdfLoading ? (
                    <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500">
                      <Loader2 className="w-4 h-4 animate-spin text-orange-500" />
                      <span>Preparing daily transaction summary...</span>
                    </div>
                  ) : dailyPdfRows.length === 0 ? (
                    <div className="py-8 text-center text-xs text-slate-500 dark:text-zinc-400">
                      No completed transactions recorded for {eodDate}. The PDF will still include your EOD totals and any voided orders.
                    </div>
                  ) : (
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="sticky top-0 bg-slate-50 dark:bg-zinc-900 border-b border-slate-200 dark:border-zinc-800 text-[10px] font-extrabold uppercase text-slate-400">
                        <tr>
                          <th className="py-2 px-3">Ticket</th>
                          <th className="py-2 px-3">Time</th>
                          <th className="py-2 px-3">Cashier</th>
                          <th className="py-2 px-3">Items</th>
                          <th className="py-2 px-3">Payment</th>
                          <th className="py-2 px-3 text-right">Total</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200/70 dark:divide-zinc-800/70">
                        {dailyPdfRows.map((row, idx) => (
                          <tr key={`${row.ticketNumber}-${idx}`}>
                            <td className="py-2 px-3 font-mono font-bold text-red-600 dark:text-orange-400 whitespace-nowrap">
                              {row.ticketNumber}
                            </td>
                            <td className="py-2 px-3 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                              {row.time}
                            </td>
                            <td className="py-2 px-3 font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                              {row.cashier}
                            </td>
                            <td className="py-2 px-3 text-slate-600 dark:text-zinc-300 max-w-[200px] truncate">
                              {row.itemsSummary}
                            </td>
                            <td className="py-2 px-3 text-slate-700 dark:text-zinc-300 whitespace-nowrap">
                              {row.paymentMethod}
                            </td>
                            <td className="py-2 px-3 text-right font-mono font-extrabold tabular-nums text-slate-900 dark:text-white whitespace-nowrap">
                              {row.totalFormatted}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            </div>

            <div className="shrink-0 px-5 py-3 border-t border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-[#0B0B0C]/70 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleDownloadDailyPdf}
                  disabled={dailyPdfLoading}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-gradient-to-r from-[#DC2626] to-[#EA580C] hover:from-[#B91C1C] hover:to-[#C2410C] text-white text-xs font-extrabold cursor-pointer disabled:opacity-60 whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download PDF</span>
                </button>

                <button
                  type="button"
                  onClick={handlePrintDailyPdf}
                  disabled={dailyPdfLoading}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-800 dark:text-zinc-200 hover:border-red-500 text-xs font-bold cursor-pointer disabled:opacity-60 whitespace-nowrap"
                >
                  <Printer className="w-3.5 h-3.5 text-red-600" />
                  <span>Print Summary</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleShareDailyPdf(dailyPdfRows)}
                  disabled={dailyPdfLoading || dailyPdfBusy}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 dark:bg-zinc-800 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer disabled:opacity-60 whitespace-nowrap"
                >
                  {dailyPdfBusy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-orange-400" />
                  ) : (
                    <Share2 className="w-3.5 h-3.5 text-orange-400" />
                  )}
                  <span>Share PDF</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => setDailyPdfOpen(false)}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-zinc-800 text-xs font-bold text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
