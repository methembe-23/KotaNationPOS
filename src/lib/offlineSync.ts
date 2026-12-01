import { openDB, type IDBPDatabase } from "idb";
import { safeStorage } from "./safeStorage";
import {
  apiFetch,
  getServerDbWipedAt,
  syncAllStaffForOfflineLogin,
} from "./firestoreApi";
import {
  persistVerifiedLicenseSnapshot,
  type StoredLicenseSnapshot,
  getLocalDateString,
} from "./licenseStatus";

const DB_NAME = "catera_delights_db";
const DB_VERSION = 3;
const STORE_SALES = "offline_sales";
const STORE_ORDER_ACTIONS = "offline_order_actions";
const STORE_MUTATIONS = "offline_mutations";
const STORE_CACHE = "app_cache";

export interface OfflineMutation {
  id?: number;
  method: "POST" | "PUT" | "PATCH" | "DELETE";
  url: string;
  body?: any;
  description: string;
  timestamp: number;
}

export interface FullSyncResult {
  pushedCount: number;
  failedCount: number;
  refreshedCaches: string[];
  licenseExpired?: boolean;
  offlineTokenSkippedPush?: boolean;
}

export interface TillShiftSnapshot {
  date: string;
  openingFloat: number;
  openingFloatSetBy?: string | null;
  openingFloatSetAt?: string | null;
  closingCount: number | null;
  closingCountedBy?: string | null;
  closingCountedAt?: string | null;
  notes?: string;
  updatedAt?: string;
}

export interface DailyEodSummary {
  date: string; // YYYY-MM-DD
  totalSales: number; // Gross sales (netRevenue + voidedAmount)
  voidedAmount: number;
  voidCount: number;
  netRevenue: number;
  completedCount: number;
  totalOrdersCount: number;
  paymentBreakdown: {
    cash: number;
    card: number;
    ecocash: number;
  };
  cashTenderedTotal?: number;
  cashChangeTotal?: number;
  tillShift?: TillShiftSnapshot | null;
  expectedCashInDrawer?: number;
  cashVariance?: number | null;
  voidedOrders: {
    id: number;
    ticketNumber: string;
    totalAmount: number;
    voidedBy: string;
    voidedAt: string | null;
  }[];
  calculatedAt: string;
  source: "server" | "offline_cache";
}

let dbPromise: Promise<IDBPDatabase> | null = null;

// Init IndexedDB (v3 adds generic offline_mutations queue and app_cache store)
export const initDB = async (): Promise<IDBPDatabase> => {
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(STORE_SALES)) {
          db.createObjectStore(STORE_SALES, {
            keyPath: "id",
            autoIncrement: true,
          });
        }
        if (!db.objectStoreNames.contains(STORE_ORDER_ACTIONS)) {
          db.createObjectStore(STORE_ORDER_ACTIONS, {
            keyPath: "id",
            autoIncrement: true,
          });
        }
        if (!db.objectStoreNames.contains(STORE_MUTATIONS)) {
          db.createObjectStore(STORE_MUTATIONS, {
            keyPath: "id",
            autoIncrement: true,
          });
        }
        if (!db.objectStoreNames.contains(STORE_CACHE)) {
          db.createObjectStore(STORE_CACHE, {
            keyPath: "key",
          });
        }
      },
    });
  }
  return dbPromise;
};

// ---------------- LOCAL APP CACHE (IndexedDB + safeStorage fallback) ----------------

export const setCacheItem = async <T = any>(key: string, value: T): Promise<void> => {
  try {
    const db = await initDB();
    await db.put(STORE_CACHE, {
      key,
      value,
      updatedAt: Date.now(),
    });
  } catch {
    // Fallback to safeStorage if IndexedDB is blocked
    try {
      safeStorage.setItem(`idb_fallback_${key}`, JSON.stringify(value));
    } catch {
      // ignore quota errors
    }
  }
};

