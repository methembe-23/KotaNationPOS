import React, { useState, useEffect, useCallback } from "react";
import {
  Save,
  Download,
  Receipt,
  Coins,
  CheckCircle2,
  Printer,
  Image as ImageIcon,
  Percent,
  RefreshCw,
  Trash2,
  Bluetooth,
  Wifi,
  WifiOff,
  AlertCircle,
  Wrench,
  BookOpen,
  Zap,
} from "lucide-react";
import { useAuth } from "./AuthContext";
import { useCurrency } from "../App";
import { bluetoothPrinter, type PairedPrinterInfo } from "../lib/bluetoothPrinter";
import { print58mmThermalSlip } from "../lib/receiptPrint58mm";
import { safeStorage } from "../lib/safeStorage";
import {
  getTotalPendingSyncCount,
  syncAllOnlineData,
  queueOfflineMutation,
} from "../lib/offlineSync";
import { PWAInstallButton } from "./PWAInstallButton";
import OfflineHardwareSetupModal from "./OfflineHardwareSetupModal";
import { downloadUserManualPdf } from "../lib/userManualPdf";

export default function Settings({
  isSidebarCollapsed = false,
}: {
  isSidebarCollapsed?: boolean;
}) {
  const { zarRate, setZarRate } = useCurrency();
  const { fetchWithAuth, token, user, applyLicenseSnapshot } = useAuth();

  const [storeName, setStoreName] = useState("Kota Nation");
  const [storeTagline, setStoreTagline] = useState("Kota Nation — Point of Sale");
  const [receiptFooter, setReceiptFooter] = useState(
    "Thank you for visiting Kota Nation!",
  );
  const [rateInput, setRateInput] = useState(String(zarRate));
  const [cardSurchargeInput, setCardSurchargeInput] = useState<string>(
    () => safeStorage.getItem("card_surcharge_percent") || "0",
  );
  const [ecocashSurchargeInput, setEcocashSurchargeInput] = useState<string>(
    () => safeStorage.getItem("ecocash_surcharge_percent") || "0",
  );
  const [taxEnabled, setTaxEnabled] = useState<boolean>(
    () => safeStorage.getItem("tax_enabled") === "true",
  );
  const [taxRateInput, setTaxRateInput] = useState<string>(
    () => safeStorage.getItem("tax_rate") || "15",
  );
  const [savingTaxToggle, setSavingTaxToggle] = useState(false);

  const [toastMsg, setToastMsg] = useState<{ text: string; type: "success" | "error" } | null>(
    null,
  );

  // Permanent Bluetooth Printer State
  const [printerConnected, setPrinterConnected] = useState(bluetoothPrinter.isConnected());
  const [pairedPrinter, setPairedPrinter] = useState<PairedPrinterInfo | null>(
    bluetoothPrinter.getPairedPrinter(),
  );
  const [pairingPrinter, setPairingPrinter] = useState(false);
  const [quickPrintEnabled, setQuickPrintEnabled] = useState<boolean>(
    () => safeStorage.getItem("quick_print_enabled") === "true",
  );
  const [savingQuickPrint, setSavingQuickPrint] = useState(false);
  const [showHardwareSetupModal, setShowHardwareSetupModal] = useState(false);
  const [downloadingManual, setDownloadingManual] = useState(false);

  // Data Sync State
  const [isSyncing, setIsSyncing] = useState(false);
  const [pendingOfflineCount, setPendingOfflineCount] = useState(0);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(() =>
    safeStorage.getItem("mufasa_last_synced_at"),
  );
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== "undefined" ? navigator.onLine : true,
  );

  const showToast = (text: string, type: "success" | "error" = "success") => {
    setToastMsg({ text, type });
    setTimeout(() => setToastMsg(null), 3200);
  };

  const refreshPendingCount = useCallback(async () => {
    try {
      const count = await getTotalPendingSyncCount();
      setPendingOfflineCount(count);
    } catch {
      setPendingOfflineCount(0);
    }
  }, []);

  const loadServerSettings = useCallback(async () => {
    try {
      const res = await fetchWithAuth("/api/settings");
      if (!res.ok) return;
      const data = await res.json();
      if (!data) return;
      if (data.store_name) setStoreName(data.store_name);
      if (data.store_tagline) setStoreTagline(data.store_tagline);
      if (data.receipt_footer) setReceiptFooter(data.receipt_footer);
      if (data.zar_rate) {
        const parsed = parseFloat(data.zar_rate);
        if (!isNaN(parsed) && parsed > 0) {
          setZarRate(parsed);
          setRateInput(String(parsed));
        }
      }
      if (data.card_surcharge_percent !== undefined) {
        setCardSurchargeInput(String(data.card_surcharge_percent));
        safeStorage.setItem("card_surcharge_percent", String(data.card_surcharge_percent));
      }
      if (data.ecocash_surcharge_percent !== undefined) {
        setEcocashSurchargeInput(String(data.ecocash_surcharge_percent));
        safeStorage.setItem("ecocash_surcharge_percent", String(data.ecocash_surcharge_percent));
      }
      if (data.quick_print_enabled !== undefined) {
        const enabled = String(data.quick_print_enabled) === "true";
        setQuickPrintEnabled(enabled);
        safeStorage.setItem("quick_print_enabled", enabled ? "true" : "false");
      }
      if (data.tax_enabled !== undefined) {
        const enabled = String(data.tax_enabled) === "true";
        setTaxEnabled(enabled);
        safeStorage.setItem("tax_enabled", enabled ? "true" : "false");
      }
      if (data.tax_rate !== undefined) {
        const parsedTax = Math.max(0, Math.min(100, parseFloat(String(data.tax_rate)) || 0));
        setTaxRateInput(String(parsedTax));
        safeStorage.setItem("tax_rate", String(parsedTax));
      }
    } catch {
      // ignore offline
    }
  }, [fetchWithAuth, setZarRate]);

  useEffect(() => {
    setRateInput(String(zarRate));
  }, [zarRate]);

  useEffect(() => {
    loadServerSettings();
    refreshPendingCount();

    const unsubscribe = bluetoothPrinter.subscribe(() => {
      setPrinterConnected(bluetoothPrinter.isConnected());
      setPairedPrinter(bluetoothPrinter.getPairedPrinter());
    });

    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    const onPendingChanged = () => refreshPendingCount();
    const onDataSynced = (evt: Event) => {
      refreshPendingCount();
      setLastSyncedAt(safeStorage.getItem("mufasa_last_synced_at"));
      const detail = evt instanceof CustomEvent ? evt.detail : null;
      if (detail && Array.isArray(detail.refreshedCaches) && detail.refreshedCaches.includes("settings")) {
        const storedStoreName = safeStorage.getItem("store_name");
        if (storedStoreName) setStoreName(storedStoreName);
        const storedTagline = safeStorage.getItem("store_tagline");
        if (storedTagline) setStoreTagline(storedTagline);
        const storedFooter = safeStorage.getItem("receipt_footer");
        if (storedFooter) setReceiptFooter(storedFooter);
        const storedRate = safeStorage.getItem("zar_rate");
        if (storedRate) {
          const parsed = parseFloat(storedRate);
          if (!isNaN(parsed) && parsed > 0) {
            setZarRate(parsed);
            setRateInput(String(parsed));
          }
        }
        const storedCard = safeStorage.getItem("card_surcharge_percent");
        if (storedCard !== null) setCardSurchargeInput(storedCard);
        const storedEco = safeStorage.getItem("ecocash_surcharge_percent");
        if (storedEco !== null) setEcocashSurchargeInput(storedEco);
        setQuickPrintEnabled(safeStorage.getItem("quick_print_enabled") === "true");
        setTaxEnabled(safeStorage.getItem("tax_enabled") === "true");
        const storedTax = safeStorage.getItem("tax_rate");
        if (storedTax !== null) setTaxRateInput(storedTax);
        return;
      }
      loadServerSettings();
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("kota-pending-sync-changed", onPendingChanged);
    window.addEventListener("kota-data-synced", onDataSynced);

    return () => {
      unsubscribe();
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("kota-pending-sync-changed", onPendingChanged);
      window.removeEventListener("kota-data-synced", onDataSynced);
    };
  }, [loadServerSettings, refreshPendingCount]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedRate = parseFloat(rateInput) || 18.5;
    const parsedCardCharge = Math.max(0, Math.min(100, parseFloat(cardSurchargeInput) || 0));
    const parsedEcocashCharge = Math.max(
      0,
      Math.min(100, parseFloat(ecocashSurchargeInput) || 0),
    );
    const parsedTaxRate = Math.max(0, Math.min(100, parseFloat(taxRateInput) || 0));

    setZarRate(parsedRate);
    setCardSurchargeInput(String(parsedCardCharge));
    setEcocashSurchargeInput(String(parsedEcocashCharge));
    setTaxRateInput(String(parsedTaxRate));

    // Persist locally immediately so POS updates even if offline
    safeStorage.setItem("card_surcharge_percent", String(parsedCardCharge));
    safeStorage.setItem("ecocash_surcharge_percent", String(parsedEcocashCharge));
    safeStorage.setItem("tax_enabled", taxEnabled ? "true" : "false");
    safeStorage.setItem("tax_rate", String(parsedTaxRate));
    safeStorage.setItem("store_name", storeName);
    safeStorage.setItem("receipt_footer", receiptFooter);

    const payload = {
      zar_rate: String(parsedRate),
      store_name: storeName,
      store_tagline: storeTagline,
      receipt_footer: receiptFooter,
      card_surcharge_percent: String(parsedCardCharge),
      ecocash_surcharge_percent: String(parsedEcocashCharge),
      tax_enabled: taxEnabled ? "true" : "false",
      tax_rate: String(parsedTaxRate),
      quick_print_enabled: quickPrintEnabled ? "true" : "false",
    };

    try {
      const res = await fetchWithAuth("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        window.dispatchEvent(new Event("mufasa-settings-updated"));
        showToast("Settings, tax & payment charges saved");
      } else {
        showToast("Saved locally, failed to sync to server", "error");
      }
    } catch {
      await queueOfflineMutation({
        method: "POST",
        url: "/api/settings",
        body: payload,
        description: "Update store, tax & payment settings",
      });
      window.dispatchEvent(new Event("mufasa-settings-updated"));
      showToast("Saved offline — will auto-sync when online");
    }
  };

  const handleToggleTaxEnabled = async () => {
    if (savingTaxToggle) return;
    const nextValue = !taxEnabled;
    const parsedTaxRate = Math.max(0, Math.min(100, parseFloat(taxRateInput) || 0));
    setTaxEnabled(nextValue);
    safeStorage.setItem("tax_enabled", nextValue ? "true" : "false");
    safeStorage.setItem("tax_rate", String(parsedTaxRate));
    window.dispatchEvent(new Event("mufasa-settings-updated"));

    setSavingTaxToggle(true);
    const payload = {
      tax_enabled: nextValue ? "true" : "false",
      tax_rate: String(parsedTaxRate),
    };
    try {
      const res = await fetchWithAuth("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        showToast(
          nextValue
            ? `Tax enabled (${parsedTaxRate}%) — applied automatically at POS checkout`
            : "Tax disabled — POS checkout will not add tax",
        );
      } else {
        showToast("Tax toggle saved locally (failed to sync globally)", "error");
      }
    } catch {
      await queueOfflineMutation({
        method: "POST",
        url: "/api/settings",
        body: payload,
        description: `${nextValue ? "Enable" : "Disable"} checkout tax (${parsedTaxRate}%)`,
      });
      showToast(
        nextValue
          ? `Tax (${parsedTaxRate}%) enabled offline — will sync when online`
          : "Tax disabled offline — will sync when online",
      );
    } finally {
      setSavingTaxToggle(false);
    }
  };

  const handleToggleQuickPrint = async () => {
    if (savingQuickPrint) return;
    const nextValue = !quickPrintEnabled;
    setQuickPrintEnabled(nextValue);
    safeStorage.setItem("quick_print_enabled", nextValue ? "true" : "false");
    window.dispatchEvent(new Event("mufasa-settings-updated"));

    setSavingQuickPrint(true);
    const payload = { quick_print_enabled: nextValue ? "true" : "false" };
    try {
      const res = await fetchWithAuth("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        showToast(
          nextValue
            ? "Quick Print enabled — thermal receipts will print automatically after checkout"
            : "Quick Print disabled — receipts will print manually",
        );
      } else {
        showToast(
          nextValue
            ? "Quick Print enabled locally (failed to sync globally)"
            : "Quick Print disabled locally (failed to sync globally)",
          "error",
        );
      }
    } catch {
      await queueOfflineMutation({
        method: "POST",
        url: "/api/settings",
        body: payload,
        description: `${nextValue ? "Enable" : "Disable"} Quick Print`,
      });
      showToast(
        nextValue
          ? "Quick Print enabled offline — will sync globally when online"
          : "Quick Print disabled offline — will sync globally when online",
      );
    } finally {
      setSavingQuickPrint(false);
    }
  };

  const handlePairPrinter = async () => {
    setPairingPrinter(true);
    try {
      await bluetoothPrinter.connect({ forcePicker: true, allowPicker: true });
      setPrinterConnected(bluetoothPrinter.isConnected());
      setPairedPrinter(bluetoothPrinter.getPairedPrinter());
      showToast(
        `Permanently paired: ${bluetoothPrinter.getConnectedDeviceName() || "Printer"}`,
      );
    } catch (err: any) {
      if (err?.message === "CANCELLED") {
        // user dismissed picker
      } else {
        showToast(
          "Could not pair Bluetooth printer. Ensure Bluetooth is on or use system print.",
          "error",
        );
      }
    } finally {
      setPairingPrinter(false);
    }
  };

  const handleReconnectPrinter = async () => {
    setPairingPrinter(true);
    try {
      const ok = await bluetoothPrinter.tryAutoReconnect();
      setPrinterConnected(bluetoothPrinter.isConnected());
      if (ok) {
        showToast(`Reconnected to ${bluetoothPrinter.getConnectedDeviceName() || "Printer"}`);
      } else {
        showToast("Paired printer unreachable. Turn it on or click Pair Printer.", "error");
      }
    } finally {
      setPairingPrinter(false);
    }
  };

  const handleForgetPrinter = () => {
    bluetoothPrinter.forgetPairedPrinter();
    setPrinterConnected(false);
    setPairedPrinter(null);
    showToast("Paired printer removed");
  };

  const handleTestPrint58mm = async () => {
    const samplePayload = {
      storeName: storeName || "KOTA NATION",
      storeAddress: "Fast Food & Take Aways",
      storePhone: "Printer Test",
      receiptFooter,
      transactionId: 0,
      ticketNumber: "#TEST-PRINT",
      paymentMethod: "Cash",
      cashier: "SYSTEM TEST",
      date: new Date().toLocaleString(),
      items: [
        { name: "Russian and Chips ($1.50)", quantity: 1, price: "$1.50", total: "$1.50" },
        { name: "Mirinda 500ml", quantity: 1, price: "$0.50", total: "$0.50" },
      ],
      subtotal: "$2.00",
      tax: "$0.00",
      total: "$2.00",
      amountTendered: "$2.00",
      change: "$0.00",
    };

    if (bluetoothPrinter.isConnected() || (pairedPrinter && (await bluetoothPrinter.tryAutoReconnect()))) {
      try {
        await bluetoothPrinter.printReceipt(samplePayload);
        showToast("Sent test receipt to paired Bluetooth printer");
        return;
      } catch {
        // fallback to browser print
      }
    }

    print58mmThermalSlip({
      mode: "CUSTOMER_RECEIPT",
      storeName,
      receiptFooter,
      ticketNumber: "#TEST-PRINT",
      orderType: "TAKEAWAY",
      timestamp: new Date().toISOString(),
      cashierName: "SYSTEM TEST",
      items: [
        { name: "Russian and Chips ($1.50)", category: "MEAL", quantity: 1, totalFormatted: "$1.50" },
        { name: "Mirinda 500ml", category: "DRINK", quantity: 1, totalFormatted: "$0.50" },
      ],
      subtotalFormatted: "$2.00",
      totalFormatted: "$2.00",
      paymentMethodLabel: "Cash",
      amountTenderedFormatted: "$2.00",
      changeFormatted: "$0.00",
    });
  };

  const handleSyncNow = async () => {
    if (isSyncing) return;
    if (!navigator.onLine) {
      showToast("Terminal is currently offline. Connect to Wi-Fi/data to sync.", "error");
      return;
    }

    setIsSyncing(true);
    try {
      const result = await syncAllOnlineData({
        token,
        userRole: user?.role,
        fetchWithAuth,
        onLicenseRefreshed: (licData) => {
          applyLicenseSnapshot(licData);
        },
      });

      await loadServerSettings();
      await refreshPendingCount();
      const nowIso = safeStorage.getItem("mufasa_last_synced_at") || new Date().toISOString();
      setLastSyncedAt(nowIso);
      window.dispatchEvent(new Event("mufasa-settings-updated"));

      if (result.offlineTokenSkippedPush && pendingOfflineCount > 0) {
        showToast(
          "Signed in offline — sign out and sign in online to upload queued items",
          "error",
        );
      } else if (result.failedCount > 0) {
        showToast(
          `Synced ${result.pushedCount} item(s), ${result.failedCount} failed — check connection`,
          "error",
        );
      } else if (result.pushedCount > 0) {
        showToast(
          `Synced ${result.pushedCount} offline record(s) & refreshed full local cache`,
        );
      } else {
        showToast("All data, inventory & license status synced to local cache");
      }
    } catch {
      showToast("Sync failed. Please check your internet connection.", "error");
    } finally {
      setIsSyncing(false);
    }
  };

  const handleExportInventory = async () => {
    try {
      const res = await fetchWithAuth("/api/inventory");
      if (!res.ok) return;
      const items = await res.json();
      const headers = [
        "ID",
        "Name",
        "Category",
        "Unit",
        "CostPrice(USD)",
        "SellingPrice(USD)",
        "CurrentStock",
        "MinStockLevel",
        "Supplier",
      ];
      const rows = items.map((i: any) => [
        i.id,
        `"${(i.name || "").replace(/"/g, '""')}"`,
        i.category,
        i.unit,
        i.costPrice,
        i.sellingPrice,
        i.currentStock,
        i.minStockLevel,
        `"${(i.supplier || "").replace(/"/g, '""')}"`,
      ]);
      const csv =
        "data:text/csv;charset=utf-8," +
        [headers.join(","), ...rows.map((r: any[]) => r.join(","))].join("\n");
      const link = document.createElement("a");
      link.setAttribute("href", encodeURI(csv));
      link.setAttribute("download", "kota-nation-inventory.csv");
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      showToast("Inventory exported to CSV");
    } catch {
      // ignore
    }
  };

  const cardPctNum = Math.max(0, parseFloat(cardSurchargeInput) || 0);
  const ecocashPctNum = Math.max(0, parseFloat(ecocashSurchargeInput) || 0);
  const taxPctNum = Math.max(0, Math.min(100, parseFloat(taxRateInput) || 0));

  return (
    <div className="h-full min-h-0 w-full flex flex-col gap-3 overflow-hidden transition-all duration-300 ease-in-out">
      {toastMsg && (
        <div
          className={`fixed top-4 right-4 z-50 flex items-center gap-2 px-3.5 py-2.5 rounded-xl shadow-xl border text-xs font-bold ${
            toastMsg.type === "error"
              ? "bg-red-950/95 text-red-200 border-red-700"
              : "bg-emerald-950/95 text-emerald-200 border-emerald-700"
          }`}
        >
          {toastMsg.type === "error" ? (
            <AlertCircle className="w-4 h-4 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          )}
          <span>{toastMsg.text}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div>
          <h2 className="text-base font-extrabold text-slate-900 dark:text-white tracking-tight">
            Settings
          </h2>
          <p className="text-[11px] text-slate-500 dark:text-zinc-400">
            Tax rate, payment charges, permanent printer pairing, offline sync, and receipt branding
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={downloadingManual}
            onClick={async () => {
              setDownloadingManual(true);
              try {
                const file = await downloadUserManualPdf();
                showToast(`Downloaded ${file}`);
              } catch {
                showToast("Could not generate User Manual PDF", "error");
              } finally {
                setDownloadingManual(false);
              }
            }}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 hover:border-red-500/60 text-slate-800 dark:text-zinc-100 text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-60"
          >
            <BookOpen className="w-3.5 h-3.5 text-red-600" />
            <span>{downloadingManual ? "Generating PDF..." : "User Manual (PDF)"}</span>
          </button>
          <button
            type="button"
            onClick={() => setShowHardwareSetupModal(true)}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 hover:border-orange-500/60 text-slate-800 dark:text-zinc-100 text-xs font-bold cursor-pointer whitespace-nowrap"
          >
            <Wrench className="w-3.5 h-3.5 text-orange-500" />
            <span>Offline Hardware Setup</span>
          </button>
          <PWAInstallButton />
        </div>
      </div>

      {/* Scrollable Settings Body */}
      <div className="flex-1 min-h-0 overflow-y-auto pr-0.5 space-y-3.5 transition-all duration-300">
      {/* Cloud Sync & Permanent Printer Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 transition-all duration-300">
        {/* Cloud Data Sync Card */}
        <div className="bg-white dark:bg-[#121214] rounded-xl border border-slate-200 dark:border-zinc-800/80 p-3.5 shadow-xs space-y-2.5 transition-all duration-200">
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-zinc-800 pb-2">
            <div className="flex items-center gap-2">
              <RefreshCw className="w-4 h-4 text-orange-500" />
              <h3 className="text-xs font-extrabold text-slate-900 dark:text-white">
                Data &amp; Offline Sync
              </h3>
            </div>
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-bold ${
                isOnline
                  ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                  : "bg-red-500/15 text-red-600 dark:text-red-400"
              }`}
            >
              {isOnline ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
              {isOnline ? "Online" : "Offline"}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <div className="p-2 rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800">
              <p className="text-[10px] font-bold uppercase text-slate-400">Pending Queue</p>
              <p className="text-sm font-extrabold font-mono text-slate-900 dark:text-white mt-0.5">
                {pendingOfflineCount} order{pendingOfflineCount === 1 ? "" : "s"}
              </p>
            </div>
            <div className="p-2 rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800">
              <p className="text-[10px] font-bold uppercase text-slate-400">Last Synced</p>
              <p className="text-[11px] font-bold font-mono text-slate-700 dark:text-zinc-300 mt-1 truncate">
                {lastSyncedAt ? new Date(lastSyncedAt).toLocaleTimeString() : "Not yet synced"}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleSyncNow}
              disabled={isSyncing}
              className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-gradient-to-r from-[#DC2626] to-[#EA580C] hover:from-[#B91C1C] hover:to-[#C2410C] text-white text-xs font-extrabold shadow-xs cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? "animate-spin" : ""}`} />
              <span>{isSyncing ? "Syncing..." : "Sync Offline Sales & Data"}</span>
              {pendingOfflineCount > 0 && (
                <span className="px-1.5 py-0.5 rounded bg-black/30 text-[10px] font-mono">
                  {pendingOfflineCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={handleExportInventory}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-800 dark:text-zinc-200 text-xs font-bold cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-red-600" />
              <span>CSV</span>
            </button>
          </div>
        </div>

        {/* Permanent Printer Pairing Card */}
        <div className="bg-white dark:bg-[#121214] rounded-xl border border-slate-200 dark:border-zinc-800/80 p-3.5 shadow-xs space-y-2.5">
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-zinc-800 pb-2">
            <div className="flex items-center gap-2">
              <Printer className="w-4 h-4 text-emerald-500" />
              <h3 className="text-xs font-extrabold text-slate-900 dark:text-white">
                Permanent Printer Pairing
              </h3>
            </div>
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-bold ${
                printerConnected
                  ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                  : pairedPrinter
                    ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                    : "bg-slate-200 dark:bg-zinc-800 text-slate-500 dark:text-zinc-400"
              }`}
            >
              <Bluetooth className="w-3 h-3" />
              {printerConnected ? "Connected" : pairedPrinter ? "Paired" : "Not Paired"}
            </span>
          </div>

          <div className="p-2 rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                {pairedPrinter ? pairedPrinter.name : "No Bluetooth printer paired"}
              </p>
              <p className="text-[10px] text-slate-500 dark:text-zinc-400">
                {pairedPrinter
                  ? quickPrintEnabled
                    ? "Saved permanently — auto-prints receipts immediately after checkout"
                    : "Saved permanently — tap Print Receipt or enable Quick Print below"
                  : "Pair once here for wireless 58mm thermal receipt printing"}
              </p>
            </div>
            {pairedPrinter && (
              <button
                type="button"
                onClick={handleForgetPrinter}
                title="Forget Paired Printer"
                className="p-1.5 rounded-md text-red-500 hover:bg-red-500/10 cursor-pointer shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Global Quick Print Toggle */}
          <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 flex items-center justify-between gap-3">
            <div className="flex items-start gap-2 min-w-0">
              <div
                className={`mt-0.5 p-1.5 rounded-md shrink-0 ${
                  quickPrintEnabled
                    ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                    : "bg-slate-200/80 dark:bg-zinc-800 text-slate-500 dark:text-zinc-400"
                }`}
              >
                <Zap className="w-3.5 h-3.5" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <p className="text-xs font-extrabold text-slate-900 dark:text-white">
                    Quick Print
                  </p>
                  <span
                    className={`px-1.5 py-0.5 rounded text-[9px] font-mono font-bold uppercase ${
                      quickPrintEnabled
                        ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                        : "bg-slate-200 dark:bg-zinc-800 text-slate-500 dark:text-zinc-400"
                    }`}
                  >
                    {quickPrintEnabled ? "ON" : "OFF"}
                  </span>
                </div>
                <p className="text-[10px] text-slate-500 dark:text-zinc-400 leading-snug">
                  Automatically print thermal receipt immediately after every completed sale
                </p>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={quickPrintEnabled}
              aria-label="Toggle Quick Print automatic receipt printing"
              disabled={savingQuickPrint}
              onClick={handleToggleQuickPrint}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-60 ${
                quickPrintEnabled
                  ? "bg-gradient-to-r from-[#DC2626] to-[#EA580C]"
                  : "bg-slate-300 dark:bg-zinc-700"
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform ${
                  quickPrintEnabled ? "translate-x-6" : "translate-x-1"
                }`}
              />
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={handlePairPrinter}
              disabled={pairingPrinter}
              className="flex-auto flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg bg-slate-900 dark:bg-zinc-800 hover:bg-slate-800 text-white text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
            >
              <Bluetooth className="w-3.5 h-3.5 text-orange-400 shrink-0" />
              <span>{pairedPrinter ? "Change Printer" : "Pair Printer"}</span>
            </button>

            {pairedPrinter && !printerConnected && (
              <button
                type="button"
                onClick={handleReconnectPrinter}
                disabled={pairingPrinter}
                className="flex-auto flex items-center justify-center px-2.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
              >
                Reconnect
              </button>
            )}

            <button
              type="button"
              onClick={handleTestPrint58mm}
              className="flex-auto flex items-center justify-center gap-1 px-2.5 py-2 rounded-lg bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-800 dark:text-zinc-200 text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5 text-red-600 shrink-0" />
              <span>Test Print</span>
            </button>

            <button
              type="button"
              onClick={() => setShowHardwareSetupModal(true)}
              className="flex-auto flex items-center justify-center gap-1 px-2.5 py-2 rounded-lg bg-orange-500/10 border border-orange-500/30 text-orange-700 dark:text-orange-300 hover:bg-orange-500/15 text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Wrench className="w-3.5 h-3.5 shrink-0" />
              <span>Setup &amp; Diagnostics</span>
            </button>
          </div>
        </div>
      </div>

      <form onSubmit={handleSaveSettings} className="space-y-3.5">
        {/* Tax (VAT/GST), Card & EcoCash Percentage Surcharge + Exchange Rate */}
        <div
          className={`grid grid-cols-1 md:grid-cols-2 ${
            isSidebarCollapsed ? "lg:grid-cols-3" : "xl:grid-cols-3"
          } gap-3 transition-all duration-300`}
        >
          {/* Adjustable Tax (VAT / GST) Card */}
          <div className="bg-white dark:bg-[#121214] rounded-xl border border-slate-200 dark:border-zinc-800/80 p-3.5 shadow-xs space-y-2.5 flex flex-col justify-between">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2 border-b border-slate-200 dark:border-zinc-800 pb-2">
                <div className="flex items-center gap-2">
                  <Receipt className="w-4 h-4 text-red-600" />
                  <h3 className="text-xs font-extrabold text-slate-900 dark:text-white">
                    Sales Tax (VAT / GST)
                  </h3>
                </div>
                <div className="flex items-center gap-1.5">
                  <span
                    className={`px-1.5 py-0.5 rounded text-[9px] font-mono font-bold uppercase ${
                      taxEnabled
                        ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                        : "bg-slate-200 dark:bg-zinc-800 text-slate-500 dark:text-zinc-400"
                    }`}
                  >
                    {taxEnabled ? "ON" : "OFF"}
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={taxEnabled}
                    aria-label="Enable or disable sales tax at POS checkout"
                    disabled={savingTaxToggle}
                    onClick={handleToggleTaxEnabled}
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-60 ${
                      taxEnabled
                        ? "bg-gradient-to-r from-[#DC2626] to-[#EA580C]"
                        : "bg-slate-300 dark:bg-zinc-700"
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-sm transition-transform ${
                        taxEnabled ? "translate-x-4.5" : "translate-x-1"
                      }`}
                    />
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300 mb-1">
                  Tax Percentage (%)
                </label>
                <div className="relative">
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.5"
                    placeholder="e.g. 15"
                    value={taxRateInput}
                    onChange={(e) => setTaxRateInput(e.target.value)}
                    className="w-full px-2.5 pr-7 py-1.5 text-xs font-mono font-bold bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white"
                  />
                  <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs font-mono font-bold text-slate-400">
                    %
                  </span>
                </div>
              </div>
            </div>

            <p className="text-[10px] font-mono text-slate-500 dark:text-zinc-400 bg-slate-50 dark:bg-zinc-900/80 px-2.5 py-1.5 rounded-lg border border-slate-200/80 dark:border-zinc-800">
              {taxEnabled && taxPctNum > 0
                ? `Auto-applied on $10.00: Tax $${(10 * (taxPctNum / 100)).toFixed(2)} · Total $${(10 * (1 + taxPctNum / 100)).toFixed(2)}`
                : "Tax disabled — POS checkout adds $0.00 tax"}
            </p>
          </div>

          <div className="bg-white dark:bg-[#121214] rounded-xl border border-slate-200 dark:border-zinc-800/80 p-3.5 shadow-xs space-y-2.5 flex flex-col justify-between">
            <div className="space-y-2.5">
              <div className="flex items-center gap-2 border-b border-slate-200 dark:border-zinc-800 pb-2">
                <Percent className="w-4 h-4 text-red-600" />
                <h3 className="text-xs font-extrabold text-slate-900 dark:text-white">
                  Card &amp; EcoCash Charges
                </h3>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300 mb-1">
                    Card Charge (%)
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.5"
                    placeholder="e.g. 10"
                    value={cardSurchargeInput}
                    onChange={(e) => setCardSurchargeInput(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs font-mono font-bold bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300 mb-1">
                    EcoCash Charge (%)
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.5"
                    placeholder="e.g. 10"
                    value={ecocashSurchargeInput}
                    onChange={(e) => setEcocashSurchargeInput(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs font-mono font-bold bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white"
                  />
                </div>
              </div>
            </div>

            <p className="text-[10px] font-mono text-slate-500 dark:text-zinc-400 bg-slate-50 dark:bg-zinc-900/80 px-2.5 py-1.5 rounded-lg border border-slate-200/80 dark:border-zinc-800">
              On $10.00: Card = ${(10 * (1 + cardPctNum / 100)).toFixed(2)} · EcoCash = $
              {(10 * (1 + ecocashPctNum / 100)).toFixed(2)}
            </p>
          </div>

          <div
            className={`bg-white dark:bg-[#121214] rounded-xl border border-slate-200 dark:border-zinc-800/80 p-3.5 shadow-xs space-y-2.5 flex flex-col justify-between ${
              isSidebarCollapsed ? "md:col-span-2 lg:col-span-1" : "md:col-span-2 xl:col-span-1"
            }`}
          >
            <div className="space-y-2.5">
              <div className="flex items-center gap-2 border-b border-slate-200 dark:border-zinc-800 pb-2">
                <Coins className="w-4 h-4 text-orange-500" />
                <h3 className="text-xs font-extrabold text-slate-900 dark:text-white">
                  Exchange Rate (USD &rarr; ZAR)
                </h3>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300 mb-1">
                  1.00 USD equals (ZAR)
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={rateInput}
                  onChange={(e) => setRateInput(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs font-mono font-bold bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white"
                />
              </div>
            </div>
            <p className="text-[10px] text-slate-500 dark:text-zinc-400">
              Applies instantly when toggling USD ($) / ZAR (R) on the left panel.
            </p>
          </div>
        </div>

        {/* Receipt & Store Details + Active Brand Logos (Dynamic Side-by-Side on Wide Screens / Collapsed Sidebar) */}
        <div
          className={`grid grid-cols-1 ${
            isSidebarCollapsed ? "lg:grid-cols-2" : "xl:grid-cols-2"
          } gap-3 transition-all duration-300`}
        >
        <div className="bg-white dark:bg-[#121214] rounded-xl border border-slate-200 dark:border-zinc-800/80 p-3.5 shadow-xs space-y-2.5 transition-all duration-200">
          <div className="flex items-center gap-2 border-b border-slate-200 dark:border-zinc-800 pb-2">
            <Receipt className="w-4 h-4 text-red-600" />
            <h3 className="text-xs font-extrabold text-slate-900 dark:text-white">
              Receipt &amp; Store Details
            </h3>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300 mb-1">
                Business Name
              </label>
              <input
                type="text"
                value={storeName}
                onChange={(e) => setStoreName(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs font-bold bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300 mb-1">
                Tagline
              </label>
              <input
                type="text"
                value={storeTagline}
                onChange={(e) => setStoreTagline(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300 mb-1">
                Receipt Footer Message
              </label>
              <input
                type="text"
                value={receiptFooter}
                onChange={(e) => setReceiptFooter(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white"
              />
            </div>
          </div>
        </div>

        {/* Configured Logos Verification */}
        <div className="bg-white dark:bg-[#121214] rounded-xl border border-slate-200 dark:border-zinc-800/80 p-3.5 shadow-xs space-y-2.5 transition-all duration-200 flex flex-col justify-between">
          <div className="flex items-center gap-2 border-b border-slate-200 dark:border-zinc-800 pb-2">
            <ImageIcon className="w-4 h-4 text-red-600" />
            <h3 className="text-xs font-extrabold text-slate-900 dark:text-white">
              Active Brand Logos
            </h3>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 flex-1 items-center">
            <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 flex items-center gap-3">
              <img
                src="/KOTA.png"
                alt="Kota Nation System Logo"
                className="w-12 h-12 rounded-lg object-contain bg-[#0B0B0C] p-1 border border-zinc-700 shrink-0"
              />
              <div className="min-w-0">
                <p className="text-xs font-bold text-slate-900 dark:text-white">
                  System Logo (/KOTA.png)
                </p>
                <p className="text-[10px] text-slate-500 dark:text-zinc-400">
                  Login screen, left panel &amp; app icon
                </p>
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 flex items-center gap-3">
              <img
                src="/NATION.png"
                alt="Kota Nation Receipt Logo"
                className="w-20 h-12 rounded-lg object-contain bg-white p-1 border border-slate-300 shrink-0"
              />
              <div className="min-w-0">
                <p className="text-xs font-bold text-slate-900 dark:text-white">
                  Receipt Logo (/NATION.png)
                </p>
                <p className="text-[10px] text-slate-500 dark:text-zinc-400">
                  POS thermal receipts &amp; ESC/POS headers
                </p>
              </div>
            </div>
          </div>
        </div>
        </div>

        <div className="flex justify-end pb-1">
          <button
            type="submit"
            className="flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#DC2626] to-[#EA580C] hover:from-[#B91C1C] hover:to-[#C2410C] text-white text-xs font-extrabold shadow-md cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>Save Settings</span>
          </button>
        </div>
      </form>
      </div>

      <OfflineHardwareSetupModal
        isOpen={showHardwareSetupModal}
        onClose={() => setShowHardwareSetupModal(false)}
        storeName={storeName}
        onPrinterUpdated={() => {
          setPrinterConnected(bluetoothPrinter.isConnected());
          setPairedPrinter(bluetoothPrinter.getPairedPrinter());
        }}
        onTestPrintFallback={handleTestPrint58mm}
      />
    </div>
  );
}
