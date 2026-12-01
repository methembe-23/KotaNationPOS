import React, { useState, useEffect, useMemo } from "react";
import {
  Package,
  Plus,
  Search,
  AlertTriangle,
  CupSoda,
  Cookie,
  Utensils,
  History,
  Trash2,
  Edit3,
  ArrowDownCircle,
  ArrowUpCircle,
  X,
  CheckCircle2,
  Truck,
  Printer,
  FileText,
  Download,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import { useAuth } from "./AuthContext";
import { useCurrency } from "../App";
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
import { safeStorage } from "../lib/safeStorage";
import {
  subscribeInventoryItems,
  subscribeStockMovements,
} from "../lib/firestoreApi";
import { auth } from "../lib/firebase";

interface InventoryItem {
  id: number;
  name: string;
  category: string; // 'RAW_STOCK' | 'DRINK' | 'SNACK' | 'MEAL'
  subCategory?: string;
  unit: string;
  costPrice: number;
  sellingPrice: number;
  currentStock: number;
  minStockLevel: number;
  supplier?: string;
  description?: string;
}

interface StockMovement {
  id: number;
  itemId: number;
  itemName: string;
  itemUnit: string;
  movementType: string;
  quantity: number;
  reason: string;
  timestamp: string;
}

export default function InventoryManager() {
  const [items, setItems] = useState<InventoryItem[]>(() => {
    try {
      const cached = safeStorage.getItem("pos_inventory_cache");
      const parsed = cached ? JSON.parse(cached) : null;
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [activeTab, setActiveTab] = useState<
    "RAW_STOCK" | "DRINK" | "SNACK" | "MEAL" | "MOVEMENTS"
  >("RAW_STOCK");
  const [search, setSearch] = useState("");
  const [lowStockExpanded, setLowStockExpanded] = useState(true);
  const [toastMsg, setToastMsg] = useState<{ text: string; type: "success" | "error" } | null>(
    null
  );

  const [showItemModal, setShowItemModal] = useState(false);
  const [editingItem, setEditingItem] = useState<InventoryItem | null>(null);
  const [itemPriceCurrency, setItemPriceCurrency] = useState<"USD" | "ZAR">("USD");
  const [itemForm, setItemForm] = useState({
    name: "",
    category: "RAW_STOCK",
    subCategory: "Produce",
    unit: "kg",
    costPrice: "",
    sellingPrice: "0",
    currentStock: "",
    minStockLevel: "5",
    supplier: "",
    description: "",
  });

  const [usageModalItem, setUsageModalItem] = useState<InventoryItem | null>(null);
  const [usageForm, setUsageForm] = useState({
    movementType: "USAGE" as "USAGE" | "WASTAGE",
    quantity: "",
    reason: "Daily Kitchen Prep Usage",
  });

  const [restockModalItem, setRestockModalItem] = useState<InventoryItem | null>(null);
  const [restockPriceCurrency, setRestockPriceCurrency] = useState<"USD" | "ZAR">("USD");
  const [restockForm, setRestockForm] = useState({
    quantity: "",
    costPrice: "",
    supplier: "",
    invoiceNumber: "",
    logAsExpense: true,
    reason: "Supplier Restock Delivery",
  });

  const { fetchWithAuth, token } = useAuth();
  const { formatCurrency, zarRate, currency } = useCurrency();
  const safeZarRate = zarRate > 0 ? zarRate : 18.5;

  const showToast = (text: string, type: "success" | "error" = "success") => {
    setToastMsg({ text, type });
    setTimeout(() => setToastMsg(null), 3000);
  };

  useEffect(() => {
    getCacheItem<StockMovement[]>("stock_movements")
      .then((cached) => {
        if (Array.isArray(cached) && cached.length > 0) {
          setMovements((prev) => (prev.length === 0 ? cached : prev));
        }
      })
      .catch(() => {});

    let unsubInv: (() => void) | null = null;
    let unsubMov: (() => void) | null = null;
    if (auth.currentUser) {
      unsubInv = subscribeInventoryItems((liveItems) => {
        persistLocalInventory(liveItems);
      });
      unsubMov = subscribeStockMovements((liveMovs) => {
        setMovements(liveMovs);
        setCacheItem("stock_movements", liveMovs).catch(() => {});
      });
    } else {
      fetchInventory();
      fetchMovements();
    }

    const onSynced = (evt: Event) => {
      const detail = evt instanceof CustomEvent ? evt.detail : null;
      if (detail && Array.isArray(detail.refreshedCaches)) {
        if (detail.refreshedCaches.includes("inventory")) {
          const cachedLs = safeStorage.getItem("pos_inventory_cache");
          if (cachedLs) {
            try {
              const parsed = JSON.parse(cachedLs);
              if (Array.isArray(parsed)) setItems(parsed);
            } catch {
              // ignore
            }
          }
        }
        if (detail.refreshedCaches.includes("movements")) {
          getCacheItem<StockMovement[]>("stock_movements")
            .then((cached) => {
              if (Array.isArray(cached)) setMovements(cached);
            })
            .catch(() => {});
        }
        return;
      }
      if (!auth.currentUser) {
        fetchInventory();
        fetchMovements();
      }
    };
    window.addEventListener("kota-data-synced", onSynced);
    return () => {
      if (unsubInv) unsubInv();
      if (unsubMov) unsubMov();
      window.removeEventListener("kota-data-synced", onSynced);
    };
  }, [token]);

  const persistLocalInventory = (nextItems: InventoryItem[]) => {
    setItems(nextItems);
    safeStorage.setItem("pos_inventory_cache", JSON.stringify(nextItems));
    setCacheItem("inventory", nextItems).catch(() => {});
  };

  const fetchInventory = async () => {
    try {
      const res = await fetchWithAuth("/api/inventory");
      if (res.ok) {
        const data = await res.json();
        persistLocalInventory(data);
        return;
      }
    } catch {
      // Offline — load from local cache
    }
    const cachedIdb = await getCacheItem<InventoryItem[]>("inventory");
    if (Array.isArray(cachedIdb) && cachedIdb.length > 0) {
      setItems(cachedIdb);
      return;
    }
    const cachedLs = safeStorage.getItem("pos_inventory_cache");
    if (cachedLs) {
      try {
        setItems(JSON.parse(cachedLs));
        return;
      } catch {
        // ignore
      }
    }
  };

  const fetchMovements = async () => {
    try {
      const res = await fetchWithAuth("/api/stock-movements");
      if (res.ok) {
        const data = await res.json();
        setMovements(data);
        setCacheItem("stock_movements", data).catch(() => {});
        return;
      }
    } catch {
      // Offline — load from local cache
    }
    const cachedMovements = await getCacheItem<StockMovement[]>("stock_movements");
    if (Array.isArray(cachedMovements)) {
      setMovements(cachedMovements);
    }
  };

  const openAddModal = (defaultCat: "RAW_STOCK" | "DRINK" | "SNACK" | "MEAL") => {
    setEditingItem(null);
    // Default snacks to ZAR (Rands) if app is in ZAR or for convenience with sub-$1 sweets
    setItemPriceCurrency(defaultCat === "SNACK" ? "ZAR" : currency);
    setItemForm({
      name: "",
      category: defaultCat,
      subCategory:
        defaultCat === "RAW_STOCK"
          ? "Produce"
          : defaultCat === "DRINK"
            ? "Drinks"
            : defaultCat === "SNACK"
              ? "Snacks"
              : "Meals",
      unit:
        defaultCat === "RAW_STOCK"
          ? "kg"
          : defaultCat === "DRINK"
            ? "bottle"
            : defaultCat === "SNACK"
              ? "pack"
              : "portion",
      costPrice: "",
      sellingPrice: defaultCat === "RAW_STOCK" ? "0" : "",
      currentStock: defaultCat === "MEAL" ? "999" : "0",
      minStockLevel: defaultCat === "MEAL" ? "0" : "10",
      supplier: "",
      description: "",
    });
    setShowItemModal(true);
  };

  const openEditModal = (item: InventoryItem) => {
    setEditingItem(item);
    const startCur = item.category === "SNACK" && item.sellingPrice < 1 ? "ZAR" : currency;
    setItemPriceCurrency(startCur);
    const toDisplayPrice = (usdVal: number) =>
      startCur === "ZAR" ? (usdVal * safeZarRate).toFixed(2) : String(usdVal);
    setItemForm({
      name: item.name,
      category: item.category,
      subCategory: item.subCategory || "",
      unit: item.unit,
      costPrice: toDisplayPrice(item.costPrice),
      sellingPrice: toDisplayPrice(item.sellingPrice || 0),
      currentStock: String(item.currentStock),
      minStockLevel: String(item.minStockLevel),
      supplier: item.supplier || "",
      description: item.description || "",
    });
    setShowItemModal(true);
  };

  const handleToggleItemCurrency = (nextCur: "USD" | "ZAR") => {
    if (nextCur === itemPriceCurrency) return;
    const convertStr = (raw: string) => {
      const n = parseFloat(raw);
      if (Number.isNaN(n)) return raw;
      if (nextCur === "ZAR") {
        return (n * safeZarRate).toFixed(2);
      }
      return (n / safeZarRate).toFixed(4);
    };
    setItemForm((prev) => ({
      ...prev,
      costPrice: prev.costPrice ? convertStr(prev.costPrice) : "",
      sellingPrice: prev.sellingPrice ? convertStr(prev.sellingPrice) : "",
    }));
    setItemPriceCurrency(nextCur);
  };

  const handleToggleRestockCurrency = (nextCur: "USD" | "ZAR") => {
    if (nextCur === restockPriceCurrency) return;
    const n = parseFloat(restockForm.costPrice);
    if (!Number.isNaN(n)) {
      const converted =
        nextCur === "ZAR" ? (n * safeZarRate).toFixed(2) : (n / safeZarRate).toFixed(4);
      setRestockForm((prev) => ({ ...prev, costPrice: converted }));
    }
    setRestockPriceCurrency(nextCur);
  };

  const handleSaveItem = async (e: React.FormEvent) => {
    e.preventDefault();
    const rawCost = parseFloat(itemForm.costPrice) || 0;
    const rawSell = parseFloat(itemForm.sellingPrice) || 0;
    const costUsd =
      itemPriceCurrency === "ZAR" ? Number((rawCost / safeZarRate).toFixed(4)) : rawCost;
    const sellUsd =
      itemForm.category === "RAW_STOCK"
        ? 0
        : itemPriceCurrency === "ZAR"
          ? Number((rawSell / safeZarRate).toFixed(4))
          : rawSell;

    const payload = {
      name: itemForm.name.trim(),
      category: itemForm.category,
      subCategory: itemForm.subCategory.trim(),
      unit: itemForm.unit.trim(),
      costPrice: costUsd,
      sellingPrice: sellUsd,
      currentStock:
        itemForm.category === "MEAL" ? 999 : parseFloat(itemForm.currentStock) || 0,
      minStockLevel:
        itemForm.category === "MEAL" ? 0 : parseFloat(itemForm.minStockLevel) || 0,
      supplier: itemForm.supplier.trim(),
      description: itemForm.description.trim(),
    };

    try {
      const url = editingItem ? `/api/inventory/${editingItem.id}` : "/api/inventory";
      const method = editingItem ? "PUT" : "POST";
      const res = await fetchWithAuth(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (res.ok) {
        showToast(editingItem ? `Updated ${payload.name}` : `Added ${payload.name}`);
        setShowItemModal(false);
        fetchInventory();
      } else {
        const err = await res.json();
        showToast(err.error || "Failed to save item", "error");
      }
    } catch {
      // Queue offline & update local cache immediately
      const url = editingItem ? `/api/inventory/${editingItem.id}` : "/api/inventory";
      const method = editingItem ? "PUT" : "POST";
      await queueOfflineMutation({
        method,
        url,
        body: payload,
        description: editingItem ? `Update ${payload.name}` : `Add ${payload.name}`,
      });
      const nextItems = editingItem
        ? items.map((i) => (i.id === editingItem.id ? { ...i, ...payload } : i))
        : [...items, { id: -Date.now(), ...payload }];
      persistLocalInventory(nextItems);
      setShowItemModal(false);
      showToast("Saved offline — will auto-sync when online");
    }
  };

  const handleDeleteItem = async (item: InventoryItem) => {
    try {
      const res = await fetchWithAuth(`/api/inventory/${item.id}`, { method: "DELETE" });
      if (res.ok) {
        showToast(`Deleted ${item.name}`);
        fetchInventory();
      } else {
        const err = await res.json();
        showToast(err.error || "Cannot delete item linked to sales history", "error");
      }
    } catch {
      if (item.id > 0) {
        await queueOfflineMutation({
          method: "DELETE",
          url: `/api/inventory/${item.id}`,
          description: `Delete ${item.name}`,
        });
      }
      persistLocalInventory(items.filter((i) => i.id !== item.id));
      showToast("Deleted offline — will auto-sync when online");
    }
  };

  const handleLogUsage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!usageModalItem) return;

    const qty = parseFloat(usageForm.quantity);
    if (!qty || qty <= 0) {
      showToast("Enter a valid quantity to deduct", "error");
      return;
    }

    const body = {
      quantity: qty,
      movementType: usageForm.movementType,
      reason: usageForm.reason,
    };

    try {
      const res = await fetchWithAuth(`/api/inventory/${usageModalItem.id}/usage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.ok) {
        showToast(`Logged ${qty} ${usageModalItem.unit} for ${usageModalItem.name}`);
        setUsageModalItem(null);
        fetchInventory();
        fetchMovements();
      } else {
        const err = await res.json();
        showToast(err.error || "Failed to log usage", "error");
      }
    } catch {
      await queueOfflineMutation({
        method: "POST",
        url: `/api/inventory/${usageModalItem.id}/usage`,
        body,
        description: `Usage -${qty} ${usageModalItem.name}`,
      });
      const nextItems = items.map((i) =>
        i.id === usageModalItem.id
          ? { ...i, currentStock: Math.max(0, Number((i.currentStock - qty).toFixed(2))) }
          : i
      );
      persistLocalInventory(nextItems);
      setUsageModalItem(null);
      showToast("Usage queued offline — will auto-sync when online");
    }
  };

  const handleRestock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!restockModalItem) return;

    const qty = parseFloat(restockForm.quantity);
    if (!qty || qty <= 0) {
      showToast("Enter a valid quantity to restock", "error");
      return;
    }

    const enteredCost = parseFloat(restockForm.costPrice);
    const resolvedCostUsd = !Number.isNaN(enteredCost)
      ? restockPriceCurrency === "ZAR"
        ? Number((enteredCost / safeZarRate).toFixed(4))
        : enteredCost
      : restockModalItem.costPrice;

    const body = {
      quantity: qty,
      costPrice: resolvedCostUsd,
      supplier: restockForm.supplier || restockModalItem.supplier,
      invoiceNumber: restockForm.invoiceNumber,
      logAsExpense: restockForm.logAsExpense,
      reason: restockForm.reason,
    };

    try {
      const res = await fetchWithAuth(`/api/inventory/${restockModalItem.id}/add-stock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      if (res.ok) {
        showToast(`Restocked +${qty} ${restockModalItem.unit} of ${restockModalItem.name}`);
        setRestockModalItem(null);
        fetchInventory();
        fetchMovements();
      } else {
        const err = await res.json();
        showToast(err.error || "Failed to restock item", "error");
      }
    } catch {
      await queueOfflineMutation({
        method: "POST",
        url: `/api/inventory/${restockModalItem.id}/add-stock`,
        body,
        description: `Restock +${qty} ${restockModalItem.name}`,
      });
      const nextItems = items.map((i) =>
        i.id === restockModalItem.id
          ? {
              ...i,
              currentStock: Number((i.currentStock + qty).toFixed(2)),
              costPrice: body.costPrice,
              supplier: body.supplier,
            }
          : i
      );
      persistLocalInventory(nextItems);
      setRestockModalItem(null);
      showToast("Restock queued offline — will auto-sync when online");
    }
  };

  const {
    rawStockItems,
    drinkItems,
    snackItems,
    mealItems,
    lowRawCount,
    lowDrinkCount,
    lowSnackCount,
    totalDrinkUnits,
    totalSnackUnits,
    lowStockItems,
    outOfStockCount,
  } = useMemo(() => {
    const raw: InventoryItem[] = [];
    const drinks: InventoryItem[] = [];
    const snacks: InventoryItem[] = [];
    const meals: InventoryItem[] = [];
    let lowRaw = 0;
    let lowDrink = 0;
    let lowSnack = 0;
    let drinkUnits = 0;
    let snackUnits = 0;
    const lowAll: InventoryItem[] = [];

    for (const item of items) {
      if (item.category === "RAW_STOCK") {
        raw.push(item);
        if (item.currentStock <= item.minStockLevel) {
          lowRaw++;
          lowAll.push(item);
        }
      } else if (item.category === "DRINK") {
        drinks.push(item);
        drinkUnits += item.currentStock;
        if (item.currentStock <= item.minStockLevel) {
          lowDrink++;
          lowAll.push(item);
        }
      } else if (item.category === "SNACK") {
        snacks.push(item);
        snackUnits += item.currentStock;
        if (item.currentStock <= item.minStockLevel) {
          lowSnack++;
          lowAll.push(item);
        }
      } else if (item.category === "MEAL") {
        meals.push(item);
      }
    }

    lowAll.sort((a, b) => {
      const aOut = a.currentStock <= 0 ? 0 : 1;
      const bOut = b.currentStock <= 0 ? 0 : 1;
      if (aOut !== bOut) return aOut - bOut;
      const aRatio = a.minStockLevel > 0 ? a.currentStock / a.minStockLevel : 0;
      const bRatio = b.minStockLevel > 0 ? b.currentStock / b.minStockLevel : 0;
      return aRatio - bRatio;
    });

    const outCount = lowAll.filter((i) => i.currentStock <= 0).length;

    return {
      rawStockItems: raw,
      drinkItems: drinks,
      snackItems: snacks,
      mealItems: meals,
      lowRawCount: lowRaw,
      lowDrinkCount: lowDrink,
      lowSnackCount: lowSnack,
      totalDrinkUnits: drinkUnits,
      totalSnackUnits: snackUnits,
      lowStockItems: lowAll,
      outOfStockCount: outCount,
    };
  }, [items]);

  const openQuickRestock = (item: InventoryItem) => {
    const suggestedQty = Math.max(
      1,
      Math.ceil(Math.max(item.minStockLevel * 2, item.minStockLevel + 5) - item.currentStock)
    );
    const startCur = item.category === "SNACK" && item.costPrice < 1 ? "ZAR" : currency;
    setRestockPriceCurrency(startCur);
    setRestockModalItem(item);
    setRestockForm({
      quantity: String(suggestedQty),
      costPrice:
        startCur === "ZAR" ? (item.costPrice * safeZarRate).toFixed(2) : String(item.costPrice),
      supplier: item.supplier || "",
      invoiceNumber: `INV-${Math.floor(1000 + Math.random() * 9000)}`,
      logAsExpense: true,
      reason: "Low Stock Replenishment",
    });
  };

  const displayedItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((i) => {
      if (i.category !== activeTab) return false;
      if (q === "") return true;
      return (
        i.name.toLowerCase().includes(q) ||
        (i.supplier || "").toLowerCase().includes(q)
      );
    });
  }, [items, activeTab, search]);

  const buildReportConfig = () => {
    const today = new Date().toISOString().split("T")[0];
    if (activeTab === "MOVEMENTS") {
      return {
        title: "Stock Usage & Movement Log",
        subtitle: `${movements.length} Entries`,
        filename: `kota-nation-stock-movements-${today}`,
        headers: ["Date", "Item", "Type", "Quantity", "Reason"],
        rows: movements.map((m) => [
          new Date(m.timestamp).toLocaleString(),
          m.itemName,
          m.movementType,
          `${m.quantity > 0 ? `+${m.quantity}` : m.quantity} ${m.itemUnit}`,
          m.reason,
        ]),
      };
    }

    const tabTitle =
      activeTab === "RAW_STOCK"
        ? "Raw / Cooking Stock Report"
        : activeTab === "DRINK"
          ? "Retail Drinks Inventory Report"
          : activeTab === "SNACK"
            ? "Retail Snacks & Sweets Inventory Report"
            : "Meals Menu Report";

    return {
      title: tabTitle,
      subtitle: `${displayedItems.length} Items`,
      filename: `kota-nation-inventory-${activeTab.toLowerCase()}-${today}`,
      summary: [
        { label: "Raw Stock", value: `${rawStockItems.length} items (${lowRawCount} low)` },
        { label: "Drinks Stock", value: `${totalDrinkUnits} units (${lowDrinkCount} low)` },
        { label: "Snacks Stock", value: `${totalSnackUnits} units (${lowSnackCount} low)` },
        { label: "Meals Menu", value: `${mealItems.length} active` },
      ],
      headers: ["Item", "Category", "Supplier", "Cost", "Price", "Stock", "Unit"],
      rows: displayedItems.map((i) => [
        i.name,
        i.category,
        i.supplier || "—",
        formatCurrency(i.costPrice),
        i.category === "RAW_STOCK" ? "—" : formatCurrency(i.sellingPrice),
        i.category === "MEAL" ? "Always Available" : String(i.currentStock),
        i.unit,
      ]),
    };
  };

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

      {/* Pinned Compact Tablet Header + Report Export + Add CTA */}
      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div>
          <h2 className="text-base font-extrabold text-slate-900 dark:text-white tracking-tight leading-tight">
            Inventory &amp; Menu
          </h2>
          <p className="text-[11px] text-slate-500 dark:text-zinc-400">
            Raw cooking stock, retail drinks, snacks &amp; constant meals menu
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => printReportDocument(buildReportConfig())}
            className="flex items-center gap-1 px-2 py-1 rounded-lg bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-200 text-[11px] font-bold hover:border-red-500 cursor-pointer"
          >
            <Printer className="w-3 h-3 text-red-600" />
            <span>Print</span>
          </button>
          <button
            type="button"
            onClick={() => exportReportToPdf(buildReportConfig())}
            className="flex items-center gap-1 px-2 py-1 rounded-lg bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-200 text-[11px] font-bold hover:border-red-500 cursor-pointer"
          >
            <FileText className="w-3 h-3 text-orange-500" />
            <span>PDF</span>
          </button>
          <button
            type="button"
            onClick={() => exportReportToCsv(buildReportConfig())}
            className="flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-900 dark:bg-zinc-800 text-white text-[11px] font-bold hover:bg-slate-800 cursor-pointer"
          >
            <Download className="w-3 h-3" />
            <span>CSV</span>
          </button>
          <button
            type="button"
            onClick={() =>
              openAddModal(
                activeTab === "DRINK"
                  ? "DRINK"
                  : activeTab === "SNACK"
                    ? "SNACK"
                    : activeTab === "MEAL"
                      ? "MEAL"
                      : "RAW_STOCK"
              )
            }
            className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-gradient-to-r from-[#DC2626] to-[#EA580C] hover:from-[#B91C1C] hover:to-[#C2410C] text-white text-[11px] font-extrabold shadow-xs cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>
              Add{" "}
              {activeTab === "DRINK"
                ? "Drink"
                : activeTab === "SNACK"
                  ? "Snack"
                  : activeTab === "MEAL"
                    ? "Meal"
                    : "Stock"}
            </span>
          </button>
        </div>
      </div>

      {/* Pinned Ultra-Compact Tablet 4-Column Summary Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 shrink-0">
        <button
          type="button"
          onClick={() => setActiveTab("RAW_STOCK")}
          className={`text-left px-2.5 py-2 rounded-lg bg-white dark:bg-[#121214] border transition-colors cursor-pointer ${
            activeTab === "RAW_STOCK"
              ? "border-red-500/70"
              : "border-slate-200 dark:border-zinc-800/80"
          }`}
        >
          <div className="flex items-center justify-between gap-1">
            <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400 truncate">
              1. Raw Stock
            </p>
            <span
              className={`px-1.5 py-0.5 rounded text-[9px] font-bold font-mono shrink-0 ${
                lowRawCount > 0
                  ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                  : "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
              }`}
            >
              {lowRawCount} Low
            </span>
          </div>
          <p className="text-sm font-extrabold text-slate-900 dark:text-white font-mono tabular-nums leading-tight mt-0.5">
            {rawStockItems.length} Items
          </p>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("DRINK")}
          className={`text-left px-2.5 py-2 rounded-lg bg-white dark:bg-[#121214] border transition-colors cursor-pointer ${
            activeTab === "DRINK"
              ? "border-red-500/70"
              : "border-slate-200 dark:border-zinc-800/80"
          }`}
        >
          <div className="flex items-center justify-between gap-1">
            <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400 truncate">
              2. Drinks
            </p>
            <span
              className={`px-1.5 py-0.5 rounded text-[9px] font-bold font-mono shrink-0 ${
                lowDrinkCount > 0
                  ? "bg-red-500/15 text-red-600 dark:text-red-400"
                  : "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
              }`}
            >
              {lowDrinkCount} Low
            </span>
          </div>
          <p className="text-sm font-extrabold text-slate-900 dark:text-white font-mono tabular-nums leading-tight mt-0.5">
            {totalDrinkUnits} Units
          </p>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("SNACK")}
          className={`text-left px-2.5 py-2 rounded-lg bg-white dark:bg-[#121214] border transition-colors cursor-pointer ${
            activeTab === "SNACK"
              ? "border-red-500/70"
              : "border-slate-200 dark:border-zinc-800/80"
          }`}
        >
          <div className="flex items-center justify-between gap-1">
            <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400 truncate">
              3. Snacks
            </p>
            <span
              className={`px-1.5 py-0.5 rounded text-[9px] font-bold font-mono shrink-0 ${
                lowSnackCount > 0
                  ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                  : "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
              }`}
            >
              {lowSnackCount} Low
            </span>
          </div>
          <p className="text-sm font-extrabold text-slate-900 dark:text-white font-mono tabular-nums leading-tight mt-0.5">
            {totalSnackUnits} Units
          </p>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("MEAL")}
          className={`text-left px-2.5 py-2 rounded-lg bg-white dark:bg-[#121214] border transition-colors cursor-pointer ${
            activeTab === "MEAL"
              ? "border-red-500/70"
              : "border-slate-200 dark:border-zinc-800/80"
          }`}
        >
          <div className="flex items-center justify-between gap-1">
            <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400 truncate">
              4. Meals Menu
            </p>
            <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 shrink-0">
              Active
            </span>
          </div>
          <p className="text-sm font-extrabold text-slate-900 dark:text-white font-mono tabular-nums leading-tight mt-0.5">
            {mealItems.length} Meals
          </p>
        </button>
      </div>

      {/* Low Stock Dashboard Widget (Highlights items at/below defined safety threshold) */}
      {lowStockItems.length === 0 ? (
        <div className="shrink-0 px-3 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span className="text-[11px] font-extrabold text-emerald-800 dark:text-emerald-300 truncate">
              Low Stock Monitor: All raw stock, drinks &amp; snacks are above safety thresholds
            </span>
          </div>
          <span className="text-[10px] font-mono font-bold text-emerald-700 dark:text-emerald-400 shrink-0">
            0 Alerts
          </span>
        </div>
      ) : (
        <div className="shrink-0 rounded-xl bg-amber-50/90 dark:bg-[#17120C] border border-amber-300/80 dark:border-amber-500/35 overflow-hidden shadow-xs">
          <div className="px-3 py-1.5 flex items-center justify-between gap-2 border-b border-amber-200/70 dark:border-amber-500/20">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-5 h-5 rounded-md bg-red-600/15 text-red-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-3.5 h-3.5" />
              </div>
              <span className="text-xs font-extrabold text-slate-900 dark:text-white truncate">
                Low Stock Alerts
              </span>
              <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-800 dark:text-amber-300 text-[10px] font-mono font-extrabold shrink-0">
                {lowStockItems.length} Below Threshold
              </span>
              {outOfStockCount > 0 && (
                <span className="px-1.5 py-0.5 rounded bg-red-600 text-white text-[10px] font-mono font-extrabold shrink-0">
                  {outOfStockCount} Out
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setLowStockExpanded((v) => !v)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold text-amber-800 dark:text-amber-300 hover:bg-amber-500/15 cursor-pointer shrink-0"
            >
              <span>{lowStockExpanded ? "Hide" : "View"}</span>
              {lowStockExpanded ? (
                <ChevronUp className="w-3 h-3" />
              ) : (
                <ChevronDown className="w-3 h-3" />
              )}
            </button>
          </div>

          {lowStockExpanded && (
            <div className="p-2 flex gap-2 overflow-x-auto no-scrollbar">
              {lowStockItems.map((item) => {
                const isOut = item.currentStock <= 0;
                const fillPct =
                  item.minStockLevel > 0
                    ? Math.max(0, Math.min(100, Math.round((item.currentStock / item.minStockLevel) * 100)))
                    : 0;
                return (
                  <div
                    key={item.id}
                    className={`min-w-[205px] max-w-[230px] shrink-0 p-2 rounded-lg bg-white dark:bg-[#121214] border flex flex-col justify-between gap-1.5 ${
                      isOut
                        ? "border-red-500/60"
                        : "border-amber-400/60 dark:border-amber-500/40"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-1.5">
                      <div className="min-w-0">
                        <p className="text-[11px] font-extrabold text-slate-900 dark:text-white truncate">
                          {item.name}
                        </p>
                        <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400">
                          {item.category === "RAW_STOCK"
                            ? "Raw Stock"
                            : item.category === "SNACK"
                              ? "Snack"
                              : "Drink"}
                          {item.supplier ? ` · ${item.supplier}` : ""}
                        </p>
                      </div>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[9px] font-extrabold uppercase shrink-0 ${
                          isOut
                            ? "bg-red-600 text-white"
                            : "bg-amber-500/20 text-amber-700 dark:text-amber-400"
                        }`}
                      >
                        {isOut ? "OUT" : "LOW"}
                      </span>
                    </div>

                    <div>
                      <div className="flex items-center justify-between text-[10px] font-mono tabular-nums mb-1">
                        <span
                          className={`font-extrabold ${
                            isOut
                              ? "text-red-600 dark:text-red-400"
                              : "text-amber-700 dark:text-amber-400"
                          }`}
                        >
                          {item.currentStock} {item.unit}
                        </span>
                        <span className="text-slate-400">
                          Min {item.minStockLevel} {item.unit}
                        </span>
                      </div>
                      <div className="w-full h-1.5 rounded-full bg-slate-100 dark:bg-zinc-800 overflow-hidden">
                        <div
                          className={`h-full rounded-full ${
                            isOut ? "bg-red-600" : "bg-amber-500"
                          }`}
                          style={{ width: `${Math.max(4, fillPct)}%` }}
                        />
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => openQuickRestock(item)}
                      className="w-full py-1 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-extrabold flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <ArrowUpCircle className="w-3 h-3" />
                      <span>Restock Now</span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Category Switcher Tabs & Scrollable Table */}
      <div className="flex-1 min-h-0 flex flex-col bg-white dark:bg-[#121214] rounded-xl border border-slate-200 dark:border-zinc-800/80 shadow-xs overflow-hidden">
        <div className="p-2.5 border-b border-slate-200 dark:border-zinc-800/80 flex flex-wrap items-center justify-between gap-2 bg-slate-50/60 dark:bg-[#0B0B0C]/60 shrink-0">
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { id: "RAW_STOCK", label: "Raw Stock", icon: Package },
              { id: "DRINK", label: "Drinks", icon: CupSoda },
              { id: "SNACK", label: "Snacks", icon: Cookie },
              { id: "MEAL", label: "Meals Menu", icon: Utensils },
              { id: "MOVEMENTS", label: "Usage Log", icon: History },
            ].map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(tab.id as any);
                    if (tab.id === "MOVEMENTS") fetchMovements();
                  }}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all whitespace-nowrap cursor-pointer ${
                    active
                      ? "bg-gradient-to-r from-[#DC2626] to-[#EA580C] text-white shadow-xs"
                      : "bg-white dark:bg-zinc-900 text-slate-700 dark:text-zinc-300 border border-slate-200 dark:border-zinc-800"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {activeTab !== "MOVEMENTS" && (
            <div className="relative w-full sm:w-56">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search items..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white"
              />
            </div>
          )}
        </div>

        {activeTab === "MOVEMENTS" ? (
          <div className="flex-1 min-h-0 overflow-auto">
            <table className="w-full text-left border-collapse">
              <thead className="sticky top-0 z-10 bg-slate-50 dark:bg-zinc-900">
                <tr className="border-b border-slate-200 dark:border-zinc-800 text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
                  <th className="py-2.5 px-3">Date</th>
                  <th className="py-2.5 px-3">Item</th>
                  <th className="py-2.5 px-3">Type</th>
                  <th className="py-2.5 px-3">Quantity</th>
                  <th className="py-2.5 px-3">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/70 dark:divide-zinc-800/70 text-xs">
                {movements.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-slate-400">
                      No stock movements recorded yet.
                    </td>
                  </tr>
                ) : (
                  movements.map((m) => (
                    <tr key={m.id} className="hover:bg-slate-50/80 dark:hover:bg-zinc-900/40">
                      <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500">
                        {new Date(m.timestamp).toLocaleString()}
                      </td>
                      <td className="py-2.5 px-3 font-bold text-slate-900 dark:text-white">
                        {m.itemName}
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-extrabold uppercase ${
                            m.movementType === "IN"
                              ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                              : m.movementType === "WASTAGE"
                                ? "bg-red-500/15 text-red-600 dark:text-red-400"
                                : "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                          }`}
                        >
                          {m.movementType}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-mono font-bold tabular-nums">
                        {m.quantity > 0 ? `+${m.quantity}` : m.quantity} {m.itemUnit}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 dark:text-zinc-400">{m.reason}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="flex-1 min-h-0 overflow-auto">
            <table className="w-full text-left border-collapse">
              <thead className="sticky top-0 z-10 bg-slate-50 dark:bg-zinc-900">
                <tr className="border-b border-slate-200 dark:border-zinc-800 text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
                  <th className="py-2.5 px-3">Item</th>
                  <th className="py-2.5 px-3">Supplier</th>
                  <th className="py-2.5 px-3">
                    {activeTab === "RAW_STOCK" ? "Unit Cost" : "Price / Cost"}
                  </th>
                  {activeTab !== "MEAL" && <th className="py-2.5 px-3">Stock</th>}
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/70 dark:divide-zinc-800/70 text-xs">
                {displayedItems.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-400">
                      No items found.
                    </td>
                  </tr>
                ) : (
                  displayedItems.map((item) => {
                    const isLow =
                      item.category !== "MEAL" && item.currentStock <= item.minStockLevel;
                    const isOut = item.category !== "MEAL" && item.currentStock <= 0;

                    return (
                      <tr
                        key={item.id}
                        className="hover:bg-slate-50/80 dark:hover:bg-zinc-900/50 transition-colors"
                      >
                        <td className="py-2.5 px-3">
                          <div className="font-bold text-slate-900 dark:text-white text-xs">
                            {item.name}
                          </div>
                          <div className="text-[10px] text-slate-500">Unit: {item.unit}</div>
                        </td>

                        <td className="py-2.5 px-3 text-slate-600 dark:text-zinc-300">
                          {item.supplier || "—"}
                        </td>

                        <td className="py-2.5 px-3 font-mono tabular-nums">
                          {item.category === "RAW_STOCK" ? (
                            <span className="font-bold text-slate-900 dark:text-white">
                              {formatCurrency(item.costPrice)} / {item.unit}
                            </span>
                          ) : (
                            <div>
                              <span className="font-extrabold text-red-600 dark:text-orange-400">
                                {formatCurrency(item.sellingPrice)}
                              </span>
                              <span className="block text-[10px] text-slate-400">
                                Cost: {formatCurrency(item.costPrice)}
                              </span>
                            </div>
                          )}
                        </td>

                        {activeTab !== "MEAL" && (
                          <td className="py-2.5 px-3 font-mono tabular-nums">
                            <span className="font-extrabold text-slate-900 dark:text-white">
                              {item.currentStock} {item.unit}
                            </span>
                            <span className="block text-[10px] text-slate-400">
                              Min: {item.minStockLevel}
                            </span>
                          </td>
                        )}

                        <td className="py-2.5 px-3">
                          {item.category === "MEAL" ? (
                            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                              Prepared to Order
                            </span>
                          ) : isOut ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-extrabold bg-red-500/15 text-red-600 dark:text-red-400">
                              <AlertTriangle className="w-3 h-3" /> Out
                            </span>
                          ) : isLow ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-extrabold bg-amber-500/15 text-amber-600 dark:text-amber-400">
                              <AlertTriangle className="w-3 h-3" /> Low
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                              In Stock
                            </span>
                          )}
                        </td>

                        <td className="py-2.5 px-3 text-right">
                          <div className="inline-flex items-center justify-end gap-1">
                            {item.category !== "MEAL" && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const startCur =
                                      item.category === "SNACK" && item.costPrice < 1
                                        ? "ZAR"
                                        : currency;
                                    setRestockPriceCurrency(startCur);
                                    setRestockModalItem(item);
                                    setRestockForm({
                                      quantity: "",
                                      costPrice:
                                        startCur === "ZAR"
                                          ? (item.costPrice * safeZarRate).toFixed(2)
                                          : String(item.costPrice),
                                      supplier: item.supplier || "",
                                      invoiceNumber: `INV-${Math.floor(1000 + Math.random() * 9000)}`,
                                      logAsExpense: true,
                                      reason: "Supplier Restock",
                                    });
                                  }}
                                  className="px-2 py-1 rounded-md bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 font-bold text-[11px] flex items-center gap-1 cursor-pointer"
                                >
                                  <ArrowUpCircle className="w-3 h-3" />
                                  <span>Restock</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setUsageModalItem(item);
                                    setUsageForm({
                                      movementType: "USAGE",
                                      quantity: "",
                                      reason:
                                        item.category === "RAW_STOCK"
                                          ? "Daily Kitchen Prep Usage"
                                          : "Damaged / Wastage",
                                    });
                                  }}
                                  className="px-2 py-1 rounded-md bg-amber-500/10 hover:bg-amber-500/20 text-amber-600 dark:text-amber-400 font-bold text-[11px] flex items-center gap-1 cursor-pointer"
                                >
                                  <ArrowDownCircle className="w-3 h-3" />
                                  <span>Usage</span>
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              onClick={() => openEditModal(item)}
                              className="p-1.5 rounded-md bg-slate-100 dark:bg-zinc-800 text-slate-600 dark:text-zinc-300 cursor-pointer"
                              title="Edit"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteItem(item)}
                              className="p-1.5 rounded-md bg-red-500/10 text-red-600 dark:text-red-400 cursor-pointer"
                              title="Delete"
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
          </div>
        )}
      </div>

      {/* Modal 1: Log Usage / Wastage */}
      {usageModalItem && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleLogUsage}
            className="bg-white dark:bg-[#121214] border border-slate-200 dark:border-zinc-800 rounded-2xl max-w-md w-full p-4 shadow-2xl space-y-3"
          >
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-zinc-800 pb-2.5">
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                Log Stock Usage / Wastage
              </h3>
              <button
                type="button"
                onClick={() => setUsageModalItem(null)}
                className="p-1 text-slate-400 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800">
              <p className="text-xs font-bold text-slate-900 dark:text-white">
                {usageModalItem.name}
              </p>
              <p className="text-[11px] text-slate-500 font-mono">
                Available: {usageModalItem.currentStock} {usageModalItem.unit}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() =>
                  setUsageForm({
                    ...usageForm,
                    movementType: "USAGE",
                    reason: "Daily Kitchen Prep Usage",
                  })
                }
                className={`py-2 rounded-lg text-xs font-bold border cursor-pointer ${
                  usageForm.movementType === "USAGE"
                    ? "bg-amber-500 text-white border-amber-500"
                    : "bg-slate-50 dark:bg-zinc-900 border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-300"
                }`}
              >
                Kitchen Usage
              </button>
              <button
                type="button"
                onClick={() =>
                  setUsageForm({
                    ...usageForm,
                    movementType: "WASTAGE",
                    reason: "Spoilage / Wastage",
                  })
                }
                className={`py-2 rounded-lg text-xs font-bold border cursor-pointer ${
                  usageForm.movementType === "WASTAGE"
                    ? "bg-red-600 text-white border-red-600"
                    : "bg-slate-50 dark:bg-zinc-900 border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-300"
                }`}
              >
                Wastage
              </button>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-zinc-300 mb-1">
                Quantity ({usageModalItem.unit})
              </label>
              <input
                type="number"
                step="0.01"
                required
                max={usageModalItem.currentStock}
                value={usageForm.quantity}
                onChange={(e) => setUsageForm({ ...usageForm, quantity: e.target.value })}
                className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-zinc-300 mb-1">
                Reason
              </label>
              <input
                type="text"
                required
                value={usageForm.reason}
                onChange={(e) => setUsageForm({ ...usageForm, reason: e.target.value })}
                className="w-full px-3 py-2 text-xs bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white"
              />
            </div>

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setUsageModalItem(null)}
                className="flex-1 py-2 rounded-lg border border-slate-200 dark:border-zinc-800 text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="flex-1 py-2 rounded-lg bg-gradient-to-r from-[#DC2626] to-[#EA580C] text-white text-xs font-extrabold cursor-pointer"
              >
                Confirm Deduction
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal 2: Restock */}
      {restockModalItem && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleRestock}
            className="bg-white dark:bg-[#121214] border border-slate-200 dark:border-zinc-800 rounded-2xl max-w-md w-full p-4 shadow-2xl space-y-3"
          >
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-zinc-800 pb-2.5">
              <div className="flex items-center gap-2">
                <Truck className="w-4 h-4 text-emerald-500" />
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                    Restock Item
                  </h3>
                  <p className="text-[11px] text-slate-500">{restockModalItem.name}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setRestockModalItem(null)}
                className="p-1 text-slate-400 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800">
              <span className="text-[11px] font-bold text-slate-600 dark:text-zinc-300">
                Unit Cost Currency
              </span>
              <div className="inline-flex p-0.5 rounded-md bg-slate-200 dark:bg-zinc-800">
                <button
                  type="button"
                  onClick={() => handleToggleRestockCurrency("USD")}
                  className={`px-2 py-0.5 rounded text-[11px] font-extrabold cursor-pointer ${
                    restockPriceCurrency === "USD"
                      ? "bg-white dark:bg-zinc-950 text-slate-900 dark:text-white shadow-xs"
                      : "text-slate-500 dark:text-zinc-400"
                  }`}
                >
                  USD ($)
                </button>
                <button
                  type="button"
                  onClick={() => handleToggleRestockCurrency("ZAR")}
                  className={`px-2 py-0.5 rounded text-[11px] font-extrabold cursor-pointer ${
                    restockPriceCurrency === "ZAR"
                      ? "bg-orange-600 text-white shadow-xs"
                      : "text-slate-500 dark:text-zinc-400"
                  }`}
                >
                  ZAR (R)
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-zinc-300 mb-1">
                  Qty ({restockModalItem.unit})
                </label>
                <input
                  type="number"
                  step="0.01"
                  required
                  value={restockForm.quantity}
                  onChange={(e) => setRestockForm({ ...restockForm, quantity: e.target.value })}
                  className="w-full px-3 py-1.5 text-xs font-mono bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-zinc-300 mb-1">
                  Unit Cost ({restockPriceCurrency === "ZAR" ? "Rands" : "USD"})
                </label>
                <input
                  type="number"
                  step="0.0001"
                  required
                  value={restockForm.costPrice}
                  onChange={(e) => setRestockForm({ ...restockForm, costPrice: e.target.value })}
                  className="w-full px-3 py-1.5 text-xs font-mono bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white"
                />
                {restockPriceCurrency === "ZAR" && parseFloat(restockForm.costPrice) > 0 && (
                  <p className="text-[10px] font-mono text-slate-400 mt-0.5">
                    &asymp; ${(parseFloat(restockForm.costPrice) / safeZarRate).toFixed(4)} USD @ R
                    {safeZarRate}
                  </p>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-zinc-300 mb-1">
                  Supplier
                </label>
                <input
                  type="text"
                  value={restockForm.supplier}
                  onChange={(e) => setRestockForm({ ...restockForm, supplier: e.target.value })}
                  className="w-full px-3 py-1.5 text-xs bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-zinc-300 mb-1">
                  Invoice #
                </label>
                <input
                  type="text"
                  value={restockForm.invoiceNumber}
                  onChange={(e) =>
                    setRestockForm({ ...restockForm, invoiceNumber: e.target.value })
                  }
                  className="w-full px-3 py-1.5 text-xs font-mono bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white"
                />
              </div>
            </div>

            <label className="flex items-center gap-2 p-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20 cursor-pointer text-xs">
              <input
                type="checkbox"
                checked={restockForm.logAsExpense}
                onChange={(e) =>
                  setRestockForm({ ...restockForm, logAsExpense: e.target.checked })
                }
                className="rounded text-emerald-600"
              />
              <span className="font-bold text-emerald-800 dark:text-emerald-300">
                Record outflow in Financial Ledger (
                {formatCurrency(
                  (parseFloat(restockForm.quantity) || 0) *
                    (restockPriceCurrency === "ZAR"
                      ? (parseFloat(restockForm.costPrice) || 0) / safeZarRate
                      : parseFloat(restockForm.costPrice) || 0)
                )}
                )
              </span>
            </label>

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setRestockModalItem(null)}
                className="flex-1 py-2 rounded-lg border border-slate-200 dark:border-zinc-800 text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="flex-1 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold cursor-pointer"
              >
                Add Stock
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal 3: Add / Edit Item */}
      {showItemModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleSaveItem}
            className="bg-white dark:bg-[#121214] border border-slate-200 dark:border-zinc-800 rounded-2xl max-w-md w-full p-4 shadow-2xl space-y-3"
          >
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-zinc-800 pb-2.5">
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                {editingItem ? `Edit ${editingItem.name}` : "Add New Item"}
              </h3>
              <button
                type="button"
                onClick={() => setShowItemModal(false)}
                className="p-1 text-slate-400 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="col-span-2">
                <label className="block text-xs font-bold text-slate-700 dark:text-zinc-300 mb-1">
                  Category
                </label>
                <select
                  value={itemForm.category}
                  onChange={(e) => {
                    const nextCat = e.target.value;
                    setItemForm((prev) => ({
                      ...prev,
                      category: nextCat,
                      unit:
                        !editingItem &&
                        (prev.unit === "kg" ||
                          prev.unit === "bottle" ||
                          prev.unit === "pack" ||
                          prev.unit === "portion")
                          ? nextCat === "RAW_STOCK"
                            ? "kg"
                            : nextCat === "DRINK"
                              ? "bottle"
                              : nextCat === "SNACK"
                                ? "pack"
                                : "portion"
                          : prev.unit,
                    }));
                    if (!editingItem && nextCat === "SNACK") {
                      setItemPriceCurrency("ZAR");
                    }
                  }}
                  className="w-full px-3 py-1.5 text-xs font-bold bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white"
                >
                  <option value="RAW_STOCK">Raw / Cooking Stock</option>
                  <option value="DRINK">Retail Stock (Drinks)</option>
                  <option value="SNACK">Retail Stock (Snacks &amp; Sweets)</option>
                  <option value="MEAL">Meals Menu (Prepared to Order)</option>
                </select>
              </div>

              <div className="col-span-2">
                <label className="block text-xs font-bold text-slate-700 dark:text-zinc-300 mb-1">
                  Item Name
                </label>
                <input
                  type="text"
                  required
                  placeholder={
                    itemForm.category === "SNACK"
                      ? "e.g. Simba Chips, Lollipop, Chappies"
                      : "e.g. Russian and Chips ($1.50)"
                  }
                  value={itemForm.name}
                  onChange={(e) => setItemForm({ ...itemForm, name: e.target.value })}
                  className="w-full px-3 py-1.5 text-xs bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white"
                />
              </div>

              <div className="col-span-2 flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800">
                <div>
                  <span className="text-[11px] font-bold text-slate-700 dark:text-zinc-200">
                    Price Entry Currency
                  </span>
                  <span className="block text-[10px] text-slate-400 font-mono">
                    Rate: $1 = R{safeZarRate.toFixed(2)} (ideal for sub-$1 snacks in Rands)
                  </span>
                </div>
                <div className="inline-flex p-0.5 rounded-md bg-slate-200 dark:bg-zinc-800 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleToggleItemCurrency("USD")}
                    className={`px-2 py-1 rounded text-[11px] font-extrabold cursor-pointer ${
                      itemPriceCurrency === "USD"
                        ? "bg-white dark:bg-zinc-950 text-slate-900 dark:text-white shadow-xs"
                        : "text-slate-500 dark:text-zinc-400"
                    }`}
                  >
                    USD ($)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleItemCurrency("ZAR")}
                    className={`px-2 py-1 rounded text-[11px] font-extrabold cursor-pointer ${
                      itemPriceCurrency === "ZAR"
                        ? "bg-orange-600 text-white shadow-xs"
                        : "text-slate-500 dark:text-zinc-400"
                    }`}
                  >
                    Rands (R)
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-zinc-300 mb-1">
                  Unit
                </label>
                <input
                  type="text"
                  required
                  value={itemForm.unit}
                  onChange={(e) => setItemForm({ ...itemForm, unit: e.target.value })}
                  className="w-full px-3 py-1.5 text-xs bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-zinc-300 mb-1">
                  Cost Price ({itemPriceCurrency === "ZAR" ? "ZAR — R" : "USD — $"})
                </label>
                <input
                  type="number"
                  step="0.0001"
                  required
                  placeholder={itemPriceCurrency === "ZAR" ? "e.g. 2.00" : "e.g. 0.50"}
                  value={itemForm.costPrice}
                  onChange={(e) => setItemForm({ ...itemForm, costPrice: e.target.value })}
                  className="w-full px-3 py-1.5 text-xs font-mono bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white"
                />
                {itemPriceCurrency === "ZAR" && parseFloat(itemForm.costPrice) > 0 && (
                  <p className="text-[10px] font-mono text-slate-400 mt-0.5">
                    &asymp; ${(parseFloat(itemForm.costPrice) / safeZarRate).toFixed(4)} USD
                  </p>
                )}
              </div>

              {itemForm.category !== "RAW_STOCK" && (
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-zinc-300 mb-1">
                    Selling Price ({itemPriceCurrency === "ZAR" ? "ZAR — R" : "USD — $"})
                  </label>
                  <input
                    type="number"
                    step="0.0001"
                    required
                    placeholder={itemPriceCurrency === "ZAR" ? "e.g. 5.00" : "e.g. 1.00"}
                    value={itemForm.sellingPrice}
                    onChange={(e) => setItemForm({ ...itemForm, sellingPrice: e.target.value })}
                    className="w-full px-3 py-1.5 text-xs font-mono bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white"
                  />
                  {itemPriceCurrency === "ZAR" && parseFloat(itemForm.sellingPrice) > 0 && (
                    <p className="text-[10px] font-mono text-slate-400 mt-0.5">
                      &asymp; ${(parseFloat(itemForm.sellingPrice) / safeZarRate).toFixed(4)} USD
                    </p>
                  )}
                </div>
              )}

              {itemForm.category !== "MEAL" && (
                <>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 dark:text-zinc-300 mb-1">
                      Current Stock
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      required
                      value={itemForm.currentStock}
                      onChange={(e) => setItemForm({ ...itemForm, currentStock: e.target.value })}
                      className="w-full px-3 py-1.5 text-xs font-mono bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 dark:text-zinc-300 mb-1">
                      Min Reorder Level
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      required
                      value={itemForm.minStockLevel}
                      onChange={(e) => setItemForm({ ...itemForm, minStockLevel: e.target.value })}
                      className="w-full px-3 py-1.5 text-xs font-mono bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white"
                    />
                  </div>
                </>
              )}

              <div className="col-span-2">
                <label className="block text-xs font-bold text-slate-700 dark:text-zinc-300 mb-1">
                  Supplier (Optional)
                </label>
                <input
                  type="text"
                  value={itemForm.supplier}
                  onChange={(e) => setItemForm({ ...itemForm, supplier: e.target.value })}
                  className="w-full px-3 py-1.5 text-xs bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white"
                />
              </div>
            </div>

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowItemModal(false)}
                className="flex-1 py-2 rounded-lg border border-slate-200 dark:border-zinc-800 text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="flex-1 py-2 rounded-lg bg-gradient-to-r from-[#DC2626] to-[#EA580C] text-white text-xs font-extrabold cursor-pointer"
              >
                {editingItem ? "Save Changes" : "Create Item"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