export const getCacheItem = async <T = any>(key: string): Promise<T | null> => {
  try {
    const db = await initDB();
    const record = await db.get(STORE_CACHE, key);
    if (record && record.value !== undefined) {
      return record.value as T;
    }
  } catch {
    // fall through to safeStorage fallback
  }
  try {
    const raw = safeStorage.getItem(`idb_fallback_${key}`);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
};

export const saveLicenseSnapshotToIDB = async (
  snapshot: StoredLicenseSnapshot,
): Promise<void> => {
  await setCacheItem("license_snapshot", snapshot);
};

export const getLicenseSnapshotFromIDB =
  async (): Promise<StoredLicenseSnapshot | null> => {
    return getCacheItem<StoredLicenseSnapshot>("license_snapshot");
  };

// ---------------- DAILY END OF DAY (EOD) OFFLINE CACHE ----------------

const EOD_SUMMARIES_CACHE_KEY = "eod_summaries_by_date";
const EOD_LATEST_CACHE_KEY = "eod_summary_latest";

export const saveDailyEodSummaryToCache = async (
  summary: DailyEodSummary,
): Promise<DailyEodSummary> => {
  const existingMap =
    (await getCacheItem<Record<string, DailyEodSummary>>(EOD_SUMMARIES_CACHE_KEY)) || {};
  const nextMap: Record<string, DailyEodSummary> = {
    ...existingMap,
    [summary.date]: summary,
  };

  // Keep latest 60 daily EOD snapshots in offline cache
  const sortedDates = Object.keys(nextMap).sort((a, b) => b.localeCompare(a));
  if (sortedDates.length > 60) {
    for (const staleDate of sortedDates.slice(60)) {
      delete nextMap[staleDate];
    }
  }

  await setCacheItem(EOD_SUMMARIES_CACHE_KEY, nextMap);
  await setCacheItem(EOD_LATEST_CACHE_KEY, summary);
  window.dispatchEvent(new CustomEvent("kota-eod-updated", { detail: summary }));
  return summary;
};

export const getDailyEodSummaryFromCache = async (
  date: string,
): Promise<DailyEodSummary | null> => {
  const map = await getCacheItem<Record<string, DailyEodSummary>>(EOD_SUMMARIES_CACHE_KEY);
  if (map && map[date]) return map[date];
  return null;
};

export const getAllCachedEodSummaries = async (): Promise<DailyEodSummary[]> => {
  const map =
    (await getCacheItem<Record<string, DailyEodSummary>>(EOD_SUMMARIES_CACHE_KEY)) || {};
  return Object.values(map).sort((a, b) => b.date.localeCompare(a.date));
};

/**
 * Automatically calculates a daily EOD summary (total sales, voids, net revenue, payment split)
 * from local IndexedDB caches (pos_sales, queued offline_sales, voided_receipts) and saves it
 * to the offline cache so EOD reporting stays accurate even completely offline.
 */
export const computeAndCacheDailyEodFromLocal = async (
  targetDate: string = getLocalDateString(),
): Promise<DailyEodSummary> => {
  const [cachedSales, offlineQueueSales, cachedVoids, existingServerSnap, cachedTillShift] =
    await Promise.all([
      getCacheItem<any[]>("pos_sales").catch(() => null),
      getOfflineSales().catch(() => []),
      getCacheItem<any[]>("voided_receipts").catch(() => null),
      getDailyEodSummaryFromCache(targetDate).catch(() => null),
      getCacheItem<TillShiftSnapshot>(`till_shift_${targetDate}`).catch(() => null),
    ]);

  const seenKeys = new Set<string>();
  let netRevenue = 0;
  let completedCount = 0;
  let cashTenderedTotal = 0;
  let cashChangeTotal = 0;
  const paymentBreakdown = { cash: 0, card: 0, ecocash: 0 };

  const addSale = (sale: any, isQueued = false) => {
    const rawTs = sale.timestamp || sale.date;
    if (!rawTs) return;
    const d = new Date(rawTs);
    if (Number.isNaN(d.getTime())) return;
    if (getLocalDateString(d) !== targetDate) return;
    if ((sale.status || "").toUpperCase() === "VOIDED") return;

    const dedupeKey = sale.ticketNumber
      ? `ticket:${sale.ticketNumber}`
      : isQueued
        ? `q:${sale.id}:${rawTs}`
        : `id:${sale.id}`;
    if (seenKeys.has(dedupeKey)) return;
    seenKeys.add(dedupeKey);

    const amt = Number(sale.totalAmount || 0) || 0;
    netRevenue += amt;
    completedCount += 1;

    const pm = String(sale.paymentMethod || "CASH").toUpperCase();
    if (pm === "CARD") {
      paymentBreakdown.card += amt;
    } else if (pm === "ECOCASH" || pm === "MOBILE_MONEY") {
      paymentBreakdown.ecocash += amt;
    } else {
      paymentBreakdown.cash += amt;
      const paid = Number(sale.amountPaid ?? amt) || amt;
      const chg = Math.max(0, Number(sale.changeAmount ?? 0) || 0);
      cashTenderedTotal += Math.max(amt, paid);
      cashChangeTotal += chg;
    }
  };

  if (Array.isArray(cachedSales)) {
    for (const s of cachedSales) addSale(s, false);
  }
  if (Array.isArray(offlineQueueSales)) {
    for (const q of offlineQueueSales) addSale(q, true);
  }

  let voidedAmount = 0;
  let voidCount = 0;
  const voidedOrders: DailyEodSummary["voidedOrders"] = [];

  if (Array.isArray(cachedVoids)) {
    for (const v of cachedVoids) {
      const rawTs = v.date || v.voidedAt || v.timestamp;
      if (!rawTs) continue;
      const d = new Date(rawTs);
      if (Number.isNaN(d.getTime())) continue;
      if (getLocalDateString(d) !== targetDate) continue;
      const amt = Number(v.totalAmount || 0) || 0;
      voidedAmount += amt;
      voidCount += 1;
      voidedOrders.push({
        id: v.id,
        ticketNumber: v.ticketNumber || `#ORD-${1000 + Number(v.id || 0)}`,
        totalAmount: amt,
        voidedBy: v.voidedBy || "Manager",
        voidedAt: v.voidedAt ? new Date(v.voidedAt).toISOString() : null,
      });
    }
  } else if (existingServerSnap && existingServerSnap.voidCount > 0) {
    voidedAmount = existingServerSnap.voidedAmount;
    voidCount = existingServerSnap.voidCount;
    voidedOrders.push(...existingServerSnap.voidedOrders);
  }

  const activeTillShift = cachedTillShift || existingServerSnap?.tillShift || null;
  const openingFloat = activeTillShift?.openingFloat ?? 0;
  const expectedCashInDrawer = Number((openingFloat + paymentBreakdown.cash).toFixed(2));
  const cashVariance =
    activeTillShift && activeTillShift.closingCount !== null
      ? Number((activeTillShift.closingCount - expectedCashInDrawer).toFixed(2))
      : null;

  // If no local sales were cached for an older day, preserve any existing saved snapshot (with updated tillShift if any)
  if (completedCount === 0 && voidCount === 0 && existingServerSnap) {
    if (cachedTillShift) {
      const expCash = Number(
        ((cachedTillShift.openingFloat || 0) + (existingServerSnap.paymentBreakdown.cash || 0)).toFixed(2),
      );
      const vari =
        cachedTillShift.closingCount !== null
          ? Number((cachedTillShift.closingCount - expCash).toFixed(2))
          : null;
      return {
        ...existingServerSnap,
        tillShift: cachedTillShift,
        expectedCashInDrawer: expCash,
        cashVariance: vari,
      };
    }
    return existingServerSnap;
  }

  const summary: DailyEodSummary = {
    date: targetDate,
    totalSales: Number((netRevenue + voidedAmount).toFixed(2)),
    voidedAmount: Number(voidedAmount.toFixed(2)),
    voidCount,
    netRevenue: Number(netRevenue.toFixed(2)),
    completedCount,
    totalOrdersCount: completedCount + voidCount,
    paymentBreakdown: {
      cash: Number(paymentBreakdown.cash.toFixed(2)),
      card: Number(paymentBreakdown.card.toFixed(2)),
      ecocash: Number(paymentBreakdown.ecocash.toFixed(2)),
    },
    cashTenderedTotal: Number(cashTenderedTotal.toFixed(2)),
    cashChangeTotal: Number(cashChangeTotal.toFixed(2)),
    tillShift: activeTillShift,
    expectedCashInDrawer,
    cashVariance,
    voidedOrders,
    calculatedAt: new Date().toISOString(),
    source: "offline_cache",
  };

  return saveDailyEodSummaryToCache(summary);
};

// ---------------- OFFLINE SALES QUEUE ----------------

export const queueOfflineSale = async (saleData: any) => {
  const db = await initDB();
  const tx = db.transaction(STORE_SALES, "readwrite");
  await tx.store.add({ ...saleData, timestamp: Date.now() });
  await tx.done;
  window.dispatchEvent(new Event("kota-pending-sync-changed"));
};

export const getOfflineSalesCount = async (): Promise<number> => {
  try {
    const db = await initDB();
    const tx = db.transaction(STORE_SALES, "readonly");
    return await tx.store.count();
  } catch {
    return 0;
  }
};

export const getOfflineSales = async () => {
  const db = await initDB();
  const tx = db.transaction(STORE_SALES, "readonly");
  return tx.store.getAll();
};

export const clearOfflineSales = async () => {
  try {
    const db = await initDB();
    const tx = db.transaction(STORE_SALES, "readwrite");
    await tx.store.clear();
    await tx.done;
    window.dispatchEvent(new Event("kota-pending-sync-changed"));
  } catch (e) {
    console.error("Failed to clear offline sales", e);
  }
};

// ---------------- GENERIC OFFLINE MUTATIONS QUEUE ----------------

export const queueOfflineMutation = async (
  mutation: Omit<OfflineMutation, "id" | "timestamp">,
) => {
  const db = await initDB();
  const tx = db.transaction(STORE_MUTATIONS, "readwrite");
  await tx.store.add({ ...mutation, timestamp: Date.now() });
  await tx.done;
  window.dispatchEvent(new Event("kota-pending-sync-changed"));
};

export const getOfflineMutationsCount = async (): Promise<number> => {
  try {
    const db = await initDB();
    const tx = db.transaction(STORE_MUTATIONS, "readonly");
    return await tx.store.count();
  } catch {
    return 0;
  }
};

export const getTotalPendingSyncCount = async (): Promise<number> => {
  const [sales, orderActions, mutations] = await Promise.all([
    getOfflineSalesCount(),
    getOfflineOrderActionsCount(),
    getOfflineMutationsCount(),
  ]);
  return sales + orderActions + mutations;
};

// ---------------- SYNC HISTORY ----------------

export const saveSyncHistory = (historyEntry: any) => {
  try {
    const currentHistory = JSON.parse(
      safeStorage.getItem("sync_history") || "[]",
    );
    currentHistory.unshift(historyEntry);
    safeStorage.setItem(
      "sync_history",
      JSON.stringify(currentHistory.slice(0, 100)),
    );
  } catch {
    // ignore
  }
};

export const getSyncHistory = () => {
  try {
    return JSON.parse(safeStorage.getItem("sync_history") || "[]");
  } catch {
    return [];
  }
};

// ---------------- PUSH QUEUED OFFLINE SALES ----------------

export const syncOfflineSales = async (
  token: string,
  onProgress?: (synced: number, total: number) => void,
  specificIds?: number[],
): Promise<{ status: "success" | "error"; message: string; id?: number }[]> => {
  const db = await initDB();
  const tx = db.transaction(STORE_SALES, "readonly");
  let sales = await tx.store.getAll();

  if (specificIds && specificIds.length > 0) {
    sales = sales.filter((s: any) => specificIds.includes(s.id));
  }

  const logs: { status: "success" | "error"; message: string; id?: number }[] =
    [];

  if (sales.length === 0) {
    if (onProgress) onProgress(0, 0);
    return logs;
  }

  let synced = 0;
  const total = sales.length;
  if (onProgress) onProgress(synced, total);

  for (const sale of sales) {
    try {
      const res = await apiFetch("/api/pos/checkout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ ...sale, isOfflineSync: true }),
      });
      if (res.ok) {
        const deleteTx = db.transaction(STORE_SALES, "readwrite");
        await deleteTx.store.delete(sale.id);
        await deleteTx.done;
        logs.push({
          status: "success",
          message: `Sale #${sale.id || "unknown"} synced successfully.`,
          id: sale.id,
        });
      } else {
        logs.push({
          status: "error",
          message: `Sale #${sale.id || "unknown"} sync failed: ${await res.text()}`,
          id: sale.id,
        });
      }
    } catch (e: any) {
      logs.push({
        status: "error",
        message: `Sale #${sale.id || "unknown"} sync error: ${e.message}`,
        id: sale.id,
      });
    }
    synced++;
    if (onProgress) onProgress(synced, total);
  }
  window.dispatchEvent(new Event("kota-pending-sync-changed"));
  return logs;
};

