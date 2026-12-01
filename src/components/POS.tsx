import React, { useState, useEffect, useMemo } from "react";
import {
  Search,
  ShoppingCart,
  Plus,
  Minus,
  Trash2,
  Printer,
  CheckCircle2,
  X,
  UtensilsCrossed,
  ShoppingBag,
  CreditCard,
  Banknote,
  Smartphone,
  History,
  Ban,
  ChefHat,
  QrCode,
  ExternalLink,
  CupSoda,
  Cookie,
  AlertTriangle,
  Bluetooth,
  Loader2,
  Wallet,
  Scale,
  Save,
} from "lucide-react";
import { useAuth } from "./AuthContext";
import { useCurrency } from "../App";
import { safeStorage } from "../lib/safeStorage";
import { bluetoothPrinter, type PairedPrinterInfo } from "../lib/bluetoothPrinter";
import { print58mmThermalSlip, preloadReceiptLogo } from "../lib/receiptPrint58mm";
import {
  warmPosCheckoutCaches,
  subscribeInventoryItems,
  subscribeRecentPosSales,
} from "../lib/firestoreApi";
import { auth } from "../lib/firebase";
import {
  queueOfflineSale,
  queueOfflineMutation,
  getCacheItem,
  setCacheItem,
  computeAndCacheDailyEodFromLocal,
  saveDailyEodSummaryToCache,
  type DailyEodSummary,
  type TillShiftSnapshot,
} from "../lib/offlineSync";
import { evaluateOfflineLicense, getLocalDateString } from "../lib/licenseStatus";
import {
  generateReceiptQrDataUrl,
  type ReceiptQrCodePayload,
} from "../lib/qrCodeGenerator";

interface InventoryItem {
  id: number;
  name: string;
  category: string; // 'MEAL' | 'DRINK' | 'SNACK' | 'RAW_STOCK'
  subCategory?: string;
  unit: string;
  sellingPrice: number;
  costPrice: number;
  currentStock: number;
  minStockLevel: number;
  description?: string;
}

interface CartItem {
  cartId: string;
  item: InventoryItem;
  quantity: number;
}

interface CompletedTicket {
  id: number;
  ticketNumber: string;
  orderType: "DINE_IN" | "TAKEAWAY";
  paymentMethod: string;
  subtotalAmount: number;
  surchargePercent: number;
  surchargeAmount: number;
  taxPercent?: number;
  taxAmount: number;
  totalAmount: number;
  amountTendered: number;
  changeDue: number;
  tenderedEntered?: boolean;
  cashierName: string;
  cookingNotes: string;
  timestamp: string;
  items: {
    id: number;
    name: string;
    category: string;
    quantity: number;
    unitPrice: number;
    totalCost: number;
  }[];
}

interface TillShiftState {
  date: string;
  openingFloat: number;
  openingFloatSetBy?: string | null;
  openingFloatSetAt?: string | null;
  closingCount: number | null;
  closingCountedBy?: string | null;
  closingCountedAt?: string | null;
  notes?: string;
  cashSales: number;
  cashOrdersCount: number;
  cashTenderedTotal: number;
  cashChangeTotal: number;
  expectedCashInDrawer: number;
  variance: number | null;
  hasRecord?: boolean;
}

export function formatPaymentMethodLabel(method?: string): string {
  const m = (method || "CASH").toUpperCase();
  if (m === "MOBILE_MONEY" || m === "ECOCASH") return "EcoCash";
  if (m === "CARD") return "Card";
  return "Cash";
}