// ---------------- PUSH GENERIC OFFLINE MUTATIONS ----------------

export const syncOfflineMutations = async (
  token: string,
): Promise<{ status: "success" | "error"; message: string; id?: number }[]> => {
  const db = await initDB();
  const logs: { status: "success" | "error"; message: string; id?: number }[] =
    [];
  let mutations: OfflineMutation[] = [];

  try {
    const tx = db.transaction(STORE_MUTATIONS, "readonly");
    mutations = await tx.store.getAll();
  } catch {
    return logs;
  }

  for (const mut of mutations) {
    try {
      const res = await apiFetch(mut.url, {
        method: mut.method,
        headers: {
          ...(mut.body !== undefined ? { "Content-Type": "application/json" } : {}),
          Authorization: `Bearer ${token}`,
        },
        body: mut.body !== undefined ? JSON.stringify(mut.body) : undefined,
      });

      if (res.ok || res.status === 404) {
        // Delete mutation if applied or resource no longer exists
        const deleteTx = db.transaction(STORE_MUTATIONS, "readwrite");
        await deleteTx.store.delete(mut.id!);
        await deleteTx.done;
        logs.push({
          status: "success",
          message: `${mut.description} synced.`,
          id: mut.id,
        });
      } else {
        logs.push({
          status: "error",
          message: `${mut.description} failed (${res.status})`,
          id: mut.id,
        });
      }
    } catch (e: any) {
      logs.push({
        status: "error",
        message: `${mut.description} error: ${e.message}`,
        id: mut.id,
      });
    }
  }
  window.dispatchEvent(new Event("kota-pending-sync-changed"));
  return logs;
};

// ---------------- LEGACY ORDER ACTIONS QUEUE ----------------

export const queueOfflineOrderAction = async (action: {
  type: "CREATE_ORDER" | "UPDATE_STATUS" | "EDIT_ORDER" | "DELETE_ORDER";
  tempId?: string;
  orderId?: any;
  payload?: any;
}) => {
  const db = await initDB();
  const tx = db.transaction(STORE_ORDER_ACTIONS, "readwrite");
  await tx.store.add({ ...action, timestamp: Date.now() });
  await tx.done;
  window.dispatchEvent(new Event("kota-pending-sync-changed"));
};

export const getOfflineOrderActionsCount = async (): Promise<number> => {
  try {
    const db = await initDB();
    const tx = db.transaction(STORE_ORDER_ACTIONS, "readonly");
    return await tx.store.count();
  } catch {
    return 0;
  }
};

export const syncOfflineOrders = async (
  token: string,
  onProgress?: (synced: number, total: number) => void,
  specificIds?: number[],
): Promise<{ status: "success" | "error"; message: string; id?: number }[]> => {
  const db = await initDB();
  const logs: { status: "success" | "error"; message: string; id?: number }[] =
    [];
  let actions: any[] = [];
  try {
    const tx = db.transaction(STORE_ORDER_ACTIONS, "readonly");
    actions = await tx.store.getAll();
  } catch {
    if (onProgress) onProgress(0, 0);
    return logs;
  }

  if (specificIds && specificIds.length > 0) {
    actions = actions.filter((a: any) => specificIds.includes(a.id));
  }

  if (actions.length === 0) {
    if (onProgress) onProgress(0, 0);
    return logs;
  }

  const tempIdMap: { [key: string]: number } = {};
  let synced = 0;
  const total = actions.length;
  if (onProgress) onProgress(synced, total);

  for (const action of actions) {
    try {
      const { type, payload, tempId, orderId } = action;

      if (type === "CREATE_ORDER") {
        const res = await apiFetch("/api/orders", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ ...payload, timestamp: action.timestamp }),
        });
        if (res.ok) {
          const created = await res.json();
          if (tempId && created && created.id) {
            tempIdMap[tempId] = created.id;
          }
          const deleteTx = db.transaction(STORE_ORDER_ACTIONS, "readwrite");
          await deleteTx.store.delete(action.id);
          await deleteTx.done;
          logs.push({
            status: "success",
            message: `Order created (tempId: ${tempId || "N/A"}).`,
            id: action.id,
          });
        } else {
          logs.push({
            status: "error",
            message: `Order creation failed: ${await res.text()}`,
            id: action.id,
          });
        }
      } else if (type === "UPDATE_STATUS") {
        let finalOrderId = orderId;
        if (typeof orderId === "string" && orderId.startsWith("temp-")) {
          finalOrderId = tempIdMap[orderId] || orderId;
        }
        if (
          typeof finalOrderId === "number" ||
          !String(finalOrderId).startsWith("temp-")
        ) {
          const res = await apiFetch(`/api/orders/${finalOrderId}/status`, {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify(payload),
          });
          if (res.ok) {
            const deleteTx = db.transaction(STORE_ORDER_ACTIONS, "readwrite");
            await deleteTx.store.delete(action.id);
            await deleteTx.done;
            logs.push({
              status: "success",
              message: `Order #${finalOrderId} status updated.`,
              id: action.id,
            });
          } else {
            logs.push({
              status: "error",
              message: `Order #${finalOrderId} status update failed.`,
              id: action.id,
            });
          }
        }
      } else if (type === "EDIT_ORDER") {
        let finalOrderId = orderId;
        if (typeof orderId === "string" && orderId.startsWith("temp-")) {
          finalOrderId = tempIdMap[orderId] || orderId;
        }
        if (
          typeof finalOrderId === "number" ||
          !String(finalOrderId).startsWith("temp-")
        ) {
          const res = await apiFetch(`/api/orders/${finalOrderId}`, {
            method: "PUT",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ ...payload, id: finalOrderId }),
          });
          if (res.ok) {
            const deleteTx = db.transaction(STORE_ORDER_ACTIONS, "readwrite");
            await deleteTx.store.delete(action.id);
            await deleteTx.done;
            logs.push({
              status: "success",
              message: `Order #${finalOrderId} edited.`,
              id: action.id,
            });
          } else {
            logs.push({
              status: "error",
              message: `Order #${finalOrderId} edit failed.`,
              id: action.id,
            });
          }
        }
      } else if (type === "DELETE_ORDER") {
        let finalOrderId = orderId;
        if (typeof orderId === "string" && orderId.startsWith("temp-")) {
          finalOrderId = tempIdMap[orderId] || orderId;
        }
        if (
          typeof finalOrderId === "number" ||
          !String(finalOrderId).startsWith("temp-")
        ) {
          const res = await apiFetch(`/api/orders/${finalOrderId}`, {
            method: "DELETE",
            headers: { Authorization: `Bearer ${token}` },
          });
          if (res.ok) {
            const deleteTx = db.transaction(STORE_ORDER_ACTIONS, "readwrite");
            await deleteTx.store.delete(action.id);
            await deleteTx.done;
            logs.push({
              status: "success",
              message: `Order #${finalOrderId} deleted.`,
              id: action.id,
            });
          } else {
            logs.push({
              status: "error",
              message: `Order #${finalOrderId} delete failed.`,
              id: action.id,
            });
          }
        }
      }
    } catch (e: any) {
      logs.push({
        status: "error",
        message: `Action sync error: ${e.message}`,
        id: action.id,
      });
    }
    synced++;
    if (onProgress) onProgress(synced, total);
  }
  window.dispatchEvent(new Event("kota-pending-sync-changed"));
  return logs;
};