export default function POS({
  isSidebarCollapsed = false,
  onNavigateToKitchen,
  onOpenCustomerPortal,
}: {
  isSidebarCollapsed?: boolean;
  onNavigateToKitchen?: () => void;
  onOpenCustomerPortal?: (ticketNumber: string, txId?: number) => void;
}) {
  const [items, setItems] = useState<InventoryItem[]>(() => {
    try {
      const cached = safeStorage.getItem("pos_inventory_cache");
      const parsed = cached ? JSON.parse(cached) : null;
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const [cart, setCart] = useState<CartItem[]>([]);
  const [activeTab, setActiveTab] = useState<"MEAL" | "DRINK" | "SNACK">("MEAL");
  const [search, setSearch] = useState("");
  const [orderType, setOrderType] = useState<"TAKEAWAY" | "DINE_IN">("TAKEAWAY");
  const [paymentMethod, setPaymentMethod] = useState<"CASH" | "CARD" | "ECOCASH">("CASH");
  const [amountTendered, setAmountTendered] = useState<string>("");
  const [orderNotes, setOrderNotes] = useState<string>("");
  const [taxEnabled, setTaxEnabled] = useState<boolean>(
    () => safeStorage.getItem("tax_enabled") === "true",
  );
  const [taxRatePercent, setTaxRatePercent] = useState<number>(() =>
    Math.max(0, Math.min(100, parseFloat(safeStorage.getItem("tax_rate") || "15") || 0)),
  );
  const [cardSurchargePercent, setCardSurchargePercent] = useState<number>(() =>
    Math.max(0, parseFloat(safeStorage.getItem("card_surcharge_percent") || "0") || 0),
  );
  const [ecocashSurchargePercent, setEcocashSurchargePercent] = useState<number>(() =>
    Math.max(0, parseFloat(safeStorage.getItem("ecocash_surcharge_percent") || "0") || 0),
  );
  const [storeName, setStoreName] = useState<string>(
    () => safeStorage.getItem("store_name") || "Kota Nation",
  );
  const [receiptFooter, setReceiptFooter] = useState<string>(
    () => safeStorage.getItem("receipt_footer") || "Thank you for visiting Kota Nation!",
  );
  const [pairedPrinter, setPairedPrinter] = useState<PairedPrinterInfo | null>(
    () => bluetoothPrinter.getPairedPrinter(),
  );
  const [printerConnected, setPrinterConnected] = useState<boolean>(() =>
    bluetoothPrinter.isConnected(),
  );
  const [connectedPrinterName, setConnectedPrinterName] = useState<string | null>(() =>
    bluetoothPrinter.getConnectedDeviceName(),
  );
  const [isConnectingPrinter, setIsConnectingPrinter] = useState<boolean>(false);
  const [isPrinterPrinting, setIsPrinterPrinting] = useState<boolean>(() =>
    bluetoothPrinter.isPrinting(),
  );
  const [quickPrintEnabled, setQuickPrintEnabled] = useState<boolean>(
    () => safeStorage.getItem("quick_print_enabled") === "true",
  );
  const [autoPrintedTicketId, setAutoPrintedTicketId] = useState<number | null>(null);

  const [isProcessing, setIsProcessing] = useState(false);
  const [completedTicket, setCompletedTicket] = useState<CompletedTicket | null>(null);
  const [receiptQrCode, setReceiptQrCode] = useState<ReceiptQrCodePayload | null>(null);
  const [activePrintView, setActivePrintView] = useState<"KITCHEN_SLIP" | "CUSTOMER_RECEIPT">(
    "CUSTOMER_RECEIPT",
  );
  const [toastMsg, setToastMsg] = useState<{ text: string; type: "success" | "error" } | null>(
    null,
  );

  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [recentSales, setRecentSales] = useState<any[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [pendingVoidOrder, setPendingVoidOrder] = useState<{
    id: number;
    ticketNumber: string;
    totalAmount: number;
    itemsSummary: string;
  } | null>(null);
  const [isVoiding, setIsVoiding] = useState(false);

  // Shift Opening Float & EOD Till Count (Over/Short) state
  const [tillShift, setTillShift] = useState<TillShiftState | null>(null);
  const [showTillModal, setShowTillModal] = useState(false);
  const [loadingTill, setLoadingTill] = useState(false);
  const [savingTill, setSavingTill] = useState(false);
  const [floatInput, setFloatInput] = useState("");
  const [closingCountInput, setClosingCountInput] = useState("");
  const [tillNotesInput, setTillNotesInput] = useState("");

  const { fetchWithAuth, user, token, setShowLicenseExpiredModal, logoutState } = useAuth();
  const { formatCurrency, currency, zarRate } = useCurrency();

  const showToast = (text: string, type: "success" | "error" = "success") => {
    setToastMsg({ text, type });
    setTimeout(() => setToastMsg(null), 3000);
  };

  const fetchSettings = async () => {
    try {
      const res = await fetchWithAuth("/api/settings");
      if (res.ok) {
        const data = await res.json();
        if (data.card_surcharge_percent !== undefined) {
          const v = Math.max(0, parseFloat(data.card_surcharge_percent) || 0);
          setCardSurchargePercent(v);
          safeStorage.setItem("card_surcharge_percent", String(v));
        }
        if (data.ecocash_surcharge_percent !== undefined) {
          const v = Math.max(0, parseFloat(data.ecocash_surcharge_percent) || 0);
          setEcocashSurchargePercent(v);
          safeStorage.setItem("ecocash_surcharge_percent", String(v));
        }
        if (data.store_name) {
          setStoreName(data.store_name);
          safeStorage.setItem("store_name", data.store_name);
        }
        if (data.receipt_footer) {
          setReceiptFooter(data.receipt_footer);
          safeStorage.setItem("receipt_footer", data.receipt_footer);
        }
        if (data.quick_print_enabled !== undefined) {
          const qp = String(data.quick_print_enabled) === "true";
          setQuickPrintEnabled(qp);
          safeStorage.setItem("quick_print_enabled", qp ? "true" : "false");
        }
        if (data.tax_enabled !== undefined) {
          const te = String(data.tax_enabled) === "true";
          setTaxEnabled(te);
          safeStorage.setItem("tax_enabled", te ? "true" : "false");
        }
        if (data.tax_rate !== undefined) {
          const tr = Math.max(0, Math.min(100, parseFloat(String(data.tax_rate)) || 0));
          setTaxRatePercent(tr);
          safeStorage.setItem("tax_rate", String(tr));
        }
      }
    } catch {
      // use cached safeStorage values
    }
  };

  const fetchTodayTillShift = async (syncFormInputs = false) => {
    const todayStr = getLocalDateString();
    const activeRate = currency === "ZAR" ? zarRate : 1;
    const applyState = (state: TillShiftState) => {
      setTillShift(state);
      if (syncFormInputs) {
        setFloatInput(
          state.hasRecord || state.openingFloat > 0
            ? (state.openingFloat * activeRate).toFixed(2)
            : "",
        );
        setClosingCountInput(
          state.closingCount !== null && state.closingCount !== undefined
            ? (state.closingCount * activeRate).toFixed(2)
            : "",
        );
        setTillNotesInput(state.notes || "");
      }
    };

    try {
      const res = await fetchWithAuth(`/api/till/shift?date=${encodeURIComponent(todayStr)}`);
      if (res.ok) {
        const data: TillShiftState = await res.json();
        applyState(data);
        if (data.hasRecord) {
          const snapshot: TillShiftSnapshot = {
            date: data.date,
            openingFloat: data.openingFloat,
            openingFloatSetBy: data.openingFloatSetBy,
            openingFloatSetAt: data.openingFloatSetAt,
            closingCount: data.closingCount,
            closingCountedBy: data.closingCountedBy,
            closingCountedAt: data.closingCountedAt,
            notes: data.notes,
          };
          setCacheItem(`till_shift_${todayStr}`, snapshot).catch(() => {});
        }
        return;
      }
    } catch {
      // Offline fallback below
    }

    try {
      const offlineEod = await computeAndCacheDailyEodFromLocal(todayStr);
      const cachedSnap = offlineEod.tillShift;
      const openingFloat = Number(cachedSnap?.openingFloat || 0);
      const cashSales = Number(offlineEod.paymentBreakdown?.cash || 0);
      const expectedCashInDrawer = Number((openingFloat + cashSales).toFixed(2));
      const closingCount =
        cachedSnap && cachedSnap.closingCount !== null && cachedSnap.closingCount !== undefined
          ? Number(cachedSnap.closingCount)
          : null;
      const variance =
        closingCount !== null ? Number((closingCount - expectedCashInDrawer).toFixed(2)) : null;

      applyState({
        date: todayStr,
        openingFloat,
        openingFloatSetBy: cachedSnap?.openingFloatSetBy ?? null,
        openingFloatSetAt: cachedSnap?.openingFloatSetAt ?? null,
        closingCount,
        closingCountedBy: cachedSnap?.closingCountedBy ?? null,
        closingCountedAt: cachedSnap?.closingCountedAt ?? null,
        notes: cachedSnap?.notes || "",
        cashSales,
        cashOrdersCount: offlineEod.completedCount || 0,
        cashTenderedTotal: Number(offlineEod.cashTenderedTotal ?? cashSales),
        cashChangeTotal: Number(offlineEod.cashChangeTotal ?? 0),
        expectedCashInDrawer,
        variance,
        hasRecord: Boolean(cachedSnap),
      });
    } catch {
      // ignore offline cache errors
    }
  };

  const handleOpenTillModal = async () => {
    const activeRate = currency === "ZAR" ? zarRate : 1;
    if (tillShift) {
      setFloatInput(
        tillShift.hasRecord || tillShift.openingFloat > 0
          ? (tillShift.openingFloat * activeRate).toFixed(2)
          : "",
      );
      setClosingCountInput(
        tillShift.closingCount !== null && tillShift.closingCount !== undefined
          ? (tillShift.closingCount * activeRate).toFixed(2)
          : "",
      );
      setTillNotesInput(tillShift.notes || "");
    }
    setShowTillModal(true);
    setLoadingTill(true);
    try {
      await fetchTodayTillShift(true);
    } finally {
      setLoadingTill(false);
    }
  };

  const handleSaveTillShift = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingTill) return;

    const todayStr = getLocalDateString();
    const activeRate = currency === "ZAR" ? zarRate : 1;

    const parsedFloatDisplay = floatInput.trim() === "" ? 0 : parseFloat(floatInput);
    if (!Number.isFinite(parsedFloatDisplay) || parsedFloatDisplay < 0) {
      showToast("Opening float must be 0 or greater", "error");
      return;
    }

    let parsedClosingUSD: number | null = null;
    if (closingCountInput.trim() !== "") {
      const parsedClosingDisplay = parseFloat(closingCountInput);
      if (!Number.isFinite(parsedClosingDisplay) || parsedClosingDisplay < 0) {
        showToast("Counted drawer cash must be 0 or greater", "error");
        return;
      }
      parsedClosingUSD = Number((parsedClosingDisplay / activeRate).toFixed(2));
    }

    const openingFloatUSD = Number((parsedFloatDisplay / activeRate).toFixed(2));
    const notesClean = tillNotesInput.trim();
    const payload = {
      date: todayStr,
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
        const saved: TillShiftState = await res.json();
        setTillShift(saved);
        const snapshot: TillShiftSnapshot = {
          date: saved.date,
          openingFloat: saved.openingFloat,
          openingFloatSetBy: saved.openingFloatSetBy,
          openingFloatSetAt: saved.openingFloatSetAt,
          closingCount: saved.closingCount,
          closingCountedBy: saved.closingCountedBy,
          closingCountedAt: saved.closingCountedAt,
          notes: saved.notes,
        };
        await setCacheItem(`till_shift_${todayStr}`, snapshot).catch(() => {});
        fetchWithAuth(`/api/eod/summary?date=${encodeURIComponent(todayStr)}`)
          .then(async (r) => {
            if (r.ok) {
              const eod: DailyEodSummary = await r.json();
              await saveDailyEodSummaryToCache(eod);
            }
          })
          .catch(() => {});
        window.dispatchEvent(new Event("kota-till-updated"));

        if (saved.variance !== null) {
          const statusTxt =
            Math.abs(saved.variance) < 0.01
              ? "Drawer balanced"
              : saved.variance > 0
                ? `Drawer OVER by +${formatCurrency(saved.variance)}`
                : `Drawer SHORT by -${formatCurrency(Math.abs(saved.variance))}`;
          showToast(`EOD Till Count saved — ${statusTxt}`, "success");
        } else {
          showToast(
            `Opening float saved (${formatCurrency(saved.openingFloat)})`,
            "success",
          );
        }
        setShowTillModal(false);
        return;
      }
      const err = await res.json().catch(() => ({}));
      showToast(err.error || "Failed to save shift till", "error");
    } catch {
      // Offline save + queue for auto-sync
      const actor = user?.username || "Cashier";
      const nowIso = new Date().toISOString();
      const snapshot: TillShiftSnapshot = {
        date: todayStr,
        openingFloat: openingFloatUSD,
        openingFloatSetBy: actor,
        openingFloatSetAt: nowIso,
        closingCount: parsedClosingUSD,
        closingCountedBy: parsedClosingUSD !== null ? actor : null,
        closingCountedAt: parsedClosingUSD !== null ? nowIso : null,
        notes: notesClean,
        updatedAt: nowIso,
      };
      await setCacheItem(`till_shift_${todayStr}`, snapshot).catch(() => {});
      await queueOfflineMutation({
        method: "POST",
        url: "/api/till/shift",
        body: payload,
        description: `Save shift till count for ${todayStr}`,
      });
      await computeAndCacheDailyEodFromLocal(todayStr).catch(() => {});
      await fetchTodayTillShift(false);
      window.dispatchEvent(new Event("kota-till-updated"));
      showToast("Shift till saved offline — will auto-sync when online", "success");
      setShowTillModal(false);
    } finally {
      setSavingTill(false);
    }
  };

  useEffect(() => {
    let unsubInventory: (() => void) | null = null;
    let unsubSales: (() => void) | null = null;
    let tillRefreshTimer: number | null = null;

    if (auth.currentUser) {
      unsubInventory = subscribeInventoryItems((liveItems) => {
        setItems(liveItems);
        safeStorage.setItem("pos_inventory_cache", JSON.stringify(liveItems));
        setCacheItem("inventory", liveItems).catch(() => {});
      });
      unsubSales = subscribeRecentPosSales((liveSales) => {
        setRecentSales(liveSales);
        setLoadingHistory(false);
        setCacheItem("pos_sales", liveSales).catch(() => {});
        if (tillRefreshTimer) window.clearTimeout(tillRefreshTimer);
        tillRefreshTimer = window.setTimeout(() => {
          void fetchTodayTillShift();
        }, 200);
      });
    } else {
      fetchInventory();
    }

    return () => {
      if (unsubInventory) unsubInventory();
      if (unsubSales) unsubSales();
      if (tillRefreshTimer) window.clearTimeout(tillRefreshTimer);
    };
  }, [token]);

  useEffect(() => {
    void preloadReceiptLogo();
    void warmPosCheckoutCaches();
    fetchSettings();
    fetchTodayTillShift();

    const syncPrinterState = () => {
      setPrinterConnected(bluetoothPrinter.isConnected());
      setPairedPrinter(bluetoothPrinter.getPairedPrinter());
      setConnectedPrinterName(bluetoothPrinter.getConnectedDeviceName());
      setIsPrinterPrinting(bluetoothPrinter.isPrinting());
    };

    // Silently reconnect any permanently paired printer without popping up a dialog
    if (bluetoothPrinter.getPairedPrinter() && !bluetoothPrinter.isConnected()) {
      setIsConnectingPrinter(true);
      bluetoothPrinter
        .tryAutoReconnect()
        .catch(() => {})
        .finally(() => {
          setIsConnectingPrinter(false);
          syncPrinterState();
        });
    } else {
      syncPrinterState();
    }

    const unsubPrinter = bluetoothPrinter.subscribe(syncPrinterState);
    const onSettingsUpdated = () => {
      setCardSurchargePercent(
        Math.max(0, parseFloat(safeStorage.getItem("card_surcharge_percent") || "0") || 0),
      );
      setEcocashSurchargePercent(
        Math.max(0, parseFloat(safeStorage.getItem("ecocash_surcharge_percent") || "0") || 0),
      );
      setQuickPrintEnabled(safeStorage.getItem("quick_print_enabled") === "true");
      setTaxEnabled(safeStorage.getItem("tax_enabled") === "true");
      setTaxRatePercent(
        Math.max(0, Math.min(100, parseFloat(safeStorage.getItem("tax_rate") || "15") || 0)),
      );
      fetchSettings();
    };
    const hydrateSettingsFromStorage = () => {
      setCardSurchargePercent(
        Math.max(0, parseFloat(safeStorage.getItem("card_surcharge_percent") || "0") || 0),
      );
      setEcocashSurchargePercent(
        Math.max(0, parseFloat(safeStorage.getItem("ecocash_surcharge_percent") || "0") || 0),
      );
      if (safeStorage.getItem("store_name")) {
        setStoreName(safeStorage.getItem("store_name") || "Kota Nation");
      }
      if (safeStorage.getItem("receipt_footer")) {
        setReceiptFooter(
          safeStorage.getItem("receipt_footer") || "Thank you for visiting Kota Nation!",
        );
      }
      setQuickPrintEnabled(safeStorage.getItem("quick_print_enabled") === "true");
      setTaxEnabled(safeStorage.getItem("tax_enabled") === "true");
      setTaxRatePercent(
        Math.max(0, Math.min(100, parseFloat(safeStorage.getItem("tax_rate") || "15") || 0)),
      );
    };
    const onDataSynced = (evt: Event) => {
      const detail = evt instanceof CustomEvent ? evt.detail : null;
      if (detail && Array.isArray(detail.refreshedCaches)) {
        if (detail.refreshedCaches.includes("inventory")) {
          const cachedInv = safeStorage.getItem("pos_inventory_cache");
          if (cachedInv) {
            try {
              const parsed = JSON.parse(cachedInv);
              if (Array.isArray(parsed)) setItems(parsed);
            } catch {
              // ignore
            }
          }
        }
        if (detail.refreshedCaches.includes("settings")) {
          hydrateSettingsFromStorage();
        }
        fetchTodayTillShift();
        return;
      }
      fetchInventory();
      fetchSettings();
      fetchTodayTillShift();
    };
    const onTillUpdated = () => {
      fetchTodayTillShift();
    };
    window.addEventListener("mufasa-settings-updated", onSettingsUpdated);
    window.addEventListener("kota-data-synced", onDataSynced);
    window.addEventListener("kota-till-updated", onTillUpdated);
    return () => {
      unsubPrinter();
      window.removeEventListener("mufasa-settings-updated", onSettingsUpdated);
      window.removeEventListener("kota-data-synced", onDataSynced);
      window.removeEventListener("kota-till-updated", onTillUpdated);
    };
  }, []);

  const handlePrinterBadgeClick = async () => {
    if (isConnectingPrinter || isPrinterPrinting) return;
    setIsConnectingPrinter(true);
    try {
      if (printerConnected) {
        showToast(
          `Bluetooth printer connected: ${connectedPrinterName || pairedPrinter?.name || "Thermal Printer"}`,
          "success",
        );
      } else if (pairedPrinter) {
        await bluetoothPrinter.connect({ forcePicker: false, allowPicker: true });
        showToast(
          `Reconnected to ${bluetoothPrinter.getConnectedDeviceName() || pairedPrinter.name}`,
          "success",
        );
      } else {
        await bluetoothPrinter.connect({ forcePicker: true, allowPicker: true });
        showToast(
          `Paired printer: ${bluetoothPrinter.getConnectedDeviceName() || "Thermal Printer"}`,
          "success",
        );
      }
    } catch (err: any) {
      if (err?.message !== "CANCELLED") {
        showToast(
          err?.message === "Web Bluetooth is not supported on this browser"
            ? "Bluetooth printing requires a Web Bluetooth browser; browser print remains available."
            : "Could not reach Bluetooth printer. Check power & Bluetooth.",
          "error",
        );
      }
    } finally {
      setIsConnectingPrinter(false);
      setPrinterConnected(bluetoothPrinter.isConnected());
      setPairedPrinter(bluetoothPrinter.getPairedPrinter());
      setConnectedPrinterName(bluetoothPrinter.getConnectedDeviceName());
    }
  };

  useEffect(() => {
    if (!completedTicket) {
      setReceiptQrCode(null);
      return;
    }
    let mounted = true;
    generateReceiptQrDataUrl(completedTicket.ticketNumber, completedTicket.id)
      .then((payload) => {
        if (mounted) setReceiptQrCode(payload);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [completedTicket]);

  const fetchInventory = async () => {
    try {
      const res = await fetchWithAuth("/api/inventory");
      if (res.ok) {
        const data = await res.json();
        setItems(data);
        safeStorage.setItem("pos_inventory_cache", JSON.stringify(data));
        setCacheItem("inventory", data).catch(() => {});
        return;
      }
    } catch {
      // Offline — load from IndexedDB or safeStorage cache
    }
    const idbInv = await getCacheItem<InventoryItem[]>("inventory");
    if (Array.isArray(idbInv) && idbInv.length > 0) {
      setItems(idbInv);
      return;
    }
    const cached = safeStorage.getItem("pos_inventory_cache");
    if (cached) {
      try {
        setItems(JSON.parse(cached));
      } catch {
        // ignore
      }
    }
  };

  const fetchRecentSales = async () => {
    let hydratedFromCache = false;
    try {
      const cachedSales = await getCacheItem<any[]>("pos_sales");
      if (Array.isArray(cachedSales) && cachedSales.length > 0) {
        setRecentSales(cachedSales);
        setLoadingHistory(false);
        hydratedFromCache = true;
      }
    } catch {
      // ignore IDB read error
    }
    if (!hydratedFromCache) {
      setLoadingHistory(true);
    }
    try {
      const res = await fetchWithAuth("/api/pos/sales");
      if (res.ok) {
        const data = await res.json();
        setRecentSales(data);
        setCacheItem("pos_sales", data).catch(() => {});
        setLoadingHistory(false);
        return;
      }
    } catch {
      // Offline — fall back to cached data
    }
    if (!hydratedFromCache) {
      const cachedSales = await getCacheItem<any[]>("pos_sales");
      if (Array.isArray(cachedSales)) {
        setRecentSales(cachedSales);
      } else {
        showToast("No cached order history available offline", "error");
      }
    }
    setLoadingHistory(false);
  };

  const handleTileClick = (item: InventoryItem) => {
    if (item.category === "DRINK" || item.category === "SNACK") {
      const existingQtyInCart = cart
        .filter((c) => c.item.id === item.id)
        .reduce((acc, c) => acc + c.quantity, 0);

      if (item.currentStock <= 0 || existingQtyInCart >= item.currentStock) {
        showToast(`${item.name} is Out of Stock`, "error");
        return;
      }
    }

    // Straightforward 1-tap add for both constant meals and drinks (no customization popup)
    setCart((prev) => {
      const existingIndex = prev.findIndex((c) => c.item.id === item.id);
      if (existingIndex > -1) {
        const updated = [...prev];
        updated[existingIndex] = {
          ...updated[existingIndex],
          quantity: updated[existingIndex].quantity + 1,
        };
        return updated;
      }
      return [
        ...prev,
        {
          cartId: `${item.id}-${Date.now()}`,
          item,
          quantity: 1,
        },
      ];
    });
  };

  const updateCartQuantity = (cartId: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((c) => {
          if (c.cartId !== cartId) return c;
          const nextQty = c.quantity + delta;
          if (nextQty <= 0) return null;

          if (c.item.category === "DRINK" || c.item.category === "SNACK") {
            const totalOtherCartQty = prev
              .filter((other) => other.item.id === c.item.id && other.cartId !== cartId)
              .reduce((sum, other) => sum + other.quantity, 0);

            if (nextQty + totalOtherCartQty > c.item.currentStock) {
              showToast(`Only ${c.item.currentStock} units of ${c.item.name} available`, "error");
              return c;
            }
          }
          return { ...c, quantity: nextQty };
        })
        .filter(Boolean) as CartItem[]
    );
  };

  const removeFromCart = (cartId: string) => {
    setCart((prev) => prev.filter((c) => c.cartId !== cartId));
  };

  const subtotalUSD = cart.reduce((sum, c) => sum + c.item.sellingPrice * c.quantity, 0);
  const activeTaxPercent = taxEnabled && taxRatePercent > 0 ? taxRatePercent : 0;
  const taxUSD =
    activeTaxPercent > 0
      ? Number((subtotalUSD * (activeTaxPercent / 100)).toFixed(2))
      : 0;
  const activeSurchargePercent =
    paymentMethod === "CARD"
      ? cardSurchargePercent
      : paymentMethod === "ECOCASH"
        ? ecocashSurchargePercent
        : 0;
  const surchargeUSD =
    activeSurchargePercent > 0
      ? Number(((subtotalUSD + taxUSD) * (activeSurchargePercent / 100)).toFixed(2))
      : 0;
  const totalUSD = Number((subtotalUSD + taxUSD + surchargeUSD).toFixed(2));

  const rate = currency === "ZAR" ? zarRate : 1;
  const displayTotal = totalUSD * rate;
  const tenderedVal = parseFloat(amountTendered) || 0;
  const changeDueDisplay = Math.max(0, tenderedVal - displayTotal);

  const handleCompleteOrder = async () => {
    if (cart.length === 0 || isProcessing) return;

    if (paymentMethod === "CASH" && amountTendered !== "" && tenderedVal < displayTotal - 0.01) {
      showToast("Amount tendered is less than the order total", "error");
      return;
    }

    setIsProcessing(true);

    const payloadItems = cart.map((c) => ({
      id: c.item.id,
      name: c.item.name,
      category: c.item.category,
      quantity: c.quantity,
      unitPrice: Number(c.item.sellingPrice.toFixed(2)),
      costPrice: c.item.costPrice,
      totalCost: Number((c.item.sellingPrice * c.quantity).toFixed(2)),
      addons: "",
      cookingNotes: "",
    }));

    const hasTenderedInput =
      paymentMethod === "CASH" && amountTendered.trim() !== "" && tenderedVal > 0;
    const exactTenderedUSD = hasTenderedInput ? tenderedVal / rate : totalUSD;
    const exactChangeUSD = hasTenderedInput ? changeDueDisplay / rate : 0;

    const checkoutPayload = {
      items: payloadItems,
      subtotalAmount: Number(subtotalUSD.toFixed(2)),
      taxAmount: Number(taxUSD.toFixed(2)),
      surchargePercent: activeSurchargePercent,
      surchargeAmount: Number(surchargeUSD.toFixed(2)),
      totalAmount: Number(totalUSD.toFixed(2)),
      amountPaid: Number(exactTenderedUSD.toFixed(2)),
      changeAmount: Number(exactChangeUSD.toFixed(2)),
      paymentMethod,
      orderType,
      cookingNotes: orderNotes.trim(),
    };

    try {
      // Go directly to instant local offline checkout if offline or operating on an offline session
      if (
        (typeof navigator !== "undefined" && !navigator.onLine) ||
        !auth.currentUser ||
        Boolean(token && token.startsWith("offline-token"))
      ) {
        throw new Error("OFFLINE_CHECKOUT");
      }

      const res = await fetchWithAuth("/api/pos/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(checkoutPayload),
      });

      if (res.status >= 500 || res.status === 0) {
        throw new Error("SERVER_UNAVAILABLE");
      }

      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || "Failed to complete order", "error");
        setIsProcessing(false);
        return;
      }

      const hasStockDecrement = cart.some(
        (c) => c.item.category === "DRINK" || c.item.category === "SNACK",
      );
      const nextItems = items.map((inv) => {
        if (inv.category === "DRINK" || inv.category === "SNACK") {
          const soldQty = cart
            .filter((c) => c.item.id === inv.id)
            .reduce((acc, c) => acc + c.quantity, 0);
          if (soldQty > 0) {
            return { ...inv, currentStock: Math.max(0, inv.currentStock - soldQty) };
          }
        }
        return inv;
      });
      setItems(nextItems);
      safeStorage.setItem("pos_inventory_cache", JSON.stringify(nextItems));
      setCacheItem("inventory", nextItems).catch(() => {});

      const nowIso = new Date().toISOString();
      const ticket: CompletedTicket = {
        id: data.transactionId,
        ticketNumber: data.ticketNumber || `#ORD-${1000 + Number(data.transactionId || 1)}`,
        orderType,
        paymentMethod,
        subtotalAmount: subtotalUSD,
        surchargePercent: activeSurchargePercent,
        surchargeAmount: surchargeUSD,
        taxPercent: activeTaxPercent,
        taxAmount: taxUSD,
        totalAmount: totalUSD,
        amountTendered: exactTenderedUSD,
        changeDue: exactChangeUSD,
        tenderedEntered: hasTenderedInput,
        cashierName: user?.username || "CASHIER",
        cookingNotes: orderNotes.trim(),
        timestamp: nowIso,
        items: payloadItems,
      };

      setActivePrintView("CUSTOMER_RECEIPT");
      setAutoPrintedTicketId(quickPrintEnabled ? ticket.id : null);
      setCompletedTicket(ticket);

      setCart([]);
      setAmountTendered("");
      setOrderNotes("");
      if (quickPrintEnabled) {
        void handlePrintOrderSlip(ticket, {
          modeOverride: "CUSTOMER_RECEIPT",
          isAutoPrint: true,
        });
      } else {
        showToast(`Order ${ticket.ticketNumber} sent to Kitchen!`, "success");
      }

      // Immediately update local recent sales cache so opening Orders / Reprint is instant
      const saleHistoryEntry = {
        id: ticket.id,
        ticketNumber: ticket.ticketNumber,
        orderType: ticket.orderType,
        timestamp: nowIso,
        date: nowIso,
        cashierName: ticket.cashierName,
        paymentMethod: ticket.paymentMethod,
        cookingNotes: ticket.cookingNotes,
        subtotalAmount: ticket.subtotalAmount,
        taxAmount: ticket.taxAmount,
        totalAmount: ticket.totalAmount,
        amountPaid: Number(exactTenderedUSD.toFixed(2)),
        changeAmount: Number(exactChangeUSD.toFixed(2)),
        items: payloadItems.map((pi) => ({
          id: pi.id,
          itemId: pi.id,
          name: pi.name,
          itemName: pi.name,
          category: pi.category,
          itemCategory: pi.category,
          quantity: pi.quantity,
          unitPrice: pi.unitPrice,
          totalCost: pi.totalCost,
        })),
      };
      setRecentSales((prev) =>
        prev.length > 0 ? [saleHistoryEntry, ...prev.slice(0, 99)] : prev,
      );
      getCacheItem<any[]>("pos_sales")
        .then((cached) => {
          const base = Array.isArray(cached) ? cached : [];
          return setCacheItem("pos_sales", [saleHistoryEntry, ...base.slice(0, 99)]);
        })
        .catch(() => {});

      // Defer background till & EOD summary refreshes slightly so receipt rendering & printing stay smooth
      setTimeout(() => {
        if (hasStockDecrement) {
          void fetchInventory();
        }
        void fetchTodayTillShift();
        fetchWithAuth(`/api/eod/summary?date=${encodeURIComponent(getLocalDateString())}`)
          .then(async (r) => {
            if (r.ok) {
              const eod: DailyEodSummary = await r.json();
              await saveDailyEodSummaryToCache(eod);
            }
          })
          .catch(() => {});
      }, 250);
    } catch {
      // Enforce anti-tamper offline license check before allowing offline checkout
      const evaluatedLic = evaluateOfflineLicense();
      if (evaluatedLic.expired && user?.role !== "SUPER_ADMIN") {
        setShowLicenseExpiredModal(true);
        logoutState();
        setIsProcessing(false);
        return;
      }

      // Queue offline if network is unreachable so it auto-syncs immediately when online
      try {
        await queueOfflineSale(checkoutPayload);

        // Decrement cached drink & snack stock locally so offline inventory stays accurate
        const updatedItems = items.map((inv) => {
          if (inv.category === "DRINK" || inv.category === "SNACK") {
            const soldQty = cart
              .filter((c) => c.item.id === inv.id)
              .reduce((acc, c) => acc + c.quantity, 0);
            if (soldQty > 0) {
              return { ...inv, currentStock: Math.max(0, inv.currentStock - soldQty) };
            }
          }
          return inv;
        });
        setItems(updatedItems);
        safeStorage.setItem("pos_inventory_cache", JSON.stringify(updatedItems));
        setCacheItem("inventory", updatedItems).catch(() => {});

        const offlineId = -Date.now();
        const offlineTicketNum = `#OFF-${String(Date.now()).slice(-4)}`;
        const nowIso = new Date().toISOString();
        const offlineTicket: CompletedTicket = {
          id: offlineId,
          ticketNumber: offlineTicketNum,
          orderType,
          paymentMethod,
          subtotalAmount: subtotalUSD,
          surchargePercent: activeSurchargePercent,
          surchargeAmount: surchargeUSD,
          taxPercent: activeTaxPercent,
          taxAmount: taxUSD,
          totalAmount: totalUSD,
          amountTendered: exactTenderedUSD,
          changeDue: exactChangeUSD,
          tenderedEntered: hasTenderedInput,
          cashierName: user?.username || "CASHIER",
          cookingNotes: orderNotes.trim(),
          timestamp: nowIso,
          items: payloadItems,
        };

        // Mirror offline order into local KDS & recent sales caches so KDS works offline too
        const cachedKds = (await getCacheItem<any[]>("kds_tickets")) || [];
        const kdsEntry = {
          id: offlineId,
          ticketNumber: offlineTicketNum,
          orderType,
          kitchenStatus: "IN_PREPARATION",
          cookingNotes: orderNotes.trim(),
          date: nowIso,
          cashierName: user?.username || "CASHIER",
          items: payloadItems.map((pi, idx) => ({
            id: offlineId - idx - 1,
            itemId: pi.id,
            name: pi.name,
            category: pi.category,
            quantity: pi.quantity,
          })),
        };
        await setCacheItem("kds_tickets", [kdsEntry, ...cachedKds]);
        window.dispatchEvent(new Event("kota-offline-kds-updated"));

        const offlineHistoryEntry = {
          id: offlineId,
          ticketNumber: offlineTicketNum,
          orderType,
          timestamp: nowIso,
          date: nowIso,
          cashierName: user?.username || "CASHIER",
          paymentMethod,
          cookingNotes: orderNotes.trim(),
          totalAmount: totalUSD,
          subtotalAmount: subtotalUSD,
          taxAmount: taxUSD,
          amountPaid: Number(exactTenderedUSD.toFixed(2)),
          changeAmount: Number(exactChangeUSD.toFixed(2)),
          items: payloadItems.map((pi) => ({
            id: pi.id,
            itemId: pi.id,
            name: pi.name,
            itemName: pi.name,
            category: pi.category,
            itemCategory: pi.category,
            quantity: pi.quantity,
            unitPrice: pi.unitPrice,
            totalCost: pi.totalCost,
          })),
        };
        setRecentSales((prev) => [offlineHistoryEntry, ...prev.slice(0, 99)]);
        const cachedSales = (await getCacheItem<any[]>("pos_sales")) || [];
        await setCacheItem("pos_sales", [offlineHistoryEntry, ...cachedSales.slice(0, 99)]);

        // Automatically recalculate & save today's End of Day summary in offline cache
        computeAndCacheDailyEodFromLocal(getLocalDateString())
          .then(() => fetchTodayTillShift())
          .catch(() => {});

        setActivePrintView("CUSTOMER_RECEIPT");
        setAutoPrintedTicketId(quickPrintEnabled ? offlineTicket.id : null);
        setCompletedTicket(offlineTicket);
        setCart([]);
        setAmountTendered("");
        setOrderNotes("");
        if (quickPrintEnabled) {
          void handlePrintOrderSlip(offlineTicket, {
            modeOverride: "CUSTOMER_RECEIPT",
            isAutoPrint: true,
          });
        } else {
          showToast("Offline: Order saved locally — will auto-sync when online", "success");
        }
      } catch {
        showToast("Network error while processing order", "error");
      }
    } finally {
      setIsProcessing(false);
    }
  };

  const handleConfirmVoidOrder = async () => {
    if (!pendingVoidOrder || isVoiding) return;
    const { id: txId, ticketNumber: ticketNum } = pendingVoidOrder;

    if (txId < 0) {
      showToast(
        "Offline-queued orders must sync online before they can be voided",
        "error",
      );
      setPendingVoidOrder(null);
      return;
    }

    setIsVoiding(true);
    try {
      const res = await fetchWithAuth(`/api/pos/sales/${txId}`, { method: "DELETE" });
      if (res.ok) {
        showToast(`Order ${ticketNum} voided and drink stock restored`, "success");
        setPendingVoidOrder(null);
        fetchRecentSales();
        fetchInventory();
        fetchTodayTillShift();
        // Refresh & persist today's End of Day summary (including voids) in offline cache
        fetchWithAuth(`/api/eod/summary?date=${encodeURIComponent(getLocalDateString())}`)
          .then(async (r) => {
            if (r.ok) {
              const eod: DailyEodSummary = await r.json();
              await saveDailyEodSummaryToCache(eod);
            }
          })
          .catch(() => {});
      } else {
        const err = await res.json().catch(() => ({}));
        showToast(err.error || "Failed to void order", "error");
      }
    } catch {
      showToast("Error voiding order — check your network connection", "error");
    } finally {
      setIsVoiding(false);
    }
  };

  const handlePrintOrderSlip = async (
    ticket: CompletedTicket,
    options?: {
      modeOverride?: "KITCHEN_SLIP" | "CUSTOMER_RECEIPT";
      isAutoPrint?: boolean;
    },
  ) => {
    const printMode = options?.modeOverride ?? activePrintView;
    const isAutoPrint = Boolean(options?.isAutoPrint);
    const paymentLabel = formatPaymentMethodLabel(ticket.paymentMethod);
    const surchargeLabel =
      ticket.surchargeAmount > 0
        ? `${paymentLabel.toUpperCase()} CHARGE${ticket.surchargePercent > 0 ? ` (${ticket.surchargePercent}%)` : ""}`
        : undefined;

    const taxLabel =
      ticket.taxAmount > 0
        ? ticket.taxPercent && ticket.taxPercent > 0
          ? `TAX (${ticket.taxPercent}%)`
          : "TAX"
        : undefined;

    const showCashChangeOnReceipt =
      (ticket.paymentMethod || "CASH").toUpperCase() === "CASH" &&
      (ticket.tenderedEntered ||
        ticket.changeDue > 0 ||
        ticket.amountTendered > ticket.totalAmount + 0.005);

    // 1. If Customer Receipt AND a permanent Bluetooth printer is paired, silently print directly with ZERO picker dialogs!
    if (
      printMode === "CUSTOMER_RECEIPT" &&
      (bluetoothPrinter.isConnected() || bluetoothPrinter.getPairedPrinter())
    ) {
      try {
        await bluetoothPrinter.printReceipt({
          storeName: storeName || "KOTA NATION",
          storeAddress: "Fast Food & Take Aways",
          storePhone: `Order ${ticket.ticketNumber} (${ticket.orderType.replace("_", "-")})`,
          receiptFooter,
          transactionId: ticket.id,
          ticketNumber: ticket.ticketNumber,
          paymentMethod: paymentLabel,
          cashier: ticket.cashierName,
          date: new Date(ticket.timestamp).toLocaleString(),
          items: ticket.items.map((item) => ({
            name: item.name,
            quantity: item.quantity,
            price: formatCurrency(item.unitPrice),
            total: formatCurrency(item.totalCost),
          })),
          subtotal: formatCurrency(ticket.subtotalAmount),
          surchargeLabel,
          surcharge:
            ticket.surchargeAmount > 0 ? formatCurrency(ticket.surchargeAmount) : undefined,
          taxLabel,
          tax: formatCurrency(ticket.taxAmount),
          total: formatCurrency(ticket.totalAmount),
          amountTendered: showCashChangeOnReceipt
            ? formatCurrency(ticket.amountTendered)
            : undefined,
          change: showCashChangeOnReceipt ? formatCurrency(ticket.changeDue) : undefined,
        });
        showToast(
          isAutoPrint
            ? `Order ${ticket.ticketNumber} completed — Quick Print sent to ${bluetoothPrinter.getConnectedDeviceName() || "paired printer"}`
            : `Receipt sent to ${bluetoothPrinter.getConnectedDeviceName() || "paired printer"}`,
          "success",
        );
        return;
      } catch {
        // Paired printer offline or out of range — fall back cleanly to 58mm browser print without opening BT picker
      }
    }

    // Ensure QR code is available immediately even during Quick Print before modal state settles
    let qrDataUrl = receiptQrCode?.dataUrl;
    if (!qrDataUrl && printMode === "CUSTOMER_RECEIPT") {
      try {
        const generated = await generateReceiptQrDataUrl(ticket.ticketNumber, ticket.id);
        qrDataUrl = generated.dataUrl;
      } catch {
        // continue without QR
      }
    }

    if (isAutoPrint) {
      showToast(`Order ${ticket.ticketNumber} completed — Quick Print triggered`, "success");
    }

    // 2. Guaranteed strict 58mm browser thermal print (Customer Receipt or Kitchen Prep Slip)
    print58mmThermalSlip({
      mode: printMode,
      storeName,
      receiptFooter,
      ticketNumber: ticket.ticketNumber,
      orderType: ticket.orderType,
      timestamp: ticket.timestamp,
      cashierName: ticket.cashierName,
      cookingNotes: ticket.cookingNotes,
      items: ticket.items.map((item) => ({
        name: item.name,
        category: item.category,
        quantity: item.quantity,
        totalFormatted: formatCurrency(item.totalCost),
      })),
      subtotalFormatted: formatCurrency(ticket.subtotalAmount),
      surchargeLabel,
      surchargeFormatted:
        ticket.surchargeAmount > 0 ? formatCurrency(ticket.surchargeAmount) : undefined,
      taxLabel,
      taxFormatted: ticket.taxAmount > 0 ? formatCurrency(ticket.taxAmount) : undefined,
      totalFormatted: formatCurrency(ticket.totalAmount),
      paymentMethodLabel: paymentLabel,
      amountTenderedFormatted: showCashChangeOnReceipt
        ? formatCurrency(ticket.amountTendered)
        : undefined,
      changeFormatted: showCashChangeOnReceipt ? formatCurrency(ticket.changeDue) : undefined,
      qrDataUrl,
    });
  };

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (item.category !== activeTab) return false;
      if (q !== "") {
        return item.name.toLowerCase().includes(q);
      }
      return true;
    });
  }, [items, activeTab, search]);

  const { mealCount, drinkCount, snackCount } = useMemo(() => {
    let meal = 0;
    let drink = 0;
    let snack = 0;
    for (const i of items) {
      if (i.category === "MEAL") meal++;
      else if (i.category === "DRINK") drink++;
      else if (i.category === "SNACK") snack++;
    }
    return { mealCount: meal, drinkCount: drink, snackCount: snack };
  }, [items]);

  const cartQtyByItemId = useMemo(() => {
    const map = new Map<number, number>();
    for (const c of cart) {
      map.set(c.item.id, (map.get(c.item.id) || 0) + c.quantity);
    }
    return map;
  }, [cart]);

  return (
    <div className="h-full min-h-0 flex flex-col gap-2.5 overflow-hidden">
      {toastMsg && (
        <div
          className={`fixed top-4 right-4 z-50 flex items-center gap-2 px-3.5 py-2.5 rounded-xl shadow-xl border text-xs font-bold transition-all ${
            toastMsg.type === "error"
              ? "bg-red-950/95 text-red-200 border-red-700"
              : "bg-emerald-950/95 text-emerald-200 border-emerald-700"
          }`}
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{toastMsg.text}</span>
        </div>
      )}

      {/* Pinned Compact Tablet POS Heading (matches other tabs) */}
      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div>
          <h2 className="text-base font-extrabold text-slate-900 dark:text-white tracking-tight leading-tight">
            Point of Sale
          </h2>
          <p className="text-[11px] text-slate-500 dark:text-zinc-400">
            Take orders, process payments, and print receipts
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Shift Opening Float & EOD Till Count Trigger (accessible to cashiers & admins) */}
          <button
            type="button"
            onClick={handleOpenTillModal}
            title="Set opening cash float or count till drawer at End of Day"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-bold transition-all cursor-pointer ${
              tillShift && tillShift.variance !== null
                ? Math.abs(tillShift.variance) < 0.01
                  ? "bg-emerald-500/10 border-emerald-500/35 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/15"
                  : tillShift.variance > 0
                    ? "bg-amber-500/10 border-amber-500/40 text-amber-700 dark:text-amber-300 hover:bg-amber-500/15"
                    : "bg-red-500/10 border-red-500/40 text-red-700 dark:text-red-400 hover:bg-red-500/15"
                : tillShift && (tillShift.hasRecord || tillShift.openingFloat > 0)
                  ? "bg-white dark:bg-zinc-900 border-orange-500/40 text-slate-800 dark:text-zinc-200 hover:border-orange-500"
                  : "bg-white dark:bg-zinc-900 border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-300 hover:border-red-500/50"
            }`}
          >
            <Wallet className="w-3.5 h-3.5 text-orange-500 shrink-0" />
            <span className="whitespace-nowrap">
              {tillShift && tillShift.variance !== null
                ? Math.abs(tillShift.variance) < 0.01
                  ? "Till Balanced"
                  : tillShift.variance > 0
                    ? `Till Over +${formatCurrency(tillShift.variance)}`
                    : `Till Short -${formatCurrency(Math.abs(tillShift.variance))}`
                : tillShift && (tillShift.hasRecord || tillShift.openingFloat > 0)
                  ? `Float ${formatCurrency(tillShift.openingFloat)}`
                  : "Shift Till"}
            </span>
          </button>

          {/* Live Bluetooth Thermal Printer Connectivity Status Badge */}
          <button
            type="button"
            onClick={handlePrinterBadgeClick}
            disabled={isConnectingPrinter || isPrinterPrinting}
            title={
              isPrinterPrinting
                ? `Transmitting print data to ${connectedPrinterName || pairedPrinter?.name || "Bluetooth Printer"}...`
                : isConnectingPrinter
                  ? "Connecting to paired Bluetooth printer..."
                  : printerConnected
                    ? `Connected to ${connectedPrinterName || pairedPrinter?.name || "Bluetooth Printer"}`
                    : pairedPrinter
                      ? `${pairedPrinter.name} is disconnected — click to reconnect`
                      : "No Bluetooth printer paired — click to pair"
            }
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-bold transition-all cursor-pointer disabled:opacity-90 ${
              isPrinterPrinting
                ? "bg-sky-500/15 border-sky-500/50 text-sky-700 dark:text-sky-300 ring-2 ring-sky-500/25 animate-pulse"
                : isConnectingPrinter
                  ? "bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-300"
                  : printerConnected
                    ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/15"
                    : pairedPrinter
                      ? "bg-amber-500/10 border-amber-500/35 text-amber-700 dark:text-amber-300 hover:bg-amber-500/15"
                      : "bg-slate-100 dark:bg-zinc-900 border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-400 hover:border-red-500/40 hover:text-slate-900 dark:hover:text-zinc-200"
            }`}
          >
            {isPrinterPrinting ? (
              <span className="relative flex h-2 w-2 shrink-0">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-sky-400 opacity-80" />
                <span className="relative inline-flex rounded-full h-2 w-2 bg-sky-500" />
              </span>
            ) : isConnectingPrinter ? (
              <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />
            ) : (
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  printerConnected
                    ? "bg-emerald-500"
                    : pairedPrinter
                      ? "bg-amber-500"
                      : "bg-slate-400 dark:bg-zinc-500"
                }`}
              />
            )}
            <Bluetooth className="w-3 h-3 shrink-0 opacity-80" />
            <Printer className={`w-3.5 h-3.5 shrink-0 ${isPrinterPrinting ? "text-sky-500" : ""}`} />
            <span className="truncate max-w-[150px]">
              {connectedPrinterName || pairedPrinter?.name || "Printer"}
            </span>
            <span className="opacity-50">·</span>
            <span className="whitespace-nowrap">
              {isPrinterPrinting
                ? "Printing..."
                : isConnectingPrinter
                  ? "Connecting..."
                  : printerConnected
                    ? "Connected"
                    : pairedPrinter
                      ? "Disconnected"
                      : "Not Paired"}
            </span>
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 flex flex-col md:flex-row gap-2 lg:gap-3 overflow-y-auto md:overflow-hidden">
      {/* Left Pane: Product Catalog */}
      <div className="flex-1 min-w-0 min-h-[260px] md:min-h-0 flex flex-col bg-white dark:bg-[#121214] rounded-xl border border-slate-200 dark:border-zinc-800/80 shadow-xs overflow-hidden transition-all duration-300 ease-in-out">
        {/* Top Bar: Simple Meals / Drinks / Snacks Switcher + Search + Recent Orders */}
        <div className="p-2 lg:p-3 border-b border-slate-200 dark:border-zinc-800/80 bg-slate-50/60 dark:bg-[#0B0B0C]/60 shrink-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex p-0.5 lg:p-1 rounded-xl bg-slate-200/80 dark:bg-zinc-900 border border-slate-300/70 dark:border-zinc-800 overflow-x-auto no-scrollbar max-w-full">
              <button
                type="button"
                onClick={() => setActiveTab("MEAL")}
                className={`flex items-center gap-1 lg:gap-1.5 px-2 lg:px-3 py-1.5 lg:py-2 rounded-lg text-[11px] lg:text-xs font-extrabold transition-all whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === "MEAL"
                    ? "bg-gradient-to-r from-[#DC2626] to-[#EA580C] text-white shadow-sm"
                    : "text-slate-700 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white"
                }`}
              >
                <UtensilsCrossed className="w-3.5 h-3.5 shrink-0" />
                <span>Meals</span>
                <span
                  className={`px-1 lg:px-1.5 py-0.5 text-[10px] lg:text-[11px] rounded font-mono tabular-nums ${
                    activeTab === "MEAL"
                      ? "bg-black/25 text-white"
                      : "bg-slate-300/70 dark:bg-zinc-800 text-slate-700 dark:text-zinc-400"
                  }`}
                >
                  {mealCount}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab("DRINK")}
                className={`flex items-center gap-1 lg:gap-1.5 px-2 lg:px-3 py-1.5 lg:py-2 rounded-lg text-[11px] lg:text-xs font-extrabold transition-all whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === "DRINK"
                    ? "bg-gradient-to-r from-[#DC2626] to-[#EA580C] text-white shadow-sm"
                    : "text-slate-700 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white"
                }`}
              >
                <CupSoda className="w-3.5 h-3.5 shrink-0" />
                <span>Drinks</span>
                <span
                  className={`px-1 lg:px-1.5 py-0.5 text-[10px] lg:text-[11px] rounded font-mono tabular-nums ${
                    activeTab === "DRINK"
                      ? "bg-black/25 text-white"
                      : "bg-slate-300/70 dark:bg-zinc-800 text-slate-700 dark:text-zinc-400"
                  }`}
                >
                  {drinkCount}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab("SNACK")}
                className={`flex items-center gap-1 lg:gap-1.5 px-2 lg:px-3 py-1.5 lg:py-2 rounded-lg text-[11px] lg:text-xs font-extrabold transition-all whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === "SNACK"
                    ? "bg-gradient-to-r from-[#DC2626] to-[#EA580C] text-white shadow-sm"
                    : "text-slate-700 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white"
                }`}
              >
                <Cookie className="w-3.5 h-3.5 shrink-0" />
                <span>Snacks</span>
                <span
                  className={`px-1 lg:px-1.5 py-0.5 text-[10px] lg:text-[11px] rounded font-mono tabular-nums ${
                    activeTab === "SNACK"
                      ? "bg-black/25 text-white"
                      : "bg-slate-300/70 dark:bg-zinc-800 text-slate-700 dark:text-zinc-400"
                  }`}
                >
                  {snackCount}
                </span>
              </button>
            </div>

            <div className="flex items-center gap-1.5 lg:gap-2 flex-1 min-w-[140px] xl:flex-initial justify-end">
              <div className="relative flex-1 xl:w-48">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 lg:left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder={
                    activeTab === "MEAL"
                      ? "Search meals..."
                      : activeTab === "DRINK"
                        ? "Search drinks..."
                        : "Search snacks..."
                  }
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="w-full pl-7 lg:pl-8 pr-2.5 py-1.5 text-xs bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-red-600"
                />
              </div>

              <button
                type="button"
                onClick={() => {
                  setShowHistoryModal(true);
                  fetchRecentSales();
                }}
                className="flex items-center gap-1 lg:gap-1.5 px-2 lg:px-3 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-300 hover:border-red-500/50 text-xs font-bold whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                title="View Recent Orders & Reprints"
              >
                <History className="w-3.5 h-3.5 text-red-600" />
                <span className="hidden sm:inline">Orders</span>
              </button>
            </div>
          </div>
        </div>

        {/* Simple Straightforward Product Grid */}
        <div className="p-2 lg:p-3 flex-1 min-h-0 overflow-y-auto">
          {filteredItems.length === 0 ? (
            <div className="h-52 flex flex-col items-center justify-center text-center">
              {activeTab === "SNACK" ? (
                <Cookie className="w-8 h-8 text-slate-300 dark:text-zinc-700 mb-2" />
              ) : activeTab === "DRINK" ? (
                <CupSoda className="w-8 h-8 text-slate-300 dark:text-zinc-700 mb-2" />
              ) : (
                <UtensilsCrossed className="w-8 h-8 text-slate-300 dark:text-zinc-700 mb-2" />
              )}
              <p className="text-xs font-bold text-slate-500 dark:text-zinc-400">
                No {activeTab === "MEAL" ? "meals" : activeTab === "DRINK" ? "drinks" : "snacks"} found
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2 lg:gap-2.5">
              {filteredItems.map((item) => {
                const isMeal = item.category === "MEAL";
                const inCartQty = cartQtyByItemId.get(item.id) || 0;
                const remainingStock = Math.max(0, Number((item.currentStock - inCartQty).toFixed(2)));
                const isOutOfStock = !isMeal && item.currentStock <= 0;
                const isLowStock = !isMeal && !isOutOfStock && remainingStock <= item.minStockLevel;

                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={isOutOfStock}
                    onClick={() => handleTileClick(item)}
                    className={`group relative flex flex-col justify-between text-left p-2.5 lg:p-3.5 rounded-xl border transition-all cursor-pointer ${
                      isOutOfStock
                        ? "bg-slate-100 dark:bg-zinc-900/40 border-slate-200 dark:border-zinc-800/60 opacity-60 cursor-not-allowed"
                        : "bg-slate-50/70 dark:bg-zinc-900/90 border-slate-200/90 dark:border-zinc-800 hover:border-red-500 dark:hover:border-red-500/80 hover:shadow-sm active:scale-[0.98]"
                    }`}
                  >
                    {inCartQty > 0 && (
                      <span className="absolute -top-2 -right-2 w-5 h-5 rounded-full bg-red-600 text-white text-[11px] font-extrabold flex items-center justify-center shadow-sm font-mono tabular-nums">
                        {inCartQty}
                      </span>
                    )}

                    <div>
                      <h4 className="font-bold text-xs lg:text-sm text-slate-900 dark:text-white group-hover:text-red-600 dark:group-hover:text-orange-400 transition-colors leading-snug">
                        {item.name}
                      </h4>

                      {!isMeal && (
                        <div className="mt-1 flex items-center gap-1.5">
                          {isOutOfStock ? (
                            <span className="inline-flex items-center gap-1 text-[10px] lg:text-[11px] font-bold text-red-600 dark:text-red-400">
                              <span className="w-1.5 h-1.5 rounded-full bg-red-500 shrink-0" />
                              Sold Out
                            </span>
                          ) : isLowStock ? (
                            <span
                              title={`Low stock: ${remainingStock} remaining`}
                              className="inline-flex items-center gap-1 text-[10px] lg:text-[11px] font-semibold text-amber-600 dark:text-amber-400 tabular-nums"
                            >
                              <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" />
                              {remainingStock} left
                            </span>
                          ) : (
                            <span
                              title={`${remainingStock} in stock`}
                              className="inline-flex items-center gap-1 text-[10px] lg:text-[11px] font-medium text-slate-500 dark:text-zinc-400 tabular-nums"
                            >
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
                              {remainingStock} left
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="mt-2.5 lg:mt-3 pt-2 border-t border-slate-200/70 dark:border-zinc-800/80 flex items-center justify-between gap-2">
                      <span className="text-xs lg:text-sm font-extrabold text-slate-900 dark:text-white font-mono tabular-nums">
                        {formatCurrency(item.sellingPrice)}
                      </span>

                      <span
                        className={`w-6 h-6 rounded-md flex items-center justify-center transition-colors shrink-0 ${
                          isOutOfStock
                            ? "bg-slate-200 dark:bg-zinc-800 text-slate-400"
                            : "bg-red-600/10 text-red-600 dark:bg-red-500/15 dark:text-orange-400 group-hover:bg-red-600 group-hover:text-white"
                        }`}
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Right Pane: Wider Order Cart & Checkout (Expands smoothly in lockstep when left sidebar collapses) */}
      <div
        className={`w-full shrink-0 md:h-full md:min-h-0 flex flex-col bg-white dark:bg-[#121214] rounded-xl border border-slate-200 dark:border-zinc-800/80 shadow-xs overflow-hidden transition-[width,padding] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          isSidebarCollapsed
            ? "md:w-[340px] lg:w-[415px] xl:w-[475px]"
            : "md:w-[285px] lg:w-[355px] xl:w-[410px]"
        }`}
      >
        <div className="p-2.5 lg:p-3 border-b border-slate-200 dark:border-zinc-800/80 bg-slate-50/70 dark:bg-[#0B0B0C]/60 space-y-2 lg:space-y-2.5 shrink-0">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-6 h-6 lg:w-7 lg:h-7 rounded-lg bg-gradient-to-br from-[#DC2626] to-[#EA580C] flex items-center justify-center text-white shrink-0">
                <ShoppingCart className="w-3.5 h-3.5" />
              </div>
              <div className="min-w-0">
                <h3 className="text-xs font-extrabold text-slate-900 dark:text-white truncate">
                  Current Order
                </h3>
                <p className="text-[10px] lg:text-[11px] text-slate-500 dark:text-zinc-400 truncate">
                  Cashier: <span className="font-bold">{user?.username}</span>
                </p>
              </div>
            </div>
            {cart.length > 0 && (
              <button
                type="button"
                onClick={() => setCart([])}
                className="text-[11px] font-bold text-red-600 hover:text-red-700 dark:text-red-400 px-2 py-1 rounded-md hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer shrink-0"
              >
                Clear
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 gap-1 lg:gap-1.5 p-1 bg-slate-200/70 dark:bg-zinc-900 rounded-lg border border-slate-300/60 dark:border-zinc-800">
            <button
              type="button"
              onClick={() => setOrderType("TAKEAWAY")}
              className={`flex items-center justify-center gap-1 lg:gap-1.5 py-1.5 rounded-md text-[11px] lg:text-xs font-bold transition-all cursor-pointer ${
                orderType === "TAKEAWAY"
                  ? "bg-white dark:bg-zinc-800 text-slate-900 dark:text-white shadow-xs"
                  : "text-slate-600 dark:text-zinc-400"
              }`}
            >
              <ShoppingBag className="w-3.5 h-3.5 text-orange-500 shrink-0" />
              <span>Takeaway</span>
            </button>
            <button
              type="button"
              onClick={() => setOrderType("DINE_IN")}
              className={`flex items-center justify-center gap-1 lg:gap-1.5 py-1.5 rounded-md text-[11px] lg:text-xs font-bold transition-all cursor-pointer ${
                orderType === "DINE_IN"
                  ? "bg-white dark:bg-zinc-800 text-slate-900 dark:text-white shadow-xs"
                  : "text-slate-600 dark:text-zinc-400"
              }`}
            >
              <UtensilsCrossed className="w-3.5 h-3.5 text-red-500 shrink-0" />
              <span>Dine-In</span>
            </button>
          </div>
        </div>

        {/* Cart Items */}
        <div className="flex-1 min-h-0 overflow-y-auto p-2.5 lg:p-3 space-y-1.5 lg:space-y-2 max-h-[260px] md:max-h-none">
          {cart.length === 0 ? (
            <div className="h-40 flex flex-col items-center justify-center text-center text-slate-400 dark:text-zinc-600">
              <ShoppingCart className="w-8 h-8 mb-1.5 opacity-40" />
              <p className="text-xs font-bold">Order is empty</p>
              <p className="text-[11px] mt-0.5">Tap any meal or drink to add</p>
            </div>
          ) : (
            cart.map((c) => (
              <div
                key={c.cartId}
                className="p-2.5 rounded-lg bg-slate-50 dark:bg-zinc-900/90 border border-slate-200/80 dark:border-zinc-800 flex flex-col gap-1.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <h4 className="text-xs font-bold text-slate-900 dark:text-white leading-tight">
                    {c.item.name}
                  </h4>
                  <span className="text-xs font-extrabold text-slate-900 dark:text-white font-mono tabular-nums shrink-0">
                    {formatCurrency(c.item.sellingPrice * c.quantity)}
                  </span>
                </div>

                <div className="flex items-center justify-between pt-1 border-t border-slate-200/60 dark:border-zinc-800/60">
                  <span className="text-[11px] text-slate-500 dark:text-zinc-400 font-mono tabular-nums">
                    {formatCurrency(c.item.sellingPrice)} each
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => updateCartQuantity(c.cartId, -1)}
                      className="w-6 h-6 rounded bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 flex items-center justify-center text-slate-700 dark:text-zinc-300 cursor-pointer"
                    >
                      <Minus className="w-3 h-3" />
                    </button>
                    <span className="w-6 text-center text-xs font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
                      {c.quantity}
                    </span>
                    <button
                      type="button"
                      onClick={() => updateCartQuantity(c.cartId, 1)}
                      className="w-6 h-6 rounded bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 flex items-center justify-center text-slate-700 dark:text-zinc-300 cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeFromCart(c.cartId)}
                      className="ml-0.5 w-6 h-6 rounded text-red-500 hover:bg-red-50 dark:hover:bg-red-950/40 flex items-center justify-center cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Order Notes, Totals & Payment */}
        <div className="p-2.5 lg:p-3 border-t border-slate-200 dark:border-zinc-800/80 bg-slate-50/90 dark:bg-[#0B0B0C]/90 space-y-2 lg:space-y-2.5">
          <input
            type="text"
            placeholder="Order note (optional)..."
            value={orderNotes}
            onChange={(e) => setOrderNotes(e.target.value)}
            className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-red-600"
          />

          <div className="space-y-1 text-xs">
            <div className="flex justify-between text-slate-600 dark:text-zinc-400">
              <span>Subtotal</span>
              <span className="font-bold font-mono tabular-nums">{formatCurrency(subtotalUSD)}</span>
            </div>
            {activeTaxPercent > 0 && (
              <div className="flex items-center justify-between text-slate-600 dark:text-zinc-400">
                <span>Tax ({activeTaxPercent}%)</span>
                <span className="font-bold font-mono tabular-nums">{formatCurrency(taxUSD)}</span>
              </div>
            )}
            {surchargeUSD > 0 && (
              <div className="flex justify-between text-orange-600 dark:text-orange-400 font-bold">
                <span>
                  {formatPaymentMethodLabel(paymentMethod)} Charge ({activeSurchargePercent}%)
                </span>
                <span className="font-mono tabular-nums">+{formatCurrency(surchargeUSD)}</span>
              </div>
            )}
            <div className="flex justify-between items-baseline pt-1.5 border-t border-slate-200 dark:border-zinc-800">
              <span className="text-xs font-extrabold text-slate-900 dark:text-white">
                Total Due
              </span>
              <span className="text-base lg:text-lg font-extrabold text-red-600 dark:text-orange-400 font-mono tabular-nums">
                {formatCurrency(totalUSD)}
              </span>
            </div>
          </div>

          {/* Payment Methods: Cash, Card, EcoCash (with surcharge indicator when configured) */}
          <div className="grid grid-cols-3 gap-1 lg:gap-1.5">
            {[
              { id: "CASH", label: "Cash", pct: 0, icon: Banknote },
              { id: "CARD", label: "Card", pct: cardSurchargePercent, icon: CreditCard },
              { id: "ECOCASH", label: "EcoCash", pct: ecocashSurchargePercent, icon: Smartphone },
            ].map((pm) => {
              const Icon = pm.icon;
              const active = paymentMethod === pm.id;
              return (
                <button
                  key={pm.id}
                  type="button"
                  onClick={() => setPaymentMethod(pm.id as any)}
                  className={`flex flex-col items-center justify-center py-1.5 px-1 lg:px-1.5 rounded-lg border text-[10px] lg:text-[11px] font-bold transition-all cursor-pointer ${
                    active
                      ? "bg-red-600/10 border-red-600 text-red-600 dark:bg-red-500/15 dark:border-orange-500 dark:text-orange-400"
                      : "bg-white dark:bg-zinc-900 border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-400"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 mb-0.5" />
                  <span className="whitespace-nowrap">
                    {pm.label}
                    {pm.pct > 0 ? ` +${pm.pct}%` : ""}
                  </span>
                </button>
              );
            })}
          </div>

          {paymentMethod === "CASH" && cart.length > 0 && (() => {
            const isShort = amountTendered.trim() !== "" && tenderedVal < displayTotal - 0.01;
            const shortAmount = Math.max(0, displayTotal - tenderedVal);
            return (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] font-bold uppercase text-slate-400 mb-0.5">
                    Tendered ({currency})
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    placeholder={displayTotal.toFixed(2)}
                    value={amountTendered}
                    onChange={(e) => setAmountTendered(e.target.value)}
                    className={`w-full px-2.5 py-1 text-xs font-mono tabular-nums font-bold bg-white dark:bg-zinc-900 border rounded-lg text-slate-900 dark:text-white focus:outline-none focus:ring-2 ${
                      isShort
                        ? "border-red-500 focus:ring-red-600"
                        : "border-slate-200 dark:border-zinc-800 focus:ring-red-600"
                    }`}
                  />
                </div>
                <div
                  className={`flex flex-col justify-end p-1.5 rounded-lg border ${
                    isShort
                      ? "bg-red-500/10 border-red-500/30"
                      : "bg-emerald-500/10 border-emerald-500/20"
                  }`}
                >
                  <span
                    className={`text-[10px] font-bold uppercase ${
                      isShort
                        ? "text-red-600 dark:text-red-400"
                        : "text-emerald-700 dark:text-emerald-400"
                    }`}
                  >
                    {isShort ? "Short" : "Change Due"}
                  </span>
                  <span
                    className={`text-xs font-extrabold font-mono tabular-nums ${
                      isShort
                        ? "text-red-600 dark:text-red-300"
                        : "text-emerald-700 dark:text-emerald-300"
                    }`}
                  >
                    {isShort ? "-" : ""}
                    {currency === "ZAR" ? "R" : "$"}
                    {(isShort ? shortAmount : changeDueDisplay).toFixed(2)}
                  </span>
                </div>
              </div>
            );
          })()}

          <button
            type="button"
            disabled={cart.length === 0 || isProcessing}
            onClick={handleCompleteOrder}
            className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-[#DC2626] to-[#EA580C] hover:from-[#B91C1C] hover:to-[#C2410C] disabled:opacity-50 text-white font-extrabold text-xs shadow-md flex items-center justify-center gap-2 transition-all cursor-pointer"
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>
              {isProcessing ? "Completing..." : `Complete Order • ${formatCurrency(totalUSD)}`}
            </span>
          </button>
        </div>
      </div>
      </div>

      {/* 58mm Receipt & Kitchen Prep Slip Modal (Fits tablet screen with scrollable preview body) */}
      {completedTicket && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-2.5 sm:p-4">
          <div className="bg-white dark:bg-[#121214] border border-slate-200 dark:border-zinc-800 rounded-2xl max-w-sm w-full max-h-[calc(100dvh-1.5rem)] flex flex-col shadow-2xl overflow-hidden">
            {/* Pinned Modal Header & View Toggle */}
            <div className="shrink-0 p-3 pb-2.5 border-b border-slate-200 dark:border-zinc-800 space-y-2 no-print">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-7 h-7 rounded-full bg-emerald-500/15 text-emerald-500 flex items-center justify-center shrink-0">
                    <CheckCircle2 className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-xs font-extrabold text-slate-900 dark:text-white truncate">
                      Order {completedTicket.ticketNumber} Completed
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                      {autoPrintedTicketId === completedTicket.id
                        ? "Sent to Kitchen · Quick Print triggered"
                        : "Sent to Kitchen Prep Queue"}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setCompletedTicket(null)}
                  className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 dark:bg-zinc-900 rounded-lg">
                <button
                  type="button"
                  onClick={() => setActivePrintView("CUSTOMER_RECEIPT")}
                  className={`py-1.5 rounded-md text-xs font-bold transition-all cursor-pointer ${
                    activePrintView === "CUSTOMER_RECEIPT"
                      ? "bg-slate-900 text-white dark:bg-white dark:text-zinc-950"
                      : "text-slate-600 dark:text-zinc-400"
                  }`}
                >
                  Customer Receipt
                </button>
                <button
                  type="button"
                  onClick={() => setActivePrintView("KITCHEN_SLIP")}
                  className={`py-1.5 rounded-md text-xs font-bold transition-all cursor-pointer ${
                    activePrintView === "KITCHEN_SLIP"
                      ? "bg-gradient-to-r from-[#DC2626] to-[#EA580C] text-white"
                      : "text-slate-600 dark:text-zinc-400"
                  }`}
                >
                  Kitchen Prep Slip
                </button>
              </div>
            </div>

            {/* Scrollable 58mm Thermal Receipt Preview Body */}
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 py-2.5 bg-slate-100/70 dark:bg-zinc-950/60">
            <div className="thermal-slip-58mm w-[58mm] max-w-full bg-white text-black p-2.5 rounded-xl border border-slate-300 font-mono text-[10px] space-y-1.5 mx-auto shadow-xs">
              <div className="text-center border-b border-dashed border-black pb-1.5">
                <img
                  src="/NATION.png"
                  alt="Kota Nation Receipt Logo"
                  className="w-20 h-auto mx-auto mb-1 object-contain"
                />
                <p className="text-[10px] font-bold">
                  {activePrintView === "KITCHEN_SLIP"
                    ? "*** KITCHEN PREP SLIP ***"
                    : "CUSTOMER RECEIPT"}
                </p>
                <div className="mt-1 inline-block px-2 py-0.5 bg-black text-white font-extrabold text-xs rounded">
                  {completedTicket.ticketNumber}
                </div>
                <p className="text-[9px] font-bold mt-1 uppercase">
                  [{completedTicket.orderType.replace("_", "-")}]
                </p>
              </div>

              <div className="text-[10px] space-y-0.5 border-b border-dashed border-black pb-2">
                <div className="flex justify-between">
                  <span>DATE:</span>
                  <span>{new Date(completedTicket.timestamp).toLocaleString()}</span>
                </div>
                <div className="flex justify-between">
                  <span>CASHIER:</span>
                  <span>{completedTicket.cashierName}</span>
                </div>
              </div>

              <div className="space-y-1.5 border-b border-dashed border-black pb-2">
                {activePrintView === "KITCHEN_SLIP" ? (
                  completedTicket.items.filter((i) => i.category === "MEAL").length === 0 ? (
                    <p className="text-center py-2 font-bold text-[11px]">
                      (Drinks Only — No Prep Required)
                    </p>
                  ) : (
                    completedTicket.items
                      .filter((i) => i.category === "MEAL")
                      .map((item, idx) => (
                        <div key={idx} className="font-extrabold text-xs">
                          {item.quantity}x {item.name}
                        </div>
                      ))
                  )
                ) : (
                  completedTicket.items.map((item, idx) => (
                    <div key={idx} className="flex justify-between font-bold text-[11px]">
                      <span>
                        {item.quantity}x {item.name}
                      </span>
                      <span className="tabular-nums">{formatCurrency(item.totalCost)}</span>
                    </div>
                  ))
                )}
              </div>

              {completedTicket.cookingNotes && (
                <div className="p-1.5 border border-black font-bold text-[10px] uppercase">
                  NOTE: {completedTicket.cookingNotes}
                </div>
              )}

              {activePrintView === "CUSTOMER_RECEIPT" && (
                <div className="space-y-1 text-[11px]">
                  <div className="flex justify-between">
                    <span>SUBTOTAL:</span>
                    <span className="tabular-nums">
                      {formatCurrency(completedTicket.subtotalAmount)}
                    </span>
                  </div>
                  {completedTicket.surchargeAmount > 0 && (
                    <div className="flex justify-between">
                      <span>
                        {formatPaymentMethodLabel(completedTicket.paymentMethod).toUpperCase()}{" "}
                        CHARGE
                        {completedTicket.surchargePercent > 0
                          ? ` (${completedTicket.surchargePercent}%)`
                          : ""}
                        :
                      </span>
                      <span className="tabular-nums">
                        {formatCurrency(completedTicket.surchargeAmount)}
                      </span>
                    </div>
                  )}
                  {completedTicket.taxAmount > 0 && (
                    <div className="flex justify-between">
                      <span>
                        {completedTicket.taxPercent && completedTicket.taxPercent > 0
                          ? `TAX (${completedTicket.taxPercent}%)`
                          : "TAX"}
                        :
                      </span>
                      <span className="tabular-nums">
                        {formatCurrency(completedTicket.taxAmount)}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between text-xs font-extrabold border-t border-black pt-1">
                    <span>TOTAL PAID:</span>
                    <span className="tabular-nums">
                      {formatCurrency(completedTicket.totalAmount)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>PAYMENT:</span>
                    <span>{formatPaymentMethodLabel(completedTicket.paymentMethod)}</span>
                  </div>
                  {(completedTicket.paymentMethod || "CASH").toUpperCase() === "CASH" &&
                    (completedTicket.tenderedEntered ||
                      completedTicket.changeDue > 0 ||
                      completedTicket.amountTendered > completedTicket.totalAmount + 0.005) && (
                      <div className="pt-1 mt-1 border-t border-dashed border-black space-y-0.5">
                        <div className="flex justify-between font-bold">
                          <span>TENDERED:</span>
                          <span className="tabular-nums">
                            {formatCurrency(completedTicket.amountTendered)}
                          </span>
                        </div>
                        <div className="flex justify-between text-xs font-extrabold">
                          <span>CHANGE DUE:</span>
                          <span className="tabular-nums">
                            {formatCurrency(completedTicket.changeDue)}
                          </span>
                        </div>
                      </div>
                    )}
                </div>
              )}

              {receiptQrCode && activePrintView === "CUSTOMER_RECEIPT" && (
                <div className="pt-1.5 border-t border-dashed border-black text-center space-y-1">
                  <p className="text-[9px] font-bold uppercase">
                    Scan to Rate &amp; Give Feedback
                  </p>
                  <img
                    src={receiptQrCode.dataUrl}
                    alt={`Feedback QR Code for ${completedTicket.ticketNumber}`}
                    className="w-20 h-20 mx-auto border border-black p-1 bg-white"
                  />
                </div>
              )}

              <div className="text-center text-[9px] pt-1.5 border-t border-dashed border-black">
                <p className="font-bold">{receiptFooter}</p>
                <p className="text-[8px]">Powered by Sonic-Sync Solutions</p>
              </div>
            </div>
            </div>

            {/* Pinned Bottom Action Controls */}
            <div className="shrink-0 p-3 pt-2.5 border-t border-slate-200 dark:border-zinc-800 space-y-1.5 bg-white dark:bg-[#121214] no-print">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => handlePrintOrderSlip(completedTicket)}
                  className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-gradient-to-r from-[#DC2626] to-[#EA580C] text-white text-xs font-bold cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>
                    {printerConnected || pairedPrinter ? "Print (Paired)" : "Print Receipt"}
                  </span>
                </button>
                {onNavigateToKitchen ? (
                  <button
                    type="button"
                    onClick={() => {
                      setCompletedTicket(null);
                      onNavigateToKitchen();
                    }}
                    className="flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-slate-900 dark:bg-zinc-800 text-white text-xs font-bold cursor-pointer"
                  >
                    <ChefHat className="w-3.5 h-3.5 text-orange-400" />
                    <span>Kitchen Queue</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setCompletedTicket(null)}
                    className="py-2 px-3 rounded-lg border border-slate-200 dark:border-zinc-800 text-xs font-bold text-slate-700 dark:text-zinc-300 cursor-pointer"
                  >
                    Next Order
                  </button>
                )}
              </div>

              {onOpenCustomerPortal && (
                <button
                  type="button"
                  onClick={() => {
                    const tNum = completedTicket.ticketNumber;
                    const tId = completedTicket.id;
                    setCompletedTicket(null);
                    onOpenCustomerPortal(tNum, tId);
                  }}
                  className="w-full py-1.5 px-3 rounded-lg bg-slate-100 dark:bg-zinc-900 hover:bg-slate-200 dark:hover:bg-zinc-800 border border-slate-300 dark:border-zinc-700 text-slate-800 dark:text-zinc-200 text-[11px] font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <QrCode className="w-3.5 h-3.5 text-red-600 dark:text-orange-400" />
                  <span>Open Guest Feedback QR Portal</span>
                  <ExternalLink className="w-3 h-3 opacity-70" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Recent Orders Modal */}
      {showHistoryModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#121214] border border-slate-200 dark:border-zinc-800 rounded-2xl max-w-2xl w-full max-h-[85vh] flex flex-col shadow-2xl overflow-hidden">
            <div className="p-3.5 border-b border-slate-200 dark:border-zinc-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <History className="w-4 h-4 text-red-600" />
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  Recent Orders &amp; Reprints
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowHistoryModal(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3.5 overflow-y-auto flex-1 space-y-2">
              {loadingHistory ? (
                <p className="text-center py-8 text-xs text-slate-500">Loading recent orders...</p>
              ) : recentSales.length === 0 ? (
                <p className="text-center py-8 text-xs text-slate-500">No recent orders recorded.</p>
              ) : (
                recentSales.map((tx) => (
                  <div
                    key={tx.id}
                    className="p-3 rounded-xl bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2.5"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="px-2 py-0.5 rounded bg-red-600/10 text-red-600 dark:text-orange-400 font-mono font-extrabold text-xs">
                          {tx.ticketNumber || `#ORD-${1000 + tx.id}`}
                        </span>
                        <span className="text-xs font-bold text-slate-900 dark:text-white">
                          {formatPaymentMethodLabel(tx.paymentMethod)}
                        </span>
                        <span className="text-[11px] text-slate-500 font-mono">
                          • {new Date(tx.timestamp).toLocaleString()}
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 dark:text-zinc-400 mt-1">
                        {tx.items
                          ?.map((i: any) => `${i.quantity}x ${i.itemName || i.name}`)
                          .join(", ")}
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      <div className="text-right">
                        <span className="block text-xs font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
                          {formatCurrency(tx.totalAmount)}
                        </span>
                        {(tx.paymentMethod || "CASH").toUpperCase() === "CASH" &&
                          Number(tx.changeAmount || 0) > 0 && (
                            <span className="block text-[10px] font-mono tabular-nums font-bold text-emerald-600 dark:text-emerald-400">
                              Change: {formatCurrency(Number(tx.changeAmount))}
                            </span>
                          )}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setShowHistoryModal(false);
                          const sub = Number(tx.subtotalAmount || tx.totalAmount || 0);
                          const tax = Number(tx.taxAmount || 0);
                          const tot = Number(tx.totalAmount || 0);
                          const inferredSurcharge = Math.max(0, Number((tot - sub - tax).toFixed(2)));
                          const savedPaid = Number(tx.amountPaid ?? 0);
                          const savedChange = Number(tx.changeAmount ?? 0);
                          const isCashTx = (tx.paymentMethod || "CASH").toUpperCase() === "CASH";
                          const hasChangeRecord =
                            isCashTx && (savedChange > 0 || savedPaid > tot + 0.005);
                          const effectiveTendered = hasChangeRecord
                            ? savedPaid > 0
                              ? savedPaid
                              : tot + savedChange
                            : tot;
                          const effectiveChange = hasChangeRecord
                            ? savedChange > 0
                              ? savedChange
                              : Math.max(0, effectiveTendered - tot)
                            : 0;
                          setCompletedTicket({
                            id: tx.id,
                            ticketNumber: tx.ticketNumber || `#ORD-${1000 + tx.id}`,
                            orderType: tx.orderType || "TAKEAWAY",
                            paymentMethod: tx.paymentMethod || "CASH",
                            subtotalAmount: sub,
                            surchargePercent:
                              inferredSurcharge > 0 && sub + tax > 0
                                ? Math.round((inferredSurcharge / (sub + tax)) * 100)
                                : 0,
                            surchargeAmount: inferredSurcharge,
                            taxPercent:
                              tax > 0 && sub > 0 ? Number(((tax / sub) * 100).toFixed(1)) : 0,
                            taxAmount: tax,
                            totalAmount: tot,
                            amountTendered: effectiveTendered,
                            changeDue: effectiveChange,
                            tenderedEntered: hasChangeRecord,
                            cashierName: tx.cashierName || "CASHIER",
                            cookingNotes: tx.cookingNotes || "",
                            timestamp: tx.timestamp,
                            items: (tx.items || []).map((i: any) => ({
                              id: i.itemId,
                              name: i.itemName || "Item",
                              category: i.itemCategory || "MEAL",
                              quantity: i.quantity,
                              unitPrice: i.unitPrice,
                              totalCost: i.totalCost ?? Number(i.quantity || 1) * Number(i.unitPrice || 0),
                            })),
                          });
                        }}
                        className="px-2.5 py-1 rounded-lg bg-slate-200 dark:bg-zinc-800 text-xs font-bold text-slate-800 dark:text-zinc-200 hover:bg-slate-300 flex items-center gap-1 cursor-pointer"
                      >
                        <Printer className="w-3 h-3" /> Reprint
                      </button>

                      {(user?.role === "ADMIN" || user?.role === "SUPER_ADMIN") && (
                        <button
                          type="button"
                          onClick={() =>
                            setPendingVoidOrder({
                              id: tx.id,
                              ticketNumber: tx.ticketNumber || `#ORD-${1000 + tx.id}`,
                              totalAmount: Number(tx.totalAmount || 0),
                              itemsSummary:
                                tx.items
                                  ?.map((i: any) => `${i.quantity}x ${i.itemName || i.name}`)
                                  .join(", ") || "Order items",
                            })
                          }
                          className="px-2.5 py-1 rounded-lg bg-red-500/10 text-red-600 dark:text-red-400 hover:bg-red-500/20 text-xs font-bold flex items-center gap-1 cursor-pointer"
                        >
                          <Ban className="w-3 h-3" /> Void
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Void Order Confirmation Modal */}
      {pendingVoidOrder && (
        <div className="fixed inset-0 z-[60] bg-black/80 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#121214] border border-red-500/40 rounded-2xl max-w-md w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-red-500/15 border border-red-500/30 text-red-600 dark:text-red-400 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  Confirm Void Order
                </h3>
                <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                  Are you sure you want to void order{" "}
                  <strong className="font-mono text-red-600 dark:text-orange-400">
                    {pendingVoidOrder.ticketNumber}
                  </strong>
                  ? This will cancel the sale and restore any drink inventory.
                </p>
              </div>
              <button
                type="button"
                disabled={isVoiding}
                onClick={() => setPendingVoidOrder(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 p-3 space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500 dark:text-zinc-400 font-semibold">
                  Order Total
                </span>
                <span className="font-extrabold font-mono tabular-nums text-slate-900 dark:text-white">
                  {formatCurrency(pendingVoidOrder.totalAmount)}
                </span>
              </div>
              <div className="text-[11px] text-slate-600 dark:text-zinc-400 line-clamp-2">
                {pendingVoidOrder.itemsSummary}
              </div>
            </div>

            <div className="flex gap-2.5 pt-1">
              <button
                type="button"
                disabled={isVoiding}
                onClick={() => setPendingVoidOrder(null)}
                className="flex-1 py-2.5 px-3 rounded-xl border border-slate-200 dark:border-zinc-800 text-xs font-bold text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-900 cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isVoiding}
                onClick={handleConfirmVoidOrder}
                className="flex-1 py-2.5 px-3 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Ban className="w-3.5 h-3.5" />
                <span>{isVoiding ? "Voiding..." : "Confirm Void"}</span>
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Shift Opening Float & EOD Till Count Modal */}
      {showTillModal && (() => {
        const activeRate = currency === "ZAR" ? zarRate : 1;
        const previewFloatUSD =
          floatInput.trim() === ""
            ? 0
            : Math.max(0, (parseFloat(floatInput) || 0) / activeRate);
        const cashSalesUSD = Number(tillShift?.cashSales || 0);
        const cashTenderedUSD = Number(tillShift?.cashTenderedTotal ?? cashSalesUSD);
        const cashChangeUSD = Number(tillShift?.cashChangeTotal ?? 0);
        const previewExpectedUSD = Number((previewFloatUSD + cashSalesUSD).toFixed(2));
        const hasClosingInput = closingCountInput.trim() !== "";
        const previewClosingUSD = hasClosingInput
          ? Math.max(0, (parseFloat(closingCountInput) || 0) / activeRate)
          : null;
        const previewVarianceUSD =
          previewClosingUSD !== null
            ? Number((previewClosingUSD - previewExpectedUSD).toFixed(2))
            : null;

        return (
          <div className="fixed inset-0 z-[60] bg-black/80 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
            <div className="bg-white dark:bg-[#121214] border border-slate-200 dark:border-zinc-800 rounded-2xl max-w-lg w-full max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
              <div className="shrink-0 px-4 py-3 border-b border-slate-200 dark:border-zinc-800 flex items-center justify-between gap-2 bg-slate-50/70 dark:bg-[#0B0B0C]/70">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-[#DC2626] to-[#EA580C] text-white flex items-center justify-center shrink-0">
                    <Scale className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                      Shift Float &amp; EOD Till Count
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-zinc-400 font-mono">
                      Shift {getLocalDateString()} · Currency: {currency}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowTillModal(false)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleSaveTillShift} className="p-4 space-y-3.5 overflow-y-auto">
                {loadingTill && !tillShift ? (
                  <div className="py-8 flex items-center justify-center gap-2 text-xs text-slate-500">
                    <Loader2 className="w-4 h-4 animate-spin text-orange-500" />
                    <span>Loading today&apos;s cash drawer activity...</span>
                  </div>
                ) : (
                  <>
                    {/* Live Cash Drawer Breakdown */}
                    <div className="grid grid-cols-2 gap-2">
                      <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800">
                        <p className="text-[10px] font-bold uppercase text-slate-400">
                          Opening Float
                        </p>
                        <p className="text-sm font-extrabold font-mono tabular-nums text-slate-900 dark:text-white mt-0.5">
                          {formatCurrency(previewFloatUSD)}
                        </p>
                        {tillShift?.openingFloatSetBy && (
                          <p className="text-[10px] text-slate-500 dark:text-zinc-400 truncate mt-0.5">
                            Set by {tillShift.openingFloatSetBy}
                          </p>
                        )}
                      </div>

                      <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800">
                        <p className="text-[10px] font-bold uppercase text-slate-400">
                          Net Cash Sales
                        </p>
                        <p className="text-sm font-extrabold font-mono tabular-nums text-slate-900 dark:text-white mt-0.5">
                          {formatCurrency(cashSalesUSD)}
                        </p>
                        <p className="text-[10px] font-mono text-slate-500 dark:text-zinc-400 truncate mt-0.5">
                          In {formatCurrency(cashTenderedUSD)} · Chg -{formatCurrency(cashChangeUSD)}
                        </p>
                      </div>

                      <div className="p-2.5 rounded-xl bg-orange-500/5 border border-orange-500/25">
                        <p className="text-[10px] font-bold uppercase text-orange-600 dark:text-orange-400">
                          Expected in Drawer
                        </p>
                        <p className="text-sm font-extrabold font-mono tabular-nums text-slate-900 dark:text-white mt-0.5">
                          {formatCurrency(previewExpectedUSD)}
                        </p>
                        <p className="text-[10px] text-slate-500 dark:text-zinc-400 mt-0.5">
                          Float + Net Cash Sales
                        </p>
                      </div>

                      <div
                        className={`p-2.5 rounded-xl border ${
                          previewVarianceUSD === null
                            ? "bg-slate-50 dark:bg-zinc-900 border-slate-200 dark:border-zinc-800"
                            : Math.abs(previewVarianceUSD) < 0.01
                              ? "bg-emerald-500/10 border-emerald-500/35"
                              : previewVarianceUSD > 0
                                ? "bg-amber-500/10 border-amber-500/40"
                                : "bg-red-500/10 border-red-500/40"
                        }`}
                      >
                        <p className="text-[10px] font-bold uppercase text-slate-500 dark:text-zinc-400">
                          Over / Short
                        </p>
                        <p
                          className={`text-sm font-extrabold font-mono tabular-nums mt-0.5 ${
                            previewVarianceUSD === null
                              ? "text-slate-500 dark:text-zinc-400"
                              : Math.abs(previewVarianceUSD) < 0.01
                                ? "text-emerald-700 dark:text-emerald-400"
                                : previewVarianceUSD > 0
                                  ? "text-amber-700 dark:text-amber-300"
                                  : "text-red-600 dark:text-red-400"
                          }`}
                        >
                          {previewVarianceUSD === null
                            ? "Not counted"
                            : Math.abs(previewVarianceUSD) < 0.01
                              ? "BALANCED"
                              : previewVarianceUSD > 0
                                ? `OVER +${formatCurrency(previewVarianceUSD)}`
                                : `SHORT -${formatCurrency(Math.abs(previewVarianceUSD))}`}
                        </p>
                        <p className="text-[10px] text-slate-500 dark:text-zinc-400 mt-0.5">
                          {previewVarianceUSD === null
                            ? "Enter EOD count below"
                            : "Flags in EOD report"}
                        </p>
                      </div>
                    </div>

                    {/* Editable Inputs */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300 mb-1">
                          Opening Float ({currency})
                        </label>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          placeholder="0.00"
                          value={floatInput}
                          onChange={(e) => setFloatInput(e.target.value)}
                          className="w-full px-3 py-2 text-xs font-mono font-bold bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-red-600"
                        />
                        <p className="text-[10px] text-slate-400 mt-0.5">
                          Starting cash placed in till
                        </p>
                      </div>

                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300 mb-1">
                          Counted Drawer Cash ({currency})
                        </label>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          placeholder={(previewExpectedUSD * activeRate).toFixed(2)}
                          value={closingCountInput}
                          onChange={(e) => setClosingCountInput(e.target.value)}
                          className="w-full px-3 py-2 text-xs font-mono font-bold bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-red-600"
                        />
                        <p className="text-[10px] text-slate-400 mt-0.5">
                          Leave blank until End of Day count
                        </p>
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300 mb-1">
                        Drawer Note (Optional)
                      </label>
                      <input
                        type="text"
                        placeholder="e.g. Float verified at shift open, coin discrepancy note..."
                        value={tillNotesInput}
                        onChange={(e) => setTillNotesInput(e.target.value)}
                        className="w-full px-3 py-2 text-xs bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-red-600"
                      />
                    </div>
                  </>
                )}

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-zinc-800">
                  <button
                    type="button"
                    onClick={() => setShowTillModal(false)}
                    disabled={savingTill}
                    className="px-4 py-2 rounded-xl border border-slate-200 dark:border-zinc-800 text-xs font-bold text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-900 cursor-pointer disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingTill}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-[#DC2626] to-[#EA580C] hover:from-[#B91C1C] hover:to-[#C2410C] text-white text-xs font-extrabold shadow-md cursor-pointer disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>
                      {savingTill
                        ? "Saving..."
                        : closingCountInput.trim() !== ""
                          ? "Save EOD Till Count"
                          : "Save Opening Float"}
                    </span>
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