// ---------------- FULL BIDIRECTIONAL SYNC ENGINE ----------------

let activeSyncPromise: Promise<FullSyncResult> | null = null;

/**
 * Performs a full bidirectional sync whenever internet connectivity is present:
 * 1. Verifies authoritative license status & caches signed snapshot in both safeStorage & IndexedDB.
 * 2. Pushes all queued offline sales, order actions, and mutations to the server.
 * 3. Pulls fresh snapshots of settings, staff login hashes, inventory, KDS tickets, POS sales,
 *    and management datasets (expenses, stock movements, financial report, analytics, feedback)
 *    into local IndexedDB cache so the entire system can operate seamlessly offline.
 */
export const syncAllOnlineData = async (params: {
  token: string | null;
  userRole?: string;
  fetchWithAuth: (url: string, options?: RequestInit) => Promise<Response>;
  onLicenseRefreshed?: (data: {
    expiryDate: string;
    expired: boolean;
    serverNow?: number;
    licenseSignature?: string;
  }) => void;
}): Promise<FullSyncResult> => {
  if (activeSyncPromise) return activeSyncPromise;

  activeSyncPromise = (async (): Promise<FullSyncResult> => {
    const result: FullSyncResult = {
      pushedCount: 0,
      failedCount: 0,
      refreshedCaches: [],
    };

    if (typeof navigator !== "undefined" && !navigator.onLine) {
      return result;
    }

    const { token, userRole, fetchWithAuth, onLicenseRefreshed } = params;
    const isRealJwt = Boolean(token && !token.startsWith("offline-token"));

    // 1. Sync authoritative license status FIRST (prevents bypassing expired license on reconnect)
    try {
      const licRes = await apiFetch("/api/license");
      if (licRes.ok) {
        const licData = await licRes.json();
        if (licData?.expiryDate) {
          const snap = persistVerifiedLicenseSnapshot(
            licData.expiryDate,
            licData.serverNow,
            licData.licenseSignature,
          );
          await saveLicenseSnapshotToIDB(snap);
          result.refreshedCaches.push("license");
          result.licenseExpired = Boolean(licData.expired);
          if (onLicenseRefreshed) {
            onLicenseRefreshed(licData);
          }
          // If expired and user is not SUPER_ADMIN, halt pushing/pulling business data
          if (licData.expired && userRole && userRole !== "SUPER_ADMIN") {
            return result;
          }
        }
      }
    } catch {
      // Network might still be flaky; abort cleanly without throwing
      return result;
    }

    // 1.5. Anti-backslide barrier: if Super Admin wiped the DB while this device was offline,
    // discard any pre-wipe queued sales/mutations and flush stale operational caches BEFORE pushing
    if (isRealJwt) {
      try {
        const serverWipedAt = await getServerDbWipedAt();
        const lastSeenWipedAt = parseInt(
          safeStorage.getItem("last_seen_db_wiped_at") || "0",
          10,
        );
        if (serverWipedAt && serverWipedAt > (Number.isFinite(lastSeenWipedAt) ? lastSeenWipedAt : 0)) {
          await pruneOfflineQueuesBefore(serverWipedAt);
          await clearOperationalCachesOnly();
          safeStorage.setItem("last_seen_db_wiped_at", String(serverWipedAt));
        }
      } catch {
        // ignore transient errors
      }
    }

    // 2. Push queued offline records if we have a real server JWT
    if (isRealJwt && token) {
      const [salesLogs, orderLogs, mutLogs] = await Promise.all([
        syncOfflineSales(token),
        syncOfflineOrders(token),
        syncOfflineMutations(token),
      ]);
      const allLogs = [...salesLogs, ...orderLogs, ...mutLogs];
      result.pushedCount = allLogs.filter((l) => l.status === "success").length;
      result.failedCount = allLogs.filter((l) => l.status === "error").length;

      if (allLogs.length > 0) {
        saveSyncHistory({
          timestamp: new Date().toISOString(),
          synced: result.pushedCount,
          failed: result.failedCount,
        });
      }
    } else if (token?.startsWith("offline-token")) {
      result.offlineTokenSkippedPush = true;
    }

    const applySettingsPayload = async (setData: any) => {
      await setCacheItem("settings", setData);
      if (setData?.store_name) safeStorage.setItem("store_name", setData.store_name);
      if (setData?.receipt_footer) safeStorage.setItem("receipt_footer", setData.receipt_footer);
      if (setData?.zar_rate) safeStorage.setItem("zar_rate", String(setData.zar_rate));
      if (setData?.card_surcharge_percent !== undefined) {
        safeStorage.setItem("card_surcharge_percent", String(setData.card_surcharge_percent));
      }
      if (setData?.ecocash_surcharge_percent !== undefined) {
        safeStorage.setItem("ecocash_surcharge_percent", String(setData.ecocash_surcharge_percent));
      }
      if (setData?.quick_print_enabled !== undefined) {
        safeStorage.setItem("quick_print_enabled", String(setData.quick_print_enabled));
      }
      if (setData?.role_permissions) {
        safeStorage.setItem("role_permissions_cache", String(setData.role_permissions));
      }
      result.refreshedCaches.push("settings");
    };

    if (!isRealJwt) {
      try {
        const setRes = await apiFetch("/api/settings");
        if (setRes.ok) {
          await applySettingsPayload(await setRes.json());
        }
      } catch {
        // ignore
      }
      return result;
    }

    // 3 & 4. Pull settings + authenticated core operational caches in parallel
    const todayLocal = getLocalDateString(new Date());
    const coreFetches: Promise<void>[] = [
      fetchWithAuth("/api/settings")
        .then(async (r) => {
          if (r.ok) {
            await applySettingsPayload(await r.json());
          }
        })
        .catch(() => {}),

      // Offline login staff credentials (hashed) — server-fresh sync
      syncAllStaffForOfflineLogin()
        .then(async (list) => {
          if (Array.isArray(list) && list.length > 0) {
            await setCacheItem("synced_users", list);
            result.refreshedCaches.push("users");
          }
        })
        .catch(() => {}),

      // Inventory (meals, drinks, raw stock)
      fetchWithAuth("/api/inventory")
        .then(async (r) => {
          if (r.ok) {
            const d = await r.json();
            safeStorage.setItem("pos_inventory_cache", JSON.stringify(d));
            await setCacheItem("inventory", d);
            result.refreshedCaches.push("inventory");
          }
        })
        .catch(() => {}),

      // Today's KDS tickets (including completed so Show Done works offline)
      fetchWithAuth(`/api/kds/tickets?includeCompleted=true&date=${todayLocal}`)
        .then(async (r) => {
          if (r.ok) {
            const d = await r.json();
            await setCacheItem("kds_tickets", d);
            result.refreshedCaches.push("kds");
          }
        })
        .catch(() => {}),

      // Recent POS sales
      fetchWithAuth("/api/pos/sales")
        .then(async (r) => {
          if (r.ok) {
            const d = await r.json();
            await setCacheItem("pos_sales", d);
            result.refreshedCaches.push("sales");
          }
        })
        .catch(() => {}),
    ];

    // 5. Management caches for Manager / Super Admin
    if (userRole === "SUPER_ADMIN" || userRole === "ADMIN") {
      coreFetches.push(
        fetchWithAuth("/api/stock-movements")
          .then(async (r) => {
            if (r.ok) {
              await setCacheItem("stock_movements", await r.json());
              result.refreshedCaches.push("movements");
            }
          })
          .catch(() => {}),
        fetchWithAuth("/api/expenses")
          .then(async (r) => {
            if (r.ok) {
              await setCacheItem("expenses", await r.json());
              result.refreshedCaches.push("expenses");
            }
          })
          .catch(() => {}),
        fetchWithAuth("/api/financial/report")
          .then(async (r) => {
            if (r.ok) {
              await setCacheItem("financial_report", await r.json());
              result.refreshedCaches.push("financial_report");
            }
          })
          .catch(() => {}),
        fetchWithAuth("/api/analytics")
          .then(async (r) => {
            if (r.ok) {
              await setCacheItem("analytics", await r.json());
              result.refreshedCaches.push("analytics");
            }
          })
          .catch(() => {}),
        fetchWithAuth("/api/portal/feedback")
          .then(async (r) => {
            if (r.ok) {
              await setCacheItem("feedback", await r.json());
              result.refreshedCaches.push("feedback");
            }
          })
          .catch(() => {}),
        fetchWithAuth("/api/voided-receipts")
          .then(async (r) => {
            if (r.ok) {
              await setCacheItem("voided_receipts", await r.json());
              result.refreshedCaches.push("voids");
            }
          })
          .catch(() => {}),
        fetchWithAuth(`/api/eod/summary?date=${encodeURIComponent(getLocalDateString())}`)
          .then(async (r) => {
            if (r.ok) {
              const eod: DailyEodSummary = await r.json();
              await saveDailyEodSummaryToCache(eod);
              result.refreshedCaches.push("eod_summary");
            }
          })
          .catch(() => {}),
      );
    }

    await Promise.all(coreFetches);

    const nowIso = new Date().toISOString();
    safeStorage.setItem("mufasa_last_synced_at", nowIso);
    window.dispatchEvent(
      new CustomEvent("kota-data-synced", { detail: result }),
    );
    window.dispatchEvent(new Event("kota-pending-sync-changed"));
    return result;
  })().finally(() => {
    activeSyncPromise = null;
  });

  return activeSyncPromise;
};

/**
 * Removes any queued offline sales, order actions, or mutations recorded BEFORE a
 * Super Admin database wipe timestamp so stale offline tablets never push deleted
 * records back into a freshly wiped production database.
 */
export const pruneOfflineQueuesBefore = async (cutoffMs: number): Promise<number> => {
  let removed = 0;
  try {
    const db = await initDB();
    for (const storeName of [STORE_SALES, STORE_ORDER_ACTIONS, STORE_MUTATIONS]) {
      const readTx = db.transaction(storeName, "readonly");
      const allRows = await readTx.store.getAll();
      const staleIds = allRows
        .filter((row: any) => (Number(row.timestamp) || 0) < cutoffMs)
        .map((row: any) => row.id)
        .filter((id: any) => id !== undefined && id !== null);
      if (staleIds.length > 0) {
        const delTx = db.transaction(storeName, "readwrite");
        for (const id of staleIds) {
          await delTx.store.delete(id);
          removed++;
        }
        await delTx.done;
      }
    }
  } catch {
    // ignore IndexedDB prune errors
  }
  if (removed > 0) {
    window.dispatchEvent(new Event("kota-pending-sync-changed"));
  }
  return removed;
};

/**
 * Clears operational data caches (inventory, sales, KDS, finance) without deleting
 * offline auth credentials (synced_users), verified license snapshots, or post-wipe queues.
 */
export const clearOperationalCachesOnly = async (): Promise<void> => {
  try {
    const db = await initDB();
    const preservedUsers = await db.get(STORE_CACHE, "synced_users").catch(() => null);
    const preservedLicense = await db.get(STORE_CACHE, "license_snapshot").catch(() => null);
    await db.clear(STORE_CACHE);
    if (preservedUsers) {
      await db.put(STORE_CACHE, preservedUsers).catch(() => {});
    }
    if (preservedLicense) {
      await db.put(STORE_CACHE, preservedLicense).catch(() => {});
    }
  } catch {
    // ignore IndexedDB clear errors
  }

  const keysToRemove = [
    "pos_inventory_cache",
    "mufasa_last_synced_at",
    "idb_fallback_inventory",
    "idb_fallback_pos_sales",
    "idb_fallback_kds_tickets",
    "idb_fallback_stock_movements",
    "idb_fallback_expenses",
    "idb_fallback_financial_report",
    "idb_fallback_analytics",
    "idb_fallback_feedback",
    "idb_fallback_voided_receipts",
    "idb_fallback_eod_summaries_by_date",
    "idb_fallback_eod_summary_latest",
  ];
  for (const k of keysToRemove) {
    safeStorage.removeItem(k);
  }
  window.dispatchEvent(new Event("kota-data-synced"));
};

/**
 * Clears local offline queues and cached operational snapshots after a Super Admin
 * database wipe or backup restore while preserving offline staff credentials,
 * verified license snapshot, authentication, and paired printer settings.
 */
export const clearAllOfflineCaches = async (): Promise<void> => {
  try {
    const db = await initDB();
    const preservedUsers = await db.get(STORE_CACHE, "synced_users").catch(() => null);
    const preservedLicense = await db.get(STORE_CACHE, "license_snapshot").catch(() => null);
    await Promise.all([
      db.clear(STORE_SALES),
      db.clear(STORE_ORDER_ACTIONS),
      db.clear(STORE_MUTATIONS),
      db.clear(STORE_CACHE),
    ]);
    if (preservedUsers) {
      await db.put(STORE_CACHE, preservedUsers).catch(() => {});
    }
    if (preservedLicense) {
      await db.put(STORE_CACHE, preservedLicense).catch(() => {});
    }
  } catch {
    // ignore IndexedDB clear errors
  }

  const keysToRemove = [
    "pos_inventory_cache",
    "mufasa_last_synced_at",
    "idb_fallback_inventory",
    "idb_fallback_pos_sales",
    "idb_fallback_kds_tickets",
    "idb_fallback_stock_movements",
    "idb_fallback_expenses",
    "idb_fallback_financial_report",
    "idb_fallback_analytics",
    "idb_fallback_feedback",
    "idb_fallback_voided_receipts",
    "idb_fallback_eod_summaries_by_date",
    "idb_fallback_eod_summary_latest",
  ];
  for (const k of keysToRemove) {
    safeStorage.removeItem(k);
  }
  window.dispatchEvent(new Event("kota-pending-sync-changed"));
  window.dispatchEvent(new Event("kota-data-synced"));
};

