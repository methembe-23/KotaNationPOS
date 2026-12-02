import bcrypt from "bcryptjs";
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type DocumentReference,
  type DocumentData,
  type WriteBatch,
} from "firebase/firestore";
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
} from "firebase/auth";
import {
  auth,
  db,
  getSecondaryAuth,
  handleFirestoreError,
  OperationType,
} from "./firebase";
import { safeStorage } from "./safeStorage";

const COLLECTION_TTL_MS: Record<string, number> = {
  inventory_items: 60_000,
  app_settings: 60_000,
  staff_accounts: 60_000,
  activity_logs: 30_000,
  cloud_backups: 30_000,
  device_sync_status: 30_000,
  pos_transactions: 25_000,
  pos_transaction_items: 25_000,
  stock_movements: 25_000,
  expenses: 25_000,
  till_shifts: 25_000,
  customer_feedback: 25_000,
  balance_sheet_entries: 25_000,
};

const COLLECTION_STALE_MS = 5 * 60_000;

const collectionListCache = new Map<
  string,
  { data: any[]; expiresAt: number; staleUntil: number }
>();
const inflightListCache = new Map<string, Promise<any[]>>();
const tillShiftDocCache = new Map<string, { data: any | null; expiresAt: number }>();
let licenseCache: { uid: string; value: string; expiresAt: number } | null = null;
let posTxCounterCache: { uid: string; value: number } | null = null;
let lastFastUniqueIntId = 0;

function generateFastUniqueIntId(): number {
  const base = Date.now() * 100;
  lastFastUniqueIntId = base > lastFastUniqueIntId ? base : lastFastUniqueIntId + 1;
  return lastFastUniqueIntId;
}

function getCollectionCacheKey(colName: string): string {
  const ownerEmail = getOwnerEmail();
  const uid = auth.currentUser?.uid || "anon";
  return `${uid}::${ownerEmail}::${colName}`;
}

function collectionFromPath(path: string): string {
  return path.split("/")[0] || "";
}

function upsertCacheDoc(colName: string, docId: string, docData: Record<string, any>) {
  const key = getCollectionCacheKey(colName);
  const existing = collectionListCache.get(key);
  if (!existing) return;
  const ttl = COLLECTION_TTL_MS[colName] ?? 25_000;
  const now = Date.now();
  const normalized = { ...docData, _docId: String(docId) };
  const idx = existing.data.findIndex((d) => String(d._docId ?? d.id) === String(docId));
  const nextData = [...existing.data];
  if (idx >= 0) {
    nextData[idx] = normalized;
  } else {
    nextData.push(normalized);
  }
  collectionListCache.set(key, {
    data: nextData,
    expiresAt: now + ttl,
    staleUntil: now + COLLECTION_STALE_MS,
  });
}

function patchCacheDoc(colName: string, docId: string, partial: Record<string, any>) {
  const key = getCollectionCacheKey(colName);
  const existing = collectionListCache.get(key);
  if (!existing) return;
  const ttl = COLLECTION_TTL_MS[colName] ?? 25_000;
  const now = Date.now();
  const idx = existing.data.findIndex((d) => String(d._docId ?? d.id) === String(docId));
  if (idx < 0) return;
  const nextData = [...existing.data];
  nextData[idx] = { ...nextData[idx], ...partial };
  collectionListCache.set(key, {
    data: nextData,
    expiresAt: now + ttl,
    staleUntil: now + COLLECTION_STALE_MS,
  });
}

function removeCacheDoc(colName: string, docId: string) {
  const key = getCollectionCacheKey(colName);
  const existing = collectionListCache.get(key);
  if (!existing) return;
  const ttl = COLLECTION_TTL_MS[colName] ?? 25_000;
  const now = Date.now();
  const nextData = existing.data.filter(
    (d) => String(d._docId ?? d.id) !== String(docId),
  );
  collectionListCache.set(key, {
    data: nextData,
    expiresAt: now + ttl,
    staleUntil: now + COLLECTION_STALE_MS,
  });
}

function invalidateCollectionCache(...colNames: string[]) {
  if (colNames.length === 0) {
    collectionListCache.clear();
    inflightListCache.clear();
    tillShiftDocCache.clear();
    licenseCache = null;
    posTxCounterCache = null;
    return;
  }
  for (const colName of colNames) {
    if (!colName) continue;
    if (colName === "app_settings") {
      licenseCache = null;
    }
    if (colName === "till_shifts") {
      tillShiftDocCache.clear();
    }
    for (const key of Array.from(collectionListCache.keys())) {
      if (key.endsWith(`::${colName}`)) collectionListCache.delete(key);
    }
    for (const key of Array.from(inflightListCache.keys())) {
      if (key.endsWith(`::${colName}`)) inflightListCache.delete(key);
    }
  }
}

async function safeGetDoc(ref: DocumentReference<DocumentData>) {
  try {
    return await getDoc(ref);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, ref.path);
  }
}

async function safeSetDoc(
  ref: DocumentReference<DocumentData>,
  data: DocumentData,
  opts?: { skipInvalidate?: boolean },
) {
  try {
    await setDoc(ref, data);
    if (!opts?.skipInvalidate) {
      invalidateCollectionCache(collectionFromPath(ref.path));
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, ref.path);
  }
}

async function safeUpdateDoc(
  ref: DocumentReference<DocumentData>,
  data: DocumentData,
  opts?: { skipInvalidate?: boolean },
) {
  try {
    await updateDoc(ref, data);
    if (!opts?.skipInvalidate) {
      invalidateCollectionCache(collectionFromPath(ref.path));
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, ref.path);
  }
}

async function safeDeleteDoc(
  ref: DocumentReference<DocumentData>,
  opts?: { skipInvalidate?: boolean },
) {
  try {
    await deleteDoc(ref);
    if (!opts?.skipInvalidate) {
      invalidateCollectionCache(collectionFromPath(ref.path));
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, ref.path);
  }
}

async function safeCommitBatch(
  batch: WriteBatch,
  path: string,
  opts?: { skipInvalidate?: boolean },
) {
  try {
    await batch.commit();
    if (!opts?.skipInvalidate) {
      invalidateCollectionCache(collectionFromPath(path));
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

const DEFAULT_LICENSE_EXPIRY = "2027-12-31";
const BOOTSTRAPPED_ADMIN_EMAIL = "kotanationzw@gmail.com";
const SUPER_ADMIN_STAFF_EMAIL = "methembe@mufasatakeaways.local";
const MANAGER_STAFF_EMAIL = "nokuthaba@mufasatakeaways.local";
const STORE_OWNER_EMAIL = BOOTSTRAPPED_ADMIN_EMAIL;

const WRITABLE_SETTINGS_KEYS = new Set([
  "store_name",
  "store_tagline",
  "business_name",
  "business_address",
  "business_phone",
  "receipt_footer",
  "zar_rate",
  "exchange_rate",
  "card_surcharge_percent",
  "ecocash_surcharge_percent",
  "tax_enabled",
  "tax_rate",
  "auto_reconcile",
  "quick_print_enabled",
  "role_permissions",
  "logo_url",
]);

const PUBLIC_SETTINGS_KEYS = new Set([
  ...WRITABLE_SETTINGS_KEYS,
  "license_expiry_date",
]);

export interface ActiveOperator {
  id: number;
  email: string;
  name: string;
  username: string;
  role: string;
  branch?: string;
}

let activeOperatorOverride: ActiveOperator | null = null;
let seededForOwner: string | null = null;
let seedInFlight: Promise<void> | null = null;

export function setActivePosOperator(op: ActiveOperator | null) {
  activeOperatorOverride = op;
}

function getOwnerEmail(): string {
  return STORE_OWNER_EMAIL;
}

function toIso(val: any, fallback = new Date().toISOString()): string {
  if (!val) return fallback;
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (typeof val?.toDate === "function") return val.toDate().toISOString();
  if (val instanceof Date) return val.toISOString();
  if (typeof val === "string") return val;
  return fallback;
}

function getLocalTodayStr(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function parseLocalDayBounds(dateStr: string): { start: Date; end: Date } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) return null;
  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10) - 1;
  const day = parseInt(match[3], 10);
  return {
    start: new Date(year, month, day, 0, 0, 0, 0),
    end: new Date(year, month, day, 23, 59, 59, 999),
  };
}

function computeLicenseMeta(expiryDate: string) {
  const serverNow = Date.now();
  const now = new Date(serverNow);
  const todayLocal = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(expiryDate.trim());
  let daysRemaining = 0;
  if (match) {
    const expLocal = new Date(
      parseInt(match[1], 10),
      parseInt(match[2], 10) - 1,
      parseInt(match[3], 10),
    );
    daysRemaining = Math.round(
      (expLocal.getTime() - todayLocal.getTime()) / (1000 * 60 * 60 * 24),
    );
  }
  const expired = getLocalTodayStr(now) > expiryDate || daysRemaining < 0;
  let status: "ACTIVE" | "EXPIRING_SOON" | "EXPIRED" = "ACTIVE";
  if (expired) status = "EXPIRED";
  else if (daysRemaining <= 5) status = "EXPIRING_SOON";

  // Client-verifiable HMAC-like signature matching server shape
  const licenseSignature = `fs-${expiryDate}-${serverNow}`;
  return {
    expiryDate,
    expired,
    daysRemaining,
    status,
    serverNow,
    licenseSignature,
  };
}

async function sha256Hex(input: string): Promise<string> {
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const buf = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(input),
    );
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  let hash = 0;
  for (let i = 0; i < input.length; i++) {
    hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function jsonResponse(body: any, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

function textResponse(
  body: string,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(body, { status, headers });
}

class ApiHttpError extends Error {
  status: number;
  payload: any;
  constructor(status: number, payload: any) {
    super(payload?.error || "API Error");
    this.status = status;
    this.payload = payload;
  }
}

async function nextId(counterName: string): Promise<number> {
  const ownerEmail = getOwnerEmail();
  const ref = doc(db, "counters", counterName);
  try {
    return await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      const current = snap.exists() ? Number(snap.data().value || 0) : 0;
      const next = current + 1;
      tx.set(ref, {
        value: next,
        ownerEmail,
        updatedAt: serverTimestamp(),
      });
      return next;
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `counters/${counterName}`);
  }
}

async function reserveIdBlock(counterName: string, count: number): Promise<number> {
  if (count <= 0) return 1;
  const ownerEmail = getOwnerEmail();
  const ref = doc(db, "counters", counterName);
  try {
    return await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      const current = snap.exists() ? Number(snap.data().value || 0) : 0;
      const nextEnd = current + count;
      tx.set(ref, {
        value: nextEnd,
        ownerEmail,
        updatedAt: serverTimestamp(),
      });
      return current + 1;
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `counters/${counterName}`);
  }
}

async function setCounterValue(counterName: string, value: number): Promise<void> {
  const ownerEmail = getOwnerEmail();
  const ref = doc(db, "counters", counterName);
  const safeVal = Math.max(0, Math.floor(value));
  try {
    await setDoc(ref, {
      value: safeVal,
      ownerEmail,
      updatedAt: serverTimestamp(),
    });
    if (counterName === "pos_transactions" && auth.currentUser?.uid) {
      posTxCounterCache = { uid: auth.currentUser.uid, value: safeVal };
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `counters/${counterName}`);
  }
}

async function getNextPosTransactionIdFast(): Promise<number> {
  const uid = auth.currentUser?.uid || "anon";
  if (posTxCounterCache && posTxCounterCache.uid === uid) {
    posTxCounterCache.value += 1;
    return posTxCounterCache.value;
  }

  let current = 0;
  try {
    const snap = await getDoc(doc(db, "counters", "pos_transactions"));
    if (snap.exists()) {
      current = Number(snap.data().value || 0);
    }
  } catch {
    // Fallback to cached pos_transactions max id below
  }

  const cachedTxEntry = collectionListCache.get(getCollectionCacheKey("pos_transactions"));
  if (cachedTxEntry && Array.isArray(cachedTxEntry.data)) {
    for (const row of cachedTxEntry.data) {
      const idNum = Number(row.id || 0);
      if (Number.isFinite(idNum) && idNum > current) {
        current = idNum;
      }
    }
  }

  const next = Math.max(1, Math.floor(current) + 1);
  posTxCounterCache = { uid, value: next };
  return next;
}

export async function warmPosCheckoutCaches(): Promise<void> {
  if (!auth.currentUser) return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  const uid = auth.currentUser.uid;
  try {
    await Promise.all([
      getDoc(doc(db, "counters", "pos_transactions"))
        .then((snap) => {
          const val = snap.exists() ? Number(snap.data().value || 0) : 0;
          if (!posTxCounterCache || posTxCounterCache.uid !== uid) {
            posTxCounterCache = { uid, value: val };
          } else if (val > posTxCounterCache.value) {
            posTxCounterCache.value = val;
          }
        })
        .catch(() => {}),
      listCollectionDocs("inventory_items").catch(() => []),
      listCollectionDocs("pos_transactions").catch(() => []),
      listCollectionDocs("pos_transaction_items").catch(() => []),
    ]);
  } catch {
    // Warmup is best-effort
  }
}

type CollectionSubscriber = (rows: any[]) => void;

interface ActiveCollectionListener {
  unsub: () => void;
  subscribers: Set<CollectionSubscriber>;
  lastRows: any[] | null;
}

const activeRealtimeListeners = new Map<string, ActiveCollectionListener>();

export function clearRealtimeListeners(): void {
  for (const entry of activeRealtimeListeners.values()) {
    try {
      entry.unsub();
    } catch {
      // ignore
    }
  }
  activeRealtimeListeners.clear();
  midnightBackupConfirmedDate = null;
  invalidateCollectionCache();
}

export function subscribeToStoreCollection<T = any>(
  colName: string,
  onData: (rows: T[]) => void,
): () => void {
  if (!auth.currentUser) {
    return () => {};
  }
  const ownerEmail = getOwnerEmail();
  const uid = auth.currentUser.uid;
  const cacheKey = `${uid}::${ownerEmail}::${colName}`;
  const ttl = COLLECTION_TTL_MS[colName] ?? 25_000;

  let entry = activeRealtimeListeners.get(cacheKey);
  if (!entry) {
    const subscribers = new Set<CollectionSubscriber>();
    const q = query(
      collection(db, colName),
      where("ownerEmail", "==", ownerEmail),
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const rows = snap.docs.map((d) => ({ ...d.data(), _docId: d.id }));
        const now = Date.now();
        collectionListCache.set(cacheKey, {
          data: rows,
          expiresAt: now + ttl,
          staleUntil: now + COLLECTION_STALE_MS,
        });
        if (colName === "pos_transactions") {
          let maxId = 0;
          for (const r of rows as any[]) {
            const n = Number(r.id || 0);
            if (Number.isFinite(n) && n > maxId) maxId = n;
          }
          if (maxId > 0) {
            if (!posTxCounterCache || posTxCounterCache.uid !== uid) {
              posTxCounterCache = { uid, value: maxId };
            } else if (maxId > posTxCounterCache.value) {
              posTxCounterCache.value = maxId;
            }
          }
        }
        const current = activeRealtimeListeners.get(cacheKey);
        if (current) {
          current.lastRows = rows;
          current.subscribers.forEach((cb) => {
            try {
              cb([...rows]);
            } catch (cbErr) {
              console.error(`Realtime subscriber error (${colName}):`, cbErr);
            }
          });
        }
      },
      (error) => {
        console.error(`Firestore sync error (${colName}):`, error);
      },
    );
    entry = { unsub, subscribers, lastRows: null };
    activeRealtimeListeners.set(cacheKey, entry);
  }

  const listener: CollectionSubscriber = (rows) => onData(rows as T[]);
  entry.subscribers.add(listener);

  if (entry.lastRows) {
    onData([...entry.lastRows] as T[]);
  } else {
    const cached = collectionListCache.get(cacheKey);
    if (cached && Array.isArray(cached.data)) {
      onData([...cached.data] as T[]);
    }
  }

  return () => {
    const current = activeRealtimeListeners.get(cacheKey);
    if (!current) return;
    current.subscribers.delete(listener);
    if (current.subscribers.size === 0) {
      try {
        current.unsub();
      } catch {
        // ignore
      }
      activeRealtimeListeners.delete(cacheKey);
    }
  };
}

export function formatInventoryDocs(items: any[]) {
  return [...items]
    .sort((a, b) => Number(a.id) - Number(b.id))
    .map((item) => ({
      ...item,
      lastUpdated: toIso(item.lastUpdated),
      sellingPrice: parseFloat(item.price || "0"),
      costPrice: parseFloat(item.cogs || "0"),
      currentStock: parseFloat(item.currentStock || "0"),
      minStockLevel: parseFloat(item.lowStockThreshold || "0"),
    }));
}

export function subscribeInventoryItems(onItems: (items: any[]) => void): () => void {
  return subscribeToStoreCollection("inventory_items", (rows) => {
    onItems(formatInventoryDocs(rows));
  });
}

export function subscribeRecentPosSales(onSales: (sales: any[]) => void): () => void {
  let latestTxs: any[] | null = null;
  let latestItems: any[] | null = null;
  let latestInv: any[] = [];

  const emit = () => {
    if (!latestTxs || !latestItems) return;
    const invById = new Map(latestInv.map((i) => [i.id, i]));
    const filtered = latestTxs
      .filter((t) => t.status !== "VOIDED")
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
      .slice(0, 100);

    const itemsByTxId = new Map<number, any[]>();
    for (const i of latestItems) {
      const inv = invById.get(i.itemId);
      const list = itemsByTxId.get(i.transactionId) || [];
      const qty = parseFloat(i.quantity || "1");
      const price = parseFloat(i.unitPrice || "0");
      list.push({
        ...i,
        name: i.itemName || inv?.name || "Item",
        itemName: i.itemName || inv?.name || "Item",
        category: i.itemCategory || inv?.category || "MEAL",
        itemCategory: i.itemCategory || inv?.category || "MEAL",
        quantity: qty,
        unitPrice: price,
        totalCost: qty * price,
      });
      itemsByTxId.set(i.transactionId, list);
    }

    onSales(
      filtered.map((tx) => ({
        ...tx,
        timestamp: tx.date,
        totalAmount: parseFloat(tx.totalAmount || "0"),
        subtotalAmount: parseFloat(tx.subtotalAmount || tx.totalAmount || "0"),
        taxAmount: parseFloat(tx.taxAmount || "0"),
        amountPaid: parseFloat(tx.amountPaid || tx.totalAmount || "0"),
        changeAmount: parseFloat(tx.changeAmount || "0"),
        ticketNumber: tx.ticketNumber || `#ORD-${1000 + tx.id}`,
        items: itemsByTxId.get(tx.id) || [],
      })),
    );
  };

  const u1 = subscribeToStoreCollection("pos_transactions", (rows) => {
    latestTxs = rows;
    emit();
  });
  const u2 = subscribeToStoreCollection("pos_transaction_items", (rows) => {
    latestItems = rows;
    emit();
  });
  const u3 = subscribeToStoreCollection("inventory_items", (rows) => {
    latestInv = rows;
    emit();
  });

  return () => {
    u1();
    u2();
    u3();
  };
}

export function subscribeKitchenTickets(
  options: { includeCompleted: boolean; date: string },
  onTickets: (tickets: any[]) => void,
): () => void {
  let latestTxs: any[] | null = null;
  let latestItems: any[] | null = null;
  let latestInv: any[] = [];

  const emit = () => {
    if (!latestTxs || !latestItems) return;
    const invById = new Map(latestInv.map((i) => [i.id, i]));
    const allTxs = latestTxs
      .filter((t) => t.status !== "VOIDED")
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
      .slice(0, 250);

    const eligibleTxs = allTxs.filter((tx) => {
      if (tx.kitchenStatus !== "COMPLETED") return true;
      if (!options.includeCompleted) return false;
      const txDateObj = tx.date ? new Date(tx.date) : new Date();
      const txIsoDay = txDateObj.toISOString().split("T")[0];
      const reqDateObj = new Date(`${options.date}T12:00:00Z`);
      const diffHours =
        Math.abs(txDateObj.getTime() - reqDateObj.getTime()) / (1000 * 60 * 60);
      return txIsoDay === options.date || diffHours <= 36;
    });

    const txIdSet = new Set(eligibleTxs.map((t) => t.id));
    const itemsByTxId = new Map<number, any[]>();
    for (const ri of latestItems) {
      if (!txIdSet.has(ri.transactionId)) continue;
      const inv = invById.get(ri.itemId);
      const category = String(
        ri.itemCategory || inv?.category || "MEAL",
      ).toUpperCase();
      if (category !== "MEAL") continue;
      const list = itemsByTxId.get(ri.transactionId) || [];
      list.push({
        id: ri.id,
        itemId: ri.itemId,
        name: ri.itemName || inv?.name || "Meal Item",
        category,
        subCategory: inv?.subCategory || "",
        addons: ri.addons || "",
        cookingNotes: ri.cookingNotes || "",
        quantity: parseFloat(ri.quantity || "1"),
      });
      itemsByTxId.set(ri.transactionId, list);
    }

    const tickets: any[] = [];
    for (const tx of eligibleTxs) {
      const mealItems = itemsByTxId.get(tx.id);
      if (mealItems && mealItems.length > 0) {
        tickets.push({
          id: tx.id,
          ticketNumber: tx.ticketNumber || `#ORD-${1000 + tx.id}`,
          orderType: tx.orderType,
          kitchenStatus: tx.kitchenStatus,
          cookingNotes: tx.cookingNotes || "",
          date: tx.date,
          status: tx.status,
          cashierName: tx.cashierName || "CASHIER",
          items: mealItems,
        });
      }
    }
    onTickets(tickets);
  };

  const u1 = subscribeToStoreCollection("pos_transactions", (rows) => {
    latestTxs = rows;
    emit();
  });
  const u2 = subscribeToStoreCollection("pos_transaction_items", (rows) => {
    latestItems = rows;
    emit();
  });
  const u3 = subscribeToStoreCollection("inventory_items", (rows) => {
    latestInv = rows;
    emit();
  });

  return () => {
    u1();
    u2();
    u3();
  };
}

export function subscribeStockMovements(
  onMovements: (movements: any[]) => void,
): () => void {
  let latestMovs: any[] | null = null;
  let latestInv: any[] = [];

  const emit = () => {
    if (!latestMovs) return;
    const invMap = new Map(latestInv.map((i) => [i.id, i]));
    const sorted = [...latestMovs].sort(
      (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
    );
    onMovements(
      sorted.slice(0, 200).map((m) => {
        const item = invMap.get(m.itemId);
        return {
          id: m.id,
          itemId: m.itemId,
          itemName: item?.name || "Item",
          category: item?.category || "RAW_STOCK",
          unit: item?.unit || "unit",
          itemUnit: item?.unit || "unit",
          type: m.type,
          movementType: m.type,
          quantity: parseFloat(m.quantity || "0"),
          date: m.date,
          timestamp: m.date,
          reason: m.reason || "",
        };
      }),
    );
  };

  const u1 = subscribeToStoreCollection("stock_movements", (rows) => {
    latestMovs = rows;
    emit();
  });
  const u2 = subscribeToStoreCollection("inventory_items", (rows) => {
    latestInv = rows;
    emit();
  });

  return () => {
    u1();
    u2();
  };
}

export function subscribeCloudBackups(
  onUpdate: (payload: {
    config: {
      autoBackupEnabled: boolean;
      lastBackupAt: string | null;
      lastMidnightBackupDate: string | null;
      nextMidnightAt: string;
      retentionDays: number;
      scheduleLabel: string;
    };
    backups: Array<{
      id: number;
      backupDate: string;
      triggerType: string;
      status: string;
      storageTarget: string;
      checksum: string;
      sizeBytes: number;
      recordCounts: Record<string, number>;
      createdBy: string;
      createdAt: string;
    }>;
  }) => void,
): () => void {
  let latestSettings: any[] | null = null;
  let latestBackups: any[] | null = null;

  const emit = () => {
    if (latestSettings === null || latestBackups === null) return;
    const map = new Map(latestSettings.map((r) => [r.key, r.value]));
    const now = new Date();
    const nextMid = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + 1,
      0,
      0,
      0,
      0,
    );
    const sorted = [...latestBackups].sort((a, b) => Number(b.id) - Number(a.id));
    onUpdate({
      config: {
        autoBackupEnabled: map.get("auto_backup_enabled") !== "false",
        lastBackupAt: map.get("last_cloud_backup_at") || null,
        lastMidnightBackupDate: map.get("last_midnight_backup_date") || null,
        nextMidnightAt: nextMid.toISOString(),
        retentionDays: CLOUD_BACKUP_RETENTION_DAYS,
        scheduleLabel: "Daily at 00:00 (Midnight)",
      },
      backups: sorted.map((b) => ({
        id: Number(b.id),
        backupDate: String(b.backupDate || ""),
        triggerType: String(b.triggerType || "MANUAL"),
        status: String(b.status || "COMPLETED"),
        storageTarget: String(b.storageTarget || "CLOUD_FIRESTORE_VAULT"),
        checksum: String(b.checksum || ""),
        sizeBytes: Number(b.sizeBytes || 0),
        recordCounts: b.recordCounts || {},
        createdBy: String(b.createdBy || "SYSTEM"),
        createdAt: toIso(b.createdAt),
      })),
    });
  };

  const u1 = subscribeToStoreCollection("app_settings", (rows) => {
    latestSettings = rows;
    emit();
  });
  const u2 = subscribeToStoreCollection("cloud_backups", (rows) => {
    latestBackups = rows;
    emit();
  });

  return () => {
    u1();
    u2();
  };
}

export function subscribeLicenseExpiry(
  onUpdate: (meta: ReturnType<typeof computeLicenseMeta>) => void,
): () => void {
  const ref = doc(db, "app_settings", "license_expiry_date");
  return onSnapshot(
    ref,
    (snap) => {
      const cacheUid = auth.currentUser?.uid || "__public__";
      const fromCache = snap.metadata.fromCache;
      if (snap.exists() && snap.data()?.value) {
        const val = String(snap.data().value).trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(val)) {
          licenseCache = { uid: cacheUid, value: val, expiresAt: Date.now() + 15_000 };
          onUpdate(computeLicenseMeta(val));
          return;
        }
      }
      // Only fall back to default when the server explicitly confirmed the document does not exist
      if (!snap.exists() && !fromCache) {
        licenseCache = {
          uid: cacheUid,
          value: DEFAULT_LICENSE_EXPIRY,
          expiresAt: Date.now() + 15_000,
        };
        onUpdate(computeLicenseMeta(DEFAULT_LICENSE_EXPIRY));
      }
    },
    (err) => {
      console.warn("License real-time sync warning:", err);
    },
  );
}

export function subscribeDbWipeMarker(
  onWipeTimestamp: (wipeTs: number) => void,
): () => void {
  if (!auth.currentUser) return () => {};
  const ref = doc(db, "app_settings", "db_wiped_at");
  return onSnapshot(
    ref,
    (snap) => {
      if (snap.exists() && snap.data()?.value) {
        const parsed = parseInt(String(snap.data().value), 10);
        if (Number.isFinite(parsed) && parsed > 0) {
          onWipeTimestamp(parsed);
        }
      }
    },
    () => {
      // Ignore permission/offline errors when signed out
    },
  );
}

export async function getServerDbWipedAt(): Promise<number | null> {
  if (!auth.currentUser) return null;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return null;
  try {
    const snap = await getDocFromServer(doc(db, "app_settings", "db_wiped_at"));
    if (snap.exists() && snap.data()?.value) {
      const parsed = parseInt(String(snap.data().value), 10);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  } catch {
    // Fallback to regular getDoc if server check transiently fails
    try {
      const snap = await getDoc(doc(db, "app_settings", "db_wiped_at"));
      if (snap.exists() && snap.data()?.value) {
        const parsed = parseInt(String(snap.data().value), 10);
        if (Number.isFinite(parsed) && parsed > 0) return parsed;
      }
    } catch {
      return null;
    }
  }
  return null;
}

export function normalizeUsernameKey(raw: string): string {
  return String(raw || "")
    .split("@")[0]
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]/g, "")
    .slice(0, 80);
}

const VALID_LOCAL_LOGIN_HANDLE_RE =
  /^[a-z0-9_-]+@(mufasatakeaways|mufasarestaurant)\.local$/;

async function upsertStaffLoginDirectory(
  usernameKey: string,
  loginHandle: string,
): Promise<void> {
  const key = normalizeUsernameKey(usernameKey);
  const handle = String(loginHandle || "").trim().toLowerCase();
  if (!key || !VALID_LOCAL_LOGIN_HANDLE_RE.test(handle)) return;
  try {
    await setDoc(doc(db, "staff_login_directory", key), {
      usernameKey: key,
      loginHandle: handle,
      ownerEmail: getOwnerEmail(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    console.warn("staff_login_directory write failed:", err);
  }
}

async function deleteStaffLoginDirectory(usernameKey: string): Promise<void> {
  const key = normalizeUsernameKey(usernameKey);
  if (!key) return;
  try {
    await deleteDoc(doc(db, "staff_login_directory", key));
  } catch {
    // ignore if entry did not exist
  }
}

export async function resolveStaffLoginEmail(
  usernameInput: string,
): Promise<string | null> {
  const key = normalizeUsernameKey(usernameInput);
  if (!key) return null;
  const ref = doc(db, "staff_login_directory", key);
  try {
    const isOnline =
      typeof navigator === "undefined" ? true : navigator.onLine !== false;
    let snap;
    if (isOnline) {
      try {
        snap = await getDocFromServer(ref);
      } catch {
        snap = await getDoc(ref);
      }
    } else {
      snap = await getDoc(ref);
    }
    if (snap && snap.exists()) {
      const handle = String(snap.data()?.loginHandle || "")
        .trim()
        .toLowerCase();
      if (VALID_LOCAL_LOGIN_HANDLE_RE.test(handle)) {
        return handle;
      }
    }
  } catch {
    // fallback to default domain candidates
  }
  return null;
}

export function upsertSyncedUserForOfflineLogin(
  userRecord: {
    id?: number;
    email?: string;
    username?: string;
    name?: string;
    role?: string;
    branch?: string;
    passwordHash?: string;
  },
  rawPassword?: string,
): any[] {
  let existing: any[] = [];
  try {
    const raw = safeStorage.getItem("synced_users");
    const parsed = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) existing = parsed;
  } catch {
    existing = [];
  }

  const emailLower = String(userRecord.email || "").trim().toLowerCase();
  const usernameNorm = String(userRecord.username || emailLower.split("@")[0] || "")
    .trim()
    .toUpperCase();
  const normalizedKey =
    normalizeUsernameKey(userRecord.username || userRecord.name || emailLower) ||
    emailLower;
  if (!normalizedKey) return existing;

  const existingMatch = existing.find((u) => {
    const ue = String(u.email || "").trim().toLowerCase();
    const uk = normalizeUsernameKey(u.username || u.name || ue);
    return (
      (emailLower && ue === emailLower) ||
      (normalizedKey && uk === normalizedKey)
    );
  });

  const computedHash = rawPassword
    ? bcrypt.hashSync(rawPassword, 8)
    : userRecord.passwordHash || existingMatch?.passwordHash || "";

  const nextEntry = {
    id: Number(userRecord.id ?? existingMatch?.id ?? 1),
    email: userRecord.email || existingMatch?.email || "",
    username: usernameNorm || existingMatch?.username || "",
    name: userRecord.name || existingMatch?.name || usernameNorm,
    role: userRecord.role || existingMatch?.role || "CASHIER",
    branch: userRecord.branch || existingMatch?.branch || "MAIN",
    passwordHash: computedHash,
  };

  const map = new Map<string, any>();
  for (const u of existing) {
    const k =
      normalizeUsernameKey(u.username || u.name || u.email) ||
      String(u.email || u.id || "").trim().toLowerCase();
    if (k) map.set(k, u);
  }
  map.set(normalizedKey, nextEntry);
  const merged = Array.from(map.values());
  safeStorage.setItem("synced_users", JSON.stringify(merged));
  return merged;
}

export function removeSyncedUserForOfflineLogin(userRecord: {
  id?: number;
  email?: string;
  username?: string;
  name?: string;
}): any[] {
  let existing: any[] = [];
  try {
    const raw = safeStorage.getItem("synced_users");
    const parsed = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) existing = parsed;
  } catch {
    existing = [];
  }
  const targetId = userRecord.id != null ? Number(userRecord.id) : null;
  const targetEmail = String(userRecord.email || "").trim().toLowerCase();
  const targetKey = normalizeUsernameKey(
    userRecord.username || userRecord.name || userRecord.email || "",
  );
  const filtered = existing.filter((u) => {
    if (targetId != null && Number(u.id) === targetId) return false;
    const ue = String(u.email || "").trim().toLowerCase();
    if (targetEmail && ue === targetEmail) return false;
    const uk = normalizeUsernameKey(u.username || u.name || u.email || "");
    if (targetKey && uk === targetKey) return false;
    return true;
  });
  safeStorage.setItem("synced_users", JSON.stringify(filtered));
  return filtered;
}

export async function syncAllStaffForOfflineLogin(options?: {
  replaceExisting?: boolean;
}): Promise<any[]> {
  if (!auth.currentUser) return [];
  if (typeof navigator !== "undefined" && navigator.onLine === false) return [];

  const ownerEmail = getOwnerEmail();
  let staffDocs: any[] = [];
  let loadedFullList = false;

  try {
    const q = query(
      collection(db, "staff_accounts"),
      where("ownerEmail", "==", ownerEmail),
    );
    const snap = await getDocsFromServer(q);
    staffDocs = snap.docs.map((d) => ({ ...d.data(), _docId: d.id }));
    loadedFullList = true;
    collectionListCache.set(`${auth.currentUser.uid}::${ownerEmail}::staff_accounts`, {
      data: staffDocs,
      expiresAt: Date.now() + (COLLECTION_TTL_MS.staff_accounts ?? 60_000),
      staleUntil: Date.now() + COLLECTION_STALE_MS,
    });
  } catch {
    try {
      staffDocs = await listCollectionDocs("staff_accounts", { forceFresh: true });
      loadedFullList = staffDocs.length > 0;
    } catch {
      try {
        const ownQ = query(
          collection(db, "staff_accounts"),
          where("email", "==", auth.currentUser.email || ""),
        );
        const ownSnap = await getDocs(ownQ);
        staffDocs = ownSnap.docs.map((d) => ({ ...d.data(), _docId: d.id }));
      } catch {
        return [];
      }
    }
  }

  const usersList = staffDocs
    .filter((u) => Boolean(u.email || u.username))
    .map((u) => ({
      id: u.id,
      email: u.email,
      username: u.username,
      name: u.name,
      role: u.role,
      branch: u.branch,
      passwordHash: u.passwordHash,
    }));

  if (usersList.length > 0) {
    let finalUsers = usersList;
    if (!options?.replaceExisting && !loadedFullList) {
      try {
        const existingRaw = safeStorage.getItem("synced_users");
        const existing = existingRaw ? JSON.parse(existingRaw) : [];
        if (Array.isArray(existing) && existing.length > 0) {
          const map = new Map<string, any>();
          for (const u of existing) {
            const k =
              normalizeUsernameKey(u.username || u.name || u.email) ||
              String(u.email || u.username || u.id).trim().toLowerCase();
            if (k) map.set(k, u);
          }
          for (const u of usersList) {
            const k =
              normalizeUsernameKey(u.username || u.name || u.email) ||
              String(u.email || u.username || u.id).trim().toLowerCase();
            if (k) map.set(k, u);
          }
          finalUsers = Array.from(map.values());
        }
      } catch {
        // ignore parse errors
      }
    }
    safeStorage.setItem("synced_users", JSON.stringify(finalUsers));
    return finalUsers;
  }

  return [];
}

async function listCollectionDocs<T = any>(
  colName: string,
  opts?: { forceFresh?: boolean },
): Promise<T[]> {
  const ownerEmail = getOwnerEmail();
  const uid = auth.currentUser?.uid || "anon";
  const cacheKey = `${uid}::${ownerEmail}::${colName}`;
  const ttl = COLLECTION_TTL_MS[colName] ?? 25_000;
  const now = Date.now();

  const cached = collectionListCache.get(cacheKey);
  if (!opts?.forceFresh && cached) {
    if (cached.expiresAt > now) {
      return [...cached.data] as T[];
    }
    if (cached.staleUntil > now) {
      // Stale-while-revalidate: return cached data immediately and refresh silently in background
      if (!inflightListCache.has(cacheKey)) {
        void listCollectionDocs(colName, { forceFresh: true }).catch(() => {});
      }
      return [...cached.data] as T[];
    }
  }

  const inflight = inflightListCache.get(cacheKey);
  if (inflight) {
    const shared = await inflight;
    return [...shared] as T[];
  }

  const fetchPromise = (async () => {
    try {
      const q = query(
        collection(db, colName),
        where("ownerEmail", "==", ownerEmail),
      );
      const snap = await getDocs(q);
      const rows = snap.docs.map((d) => ({ ...d.data(), _docId: d.id }) as T);
      const fetchedAt = Date.now();
      collectionListCache.set(cacheKey, {
        data: rows,
        expiresAt: fetchedAt + ttl,
        staleUntil: fetchedAt + COLLECTION_STALE_MS,
      });
      if (colName === "pos_transactions" && uid !== "anon") {
        let maxId = 0;
        for (const r of rows as any[]) {
          const n = Number(r.id || 0);
          if (Number.isFinite(n) && n > maxId) maxId = n;
        }
        if (maxId > 0) {
          if (!posTxCounterCache || posTxCounterCache.uid !== uid) {
            posTxCounterCache = { uid, value: maxId };
          } else if (maxId > posTxCounterCache.value) {
            posTxCounterCache.value = maxId;
          }
        }
      }
      return rows;
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, colName);
    } finally {
      inflightListCache.delete(cacheKey);
    }
  })();

  inflightListCache.set(cacheKey, fetchPromise);
  const rows = await fetchPromise;
  return [...rows] as T[];
}

async function upsertSetting(key: string, value: string): Promise<void> {
  const ownerEmail = getOwnerEmail();
  const ref = doc(db, "app_settings", key);
  const strVal = String(value);
  try {
    await setDoc(ref, {
      key,
      value: strVal,
      ownerEmail,
      updatedAt: serverTimestamp(),
    });
    if (key === "license_expiry_date") {
      licenseCache = null;
    }
    upsertCacheDoc("app_settings", key, {
      key,
      value: strVal,
      ownerEmail,
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `app_settings/${key}`);
  }
}

async function writeActivityLog(
  userId: number,
  userName: string,
  action: string,
  details: string,
): Promise<void> {
  const ownerEmail = getOwnerEmail();
  const id = generateFastUniqueIntId();
  const nowIso = new Date().toISOString();
  const payload = {
    id,
    userId,
    userName: String(userName || "Staff").slice(0, 120),
    action: String(action).slice(0, 100),
    details: String(details || "").slice(0, 500),
    ownerEmail,
    createdAt: serverTimestamp(),
  };
  upsertCacheDoc("activity_logs", String(id), {
    ...payload,
    createdAt: nowIso,
  });
  void setDoc(doc(db, "activity_logs", String(id)), payload).catch((err) => {
    console.warn("Activity log write failed:", err);
  });
}

async function provisionSecondaryAuthAccount(
  usernameKey: string,
  preferredEmail: string,
  password: string,
  displayName: string,
  role: string,
  options?: { allowAliasFallback?: boolean; writeDirectory?: boolean },
): Promise<{ ok: boolean; authEmail: string; uid?: string; error?: string }> {
  const key = normalizeUsernameKey(usernameKey || preferredEmail);
  const normalizedPreferred = String(preferredEmail || "").trim().toLowerCase();
  const primaryEmail = VALID_LOCAL_LOGIN_HANDLE_RE.test(normalizedPreferred)
    ? normalizedPreferred
    : `${key}@mufasatakeaways.local`;

  if (!key || !VALID_LOCAL_LOGIN_HANDLE_RE.test(primaryEmail)) {
    return {
      ok: false,
      authEmail: primaryEmail,
      error: "Username must contain at least one letter or number (A–Z, 0–9).",
    };
  }

  const secondaryAuth = getSecondaryAuth();
  let uid: string | null = null;
  let actualEmail = primaryEmail;
  let wasNewlyCreated = false;

  const mapAuthError = (err: any): string => {
    const code = String(err?.code || "");
    const msg = String(err?.message || "");
    if (code === "auth/operation-not-allowed") {
      return "Email/Password sign-in is disabled in Firebase Console. Enable it under Authentication → Sign-in method.";
    }
    if (
      code === "auth/weak-password" ||
      code === "auth/password-does-not-meet-requirements"
    ) {
      return "Password does not meet security requirements. Please use at least 6 characters.";
    }
    if (code === "auth/network-request-failed") {
      return "Network error while creating login credentials. Check your internet connection and try again.";
    }
    if (code === "auth/too-many-requests") {
      return "Too many authentication requests. Please wait a moment and try again.";
    }
    if (code === "auth/invalid-email") {
      return "Username contains unsupported characters. Use letters, numbers, hyphens, or underscores.";
    }
    if (
      code === "permission-denied" ||
      msg.toLowerCase().includes("missing or insufficient permissions")
    ) {
      return "Permission denied while saving staff profile. Please sign out and sign in online as an Admin or Super Admin.";
    }
    return msg || "Failed to provision Firebase login credentials.";
  };

  try {
    try {
      const cred = await createUserWithEmailAndPassword(
        secondaryAuth,
        primaryEmail,
        password,
      );
      uid = cred.user.uid;
      actualEmail = primaryEmail;
      wasNewlyCreated = true;
    } catch (err: any) {
      if (err?.code === "auth/email-already-in-use") {
        // First check if the existing Auth account already matches this exact password
        try {
          const cred = await signInWithEmailAndPassword(
            secondaryAuth,
            primaryEmail,
            password,
          );
          uid = cred.user.uid;
          actualEmail = primaryEmail;
          wasNewlyCreated = false;
        } catch (signInErr: any) {
          if (options?.allowAliasFallback === false) {
            return {
              ok: false,
              authEmail: primaryEmail,
              error: mapAuthError(signInErr),
            };
          }
          // Existing Auth account has an old password (e.g. after Reset Password, Delete, or Wipe).
          // Mint a guaranteed-fresh internal .local auth handle and register it in staff_login_directory.
          const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
          const aliasEmail = `${key.slice(0, 60)}-${suffix}@mufasatakeaways.local`;
          const cred = await createUserWithEmailAndPassword(
            secondaryAuth,
            aliasEmail,
            password,
          );
          uid = cred.user.uid;
          actualEmail = aliasEmail;
          wasNewlyCreated = true;
        }
      } else {
        return {
          ok: false,
          authEmail: primaryEmail,
          error: mapAuthError(err),
        };
      }
    } finally {
      await signOut(secondaryAuth).catch(() => {});
    }

    if (!uid) {
      return {
        ok: false,
        authEmail: actualEmail,
        error: "Could not obtain user ID from authentication service.",
      };
    }

    const userRef = doc(db, "users", uid);
    if (wasNewlyCreated) {
      await setDoc(userRef, {
        uid,
        email: actualEmail,
        displayName: displayName.slice(0, 120),
        role,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      let existingUserSnap = null;
      try {
        existingUserSnap = await getDocFromServer(userRef);
      } catch {
        existingUserSnap = await getDoc(userRef).catch(() => null);
      }
      if (existingUserSnap && existingUserSnap.exists()) {
        await updateDoc(userRef, {
          displayName: displayName.slice(0, 120),
          role,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(userRef, {
          uid,
          email: actualEmail,
          displayName: displayName.slice(0, 120),
          role,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }

    if (role === "SUPER_ADMIN" || role === "ADMIN") {
      const adminRef = doc(db, "admins", uid);
      let existingAdminSnap = null;
      if (!wasNewlyCreated) {
        try {
          existingAdminSnap = await getDocFromServer(adminRef);
        } catch {
          existingAdminSnap = await getDoc(adminRef).catch(() => null);
        }
      }
      if (!existingAdminSnap || !existingAdminSnap.exists()) {
        await setDoc(adminRef, {
          uid,
          email: actualEmail,
          grantedBy: auth.currentUser?.uid || uid,
          createdAt: serverTimestamp(),
        });
      }
    }

    if (options?.writeDirectory !== false) {
      await upsertStaffLoginDirectory(key, actualEmail);
    }

    return { ok: true, authEmail: actualEmail, uid };
  } catch (err: any) {
    console.error("provisionSecondaryAuthAccount failed:", err);
    return {
      ok: false,
      authEmail: actualEmail,
      error: mapAuthError(err),
    };
  }
}

async function findStaffAccountDoc(targetId: string): Promise<{
  ref: DocumentReference<DocumentData>;
  data: Record<string, any>;
} | null> {
  const directRef = doc(db, "staff_accounts", String(targetId));
  try {
    let directSnap;
    try {
      directSnap = await getDocFromServer(directRef);
    } catch {
      directSnap = await getDoc(directRef);
    }
    if (directSnap.exists()) {
      return { ref: directRef, data: directSnap.data() };
    }
  } catch {
    // fallback to collection search below
  }

  const numericTarget = Number(targetId);
  if (Number.isFinite(numericTarget)) {
    const allStaff = await listCollectionDocs("staff_accounts", {
      forceFresh: true,
    }).catch(() => [] as any[]);
    const found = allStaff.find(
      (u) => Number(u.id) === numericTarget || String(u._docId) === String(targetId),
    );
    if (found && found._docId) {
      return {
        ref: doc(db, "staff_accounts", String(found._docId)),
        data: found,
      };
    }
  }
  return null;
}

export async function ensureAuthenticatedUserProfile(): Promise<{
  uid: string;
  email: string;
  displayName: string;
  role: string;
  isAuthorizedAdmin: boolean;
}> {
  const fbUser = auth.currentUser;
  if (!fbUser || !fbUser.email) {
    throw new ApiHttpError(401, { error: "Unauthorized: Sign in first." });
  }
  const email = fbUser.email;
  const lowerEmail = email.toLowerCase();
  const uid = fbUser.uid;
  const isBootstrapped =
    lowerEmail === BOOTSTRAPPED_ADMIN_EMAIL ||
    lowerEmail === SUPER_ADMIN_STAFF_EMAIL;
  const isDefaultManager = lowerEmail === MANAGER_STAFF_EMAIL;
  const userRef = doc(db, "users", uid);

  let profileSnap;
  let isAdminMarker = false;
  try {
    const [uSnap, aSnap] = await Promise.all([
      getDoc(userRef),
      isBootstrapped
        ? Promise.resolve(null)
        : getDoc(doc(db, "admins", uid)).catch(() => null),
    ]);
    profileSnap = uSnap;
    isAdminMarker = Boolean(aSnap && aSnap.exists());
  } catch (err) {
    if (!auth.currentUser || auth.currentUser.uid !== uid) {
      throw new ApiHttpError(401, { error: "Session signed out." });
    }
    handleFirestoreError(err, OperationType.GET, `users/${uid}`);
  }

  if (!profileSnap.exists()) {
    const initialRole = isBootstrapped
      ? "SUPER_ADMIN"
      : isDefaultManager
        ? "ADMIN"
        : "PENDING";
    try {
      if (isBootstrapped || isDefaultManager) {
        await setDoc(userRef, {
          uid,
          email,
          displayName: (
            fbUser.displayName ||
            (isBootstrapped ? "Methembe (Super Admin)" : "Nokuthaba (Manager)")
          ).slice(0, 120),
          role: initialRole,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch {
      // ignore if non-admin cannot self-provision user profile
    }
    return {
      uid,
      email,
      displayName: fbUser.displayName || email.split("@")[0],
      role: initialRole,
      isAuthorizedAdmin: isBootstrapped || isDefaultManager || isAdminMarker,
    };
  }

  const data = profileSnap.data();
  const role = isBootstrapped
    ? "SUPER_ADMIN"
    : isDefaultManager
      ? "ADMIN"
      : data.role || "PENDING";
  return {
    uid,
    email,
    displayName: data.displayName || fbUser.displayName || email.split("@")[0],
    role,
    isAuthorizedAdmin:
      isBootstrapped ||
      isDefaultManager ||
      isAdminMarker ||
      role === "SUPER_ADMIN" ||
      role === "ADMIN",
  };
}

export async function seedDefaultDataInFirestore(force = false): Promise<void> {
  const fbUser = auth.currentUser;
  if (!fbUser?.email) return;
  const lowerEmail = fbUser.email.toLowerCase();
  const canSeed =
    lowerEmail === BOOTSTRAPPED_ADMIN_EMAIL ||
    lowerEmail === SUPER_ADMIN_STAFF_EMAIL ||
    lowerEmail === MANAGER_STAFF_EMAIL;
  if (!canSeed) return;

  const ownerEmail = getOwnerEmail();
  if (seededForOwner === ownerEmail && !force) return;
  if (seedInFlight && !force) return seedInFlight;

  seedInFlight = (async () => {
    try {
      const [
        existingStaff,
        existingItems,
        existingSettings,
        existingExpenses,
      ] = await Promise.all([
        listCollectionDocs("staff_accounts", { forceFresh: force }),
        listCollectionDocs("inventory_items", { forceFresh: force }),
        listCollectionDocs("app_settings", { forceFresh: true }),
        listCollectionDocs("expenses", { forceFresh: force }),
      ]);

      const settingsMap = new Map<string, string>(
        existingSettings.map((s: any) => [String(s.key || s._docId), String(s.value ?? "")]),
      );
      const isSkipSeed =
        settingsMap.get("skip_default_seed") === "true" ||
        settingsMap.get("system_initialized") === "true" ||
        Boolean(settingsMap.get("db_wiped_at"));

      // Never auto-reseed operational items/expenses/staff after a database has already been initialized or wiped
      if (!force && isSkipSeed) {
        seededForOwner = ownerEmail;
        return;
      }

      // Check if staff_accounts exist
      if (existingStaff.length === 0) {
        const seedUsers = [
          {
            username: "METHEMBE",
            email: "methembe@mufasatakeaways.local",
            password: "Solutions23@",
            role: "SUPER_ADMIN",
            name: "Methembe (Super Admin)",
            branch: "MAIN",
          },
          {
            username: "NOKUTHABA",
            email: "nokuthaba@mufasatakeaways.local",
            password: "L1khw@",
            role: "ADMIN",
            name: "Nokuthaba (Manager)",
            branch: "MAIN",
          },
          {
            username: "NOMA",
            email: "noma@mufasatakeaways.local",
            password: "N0m@00",
            role: "CASHIER",
            name: "Noma (Cashier)",
            branch: "MAIN",
          },
          {
            username: "KITCHEN",
            email: "kitchen@mufasatakeaways.local",
            password: "K1tch3n@",
            role: "KITCHEN",
            name: "Head Grill Chef",
            branch: "KITCHEN",
          },
        ];

        let startStaffId = await reserveIdBlock("staff_accounts", seedUsers.length);
        for (const u of seedUsers) {
          const fbPassword =
            u.password.length < 6 ? u.password.padEnd(6, "0") : u.password;
          const passwordHash = bcrypt.hashSync(fbPassword, 8);
          const id = startStaffId++;
          await safeSetDoc(doc(db, "staff_accounts", String(id)), {
            id,
            email: u.email,
            username: u.username,
            name: u.name,
            role: u.role,
            branch: u.branch,
            passwordHash,
            ownerEmail,
            createdAt: serverTimestamp(),
          });
          if (u.email.toLowerCase() !== lowerEmail) {
            const seedProv = await provisionSecondaryAuthAccount(
              normalizeUsernameKey(u.username),
              u.email,
              fbPassword,
              u.name,
              u.role,
              { allowAliasFallback: false },
            );
            if (seedProv.ok && seedProv.authEmail !== u.email) {
              await safeUpdateDoc(doc(db, "staff_accounts", String(id)), {
                email: seedProv.authEmail,
              }).catch(() => {});
            }
          } else {
            await upsertStaffLoginDirectory(normalizeUsernameKey(u.username), u.email);
          }
        }
      }

      // Check inventory_items
      if (existingItems.length === 0) {
        const seedItems = [
          { name: "Russian and Chips ($1.50)", sku: "MEAL-RUS-150", category: "MEAL", subCategory: "Meals", unit: "combo", currentStock: "999", lowStockThreshold: "0", price: "1.50", cogs: "0.75", supplier: "", description: "", branch: "RETAIL" },
          { name: "Russian and Chips ($1.00)", sku: "MEAL-RUS-100", category: "MEAL", subCategory: "Meals", unit: "combo", currentStock: "999", lowStockThreshold: "0", price: "1.00", cogs: "0.50", supplier: "", description: "", branch: "RETAIL" },
          { name: "Plain Chips ($1.00)", sku: "MEAL-CHP-100", category: "MEAL", subCategory: "Meals", unit: "portion", currentStock: "999", lowStockThreshold: "0", price: "1.00", cogs: "0.40", supplier: "", description: "", branch: "RETAIL" },
          { name: "Plain Chips ($1.50)", sku: "MEAL-CHP-150", category: "MEAL", subCategory: "Meals", unit: "portion", currentStock: "999", lowStockThreshold: "0", price: "1.50", cogs: "0.60", supplier: "", description: "", branch: "RETAIL" },
          { name: "Quarter ($1.00)", sku: "MEAL-QTR-100", category: "MEAL", subCategory: "Meals", unit: "portion", currentStock: "999", lowStockThreshold: "0", price: "1.00", cogs: "0.55", supplier: "", description: "", branch: "RETAIL" },
          { name: "Mirinda 500ml", sku: "DRK-MIR-500", category: "DRINK", subCategory: "Drinks", unit: "bottle", currentStock: "48", lowStockThreshold: "12", price: "0.50", cogs: "0.30", supplier: "Beverage Distributor", description: "", branch: "RETAIL" },
          { name: "Mirinda 1L", sku: "DRK-MIR-1L", category: "DRINK", subCategory: "Drinks", unit: "bottle", currentStock: "30", lowStockThreshold: "8", price: "1.00", cogs: "0.65", supplier: "Beverage Distributor", description: "", branch: "RETAIL" },
          { name: "Coca-Cola 500ml", sku: "DRK-COK-500", category: "DRINK", subCategory: "Drinks", unit: "bottle", currentStock: "48", lowStockThreshold: "12", price: "0.50", cogs: "0.30", supplier: "Beverage Distributor", description: "", branch: "RETAIL" },
          { name: "Coca-Cola 1L", sku: "DRK-COK-1L", category: "DRINK", subCategory: "Drinks", unit: "bottle", currentStock: "30", lowStockThreshold: "8", price: "1.00", cogs: "0.65", supplier: "Beverage Distributor", description: "", branch: "RETAIL" },
          { name: "Still Water 500ml", sku: "DRK-WTR-500", category: "DRINK", subCategory: "Drinks", unit: "bottle", currentStock: "40", lowStockThreshold: "10", price: "0.50", cogs: "0.20", supplier: "Beverage Distributor", description: "", branch: "RETAIL" },
          { name: "Simba Chips (Small)", sku: "SNK-SMB-SML", category: "SNACK", subCategory: "Snacks", unit: "pack", currentStock: "40", lowStockThreshold: "10", price: "0.2703", cogs: "0.1622", supplier: "Wholesale Snacks", description: "", branch: "RETAIL" },
          { name: "Assorted Sweets / Lollipop", sku: "SNK-SWT-01", category: "SNACK", subCategory: "Sweets", unit: "piece", currentStock: "100", lowStockThreshold: "20", price: "0.1081", cogs: "0.0541", supplier: "Wholesale Snacks", description: "", branch: "RETAIL" },
          { name: "Chipping Potatoes", sku: "RAW-POT-BAG", category: "RAW_STOCK", subCategory: "Produce", unit: "kg", currentStock: "120", lowStockThreshold: "30", price: "0", cogs: "0.95", supplier: "Farm Produce", description: "Potatoes for chips", branch: "KITCHEN" },
          { name: "Russians (Bulk Packs)", sku: "RAW-RUS-PCK", category: "RAW_STOCK", subCategory: "Meats", unit: "packs", currentStock: "40", lowStockThreshold: "10", price: "0", cogs: "3.50", supplier: "Local Butchery", description: "Russians for Russian and Chips combos", branch: "KITCHEN" },
          { name: "Chicken Quarters (Bulk)", sku: "RAW-CHK-QTR", category: "RAW_STOCK", subCategory: "Meats", unit: "units", currentStock: "60", lowStockThreshold: "15", price: "0", cogs: "0.55", supplier: "Poultry Supplier", description: "Quarters stock", branch: "KITCHEN" },
          { name: "Cooking Oil", sku: "RAW-OIL-20L", category: "RAW_STOCK", subCategory: "Oils", unit: "L", currentStock: "60", lowStockThreshold: "20", price: "0", cogs: "1.85", supplier: "Olivine Industries", description: "Frying oil", branch: "KITCHEN" },
          { name: "Salt & Vinegar", sku: "RAW-SLT-VIN", category: "RAW_STOCK", subCategory: "Seasoning", unit: "kg", currentStock: "20", lowStockThreshold: "5", price: "0", cogs: "0.75", supplier: "Wholesale Spices", description: "Seasoning for chips", branch: "KITCHEN" },
          { name: "Takeaway Boxes & Wraps", sku: "RAW-BOX-TA", category: "RAW_STOCK", subCategory: "Packaging", unit: "units", currentStock: "250", lowStockThreshold: "60", price: "0", cogs: "0.10", supplier: "Packaging Supplier", description: "Takeaway packaging", branch: "KITCHEN" },
        ];
        let startItemId = await reserveIdBlock("inventory_items", seedItems.length);
        const batch = writeBatch(db);
        for (const item of seedItems) {
          const id = startItemId++;
          batch.set(doc(db, "inventory_items", String(id)), {
            id,
            ...item,
            ownerEmail,
            lastUpdated: serverTimestamp(),
          });
        }
        await safeCommitBatch(batch, "inventory_items");
      }

      // Seed default settings if absent
      if (existingSettings.length === 0) {
        const defaults: Record<string, string> = {
          business_name: "Kota Nation",
          store_name: "Kota Nation",
          store_tagline: "Kota Nation — Point of Sale",
          business_address: "Kota Nation — Main Counter",
          business_phone: "+263 78 554 2368",
          receipt_footer: "Thank you for visiting Kota Nation!",
          license_expiry_date: DEFAULT_LICENSE_EXPIRY,
          zar_rate: "18.5",
        };
        const batch = writeBatch(db);
        for (const [key, value] of Object.entries(defaults)) {
          batch.set(doc(db, "app_settings", key), {
            key,
            value,
            ownerEmail,
            updatedAt: serverTimestamp(),
          });
        }
        await safeCommitBatch(batch, "app_settings");
      }

      // Seed sample expenses if empty
      if (existingExpenses.length === 0) {
        const nowIso = new Date().toISOString();
        const sampleExpenses = [
          {
            amount: "210.00",
            category: "RAW_INGREDIENTS",
            description: "50x Whole Fresh Broiler Chickens delivery",
            supplier: "Irvine's Poultry Farms",
            invoiceNumber: "INV-IRV-8821",
            quantityPurchased: "50",
            unitCost: "4.20",
            branch: "MAIN",
            date: nowIso,
          },
          {
            amount: "95.00",
            category: "RAW_INGREDIENTS",
            description: "100kg Washed Chipping Potatoes & 20L Frying Oil",
            supplier: "Highveld Farm Produce",
            invoiceNumber: "INV-HFP-409",
            quantityPurchased: "100",
            unitCost: "0.95",
            branch: "MAIN",
            date: nowIso,
          },
          {
            amount: "62.40",
            category: "DRINK_RESTOCK",
            description: "4 Cases x 24 Cans Assorted Soft Drinks (Coke, Fanta, Sprite)",
            supplier: "Delta Beverages",
            invoiceNumber: "INV-DLT-1102",
            quantityPurchased: "96",
            unitCost: "0.65",
            branch: "MAIN",
            date: nowIso,
          },
        ];
        let startExpId = await reserveIdBlock("expenses", sampleExpenses.length);
        const batch = writeBatch(db);
        for (const exp of sampleExpenses) {
          const id = startExpId++;
          batch.set(doc(db, "expenses", String(id)), {
            id,
            ...exp,
            ownerEmail,
            createdAt: serverTimestamp(),
          });
        }
        await safeCommitBatch(batch, "expenses");
      }

      // Mark system initialized so deleting items or wiping never triggers automatic backsliding
      await upsertSetting("system_initialized", "true");
      if (force) {
        await upsertSetting("skip_default_seed", "false");
      }

      seededForOwner = ownerEmail;
    } finally {
      seedInFlight = null;
    }
  })();

  return seedInFlight;
}

async function resolveCurrentOperator(): Promise<ActiveOperator> {
  if (activeOperatorOverride) return activeOperatorOverride;

  const savedUserStr = safeStorage.getItem("user");
  if (savedUserStr) {
    try {
      const parsed = JSON.parse(savedUserStr);
      if (parsed && parsed.role) {
        return {
          id: Number(parsed.id) || 1,
          email: parsed.email || auth.currentUser?.email || "",
          name: parsed.name || parsed.username || "Operator",
          username: (parsed.username || parsed.name || "OPERATOR").toUpperCase(),
          role: parsed.role,
          branch: parsed.branch || "MAIN",
        };
      }
    } catch {
      // ignore
    }
  }

  if (auth.currentUser?.email) {
    const profile = await ensureAuthenticatedUserProfile();
    return {
      id: 1,
      email: profile.email,
      name: profile.displayName,
      username: profile.displayName.toUpperCase(),
      role: profile.role,
      branch: "MAIN",
    };
  }

  throw new ApiHttpError(401, { error: "Unauthorized: Missing authentication" });
}

function requireStaffAuth(): ActiveOperator {
  if (!auth.currentUser) {
    throw new ApiHttpError(401, { error: "Unauthorized: Please sign in first" });
  }
  if (activeOperatorOverride) return activeOperatorOverride;
  const savedUserStr = safeStorage.getItem("user");
  if (savedUserStr) {
    try {
      const parsed = JSON.parse(savedUserStr);
      if (parsed?.role) {
        return {
          id: Number(parsed.id) || 1,
          email: parsed.email || auth.currentUser.email || "",
          name: parsed.name || parsed.username || "Operator",
          username: (parsed.username || parsed.name || "OPERATOR").toUpperCase(),
          role: parsed.role,
          branch: parsed.branch || "MAIN",
        };
      }
    } catch {
      // ignore
    }
  }
  const lower = auth.currentUser.email?.toLowerCase() || "";
  if (lower === BOOTSTRAPPED_ADMIN_EMAIL || lower === SUPER_ADMIN_STAFF_EMAIL) {
    return {
      id: 1,
      email: auth.currentUser.email || SUPER_ADMIN_STAFF_EMAIL,
      name: auth.currentUser.displayName || "Methembe (Super Admin)",
      username: "METHEMBE",
      role: "SUPER_ADMIN",
      branch: "MAIN",
    };
  }
  throw new ApiHttpError(401, { error: "Unauthorized: Please sign in" });
}

function requireAdminRole(op: ActiveOperator) {
  if (!["SUPER_ADMIN", "ADMIN"].includes(op.role)) {
    throw new ApiHttpError(403, { error: "Forbidden" });
  }
}

async function getLicenseExpiryFromFirestore(options?: {
  forceFresh?: boolean;
  allowFallback?: boolean;
}): Promise<string | null> {
  const cacheUid = auth.currentUser?.uid || "__public__";
  const now = Date.now();
  if (
    !options?.forceFresh &&
    licenseCache &&
    licenseCache.uid === cacheUid &&
    licenseCache.expiresAt > now
  ) {
    return licenseCache.value;
  }

  const ref = doc(db, "app_settings", "license_expiry_date");
  const isOnline = typeof navigator === "undefined" || navigator.onLine !== false;

  // Prefer server read when online so Login screen and terminals always get the real license
  if (isOnline) {
    try {
      const serverSnap = await getDocFromServer(ref);
      if (serverSnap.exists() && serverSnap.data()?.value) {
        const val = String(serverSnap.data().value).trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(val)) {
          licenseCache = { uid: cacheUid, value: val, expiresAt: now + 15_000 };
          return val;
        }
      }
      if (!serverSnap.exists()) {
        licenseCache = {
          uid: cacheUid,
          value: DEFAULT_LICENSE_EXPIRY,
          expiresAt: now + 15_000,
        };
        return DEFAULT_LICENSE_EXPIRY;
      }
    } catch {
      // Fall through to local persistent Firestore cache below
    }
  }

  try {
    const snap = await getDoc(ref);
    const fromCache = snap.metadata.fromCache;
    if (snap.exists() && snap.data()?.value) {
      const val = String(snap.data().value).trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(val)) {
        licenseCache = { uid: cacheUid, value: val, expiresAt: now + 15_000 };
        return val;
      }
    }
    if (!snap.exists() && !fromCache) {
      licenseCache = {
        uid: cacheUid,
        value: DEFAULT_LICENSE_EXPIRY,
        expiresAt: now + 15_000,
      };
      return DEFAULT_LICENSE_EXPIRY;
    }
  } catch {
    // Offline or unreadable — do NOT fabricate an active default date
  }

  if (options?.allowFallback === false) {
    return null;
  }

  const cachedStored = safeStorage.getItem("mufasa_license_expiry");
  if (cachedStored && /^\d{4}-\d{2}-\d{2}$/.test(cachedStored.trim())) {
    return cachedStored.trim();
  }
  return DEFAULT_LICENSE_EXPIRY;
}

async function computeDailyCashMetrics(dateStr: string) {
  const bounds =
    parseLocalDayBounds(dateStr) || parseLocalDayBounds(getLocalTodayStr())!;
  const allTxs = await listCollectionDocs("pos_transactions");
  const dayTxs = allTxs
    .filter((tx) => {
      const d = new Date(tx.date);
      return d >= bounds.start && d <= bounds.end;
    })
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  let netRevenue = 0;
  let voidedAmount = 0;
  let completedCount = 0;
  let voidCount = 0;
  let cashOrdersCount = 0;
  let cashTenderedTotal = 0;
  let cashChangeTotal = 0;
  const paymentBreakdown = { cash: 0, card: 0, ecocash: 0 };
  const voidedOrders: any[] = [];

  for (const tx of dayTxs) {
    const amt = parseFloat(tx.totalAmount || "0") || 0;
    if (tx.status === "VOIDED") {
      voidCount += 1;
      voidedAmount += amt;
      voidedOrders.push({
        id: tx.id,
        ticketNumber: tx.ticketNumber || `#ORD-${1000 + tx.id}`,
        totalAmount: amt,
        voidedBy: tx.voidedBy || "Manager",
        voidedAt: tx.voidedAt || null,
      });
    } else {
      completedCount += 1;
      netRevenue += amt;
      const pm = String(tx.paymentMethod || "CASH").toUpperCase();
      if (pm === "CARD") paymentBreakdown.card += amt;
      else if (pm === "ECOCASH" || pm === "MOBILE_MONEY")
        paymentBreakdown.ecocash += amt;
      else {
        paymentBreakdown.cash += amt;
        cashOrdersCount += 1;
        const paid = parseFloat(tx.amountPaid || tx.totalAmount || "0") || amt;
        const chg = Math.max(0, parseFloat(tx.changeAmount || "0") || 0);
        cashTenderedTotal += Math.max(amt, paid);
        cashChangeTotal += chg;
      }
    }
  }

  let tillShift: any = null;
  const cachedTill = tillShiftDocCache.get(dateStr);
  if (cachedTill && cachedTill.expiresAt > Date.now()) {
    tillShift = cachedTill.data;
  } else {
    try {
      const shiftSnap = await getDoc(doc(db, "till_shifts", dateStr));
      if (shiftSnap.exists()) {
        const d = shiftSnap.data();
        tillShift = {
          date: d.date,
          openingFloat: Math.max(0, Number(d.openingFloat) || 0),
          openingFloatSetBy: d.openingFloatSetBy || null,
          openingFloatSetAt: d.openingFloatSetAt || null,
          closingCount:
            d.closingCount !== null && d.closingCount !== undefined
              ? Math.max(0, Number(d.closingCount))
              : null,
          closingCountedBy: d.closingCountedBy || null,
          closingCountedAt: d.closingCountedAt || null,
          notes: typeof d.notes === "string" ? d.notes : "",
          updatedAt: toIso(d.updatedAt),
        };
      }
      tillShiftDocCache.set(dateStr, {
        data: tillShift,
        expiresAt: Date.now() + 60_000,
      });
    } catch {
      tillShift = null;
    }
  }

  const openingFloat = tillShift ? tillShift.openingFloat : 0;
  const expectedCashInDrawer = Number(
    (openingFloat + paymentBreakdown.cash).toFixed(2),
  );
  const cashVariance =
    tillShift && tillShift.closingCount !== null
      ? Number((tillShift.closingCount - expectedCashInDrawer).toFixed(2))
      : null;

  return {
    netRevenue,
    voidedAmount,
    completedCount,
    voidCount,
    cashOrdersCount,
    cashTenderedTotal: Number(cashTenderedTotal.toFixed(2)),
    cashChangeTotal: Number(cashChangeTotal.toFixed(2)),
    paymentBreakdown,
    voidedOrders,
    tillShift,
    expectedCashInDrawer,
    cashVariance,
  };
}

async function fetchRawAnalyticsDataset() {
  const [allPosTxnsRaw, allPosItems, allExpenses, allInv] = await Promise.all([
    listCollectionDocs("pos_transactions"),
    listCollectionDocs("pos_transaction_items"),
    listCollectionDocs("expenses"),
    listCollectionDocs("inventory_items"),
  ]);

  const allPosTxns = allPosTxnsRaw
    .filter((t) => t.status !== "VOIDED")
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  allExpenses.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  return { allPosTxns, allPosItems, allExpenses, allInv };
}

function buildAnalyticsAndFinancials(
  filterStart: Date | null,
  filterEnd: Date | null,
  dataset: Awaited<ReturnType<typeof fetchRawAnalyticsDataset>>,
) {
  const { allPosTxns, allPosItems, allExpenses, allInv } = dataset;

  const activeTxns = allPosTxns.filter((tx) => {
    const d = new Date(tx.date);
    if (filterStart && d < filterStart) return false;
    if (filterEnd && d > filterEnd) return false;
    return true;
  });

  const activeTxnMap = new Map(activeTxns.map((t) => [t.id, t]));
  const invById = new Map(allInv.map((i) => [i.id, i]));

  let grossSalesRevenue = 0;
  let mealsRevenue = 0;
  let drinksRevenue = 0;
  let directDrinkCOGS = 0;
  let estimatedMealCOGS = 0;

  const topSellingMap: Record<
    string,
    { name: string; category: string; quantity: number; revenue: number }
  > = {};
  const itemsByTxId: Record<number, any[]> = {};

  for (const item of allPosItems) {
    const parentTx = activeTxnMap.get(item.transactionId);
    if (!parentTx) continue;
    const inv = invById.get(item.itemId);
    const rate = parseFloat(parentTx.exchangeRate || "1") || 1;
    const qty = parseFloat(item.quantity || "0");
    const rawUnitPrice = parseFloat(item.unitPrice || "0");
    const lineRevenueUSD = qty * rawUnitPrice;
    const cogs = parseFloat(item.cogsAtSale || "0");
    const cat = String(item.itemCategory || inv?.category || "MEAL").toUpperCase();
    const name = item.itemName || inv?.name || "Menu Item";

    if (cat === "DRINK" || cat === "SNACK") {
      drinksRevenue += lineRevenueUSD;
      directDrinkCOGS += qty * cogs;
    } else {
      mealsRevenue += lineRevenueUSD;
      estimatedMealCOGS += qty * cogs;
    }

    if (!topSellingMap[name]) {
      topSellingMap[name] = { name, category: cat, quantity: 0, revenue: 0 };
    }
    topSellingMap[name].quantity += qty;
    topSellingMap[name].revenue += lineRevenueUSD;

    if (!itemsByTxId[item.transactionId]) itemsByTxId[item.transactionId] = [];
    itemsByTxId[item.transactionId].push({
      ...item,
      name,
      category: cat,
      rate,
    });
  }

  activeTxns.forEach((tx) => {
    const amt = parseFloat(tx.totalAmount || "0");
    const rate = parseFloat(tx.exchangeRate || "1") || 1;
    const usdAmt = tx.currency === "USD" ? amt : amt / rate;
    grossSalesRevenue += usdAmt;
  });

  const activeExpenses = allExpenses.filter((exp) => {
    const d = new Date(exp.date);
    if (filterStart && d < filterStart) return false;
    if (filterEnd && d > filterEnd) return false;
    return true;
  });

  let ingredientPurchasesTotal = 0;
  let drinkRestockExpensesTotal = 0;
  let operationalOverheadTotal = 0;
  let totalExpensesOutflow = 0;

  activeExpenses.forEach((exp) => {
    const amt = parseFloat(exp.amount || "0");
    totalExpensesOutflow += amt;
    if (
      exp.category === "RAW_INGREDIENTS" ||
      exp.category === "INGREDIENTS" ||
      exp.category === "PACKAGING"
    ) {
      ingredientPurchasesTotal += amt;
    } else if (
      exp.category === "DRINK_RESTOCK" ||
      exp.category === "SNACK_RESTOCK"
    ) {
      drinkRestockExpensesTotal += amt;
    } else {
      operationalOverheadTotal += amt;
    }
  });

  const netProfitPrimary =
    grossSalesRevenue - (ingredientPurchasesTotal + directDrinkCOGS);
  const netProfitAfterOverhead = netProfitPrimary - operationalOverheadTotal;

  let rawStockValuation = 0;
  let retailDrinkValuation = 0;
  allInv.forEach((item) => {
    if (item.category === "RAW_STOCK") {
      rawStockValuation +=
        parseFloat(item.currentStock || "0") * parseFloat(item.cogs || "0");
    } else if (item.category === "DRINK" || item.category === "SNACK") {
      retailDrinkValuation +=
        parseFloat(item.currentStock || "0") * parseFloat(item.cogs || "0");
    }
  });

  const enrichedTransactions = activeTxns.map((tx) => ({
    ...tx,
    ticketNumber: tx.ticketNumber || `#ORD-${1000 + tx.id}`,
    items: itemsByTxId[tx.id] || [],
  }));

  const topSellingItems = Object.values(topSellingMap).sort(
    (a, b) => b.quantity - a.quantity,
  );

  return {
    grossSalesRevenue,
    mealsRevenue,
    drinksRevenue,
    totalOrdersCount: activeTxns.length,
    averageBasketValue:
      activeTxns.length > 0 ? grossSalesRevenue / activeTxns.length : 0,
    directDrinkCOGS,
    estimatedMealCOGS,
    ingredientPurchasesTotal,
    drinkRestockExpensesTotal,
    operationalOverheadTotal,
    totalExpensesOutflow,
    netProfit: netProfitPrimary,
    netProfitAfterOverhead,
    rawStockValuation,
    retailDrinkValuation,
    topSellingItems,
    posTransactionsList: enrichedTransactions,
    expensesList: activeExpenses,
  };
}

const CLOUD_BACKUP_RETENTION_DAYS = 30;
let scheduledMidnightBackupInFlight: Promise<boolean> | null = null;
let midnightBackupConfirmedDate: string | null = null;

async function pruneExpiredFirestoreBackups(existingBackups?: any[]): Promise<number> {
  try {
    const ownerEmail = getOwnerEmail();
    let backups = existingBackups;
    if (!backups) {
      const snap = await getDocsFromServer(
        query(collection(db, "cloud_backups"), where("ownerEmail", "==", ownerEmail)),
      );
      backups = snap.docs.map((d) => ({ ...d.data(), _docId: d.id }));
    }
    const cutoffMs =
      Date.now() - CLOUD_BACKUP_RETENTION_DAYS * 24 * 60 * 60 * 1000;
    const expiredIds: string[] = [];
    for (const b of backups) {
      let ts = NaN;
      const iso = toIso(b.createdAt, "");
      if (iso) {
        ts = Date.parse(iso);
      }
      if (!Number.isFinite(ts) && typeof b.backupDate === "string") {
        const bounds = parseLocalDayBounds(b.backupDate);
        if (bounds) ts = bounds.end.getTime();
      }
      if (Number.isFinite(ts) && ts > 0 && ts < cutoffMs) {
        const docId = String(b._docId ?? b.id ?? "").trim();
        if (docId) expiredIds.push(docId);
      }
    }
    if (expiredIds.length === 0) return 0;

    const CHUNK = 400;
    for (let i = 0; i < expiredIds.length; i += CHUNK) {
      const batch = writeBatch(db);
      for (const docId of expiredIds.slice(i, i + CHUNK)) {
        batch.delete(doc(db, "cloud_backups", docId));
      }
      await safeCommitBatch(batch, "cloud_backups");
    }
    invalidateCollectionCache("cloud_backups");
    return expiredIds.length;
  } catch (err) {
    console.warn("Cloud backup retention pruning warning:", err);
    return 0;
  }
}

async function runCloudBackupSnapshot(
  triggerType: "SCHEDULED_MIDNIGHT" | "MANUAL" | "PRE_WIPE",
  createdBy: string,
  options?: { existingBackups?: any[] },
) {
  const ownerEmail = getOwnerEmail();
  const now = new Date();
  const backupDate = getLocalTodayStr(now);

  const [
    settingsRows,
    staffRows,
    invRows,
    movementRows,
    txRows,
    txItemRows,
    expenseRows,
    balanceRows,
    feedbackRows,
    serverBackups,
  ] = await Promise.all([
    listCollectionDocs("app_settings", { forceFresh: true }),
    listCollectionDocs("staff_accounts", { forceFresh: true }),
    listCollectionDocs("inventory_items", { forceFresh: true }),
    listCollectionDocs("stock_movements", { forceFresh: true }),
    listCollectionDocs("pos_transactions", { forceFresh: true }),
    listCollectionDocs("pos_transaction_items", { forceFresh: true }),
    listCollectionDocs("expenses", { forceFresh: true }),
    listCollectionDocs("balance_sheet_entries", { forceFresh: true }),
    listCollectionDocs("customer_feedback", { forceFresh: true }),
    options?.existingBackups
      ? Promise.resolve(options.existingBackups)
      : getDocsFromServer(
          query(collection(db, "cloud_backups"), where("ownerEmail", "==", ownerEmail)),
        )
          .then((snap) => snap.docs.map((d) => ({ ...d.data(), _docId: d.id })))
          .catch(() => [] as any[]),
  ]);

  const sanitizedUsers = staffRows.map((u) => ({
    id: u.id,
    email: u.email,
    username: u.username,
    name: u.name,
    role: u.role,
    branch: u.branch,
    createdAt: toIso(u.createdAt),
  }));

  const counts = {
    inventory: invRows.length,
    transactions: txRows.length,
    transactionItems: txItemRows.length,
    stockMovements: movementRows.length,
    expenses: expenseRows.length,
    orders: 0,
    feedback: feedbackRows.length,
    users: sanitizedUsers.length,
    settings: settingsRows.length,
  };

  const snapshotPayload = {
    version: "1.0",
    application: "Kota Nation POS",
    backupDate,
    triggerType,
    createdAt: now.toISOString(),
    counts,
    data: {
      settings: settingsRows.map((s) => ({ key: s.key, value: s.value, updatedAt: toIso(s.updatedAt) })),
      users: sanitizedUsers,
      inventoryItems: invRows.map((i) => ({ ...i, lastUpdated: toIso(i.lastUpdated) })),
      stockMovements: movementRows.map((m) => ({ ...m, createdAt: toIso(m.createdAt) })),
      posTransactions: txRows.map((t) => ({ ...t, createdAt: toIso(t.createdAt) })),
      posTransactionItems: txItemRows,
      expenses: expenseRows.map((e) => ({ ...e, createdAt: toIso(e.createdAt) })),
      balanceSheetEntries: balanceRows.map((b) => ({ ...b, createdAt: toIso(b.createdAt) })),
      orders: [],
      customerFeedback: feedbackRows.map((f) => ({ ...f, createdAt: toIso(f.createdAt) })),
    },
  };

  const snapshotJson = JSON.stringify(snapshotPayload);
  const checksum = await sha256Hex(snapshotJson);
  const sizeBytes = new Blob([snapshotJson]).size;

  const maxExistingId = serverBackups.reduce(
    (max, b) => Math.max(max, Number(b.id) || 0),
    0,
  );
  let id: number;
  try {
    const counterId = await nextId("cloud_backups");
    id = Math.max(counterId, maxExistingId + 1);
    if (id > counterId) {
      void setCounterValue("cloud_backups", id).catch(() => {});
    }
  } catch {
    id = maxExistingId + 1;
    void setCounterValue("cloud_backups", id).catch(() => {});
  }

  try {
    await setDoc(doc(db, "cloud_backups", String(id)), {
      id,
      backupDate,
      triggerType,
      status: "COMPLETED",
      storageTarget: "CLOUD_FIRESTORE_VAULT",
      checksum,
      sizeBytes,
      recordCounts: counts,
      snapshotData: snapshotJson,
      createdBy: String(createdBy || "SYSTEM").slice(0, 120),
      ownerEmail,
      createdAt: serverTimestamp(),
    });
    invalidateCollectionCache("cloud_backups");
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `cloud_backups/${id}`);
  }

  await upsertSetting("last_cloud_backup_at", now.toISOString());
  if (triggerType === "SCHEDULED_MIDNIGHT") {
    await upsertSetting("last_midnight_backup_date", backupDate);
    midnightBackupConfirmedDate = backupDate;
  }

  await pruneExpiredFirestoreBackups(serverBackups);

  return {
    id,
    backupDate,
    triggerType,
    status: "COMPLETED",
    storageTarget: "CLOUD_FIRESTORE_VAULT",
    checksum,
    sizeBytes,
    recordCounts: counts,
    createdBy,
    createdAt: now.toISOString(),
  };
}

function getActiveOperatorSafe(): ActiveOperator | null {
  if (!auth.currentUser) return null;
  if (activeOperatorOverride) return activeOperatorOverride;
  const savedUserStr = safeStorage.getItem("user");
  if (savedUserStr) {
    try {
      const parsed = JSON.parse(savedUserStr);
      if (parsed?.role) {
        return {
          id: Number(parsed.id) || 1,
          email: parsed.email || auth.currentUser.email || "",
          name: parsed.name || parsed.username || "Operator",
          username: (parsed.username || parsed.name || "OPERATOR").toUpperCase(),
          role: parsed.role,
          branch: parsed.branch || "MAIN",
        };
      }
    } catch {
      // ignore
    }
  }
  const lower = auth.currentUser.email?.toLowerCase() || "";
  if (lower === BOOTSTRAPPED_ADMIN_EMAIL || lower === SUPER_ADMIN_STAFF_EMAIL) {
    return {
      id: 1,
      email: auth.currentUser.email || SUPER_ADMIN_STAFF_EMAIL,
      name: auth.currentUser.displayName || "Methembe (Super Admin)",
      username: "METHEMBE",
      role: "SUPER_ADMIN",
      branch: "MAIN",
    };
  }
  if (lower === MANAGER_STAFF_EMAIL) {
    return {
      id: 2,
      email: auth.currentUser.email || MANAGER_STAFF_EMAIL,
      name: auth.currentUser.displayName || "Nokuthaba (Manager)",
      username: "NOKUTHABA",
      role: "ADMIN",
      branch: "MAIN",
    };
  }
  return null;
}

/**
 * Ensures the daily automated midnight cloud backup runs cleanly whenever:
 *  - An Admin/Super Admin terminal crosses 00:00 (runs right before midnight sign-out), OR
 *  - An Admin/Super Admin opens the app, signs in, wakes a terminal, or reconnects online on a new day.
 * Uses a Firestore transaction on app_settings/last_midnight_backup_date so multiple devices
 * never duplicate today's SCHEDULED_MIDNIGHT snapshot.
 */
export async function ensureScheduledMidnightBackup(options?: {
  forceCheck?: boolean;
  operator?: ActiveOperator | null;
}): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
  if (!auth.currentUser) return false;

  const op = options?.operator ?? getActiveOperatorSafe();
  if (!op || !["SUPER_ADMIN", "ADMIN"].includes(op.role)) {
    return false;
  }

  const todayStr = getLocalTodayStr(new Date());
  if (!options?.forceCheck && midnightBackupConfirmedDate === todayStr) {
    return false;
  }

  if (scheduledMidnightBackupInFlight) {
    return scheduledMidnightBackupInFlight;
  }

  scheduledMidnightBackupInFlight = (async () => {
    const ownerEmail = getOwnerEmail();
    try {
      const autoSnap = await getDocFromServer(
        doc(db, "app_settings", "auto_backup_enabled"),
      );
      if (autoSnap.exists() && String(autoSnap.data()?.value) === "false") {
        return false;
      }

      const lastSnap = await getDocFromServer(
        doc(db, "app_settings", "last_midnight_backup_date"),
      );
      if (lastSnap.exists() && String(lastSnap.data()?.value) === todayStr) {
        midnightBackupConfirmedDate = todayStr;
        return false;
      }

      const backupSnap = await getDocsFromServer(
        query(collection(db, "cloud_backups"), where("ownerEmail", "==", ownerEmail)),
      );
      const existingBackups = backupSnap.docs.map((d) => ({
        ...d.data(),
        _docId: d.id,
      }));
      const alreadyDoneToday = existingBackups.some(
        (b: any) =>
          b.triggerType === "SCHEDULED_MIDNIGHT" &&
          b.backupDate === todayStr &&
          b.status === "COMPLETED",
      );
      if (alreadyDoneToday) {
        await upsertSetting("last_midnight_backup_date", todayStr).catch(() => {});
        midnightBackupConfirmedDate = todayStr;
        return false;
      }

      const claimRef = doc(db, "app_settings", "last_midnight_backup_date");
      let previousVal: string | null = null;
      let claimed = false;

      await runTransaction(db, async (tx) => {
        const snap = await tx.get(claimRef);
        const currentVal = snap.exists()
          ? String(snap.data()?.value ?? "")
          : null;
        if (currentVal === todayStr) {
          claimed = false;
          return;
        }
        previousVal = currentVal;
        claimed = true;
        if (snap.exists()) {
          tx.update(claimRef, {
            value: todayStr,
            updatedAt: serverTimestamp(),
          });
        } else {
          tx.set(claimRef, {
            key: "last_midnight_backup_date",
            value: todayStr,
            ownerEmail,
            updatedAt: serverTimestamp(),
          });
        }
      });

      if (!claimed) {
        midnightBackupConfirmedDate = todayStr;
        return false;
      }

      try {
        const backup = await runCloudBackupSnapshot(
          "SCHEDULED_MIDNIGHT",
          "SYSTEM_MIDNIGHT_SCHEDULER",
          { existingBackups },
        );
        midnightBackupConfirmedDate = todayStr;
        await writeActivityLog(
          op.id,
          op.name,
          "CLOUD_BACKUP_MIDNIGHT",
          `Automated midnight cloud backup #${backup.id} (${backup.backupDate}, ${backup.sizeBytes} bytes)`,
        );
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("kota-data-synced"));
        }
        return true;
      } catch (snapErr) {
        // Release lock so next online check / login retries today's midnight backup
        try {
          if (previousVal === null) {
            await deleteDoc(claimRef);
          } else {
            await updateDoc(claimRef, {
              value: previousVal,
              updatedAt: serverTimestamp(),
            });
          }
          invalidateCollectionCache("app_settings");
        } catch {
          // ignore rollback error
        }
        console.error("Automated midnight cloud backup failed:", snapErr);
        return false;
      }
    } catch (err) {
      console.warn("Automated midnight cloud backup check skipped:", err);
      return false;
    }
  })().finally(() => {
    scheduledMidnightBackupInFlight = null;
  });

  return scheduledMidnightBackupInFlight;
}

async function deleteCollectionForOwner(colName: string, excludeSuperAdmin = false) {
  const ownerEmail = getOwnerEmail();
  const q = query(collection(db, colName), where("ownerEmail", "==", ownerEmail));
  // Always read live from Firestore server during wipes so cached/stale lists never miss documents
  const snap = await getDocsFromServer(q);
  const docs = snap.docs.map((d) => ({ ...d.data(), _docId: d.id }) as any);
  const filtered = excludeSuperAdmin
    ? docs.filter((d) => d.role !== "SUPER_ADMIN")
    : docs;
  const CHUNK = 400;
  for (let i = 0; i < filtered.length; i += CHUNK) {
    const batch = writeBatch(db);
    for (const d of filtered.slice(i, i + CHUNK)) {
      batch.delete(doc(db, colName, String(d._docId)));
    }
    await safeCommitBatch(batch, colName);
  }
  invalidateCollectionCache(colName);
}

export async function apiFetch(
  url: string,
  options: RequestInit = {},
): Promise<Response> {
  if (!url.startsWith("/api/")) {
    return fetch(url, options);
  }

  const parsedUrl = new URL(url, window.location.origin);
  const pathname = parsedUrl.pathname;
  const method = (options.method || "GET").toUpperCase();

  // Fail fast with a genuine network error for offline writes (except wipe-database, login, and staff user management which return explicit errors)
  if (
    typeof navigator !== "undefined" &&
    navigator.onLine === false &&
    method !== "GET" &&
    pathname !== "/api/system/wipe-database" &&
    pathname !== "/api/login" &&
    !pathname.startsWith("/api/users")
  ) {
    throw new TypeError("Offline: network unavailable");
  }

  // Ensure Firebase Auth hydration finishes before checking auth.currentUser on protected routes
  if (
    pathname !== "/api/health" &&
    pathname !== "/api/license" &&
    pathname !== "/api/login" &&
    typeof (auth as any).authStateReady === "function"
  ) {
    await (auth as any).authStateReady().catch(() => {});
  }

  try {
    const body =
      typeof options.body === "string" && options.body.trim().length > 0
        ? JSON.parse(options.body)
        : {};

    // 1. HEALTH
    if (pathname === "/api/health") {
      return jsonResponse({ status: "ok", backend: "firestore" });
    }

    // 2. LICENSE
    if (pathname === "/api/license" && method === "GET") {
      const expiryDate = await getLicenseExpiryFromFirestore({
        forceFresh: true,
        allowFallback: false,
      });
      if (!expiryDate) {
        return jsonResponse({ error: "License check unavailable offline" }, 503);
      }
      return jsonResponse(computeLicenseMeta(expiryDate));
    }

    if (pathname === "/api/license" && method === "POST") {
      const op = requireStaffAuth();
      if (op.role !== "SUPER_ADMIN") {
        return jsonResponse(
          { error: "Only Super Admin can modify the system license." },
          403,
        );
      }
      const { expiryDate } = body;
      if (!expiryDate || !/^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) {
        return jsonResponse(
          { error: "Valid YYYY-MM-DD expiry date is required." },
          400,
        );
      }
      await upsertSetting("license_expiry_date", expiryDate);
      await writeActivityLog(
        op.id,
        op.name,
        "UPDATE_SYSTEM_LICENSE",
        `Extended system license expiry date to ${expiryDate}`,
      );
      return jsonResponse({ success: true, ...computeLicenseMeta(expiryDate) });
    }

    // 3. AUTH / ME / LOGIN / SYNC-LOGIN-DATA
    if (pathname === "/api/me" && method === "GET") {
      const op = await resolveCurrentOperator();
      const expiryDate =
        (await getLicenseExpiryFromFirestore({ allowFallback: true })) ||
        DEFAULT_LICENSE_EXPIRY;
      const licMeta = computeLicenseMeta(expiryDate);
      if (licMeta.expired && op.role !== "SUPER_ADMIN") {
        return jsonResponse(
          {
            error: "LICENSE_EXPIRED",
            message:
              "Your system license has expired. Please contact your Systems Administrator to extend the license.",
            expiryDate,
            serverNow: licMeta.serverNow,
            licenseSignature: licMeta.licenseSignature,
          },
          403,
        );
      }
      return jsonResponse({
        user: op,
        licenseExpiry: expiryDate,
        licenseExpired: licMeta.expired,
        serverNow: licMeta.serverNow,
        licenseSignature: licMeta.licenseSignature,
      });
    }

    if (pathname === "/api/login" && method === "POST") {
      if (!auth.currentUser?.email) {
        return jsonResponse(
          { error: "Please enter a valid username and password." },
          401,
        );
      }
      await seedDefaultDataInFirestore();
      const rawIdentifier = String(body.username || body.email || "")
        .toLowerCase()
        .trim();
      const usernamePart = rawIdentifier.split("@")[0].replace(/\s+/g, "");
      const usernameKey = normalizeUsernameKey(rawIdentifier);
      if ((!usernamePart && !usernameKey) || !body.password) {
        return jsonResponse(
          { error: "Username and password are required" },
          400,
        );
      }

      const authEmail = auth.currentUser.email.toLowerCase();
      const isPrivilegedEmail =
        authEmail === BOOTSTRAPPED_ADMIN_EMAIL ||
        authEmail === SUPER_ADMIN_STAFF_EMAIL ||
        authEmail === MANAGER_STAFF_EMAIL;

      let staffList: any[] = [];
      if (isPrivilegedEmail) {
        staffList = await listCollectionDocs("staff_accounts", { forceFresh: true });
      } else {
        try {
          const ownQ = query(
            collection(db, "staff_accounts"),
            where("email", "==", auth.currentUser.email),
          );
          let ownSnap;
          try {
            ownSnap = await getDocsFromServer(ownQ);
          } catch {
            ownSnap = await getDocs(ownQ);
          }
          staffList = ownSnap.docs.map((d) => ({ ...d.data(), _docId: d.id }));
          if (staffList.length === 0) {
            // Fallback to full store staff list in case of email casing difference or newly created account
            staffList = await listCollectionDocs("staff_accounts", { forceFresh: true }).catch(() => []);
          }
        } catch (err) {
          handleFirestoreError(err, OperationType.LIST, "staff_accounts");
        }
      }

      let matched =
        staffList.find(
          (u) => String(u.email || "").toLowerCase() === authEmail,
        ) ||
        staffList.find(
          (u) =>
            (usernameKey &&
              (normalizeUsernameKey(u.username) === usernameKey ||
                normalizeUsernameKey(u.name) === usernameKey ||
                normalizeUsernameKey(u.email) === usernameKey)) ||
            String(u.email || "").toLowerCase().split("@")[0] === usernamePart ||
            String(u.username || "").toLowerCase().replace(/\s+/g, "") === usernamePart ||
            String(u.name || "").toLowerCase().replace(/\s+/g, "") === usernamePart,
        );

      if (!matched) {
        // Fallback if Firebase Auth verified user before initial seeding occurred
        const knownProfiles: Record<string, ActiveOperator> = {
          [SUPER_ADMIN_STAFF_EMAIL]: {
            id: 1,
            email: SUPER_ADMIN_STAFF_EMAIL,
            name: "Methembe (Super Admin)",
            username: "METHEMBE",
            role: "SUPER_ADMIN",
            branch: "MAIN",
          },
          [MANAGER_STAFF_EMAIL]: {
            id: 2,
            email: MANAGER_STAFF_EMAIL,
            name: "Nokuthaba (Manager)",
            username: "NOKUTHABA",
            role: "ADMIN",
            branch: "MAIN",
          },
          "noma@mufasatakeaways.local": {
            id: 3,
            email: "noma@mufasatakeaways.local",
            name: "Noma (Cashier)",
            username: "NOMA",
            role: "CASHIER",
            branch: "MAIN",
          },
          "kitchen@mufasatakeaways.local": {
            id: 4,
            email: "kitchen@mufasatakeaways.local",
            name: "Head Grill Chef",
            username: "KITCHEN",
            role: "KITCHEN",
            branch: "KITCHEN",
          },
        };
        const known = knownProfiles[authEmail];
        if (!known) {
          return jsonResponse({ error: "Invalid username or password" }, 401);
        }
        matched = known;
      } else {
        const sameFirebaseUser =
          String(matched.email || "").toLowerCase() === authEmail;
        if (!sameFirebaseUser) {
          const rawPwd = String(body.password);
          const paddedPwd = rawPwd.length < 6 ? rawPwd.padEnd(6, "0") : rawPwd;
          const pwdMatch =
            bcrypt.compareSync(rawPwd, matched.passwordHash) ||
            (paddedPwd !== rawPwd &&
              bcrypt.compareSync(paddedPwd, matched.passwordHash));
          if (!pwdMatch) {
            return jsonResponse({ error: "Invalid username or password" }, 401);
          }
        }
      }

      const expiryDate =
        (await getLicenseExpiryFromFirestore({
          forceFresh: true,
          allowFallback: true,
        })) || DEFAULT_LICENSE_EXPIRY;
      const licMeta = computeLicenseMeta(expiryDate);
      if (licMeta.expired && matched.role !== "SUPER_ADMIN") {
        return jsonResponse(
          {
            error: "LICENSE_EXPIRED",
            message:
              "Your system license has expired. Please contact your Systems Administrator to extend the license.",
            expiryDate,
            serverNow: licMeta.serverNow,
            licenseSignature: licMeta.licenseSignature,
          },
          403,
        );
      }

      const normalizedUser: ActiveOperator = {
        id: Number(matched.id) || 1,
        email: matched.email,
        name: matched.name,
        username: (
          matched.username ||
          matched.email?.split("@")[0] ||
          usernamePart
        ).toUpperCase(),
        role: matched.role,
        branch: matched.branch || "MAIN",
      };
      setActivePosOperator(normalizedUser);
      const token = `fb-staff-${normalizedUser.id}-${Date.now()}`;

      return jsonResponse({
        token,
        user: normalizedUser,
        licenseExpiry: expiryDate,
        licenseExpired: licMeta.expired,
        serverNow: licMeta.serverNow,
        licenseSignature: licMeta.licenseSignature,
      });
    }

    if (pathname === "/api/sync-login-data" && method === "GET") {
      const op = requireStaffAuth();
      let scoped: any[] = [];
      let loadedAll = false;
      try {
        // Fetch the complete store staff_accounts collection so any staff member
        // signing in online on a new device seeds offline login for the entire team.
        scoped = await listCollectionDocs("staff_accounts");
        loadedAll = true;
      } catch {
        loadedAll = false;
      }
      if (!loadedAll) {
        try {
          const ownQ = query(
            collection(db, "staff_accounts"),
            where("email", "==", auth.currentUser?.email || op.email),
          );
          const ownSnap = await getDocs(ownQ);
          scoped = ownSnap.docs.map((d) => ({ ...d.data(), _docId: d.id }));
        } catch (err) {
          handleFirestoreError(err, OperationType.LIST, "staff_accounts");
        }
      }
      return jsonResponse(
        scoped.map((u) => ({
          id: u.id,
          email: u.email,
          username: u.username,
          name: u.name,
          role: u.role,
          branch: u.branch,
          passwordHash: u.passwordHash,
        })),
      );
    }

    // 4. USERS CRUD
    if (pathname === "/api/users" && method === "GET") {
      const op = requireStaffAuth();
      requireAdminRole(op);
      const allUsers = await listCollectionDocs("staff_accounts");
      allUsers.sort((a, b) => Number(a.id) - Number(b.id));
      const visible =
        op.role === "SUPER_ADMIN"
          ? allUsers
          : allUsers.filter((u) => u.role !== "SUPER_ADMIN");
      return jsonResponse(
        visible.map((u) => ({
          id: u.id,
          email: u.email,
          name: u.name,
          role: u.role,
          branch: u.branch,
          createdAt: toIso(u.createdAt),
          username: (u.username || u.name || u.email.split("@")[0]).toUpperCase(),
        })),
      );
    }

    if (pathname === "/api/users" && method === "POST") {
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        return jsonResponse(
          { error: "Creating staff accounts requires an active internet connection." },
          503,
        );
      }
      if (!auth.currentUser) {
        return jsonResponse(
          {
            error:
              "Your session started offline. Please sign out and sign in online to create staff accounts.",
          },
          401,
        );
      }
      const op = requireStaffAuth();
      requireAdminRole(op);
      const { email, username, password, name, role, branch } = body;
      if (op.role !== "SUPER_ADMIN" && role === "SUPER_ADMIN") {
        return jsonResponse(
          { error: "Only Super Admin can create Super Admin accounts" },
          403,
        );
      }
      const cleanUser = normalizeUsernameKey(username || email || "");
      const rawPwd = String(password || "");
      if (!cleanUser || !rawPwd.trim()) {
        return jsonResponse(
          { error: "Username (letters/numbers) and password are required" },
          400,
        );
      }

      const existingStaff = await listCollectionDocs("staff_accounts", { forceFresh: true });
      const duplicate = existingStaff.find(
        (u) =>
          normalizeUsernameKey(u.username) === cleanUser ||
          normalizeUsernameKey(u.name) === cleanUser,
      );
      if (duplicate) {
        return jsonResponse(
          {
            error: `Username "${String(duplicate.username || cleanUser).toUpperCase()}" already exists. Use Reset Password to change its password or pick another username.`,
          },
          409,
        );
      }

      const fbPassword = rawPwd.length < 6 ? rawPwd.padEnd(6, "0") : rawPwd;
      const passwordHash = bcrypt.hashSync(fbPassword, 8);
      const displayName = String(name || username || cleanUser)
        .trim()
        .toUpperCase()
        .slice(0, 80);
      const targetRole = role || "CASHIER";
      const targetBranch = String(branch || "MAIN").slice(0, 40);

      // Provision Firebase Auth + Firestore users/{uid} + staff_login_directory BEFORE saving staff_accounts
      const prov = await provisionSecondaryAuthAccount(
        cleanUser,
        `${cleanUser}@mufasatakeaways.local`,
        fbPassword,
        displayName,
        targetRole,
      );
      if (!prov.ok) {
        return jsonResponse(
          { error: prov.error || "Failed to create login credentials for this account." },
          400,
        );
      }

      const maxExistingId = existingStaff.reduce(
        (max, u) => Math.max(max, Number(u.id) || 0),
        0,
      );
      let id: number;
      try {
        const counterId = await nextId("staff_accounts");
        id = Math.max(counterId, maxExistingId + 1);
        if (id > counterId) {
          void setCounterValue("staff_accounts", id).catch(() => {});
        }
      } catch {
        id = maxExistingId + 1;
        void setCounterValue("staff_accounts", id).catch(() => {});
      }

      const docData = {
        id,
        email: prov.authEmail,
        username: displayName,
        name: displayName.slice(0, 120),
        role: targetRole,
        branch: targetBranch,
        passwordHash,
        ownerEmail: getOwnerEmail(),
        createdAt: serverTimestamp(),
      };
      try {
        await setDoc(doc(db, "staff_accounts", String(id)), docData);
        invalidateCollectionCache("staff_accounts");
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `staff_accounts/${id}`);
      }

      upsertSyncedUserForOfflineLogin(
        {
          id,
          email: docData.email,
          username: displayName,
          name: displayName,
          role: docData.role,
          branch: docData.branch,
          passwordHash,
        },
        fbPassword,
      );

      return jsonResponse({
        id,
        email: docData.email,
        name: docData.name,
        role: docData.role,
        branch: docData.branch,
        username: displayName,
        createdAt: new Date().toISOString(),
      });
    }

    const userPwdMatch = /^\/api\/users\/(\d+)\/password$/.exec(pathname);
    if (userPwdMatch && method === "PUT") {
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        return jsonResponse(
          { error: "Resetting staff passwords requires an active internet connection." },
          503,
        );
      }
      if (!auth.currentUser) {
        return jsonResponse(
          {
            error:
              "Your session started offline. Please sign out and sign in online to update passwords.",
          },
          401,
        );
      }
      const op = requireStaffAuth();
      requireAdminRole(op);
      const targetId = userPwdMatch[1];
      const { password } = body;
      const rawPwd = String(password || "");
      if (!rawPwd.trim()) {
        return jsonResponse({ error: "Password is required" }, 400);
      }
      const foundDoc = await findStaffAccountDoc(targetId);
      if (!foundDoc) {
        return jsonResponse({ error: "User not found" }, 404);
      }
      const { ref, data: existing } = foundDoc;
      if (op.role !== "SUPER_ADMIN" && existing.role === "SUPER_ADMIN") {
        return jsonResponse({ error: "Forbidden" }, 403);
      }

      const fbPassword = rawPwd.length < 6 ? rawPwd.padEnd(6, "0") : rawPwd;
      const passwordHash = bcrypt.hashSync(fbPassword, 8);
      const usernameKey = normalizeUsernameKey(
        existing.username || existing.name || existing.email,
      );
      const preferredEmail =
        existing.email || `${usernameKey}@mufasatakeaways.local`;

      const prov = await provisionSecondaryAuthAccount(
        usernameKey,
        preferredEmail,
        fbPassword,
        String(existing.name || existing.username || usernameKey).toUpperCase(),
        existing.role || "CASHIER",
      );
      if (!prov.ok) {
        return jsonResponse(
          { error: prov.error || "Failed to update login credentials." },
          400,
        );
      }

      await safeUpdateDoc(ref, {
        passwordHash,
        email: prov.authEmail,
      });

      upsertSyncedUserForOfflineLogin(
        {
          id: Number(existing.id),
          email: prov.authEmail,
          username: existing.username,
          name: existing.name,
          role: existing.role,
          branch: existing.branch,
          passwordHash,
        },
        fbPassword,
      );

      return jsonResponse({ success: true });
    }

    const userIdMatch = /^\/api\/users\/(\d+)$/.exec(pathname);
    if (userIdMatch && method === "PUT") {
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        return jsonResponse(
          { error: "Updating staff accounts requires an active internet connection." },
          503,
        );
      }
      if (!auth.currentUser) {
        return jsonResponse(
          {
            error:
              "Your session started offline. Please sign out and sign in online to update staff accounts.",
          },
          401,
        );
      }
      const op = requireStaffAuth();
      requireAdminRole(op);
      const targetId = userIdMatch[1];
      const foundDoc = await findStaffAccountDoc(targetId);
      if (!foundDoc) {
        return jsonResponse({ error: "User not found" }, 404);
      }
      const { ref, data: existing } = foundDoc;
      const { email, username, password, name, role, branch } = body;
      if (
        op.role !== "SUPER_ADMIN" &&
        (existing.role === "SUPER_ADMIN" || role === "SUPER_ADMIN")
      ) {
        return jsonResponse({ error: "Forbidden" }, 403);
      }
      const updates: any = {
        name: String(name || existing.name || "").slice(0, 120),
        role: role || existing.role,
        branch: String(branch || existing.branch || "MAIN").slice(0, 40),
      };
      const oldKey = normalizeUsernameKey(
        existing.username || existing.name || existing.email,
      );
      const existingDomain =
        typeof existing.email === "string" && existing.email.includes("@")
          ? existing.email.split("@")[1]
          : "mufasatakeaways.local";
      let newKey = oldKey;
      if (username || email) {
        const cleanUser = normalizeUsernameKey(username || email);
        if (!cleanUser) {
          return jsonResponse(
            { error: "Username must contain at least one letter or number." },
            400,
          );
        }
        newKey = cleanUser;
        updates.email = `${cleanUser}@${existingDomain}`;
        updates.username = String(username || name || cleanUser)
          .trim()
          .toUpperCase()
          .slice(0, 80);
      }
      let fbPasswordUsed: string | null = null;
      if (password) {
        const rawPwd = String(password);
        const fbPassword =
          rawPwd.length < 6 ? rawPwd.padEnd(6, "0") : rawPwd;
        fbPasswordUsed = fbPassword;
        updates.passwordHash = bcrypt.hashSync(fbPassword, 8);
      }
      if (fbPasswordUsed) {
        const prov = await provisionSecondaryAuthAccount(
          newKey,
          updates.email || existing.email,
          fbPasswordUsed,
          String(updates.name || existing.name || newKey).toUpperCase(),
          updates.role,
        );
        if (!prov.ok) {
          return jsonResponse(
            { error: prov.error || "Failed to update login credentials." },
            400,
          );
        }
        updates.email = prov.authEmail;
      } else if (newKey !== oldKey && existing.email) {
        await upsertStaffLoginDirectory(newKey, existing.email);
        updates.email = existing.email;
      }

      await safeUpdateDoc(ref, updates);
      if (oldKey && newKey && oldKey !== newKey) {
        await deleteStaffLoginDirectory(oldKey);
      }
      return jsonResponse({ ...existing, ...updates, passwordHash: undefined });
    }

    if (userIdMatch && method === "DELETE") {
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        return jsonResponse(
          { error: "Deleting staff accounts requires an active internet connection." },
          503,
        );
      }
      if (!auth.currentUser) {
        return jsonResponse(
          {
            error:
              "Your session started offline. Please sign out and sign in online to delete staff accounts.",
          },
          401,
        );
      }
      const op = requireStaffAuth();
      requireAdminRole(op);
      const targetId = parseInt(userIdMatch[1], 10);
      if (targetId === op.id) {
        return jsonResponse(
          { error: "You cannot delete your own active account" },
          400,
        );
      }
      const foundDoc = await findStaffAccountDoc(String(targetId));
      if (!foundDoc) {
        return jsonResponse({ error: "User not found" }, 404);
      }
      const { ref, data: target } = foundDoc;
      if (
        String(target.username || target.name || "").toUpperCase() === "METHEMBE" ||
        (op.role !== "SUPER_ADMIN" && target.role === "SUPER_ADMIN")
      ) {
        return jsonResponse({ error: "Forbidden" }, 403);
      }
      await safeDeleteDoc(ref);
      await deleteStaffLoginDirectory(
        target.username || target.name || target.email || "",
      );
      removeSyncedUserForOfflineLogin({
        id: Number(target.id),
        email: target.email,
        username: target.username,
        name: target.name,
      });
      await writeActivityLog(
        op.id,
        op.name,
        "DELETE_USER",
        `Deleted staff account ${target.name} (${target.role})`,
      );
      return jsonResponse({ message: "User deleted successfully" });
    }

    // 5. INVENTORY & STOCK MOVEMENTS
    if (pathname === "/api/inventory" && method === "GET") {
      requireStaffAuth();
      const items = await listCollectionDocs("inventory_items");
      items.sort((a, b) => Number(a.id) - Number(b.id));
      return jsonResponse(
        items.map((item) => ({
          ...item,
          lastUpdated: toIso(item.lastUpdated),
          sellingPrice: parseFloat(item.price || "0"),
          costPrice: parseFloat(item.cogs || "0"),
          currentStock: parseFloat(item.currentStock || "0"),
          minStockLevel: parseFloat(item.lowStockThreshold || "0"),
        })),
      );
    }

    if (pathname === "/api/inventory" && method === "POST") {
      const op = requireStaffAuth();
      requireAdminRole(op);
      const { sku, category } = body;
      const existing = await listCollectionDocs("inventory_items");
      if (sku && String(sku).trim() !== "") {
        const dup = existing.find(
          (i) => i.sku && String(i.sku).trim() === String(sku).trim(),
        );
        if (dup) {
          return jsonResponse(
            { error: `An item with SKU "${sku}" already exists.` },
            400,
          );
        }
      }
      const isMeal = category === "MEAL";
      const rawPrice = body.sellingPrice ?? body.price ?? 0;
      const rawCogs = body.costPrice ?? body.cogs ?? 0;
      const rawMinStock = body.minStockLevel ?? body.lowStockThreshold ?? 0;
      const id = await nextId("inventory_items");
      const itemData = {
        id,
        name: String(body.name || "Item").slice(0, 200),
        sku: sku && String(sku).trim() !== "" ? String(sku).trim() : null,
        category: category || "RAW_STOCK",
        subCategory: String(body.subCategory || ""),
        unit: String(body.unit || "unit"),
        price: String(rawPrice),
        cogs: String(rawCogs),
        currentStock: isMeal
          ? "999"
          : body.currentStock !== undefined
            ? String(body.currentStock)
            : "0",
        lowStockThreshold: isMeal ? "0" : String(rawMinStock),
        supplier: String(body.supplier || ""),
        description: String(body.description || ""),
        branch: category === "RAW_STOCK" ? "KITCHEN" : "RETAIL",
        ownerEmail: getOwnerEmail(),
        lastUpdated: serverTimestamp(),
      };
      try {
        await setDoc(doc(db, "inventory_items", String(id)), itemData);
        upsertCacheDoc("inventory_items", String(id), {
          ...itemData,
          lastUpdated: new Date().toISOString(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `inventory_items/${id}`);
      }
      return jsonResponse({
        ...itemData,
        lastUpdated: new Date().toISOString(),
        sellingPrice: parseFloat(itemData.price || "0"),
        costPrice: parseFloat(itemData.cogs || "0"),
        currentStock: parseFloat(itemData.currentStock || "0"),
        minStockLevel: parseFloat(itemData.lowStockThreshold || "0"),
      });
    }

    const invAddStockMatch = /^\/api\/inventory\/(\d+)\/add-stock$/.exec(pathname);
    if (invAddStockMatch && method === "POST") {
      const op = requireStaffAuth();
      requireAdminRole(op);
      const itemId = parseInt(invAddStockMatch[1], 10);
      const amountNum = parseFloat(body.quantity ?? body.amount);
      if (isNaN(amountNum) || amountNum <= 0) {
        return jsonResponse({ error: "Invalid quantity" }, 400);
      }
      const ref = doc(db, "inventory_items", String(itemId));
      const snap = await safeGetDoc(ref);
      if (!snap.exists()) {
        return jsonResponse({ error: "Item not found" }, 404);
      }
      const item = snap.data();
      const current = parseFloat(item.currentStock || "0");
      const updatedStock = current + amountNum;
      const rawUnitCost = body.costPrice ?? body.unitCost;
      const newCogs =
        rawUnitCost !== undefined && parseFloat(rawUnitCost) > 0
          ? String(parseFloat(rawUnitCost))
          : item.cogs;
      const nowIso = new Date().toISOString();
      const ownerEmail = getOwnerEmail();
      const supplierStr = String(body.supplier || item.supplier || "");
      const movId = generateFastUniqueIntId();
      const movRecord = {
        id: movId,
        itemId,
        type: "IN",
        quantity: String(amountNum),
        date: nowIso,
        reason: `Restock${body.supplier ? ` from ${body.supplier}` : ""}${body.invoiceNumber ? ` (Inv: ${body.invoiceNumber})` : ""}`,
        ownerEmail,
        createdAt: serverTimestamp(),
      };

      const batch = writeBatch(db);
      batch.update(ref, {
        currentStock: String(updatedStock),
        cogs: String(newCogs),
        supplier: supplierStr,
        lastUpdated: serverTimestamp(),
      });
      batch.set(doc(db, "stock_movements", String(movId)), movRecord);

      let createdExp: Record<string, any> | null = null;
      if (body.logAsExpense) {
        const costPerUnit = parseFloat(newCogs || "0");
        const totalExpense = amountNum * costPerUnit;
        if (totalExpense > 0) {
          const expId = generateFastUniqueIntId();
          createdExp = {
            id: expId,
            amount: totalExpense.toFixed(2),
            category:
              item.category === "DRINK"
                ? "DRINK_RESTOCK"
                : item.category === "SNACK"
                  ? "SNACK_RESTOCK"
                  : "RAW_INGREDIENTS",
            description: `Restocked ${amountNum} ${item.unit} of ${item.name}`,
            supplier: supplierStr,
            invoiceNumber: String(body.invoiceNumber || ""),
            quantityPurchased: String(amountNum),
            unitCost: costPerUnit.toFixed(4),
            date: nowIso,
            branch: "MAIN",
            ownerEmail,
            createdAt: serverTimestamp(),
          };
          batch.set(doc(db, "expenses", String(expId)), createdExp);
        }
      }

      await safeCommitBatch(batch, "inventory_items", { skipInvalidate: true });
      patchCacheDoc("inventory_items", String(itemId), {
        currentStock: String(updatedStock),
        cogs: String(newCogs),
        supplier: supplierStr,
        lastUpdated: nowIso,
      });
      upsertCacheDoc("stock_movements", String(movId), { ...movRecord, createdAt: nowIso });
      if (createdExp) {
        upsertCacheDoc("expenses", String(createdExp.id), { ...createdExp, createdAt: nowIso });
      }

      await writeActivityLog(
        op.id,
        op.name,
        "ADD_STOCK",
        `Added ${amountNum} ${item.unit} to ${item.name}. New Total: ${updatedStock}`,
      );
      return jsonResponse({ success: true, currentStock: updatedStock });
    }

    const invUsageMatch = /^\/api\/inventory\/(\d+)\/usage$/.exec(pathname);
    if (invUsageMatch && method === "POST") {
      const op = requireStaffAuth();
      if (!["SUPER_ADMIN", "ADMIN", "KITCHEN"].includes(op.role)) {
        return jsonResponse({ error: "Forbidden" }, 403);
      }
      const itemId = parseInt(invUsageMatch[1], 10);
      const resolvedType = String(
        body.movementType || body.type || "USAGE",
      ).toUpperCase();
      const qtyNum = parseFloat(body.quantity);
      if (isNaN(qtyNum) || qtyNum <= 0) {
        return jsonResponse({ error: "Invalid quantity" }, 400);
      }
      const ref = doc(db, "inventory_items", String(itemId));
      const snap = await safeGetDoc(ref);
      if (!snap.exists()) {
        return jsonResponse({ error: "Item not found" }, 404);
      }
      const item = snap.data();
      const updatedStock = Math.max(
        0,
        parseFloat(item.currentStock || "0") - qtyNum,
      );
      const nowIso = new Date().toISOString();
      const movId = generateFastUniqueIntId();
      const movRecord = {
        id: movId,
        itemId,
        type: resolvedType === "WASTAGE" ? "WASTAGE" : "USAGE",
        quantity: String(-qtyNum),
        date: nowIso,
        reason: String(
          body.reason ||
            (resolvedType === "WASTAGE"
              ? "Kitchen Wastage / Spoilage"
              : "Daily Kitchen Prep Usage"),
        ).slice(0, 300),
        ownerEmail: getOwnerEmail(),
        createdAt: serverTimestamp(),
      };

      const batch = writeBatch(db);
      batch.update(ref, {
        currentStock: String(updatedStock),
        lastUpdated: serverTimestamp(),
      });
      batch.set(doc(db, "stock_movements", String(movId)), movRecord);
      await safeCommitBatch(batch, "inventory_items", { skipInvalidate: true });

      patchCacheDoc("inventory_items", String(itemId), {
        currentStock: String(updatedStock),
        lastUpdated: nowIso,
      });
      upsertCacheDoc("stock_movements", String(movId), { ...movRecord, createdAt: nowIso });

      await writeActivityLog(
        op.id,
        op.name,
        resolvedType === "WASTAGE" ? "LOG_WASTAGE" : "LOG_KITCHEN_USAGE",
        `Logged ${qtyNum} ${item.unit} ${resolvedType} for ${item.name}. Remaining: ${updatedStock}`,
      );
      return jsonResponse({ success: true, currentStock: updatedStock });
    }

    const invIdMatch = /^\/api\/inventory\/(\d+)$/.exec(pathname);
    if (invIdMatch && method === "PUT") {
      const op = requireStaffAuth();
      requireAdminRole(op);
      const itemId = invIdMatch[1];
      const ref = doc(db, "inventory_items", itemId);
      const snap = await safeGetDoc(ref);
      if (!snap.exists()) {
        return jsonResponse({ error: "Item not found" }, 404);
      }
      const finalPrice = String(body.sellingPrice ?? body.price ?? "0");
      const finalCogs = String(body.costPrice ?? body.cogs ?? "0");
      const thresholdVal = String(
        body.minStockLevel ?? body.lowStockThreshold ?? body.reorderLevel ?? "0",
      );
      const updatedFields = {
        name: String(body.name || snap.data().name),
        sku: body.sku && String(body.sku).trim() !== "" ? String(body.sku).trim() : null,
        category: body.category || snap.data().category,
        subCategory: String(body.subCategory || ""),
        unit: String(body.unit || snap.data().unit),
        price: finalPrice,
        cogs: finalCogs,
        currentStock:
          body.category === "MEAL"
            ? "999"
            : body.currentStock !== undefined
              ? String(body.currentStock)
              : "0",
        lowStockThreshold: thresholdVal || "0",
        supplier: String(body.supplier || ""),
        description: String(body.description || ""),
        lastUpdated: serverTimestamp(),
      };
      await safeUpdateDoc(ref, updatedFields, { skipInvalidate: true });
      patchCacheDoc("inventory_items", itemId, {
        ...updatedFields,
        lastUpdated: new Date().toISOString(),
      });
      await writeActivityLog(
        op.id,
        op.name,
        "EDIT_INVENTORY",
        `Updated item: ${body.name} (${body.category})`,
      );
      return jsonResponse({ success: true });
    }

    if (invIdMatch && method === "DELETE") {
      const op = requireStaffAuth();
      requireAdminRole(op);
      const itemId = parseInt(invIdMatch[1], 10);
      await safeDeleteDoc(doc(db, "inventory_items", String(itemId)), {
        skipInvalidate: true,
      });
      removeCacheDoc("inventory_items", String(itemId));
      return jsonResponse({ success: true });
    }

    if (pathname === "/api/stock-movements" && method === "GET") {
      requireStaffAuth();
      const [movements, inv] = await Promise.all([
        listCollectionDocs("stock_movements"),
        listCollectionDocs("inventory_items"),
      ]);
      const invMap = new Map(inv.map((i) => [i.id, i]));
      movements.sort(
        (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
      );
      return jsonResponse(
        movements.slice(0, 200).map((m) => {
          const item = invMap.get(m.itemId);
          return {
            id: m.id,
            itemId: m.itemId,
            itemName: item?.name || "Item",
            category: item?.category || "RAW_STOCK",
            unit: item?.unit || "unit",
            itemUnit: item?.unit || "unit",
            type: m.type,
            movementType: m.type,
            quantity: parseFloat(m.quantity || "0"),
            date: m.date,
            timestamp: m.date,
            reason: m.reason || "",
          };
        }),
      );
    }

    // 6. SETTINGS
    if (pathname === "/api/settings" && method === "GET") {
      const hasPasswordOrVerified = Boolean(
        auth.currentUser &&
          (auth.currentUser.emailVerified ||
            auth.currentUser.providerData?.some(
              (p) => p.providerId === "password",
            )),
      );
      if (!hasPasswordOrVerified || !safeStorage.getItem("token")) {
        return jsonResponse({
          business_name: "Kota Nation",
          store_name: "Kota Nation",
          store_tagline: "Kota Nation — Point of Sale",
          zar_rate: safeStorage.getItem("zar_rate") || "18.5",
          license_expiry_date: DEFAULT_LICENSE_EXPIRY,
        });
      }
      const rows = await listCollectionDocs("app_settings");
      const map: Record<string, string> = {};
      for (const r of rows) {
        if (PUBLIC_SETTINGS_KEYS.has(r.key)) map[r.key] = r.value;
      }
      return jsonResponse(map);
    }

    if (pathname === "/api/settings" && method === "POST") {
      const op = requireStaffAuth();
      requireAdminRole(op);
      for (const [k, v] of Object.entries(body || {})) {
        if (!WRITABLE_SETTINGS_KEYS.has(k)) {
          return jsonResponse(
            { error: `Setting key "${k}" cannot be modified via this endpoint.` },
            403,
          );
        }
        if (v !== undefined && v !== null) {
          await upsertSetting(k, String(v));
        }
      }
      return jsonResponse({ success: true });
    }

    if (pathname === "/api/settings/business" && method === "GET") {
      requireStaffAuth();
      const rows = await listCollectionDocs("app_settings");
      const map: Record<string, string> = {};
      for (const r of rows) map[r.key] = r.value;
      return jsonResponse({
        businessName: map["business_name"] || "Kota Nation",
        businessAddress: map["business_address"] || "Kota Nation — Main Counter",
        businessPhone: map["business_phone"] || "+263 78 554 2368",
        receiptFooter: map["receipt_footer"] || "Thank you for visiting Kota Nation!",
        logoUrl: map["logo_url"] || "",
        autoReconcile: map["auto_reconcile"] === "true",
        role_permissions: map["role_permissions"] || "",
        taxRate: parseFloat(map["tax_rate"] || "0"),
        cardSurchargePercent: parseFloat(map["card_surcharge_percent"] || "0"),
        ecocashSurchargePercent: parseFloat(map["ecocash_surcharge_percent"] || "0"),
      });
    }

    if (pathname === "/api/settings/business" && method === "POST") {
      const op = requireStaffAuth();
      requireAdminRole(op);
      const {
        businessName,
        businessAddress,
        businessPhone,
        receiptFooter,
        logoUrl,
        role_permissions,
        autoReconcile,
        taxRate,
      } = body;
      if (businessName !== undefined)
        await upsertSetting("business_name", businessName || "Kota Nation");
      if (businessAddress !== undefined)
        await upsertSetting("business_address", businessAddress || "");
      if (businessPhone !== undefined)
        await upsertSetting("business_phone", businessPhone || "");
      if (receiptFooter !== undefined)
        await upsertSetting(
          "receipt_footer",
          receiptFooter || "Thank you for visiting Kota Nation!",
        );
      if (logoUrl !== undefined) await upsertSetting("logo_url", logoUrl || "");
      if (autoReconcile !== undefined)
        await upsertSetting("auto_reconcile", autoReconcile ? "true" : "false");
      if (taxRate !== undefined) await upsertSetting("tax_rate", String(taxRate));
      if (role_permissions !== undefined) {
        await upsertSetting("role_permissions", role_permissions || "");
        await writeActivityLog(
          op.id,
          op.name,
          "UPDATE_ROLE_PERMISSIONS",
          "Updated role permissions",
        );
      }
      return jsonResponse({ success: true });
    }

    if (pathname === "/api/settings/exchange-rate" && method === "GET") {
      requireStaffAuth();
      const snap = await safeGetDoc(doc(db, "app_settings", "exchange_rate"));
      return jsonResponse({
        exchangeRate: parseFloat(snap.exists() ? snap.data().value || "1" : "1"),
      });
    }

    if (pathname === "/api/settings/exchange-rate" && method === "POST") {
      const op = requireStaffAuth();
      requireAdminRole(op);
      await upsertSetting("exchange_rate", String(body.rate));
      await writeActivityLog(
        op.id,
        op.name,
        "UPDATE_EXCHANGE_RATE",
        `Updated exchange rate to ${body.rate}`,
      );
      return jsonResponse({ success: true, exchangeRate: body.rate });
    }

    // 7. EXPENSES
    if (pathname === "/api/expenses" && method === "GET") {
      const op = requireStaffAuth();
      requireAdminRole(op);
      const list = await listCollectionDocs("expenses");
      list.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
      return jsonResponse(
        list.map((e) => ({ ...e, createdAt: toIso(e.createdAt) })),
      );
    }

    if (pathname === "/api/expenses" && method === "POST") {
      const op = requireStaffAuth();
      requireAdminRole(op);
      const numericAmount = Number(body.amount);
      if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
        return jsonResponse(
          { error: "Valid positive expense amount is required" },
          400,
        );
      }
      const id = generateFastUniqueIntId();
      const nowIso = new Date().toISOString();
      const record = {
        id,
        amount: numericAmount.toFixed(2),
        category: String(body.category || "RAW_INGREDIENTS"),
        description: String(body.description || "").slice(0, 500),
        supplier: String(body.supplier || "").slice(0, 150),
        invoiceNumber: String(body.invoiceNumber || "").slice(0, 80),
        quantityPurchased: body.quantityPurchased ? String(body.quantityPurchased) : null,
        unitCost: body.unitCost ? String(body.unitCost) : null,
        date: body.date ? new Date(body.date).toISOString() : nowIso,
        branch: String(body.branch || "MAIN"),
        ownerEmail: getOwnerEmail(),
        createdAt: serverTimestamp(),
      };
      await safeSetDoc(doc(db, "expenses", String(id)), record, {
        skipInvalidate: true,
      });
      upsertCacheDoc("expenses", String(id), { ...record, createdAt: nowIso });
      return jsonResponse({ ...record, createdAt: nowIso });
    }

    const expIdMatch = /^\/api\/expenses\/(\d+)$/.exec(pathname);
    if (expIdMatch && method === "PUT") {
      const op = requireStaffAuth();
      requireAdminRole(op);
      const expenseId = expIdMatch[1];
      const numericAmount = Number(body.amount);
      if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
        return jsonResponse(
          { error: "Valid positive expense amount is required" },
          400,
        );
      }
      const ref = doc(db, "expenses", expenseId);
      const snap = await safeGetDoc(ref);
      if (!snap.exists()) {
        return jsonResponse({ error: "Expense not found" }, 404);
      }
      const updates = {
        amount: numericAmount.toFixed(2),
        category: String(body.category || "RAW_INGREDIENTS"),
        description: String(body.description || "").slice(0, 500),
        supplier: String(body.supplier || "").slice(0, 150),
        invoiceNumber: String(body.invoiceNumber || "").slice(0, 80),
        quantityPurchased:
          body.quantityPurchased !== undefined &&
          body.quantityPurchased !== null &&
          body.quantityPurchased !== ""
            ? String(body.quantityPurchased)
            : null,
        unitCost:
          body.unitCost !== undefined &&
          body.unitCost !== null &&
          body.unitCost !== ""
            ? String(body.unitCost)
            : null,
        date: body.date ? new Date(body.date).toISOString() : new Date().toISOString(),
      };
      await safeUpdateDoc(ref, updates, { skipInvalidate: true });
      patchCacheDoc("expenses", expenseId, updates);
      return jsonResponse({ ...snap.data(), ...updates });
    }

    if (expIdMatch && method === "DELETE") {
      const op = requireStaffAuth();
      requireAdminRole(op);
      await safeDeleteDoc(doc(db, "expenses", expIdMatch[1]), {
        skipInvalidate: true,
      });
      removeCacheDoc("expenses", expIdMatch[1]);
      return jsonResponse({ success: true });
    }

    // 8. POS CHECKOUT
    if (pathname === "/api/pos/checkout" && method === "POST") {
      const op = requireStaffAuth();
      const {
        items,
        paymentMethod,
        currency,
        exchangeRate,
        subtotalAmount,
        taxAmount,
        totalAmount,
        amountPaid,
        changeAmount,
        orderType,
        cookingNotes,
        timestamp,
      } = body;

      if (!Array.isArray(items) || items.length === 0) {
        return jsonResponse({ error: "Cart items are required" }, 400);
      }

      const transactionDateIso = timestamp
        ? new Date(timestamp).toISOString()
        : new Date().toISOString();

      const allInv = await listCollectionDocs("inventory_items");
      const invById = new Map(allInv.map((i) => [Number(i.id), i]));

      const verifiedItems: Array<{
        raw: any;
        dbItem: any;
        qty: number;
        unitPrice: number;
        cogs: number;
      }> = [];

      const isOfflineSync = Boolean(body.isOfflineSync);

      let computedMinSubtotal = 0;
      for (const item of items) {
        const itemIdNum = parseInt(String(item.id), 10);
        const reqQty = parseFloat(item.quantity ?? item.cartQuantity ?? "1");
        if (
          Number.isNaN(itemIdNum) ||
          itemIdNum <= 0 ||
          !Number.isFinite(reqQty) ||
          reqQty <= 0 ||
          reqQty > 500
        ) {
          return jsonResponse(
            { error: "Invalid item or quantity in checkout" },
            400,
          );
        }
        const dbItem = invById.get(itemIdNum);
        if (!dbItem) {
          if (isOfflineSync) {
            // Preserve already-completed offline sales even if the item was later edited/removed
            const fallbackUnit = Math.max(
              0,
              parseFloat(String(item.unitPrice ?? item.sellingPrice ?? item.price ?? 0)) || 0,
            );
            const fallbackCogs = Math.max(
              0,
              parseFloat(String(item.costPrice ?? item.cogs ?? 0)) || 0,
            );
            computedMinSubtotal += fallbackUnit * reqQty;
            verifiedItems.push({
              raw: item,
              dbItem: {
                id: itemIdNum,
                name: String(item.name || "Archived Item"),
                category: String(item.category || "MEAL"),
                currentStock: "0",
                _archived: true,
              },
              qty: reqQty,
              unitPrice: fallbackUnit,
              cogs: fallbackCogs,
            });
            continue;
          }
          return jsonResponse(
            { error: "One or more items were not found in inventory" },
            400,
          );
        }
        if (
          !isOfflineSync &&
          (dbItem.category === "DRINK" || dbItem.category === "SNACK")
        ) {
          const avail = parseFloat(dbItem.currentStock || "0");
          if (avail < reqQty) {
            return jsonResponse(
              {
                error: `Insufficient stock for ${dbItem.name}. Available: ${avail}`,
              },
              400,
            );
          }
        }
        const dbBasePrice = Math.max(0, parseFloat(dbItem.price || "0") || 0);
        const clientUnitPrice = parseFloat(
          String(item.unitPrice ?? item.sellingPrice ?? item.price ?? dbBasePrice),
        );
        const safeUnitPrice =
          Number.isFinite(clientUnitPrice) && clientUnitPrice >= dbBasePrice
            ? clientUnitPrice
            : dbBasePrice;
        const safeCogs = Math.max(0, parseFloat(dbItem.cogs || "0") || 0);
        computedMinSubtotal += safeUnitPrice * reqQty;
        verifiedItems.push({
          raw: item,
          dbItem,
          qty: reqQty,
          unitPrice: safeUnitPrice,
          cogs: safeCogs,
        });
      }

      const safeTax = Math.max(0, Number(taxAmount) || 0);
      const safeSubtotal = Math.max(
        computedMinSubtotal,
        Number(subtotalAmount) || 0,
      );
      const safeTotal = Math.max(
        Number((safeSubtotal + safeTax).toFixed(2)),
        Number(totalAmount) || 0,
      );
      const safeAmountPaid = Math.max(
        0,
        Number(amountPaid ?? safeTotal) || safeTotal,
      );
      const safeChange = Math.max(0, Number(changeAmount) || 0);
      const safeExchangeRate =
        Number.isFinite(Number(exchangeRate)) && Number(exchangeRate) > 0
          ? Number(exchangeRate)
          : 1;

      const hasMeals = verifiedItems.some(
        (v) => String(v.dbItem.category || "").toUpperCase() === "MEAL",
      );

      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        throw new Error("Offline");
      }

      const ownerEmail = getOwnerEmail();
      const transactionId = await getNextPosTransactionIdFast();
      const ticketNumber = `#ORD-${1000 + transactionId}`;
      const kitchenStatus = hasMeals ? "PENDING" : "COMPLETED";

      const txDocPayload = {
        id: transactionId,
        ticketNumber,
        orderType: orderType || "TAKEAWAY",
        kitchenStatus,
        cookingNotes: String(cookingNotes || "").slice(0, 500),
        subtotalAmount: safeSubtotal.toFixed(2),
        taxAmount: safeTax.toFixed(2),
        totalAmount: safeTotal.toFixed(2),
        currency: currency || "USD",
        exchangeRate: safeExchangeRate.toString(),
        paymentMethod: paymentMethod || "CASH",
        amountPaid: safeAmountPaid.toFixed(2),
        changeAmount: safeChange.toFixed(2),
        cashierId: op.id,
        cashierName: op.name,
        date: transactionDateIso,
        status: "COMPLETED",
        voidedBy: null,
        voidedAt: null,
        ownerEmail,
        createdAt: serverTimestamp(),
      };

      const batch = writeBatch(db);
      batch.set(doc(db, "pos_transactions", String(transactionId)), txDocPayload);
      batch.set(doc(db, "counters", "pos_transactions"), {
        value: transactionId,
        ownerEmail,
        updatedAt: serverTimestamp(),
      });

      const createdTxItems: Array<{ id: number; payload: Record<string, any> }> = [];
      const updatedStockEntries: Array<{ id: number; nextStock: string }> = [];
      const createdMovements: Array<{ id: number; payload: Record<string, any> }> = [];

      for (const v of verifiedItems) {
        const itemCategory = String(v.dbItem.category || "MEAL").toUpperCase();
        const addonsStr = Array.isArray(v.raw.addons)
          ? v.raw.addons.map((a: any) => a.name || a).join(", ")
          : String(v.raw.addons || "");
        const txItemId = generateFastUniqueIntId();
        const txItemPayload = {
          id: txItemId,
          transactionId,
          itemId: v.dbItem.id,
          itemName: String(v.dbItem.name).slice(0, 200),
          itemCategory,
          addons: addonsStr.slice(0, 300),
          cookingNotes: String(v.raw.cookingNotes || "").slice(0, 300),
          quantity: v.qty.toString(),
          unitPrice: v.unitPrice.toFixed(4),
          cogsAtSale: v.cogs.toFixed(4),
          ownerEmail,
        };

        batch.set(doc(db, "pos_transaction_items", String(txItemId)), txItemPayload);
        createdTxItems.push({ id: txItemId, payload: txItemPayload });

        if (
          !v.dbItem._archived &&
          (itemCategory === "DRINK" || itemCategory === "SNACK")
        ) {
          const curStock = parseFloat(v.dbItem.currentStock || "0");
          const nextStock = Math.max(0, curStock - v.qty);
          batch.update(doc(db, "inventory_items", String(v.dbItem.id)), {
            currentStock: nextStock.toString(),
            lastUpdated: serverTimestamp(),
          });
          updatedStockEntries.push({
            id: Number(v.dbItem.id),
            nextStock: nextStock.toString(),
          });

          const movId = generateFastUniqueIntId();
          const movPayload = {
            id: movId,
            itemId: v.dbItem.id,
            type: "SALE",
            quantity: (-v.qty).toString(),
            date: transactionDateIso,
            reason: `POS Sale ${ticketNumber}`,
            ownerEmail,
            createdAt: serverTimestamp(),
          };
          batch.set(doc(db, "stock_movements", String(movId)), movPayload);
          createdMovements.push({ id: movId, payload: movPayload });
        }
      }

      // With Firestore persistentLocalCache, batch.commit() writes atomically to local IndexedDB
      // immediately and syncs to Firestore in the background. Race with a short cap so slow 3G/flaky
      // connections never stall receipt display for 5 seconds while still catching fast rule errors.
      const commitPromise = batch.commit();
      let settledBeforeCap = false;
      await Promise.race([
        commitPromise.then(
          () => {
            settledBeforeCap = true;
          },
          (err) => {
            settledBeforeCap = true;
            handleFirestoreError(err, OperationType.WRITE, "pos_transactions");
          },
        ),
        new Promise<void>((resolve) => setTimeout(resolve, 350)),
      ]);
      if (!settledBeforeCap) {
        void commitPromise.catch((err) => {
          console.error("Background checkout batch commit failed:", err);
          invalidateCollectionCache(
            "pos_transactions",
            "pos_transaction_items",
            "inventory_items",
            "stock_movements",
          );
        });
      }

      // Patch in-memory caches in-place so Orders, KDS, Till, and EOD update immediately with 0 extra reads
      upsertCacheDoc("pos_transactions", String(transactionId), {
        ...txDocPayload,
        createdAt: transactionDateIso,
      });
      for (const ti of createdTxItems) {
        upsertCacheDoc("pos_transaction_items", String(ti.id), ti.payload);
      }
      for (const se of updatedStockEntries) {
        patchCacheDoc("inventory_items", String(se.id), {
          currentStock: se.nextStock,
          lastUpdated: transactionDateIso,
        });
      }
      for (const mv of createdMovements) {
        upsertCacheDoc("stock_movements", String(mv.id), {
          ...mv.payload,
          createdAt: transactionDateIso,
        });
      }

      return jsonResponse({
        success: true,
        transactionId,
        ticketNumber,
        kitchenStatus,
      });
    }

    // 9. KDS TICKETS
    if (pathname === "/api/kds/tickets" && method === "GET") {
      requireStaffAuth();
      const includeCompleted =
        parsedUrl.searchParams.get("includeCompleted") === "true";
      const reqDateParam = parsedUrl.searchParams.get("date");
      const requestedDate =
        reqDateParam && /^\d{4}-\d{2}-\d{2}$/.test(reqDateParam)
          ? reqDateParam
          : new Date().toISOString().split("T")[0];

      const [allTxsRaw, allItems, allInv] = await Promise.all([
        listCollectionDocs("pos_transactions"),
        listCollectionDocs("pos_transaction_items"),
        listCollectionDocs("inventory_items"),
      ]);
      const invById = new Map(allInv.map((i) => [i.id, i]));

      const allTxs = allTxsRaw
        .filter((t) => t.status !== "VOIDED")
        .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
        .slice(0, 250);

      const eligibleTxs = allTxs.filter((tx) => {
        if (tx.kitchenStatus !== "COMPLETED") return true;
        if (!includeCompleted) return false;
        const txDateObj = tx.date ? new Date(tx.date) : new Date();
        const txIsoDay = txDateObj.toISOString().split("T")[0];
        const reqDateObj = new Date(`${requestedDate}T12:00:00Z`);
        const diffHours =
          Math.abs(txDateObj.getTime() - reqDateObj.getTime()) / (1000 * 60 * 60);
        return txIsoDay === requestedDate || diffHours <= 36;
      });

      const txIdSet = new Set(eligibleTxs.map((t) => t.id));
      const itemsByTxId = new Map<number, any[]>();
      for (const ri of allItems) {
        if (!txIdSet.has(ri.transactionId)) continue;
        const inv = invById.get(ri.itemId);
        const category = String(
          ri.itemCategory || inv?.category || "MEAL",
        ).toUpperCase();
        if (category !== "MEAL") continue;
        const list = itemsByTxId.get(ri.transactionId) || [];
        list.push({
          id: ri.id,
          itemId: ri.itemId,
          name: ri.itemName || inv?.name || "Meal Item",
          category,
          subCategory: inv?.subCategory || "",
          addons: ri.addons || "",
          cookingNotes: ri.cookingNotes || "",
          quantity: parseFloat(ri.quantity || "1"),
        });
        itemsByTxId.set(ri.transactionId, list);
      }

      const tickets = [];
      for (const tx of eligibleTxs) {
        const mealItems = itemsByTxId.get(tx.id);
        if (mealItems && mealItems.length > 0) {
          tickets.push({
            id: tx.id,
            ticketNumber: tx.ticketNumber || `#ORD-${1000 + tx.id}`,
            orderType: tx.orderType,
            kitchenStatus: tx.kitchenStatus,
            cookingNotes: tx.cookingNotes || "",
            date: tx.date,
            status: tx.status,
            cashierName: tx.cashierName || "CASHIER",
            items: mealItems,
          });
        }
      }
      return jsonResponse(tickets);
    }

    const kdsStatusMatch = /^\/api\/kds\/tickets\/(\d+)\/status$/.exec(pathname);
    if (kdsStatusMatch && method === "PATCH") {
      requireStaffAuth();
      const txId = kdsStatusMatch[1];
      const { kitchenStatus } = body;
      if (
        !["PENDING", "IN_PREPARATION", "READY", "COMPLETED"].includes(
          kitchenStatus,
        )
      ) {
        return jsonResponse({ error: "Invalid kitchen status" }, 400);
      }
      await safeUpdateDoc(
        doc(db, "pos_transactions", txId),
        { kitchenStatus },
        { skipInvalidate: true },
      );
      patchCacheDoc("pos_transactions", txId, { kitchenStatus });
      return jsonResponse({ success: true, kitchenStatus });
    }

    // 10. POS TRANSACTIONS / SALES / VOID
    if (
      (pathname === "/api/pos/transactions" || pathname === "/api/pos/sales") &&
      method === "GET"
    ) {
      requireStaffAuth();
      const startDate = parsedUrl.searchParams.get("startDate");
      const endDate = parsedUrl.searchParams.get("endDate");
      const [allTxsRaw, allItems, allInv] = await Promise.all([
        listCollectionDocs("pos_transactions"),
        listCollectionDocs("pos_transaction_items"),
        listCollectionDocs("inventory_items"),
      ]);
      const invById = new Map(allInv.map((i) => [i.id, i]));

      let filtered = allTxsRaw
        .filter((t) => t.status !== "VOIDED")
        .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

      if (pathname === "/api/pos/sales") {
        filtered = filtered.slice(0, 100);
      } else if (startDate && endDate) {
        const s = new Date(startDate);
        s.setHours(0, 0, 0, 0);
        const e = new Date(endDate);
        e.setHours(23, 59, 59, 999);
        filtered = filtered.filter((t) => {
          const d = new Date(t.date);
          return d >= s && d <= e;
        });
      }

      const itemsByTxId = new Map<number, any[]>();
      for (const i of allItems) {
        const inv = invById.get(i.itemId);
        const list = itemsByTxId.get(i.transactionId) || [];
        const qty = parseFloat(i.quantity || "1");
        const price = parseFloat(i.unitPrice || "0");
        list.push({
          ...i,
          name: i.itemName || inv?.name || "Item",
          itemName: i.itemName || inv?.name || "Item",
          category: i.itemCategory || inv?.category || "MEAL",
          itemCategory: i.itemCategory || inv?.category || "MEAL",
          quantity: qty,
          unitPrice: price,
          totalCost: qty * price,
        });
        itemsByTxId.set(i.transactionId, list);
      }

      return jsonResponse(
        filtered.map((tx) => ({
          ...tx,
          timestamp: tx.date,
          totalAmount: parseFloat(tx.totalAmount || "0"),
          subtotalAmount: parseFloat(tx.subtotalAmount || tx.totalAmount || "0"),
          taxAmount: parseFloat(tx.taxAmount || "0"),
          amountPaid: parseFloat(tx.amountPaid || tx.totalAmount || "0"),
          changeAmount: parseFloat(tx.changeAmount || "0"),
          ticketNumber: tx.ticketNumber || `#ORD-${1000 + tx.id}`,
          items: itemsByTxId.get(tx.id) || [],
        })),
      );
    }

    if (pathname === "/api/voided-receipts" && method === "GET") {
      const op = requireStaffAuth();
      requireAdminRole(op);
      const [allTxsRaw, allItems, allInv] = await Promise.all([
        listCollectionDocs("pos_transactions"),
        listCollectionDocs("pos_transaction_items"),
        listCollectionDocs("inventory_items"),
      ]);
      const invById = new Map(allInv.map((i) => [i.id, i]));
      const voided = allTxsRaw
        .filter((t) => t.status === "VOIDED")
        .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

      return jsonResponse(
        voided.map((tx) => ({
          ...tx,
          ticketNumber: tx.ticketNumber || `#ORD-${1000 + tx.id}`,
          items: allItems
            .filter((i) => i.transactionId === tx.id)
            .map((i) => ({
              id: i.id,
              itemId: i.itemId,
              quantity: i.quantity,
              unitPrice: i.unitPrice,
              name: i.itemName || invById.get(i.itemId)?.name || "Item",
              unit: invById.get(i.itemId)?.unit || "unit",
            })),
        })),
      );
    }

    const voidMatch = /^\/api\/pos\/(?:transactions|sales)\/(\d+)$/.exec(
      pathname,
    );
    if (voidMatch && method === "DELETE") {
      const op = requireStaffAuth();
      if (!["SUPER_ADMIN", "ADMIN"].includes(op.role)) {
        return jsonResponse(
          { error: "Only Managers or Super Admin can void orders" },
          403,
        );
      }
      const transactionId = parseInt(voidMatch[1], 10);
      const txRef = doc(db, "pos_transactions", String(transactionId));
      const txSnap = await safeGetDoc(txRef);
      if (!txSnap.exists()) {
        return jsonResponse({ error: "Order not found" }, 404);
      }
      const existing = txSnap.data();
      if (existing.status === "VOIDED") {
        return jsonResponse(
          { error: "Order has already been voided" },
          400,
        );
      }
      const ticketLabel = existing.ticketNumber || `#ORD-${1000 + transactionId}`;
      const [allItems, allInv] = await Promise.all([
        listCollectionDocs("pos_transaction_items"),
        listCollectionDocs("inventory_items"),
      ]);
      const items = allItems.filter((i) => i.transactionId === transactionId);
      const invById = new Map(allInv.map((i) => [i.id, i]));
      const nowIso = new Date().toISOString();
      const ownerEmail = getOwnerEmail();
      const voidBatch = writeBatch(db);
      const restoredStocks: Array<{ itemId: number; next: string }> = [];
      const createdMovs: Array<{ id: number; payload: Record<string, any> }> = [];

      for (const item of items) {
        const inv = invById.get(item.itemId);
        if (inv && (inv.category === "DRINK" || inv.category === "SNACK")) {
          const cur = parseFloat(inv.currentStock || "0");
          const next = cur + parseFloat(item.quantity || "0");
          voidBatch.update(doc(db, "inventory_items", String(item.itemId)), {
            currentStock: String(next),
            lastUpdated: serverTimestamp(),
          });
          restoredStocks.push({ itemId: item.itemId, next: String(next) });

          const movId = generateFastUniqueIntId();
          const movPayload = {
            id: movId,
            itemId: item.itemId,
            type: "IN",
            quantity: String(item.quantity),
            date: nowIso,
            reason: `Voided POS Order ${ticketLabel}`,
            ownerEmail,
            createdAt: serverTimestamp(),
          };
          voidBatch.set(doc(db, "stock_movements", String(movId)), movPayload);
          createdMovs.push({ id: movId, payload: movPayload });
        }
      }

      const voidPatch = {
        status: "VOIDED",
        kitchenStatus: "COMPLETED",
        voidedBy: String(op.name || "Manager").slice(0, 120),
        voidedAt: nowIso,
      };
      voidBatch.update(txRef, voidPatch);
      await safeCommitBatch(voidBatch, "pos_transactions", {
        skipInvalidate: true,
      });

      patchCacheDoc("pos_transactions", String(transactionId), voidPatch);
      for (const rs of restoredStocks) {
        patchCacheDoc("inventory_items", String(rs.itemId), {
          currentStock: rs.next,
          lastUpdated: nowIso,
        });
      }
      for (const mv of createdMovs) {
        upsertCacheDoc("stock_movements", String(mv.id), {
          ...mv.payload,
          createdAt: nowIso,
        });
      }

      await writeActivityLog(
        op.id,
        op.name,
        "VOID_TRANSACTION",
        `Voided Order ${ticketLabel}`,
      );
      return jsonResponse({ success: true });
    }

    // 11. FINANCIAL REPORT & ANALYTICS
    if (pathname === "/api/financial/report" && method === "GET") {
      const op = requireStaffAuth();
      requireAdminRole(op);
      const startParam = parsedUrl.searchParams.get("startDate");
      const endParam = parsedUrl.searchParams.get("endDate");
      const monthParam = parsedUrl.searchParams.get("month");

      let filterStart: Date | null = null;
      let filterEnd: Date | null = null;

      if (startParam && endParam) {
        filterStart = new Date(startParam);
        filterStart.setHours(0, 0, 0, 0);
        filterEnd = new Date(endParam);
        filterEnd.setHours(23, 59, 59, 999);
      } else if (
        monthParam &&
        monthParam !== "all" &&
        /^\d{4}-\d{2}$/.test(monthParam)
      ) {
        const [yearStr, monthStr] = monthParam.split("-");
        const year = parseInt(yearStr, 10);
        const monthNum = parseInt(monthStr, 10);
        filterStart = new Date(year, monthNum - 1, 1, 0, 0, 0, 0);
        filterEnd = new Date(year, monthNum, 0, 23, 59, 59, 999);
      }

      const raw = await fetchRawAnalyticsDataset();
      const data = buildAnalyticsAndFinancials(filterStart, filterEnd, raw);
      return jsonResponse({
        ...data,
        revenue: {
          pos: data.grossSalesRevenue,
          mealsRevenue: data.mealsRevenue,
          drinksRevenue: data.drinksRevenue,
          orders: 0,
          total: data.grossSalesRevenue,
        },
        cogs: {
          pos: data.directDrinkCOGS + data.estimatedMealCOGS,
          drinkCogs: data.directDrinkCOGS,
          mealCogs: data.estimatedMealCOGS,
          ingredientPurchases: data.ingredientPurchasesTotal,
          drinkRestockPurchases: data.drinkRestockExpensesTotal,
          orders: 0,
          total: data.ingredientPurchasesTotal + data.directDrinkCOGS,
        },
        grossProfit:
          data.grossSalesRevenue -
          (data.ingredientPurchasesTotal + data.directDrinkCOGS),
        expenses: data.totalExpensesOutflow,
        operatingExpenses: data.operationalOverheadTotal,
        netProfit: data.netProfit,
        netProfitAfterOverhead: data.netProfitAfterOverhead,
      });
    }

    if (pathname === "/api/analytics" && method === "GET") {
      const op = requireStaffAuth();
      requireAdminRole(op);
      const startDate = parsedUrl.searchParams.get("startDate");
      const endDate = parsedUrl.searchParams.get("endDate");
      let filterStart: Date | null = null;
      let filterEnd: Date | null = null;
      if (startDate && endDate) {
        const startBounds = parseLocalDayBounds(startDate);
        const endBounds = parseLocalDayBounds(endDate);
        if (startBounds && endBounds) {
          filterStart = startBounds.start;
          filterEnd = endBounds.end;
        } else {
          filterStart = new Date(startDate);
          filterStart.setHours(0, 0, 0, 0);
          filterEnd = new Date(endDate);
          filterEnd.setHours(23, 59, 59, 999);
        }
      }

      const rawDataset = await fetchRawAnalyticsDataset();
      const summary = buildAnalyticsAndFinancials(
        filterStart,
        filterEnd,
        rawDataset,
      );
      const now = new Date();
      const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      const last7 = buildAnalyticsAndFinancials(sevenDaysAgo, now, rawDataset);
      const last30 = buildAnalyticsAndFinancials(thirtyDaysAgo, now, rawDataset);

      const avgDaily7 =
        last7.grossSalesRevenue > 0
          ? last7.grossSalesRevenue / 7
          : summary.grossSalesRevenue;
      const avgDaily30 =
        last30.grossSalesRevenue > 0
          ? last30.grossSalesRevenue / 30
          : summary.grossSalesRevenue;
      const projected7DayRevenue = avgDaily7 * 7;
      const projected30DayRevenue = avgDaily30 * 30;
      const dailyIngredientBurnRate =
        last30.ingredientPurchasesTotal > 0
          ? last30.ingredientPurchasesTotal / 30
          : summary.ingredientPurchasesTotal / 7;
      const currentBurnRateRatio =
        summary.grossSalesRevenue > 0
          ? (summary.ingredientPurchasesTotal + summary.directDrinkCOGS) /
            summary.grossSalesRevenue
          : 0.42;
      const projectedMarginPercent = Math.max(
        0,
        Math.min(100, (1 - currentBurnRateRatio) * 100),
      );

      const dayMap: Record<
        string,
        { day: string; total: number; ordersCount: number }
      > = {};
      for (const tx of summary.posTransactionsList) {
        const dayKey = new Date(tx.date).toISOString().split("T")[0];
        if (!dayMap[dayKey]) {
          dayMap[dayKey] = { day: dayKey, total: 0, ordersCount: 0 };
        }
        dayMap[dayKey].total += parseFloat(tx.totalAmount || "0");
        dayMap[dayKey].ordersCount += 1;
      }
      const salesByDay = Object.values(dayMap).sort((a, b) =>
        a.day.localeCompare(b.day),
      );

      const topMeals = summary.topSellingItems.filter(
        (i) => i.category === "MEAL",
      );
      const topDrinks = summary.topSellingItems.filter(
        (i) => i.category === "DRINK" || i.category === "SNACK",
      );

      const orderAuditTable = summary.posTransactionsList.map((tx) => ({
        id: tx.id,
        ticketNumber: tx.ticketNumber || `#ORD-${1000 + tx.id}`,
        timestamp: tx.date,
        cashierName: tx.cashierName || "CASHIER",
        paymentMethod: tx.paymentMethod || "CASH",
        orderType: tx.orderType || "TAKEAWAY",
        kitchenStatus: tx.kitchenStatus || "COMPLETED",
        totalAmount: parseFloat(tx.totalAmount || "0"),
        itemsCount: (tx.items || []).length,
        itemsSummary: (tx.items || [])
          .map((i: any) => `${parseFloat(i.quantity || "1")}x ${i.name}`)
          .join(", "),
      }));

      return jsonResponse({
        ...summary,
        posRevenue: summary.grossSalesRevenue,
        summary: {
          totalRevenue: summary.grossSalesRevenue,
          totalOrdersCount: summary.totalOrdersCount,
          averageBasketValue: summary.averageBasketValue,
          mealsRevenue: summary.mealsRevenue,
          drinksRevenue: summary.drinksRevenue,
        },
        topMeals,
        topDrinks,
        salesByDay,
        orderAuditTable,
        projections: {
          avgDaily7,
          avgDaily30,
          avgDailyRev7: avgDaily7,
          avgDailyRev30: avgDaily30,
          projected7DayRevenue,
          projected30DayRevenue,
          dailyIngredientBurnRate,
          ingredientBurnRateRatio: currentBurnRateRatio * 100,
          projectedMarginPercent,
          projectedProfitMargin: projectedMarginPercent,
          projected30DayNetProfit:
            projected30DayRevenue * (projectedMarginPercent / 100),
        },
      });
    }

    // 12. TILL SHIFT & EOD SUMMARY
    if (pathname === "/api/till/shift" && method === "GET") {
      requireStaffAuth();
      const rawDate = parsedUrl.searchParams.get("date")?.trim();
      const requestedDate =
        rawDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
          ? rawDate
          : getLocalTodayStr();
      const metrics = await computeDailyCashMetrics(requestedDate);
      return jsonResponse({
        date: requestedDate,
        openingFloat: metrics.tillShift?.openingFloat ?? 0,
        openingFloatSetBy: metrics.tillShift?.openingFloatSetBy ?? null,
        openingFloatSetAt: metrics.tillShift?.openingFloatSetAt ?? null,
        closingCount: metrics.tillShift?.closingCount ?? null,
        closingCountedBy: metrics.tillShift?.closingCountedBy ?? null,
        closingCountedAt: metrics.tillShift?.closingCountedAt ?? null,
        notes: metrics.tillShift?.notes ?? "",
        cashSales: Number(metrics.paymentBreakdown.cash.toFixed(2)),
        cashOrdersCount: metrics.cashOrdersCount,
        cashTenderedTotal: metrics.cashTenderedTotal,
        cashChangeTotal: metrics.cashChangeTotal,
        expectedCashInDrawer: metrics.expectedCashInDrawer,
        variance: metrics.cashVariance,
        hasRecord: Boolean(metrics.tillShift),
      });
    }

    if (pathname === "/api/till/shift" && method === "POST") {
      const op = requireStaffAuth();
      const rawDate =
        typeof body?.date === "string" ? body.date.trim() : getLocalTodayStr();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
        return jsonResponse(
          { error: "Valid shift date (YYYY-MM-DD) is required" },
          400,
        );
      }
      const ref = doc(db, "till_shifts", rawDate);
      const snap = await safeGetDoc(ref);
      const existing = snap.exists() ? snap.data() : null;
      const nowIso = new Date().toISOString();

      let nextOpeningFloat = existing ? Number(existing.openingFloat) || 0 : 0;
      let openingFloatSetBy = existing?.openingFloatSetBy ?? null;
      let openingFloatSetAt = existing?.openingFloatSetAt ?? null;
      if (body.openingFloat !== undefined && body.openingFloat !== "") {
        const parsedFloat = Number(body.openingFloat);
        if (!Number.isFinite(parsedFloat) || parsedFloat < 0) {
          return jsonResponse(
            { error: "Opening float must be 0 or greater" },
            400,
          );
        }
        nextOpeningFloat = Number(parsedFloat.toFixed(2));
        openingFloatSetBy = op.name;
        openingFloatSetAt = nowIso;
      }

      let nextClosingCount: number | null =
        existing?.closingCount !== undefined ? existing.closingCount : null;
      let closingCountedBy = existing?.closingCountedBy ?? null;
      let closingCountedAt = existing?.closingCountedAt ?? null;
      if (body.closingCount === null || body.closingCount === "") {
        if ("closingCount" in body) {
          nextClosingCount = null;
          closingCountedBy = null;
          closingCountedAt = null;
        }
      } else if (body.closingCount !== undefined) {
        const parsedCount = Number(body.closingCount);
        if (!Number.isFinite(parsedCount) || parsedCount < 0) {
          return jsonResponse(
            { error: "Counted drawer cash must be 0 or greater" },
            400,
          );
        }
        nextClosingCount = Number(parsedCount.toFixed(2));
        closingCountedBy = op.name;
        closingCountedAt = nowIso;
      }

      const nextNotes =
        typeof body.notes === "string"
          ? body.notes.trim().slice(0, 300)
          : existing?.notes || "";

      await safeSetDoc(
        ref,
        {
          date: rawDate,
          openingFloat: nextOpeningFloat,
          openingFloatSetBy,
          openingFloatSetAt,
          closingCount: nextClosingCount,
          closingCountedBy,
          closingCountedAt,
          notes: nextNotes,
          ownerEmail: getOwnerEmail(),
          updatedAt: serverTimestamp(),
        },
        { skipInvalidate: true },
      );

      tillShiftDocCache.set(rawDate, {
        data: {
          date: rawDate,
          openingFloat: nextOpeningFloat,
          openingFloatSetBy,
          openingFloatSetAt,
          closingCount: nextClosingCount,
          closingCountedBy,
          closingCountedAt,
          notes: nextNotes,
          updatedAt: nowIso,
        },
        expiresAt: Date.now() + 60_000,
      });

      const metrics = await computeDailyCashMetrics(rawDate);
      await writeActivityLog(
        op.id,
        op.name,
        "TILL_RECONCILIATION",
        `Shift ${rawDate}: Float $${nextOpeningFloat.toFixed(2)}, Expected $${metrics.expectedCashInDrawer.toFixed(2)}${nextClosingCount !== null ? `, Counted $${nextClosingCount.toFixed(2)}` : ""}`,
      );

      return jsonResponse({
        date: rawDate,
        openingFloat: nextOpeningFloat,
        openingFloatSetBy,
        openingFloatSetAt,
        closingCount: nextClosingCount,
        closingCountedBy,
        closingCountedAt,
        notes: nextNotes,
        cashSales: Number(metrics.paymentBreakdown.cash.toFixed(2)),
        cashOrdersCount: metrics.cashOrdersCount,
        cashTenderedTotal: metrics.cashTenderedTotal,
        cashChangeTotal: metrics.cashChangeTotal,
        expectedCashInDrawer: metrics.expectedCashInDrawer,
        variance: metrics.cashVariance,
        hasRecord: true,
      });
    }

    if (pathname === "/api/eod/summary" && method === "GET") {
      requireStaffAuth();
      const rawDate = parsedUrl.searchParams.get("date")?.trim();
      const requestedDate =
        rawDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
          ? rawDate
          : getLocalTodayStr();
      const metrics = await computeDailyCashMetrics(requestedDate);
      const totalSales = Number(
        (metrics.netRevenue + metrics.voidedAmount).toFixed(2),
      );
      return jsonResponse({
        date: requestedDate,
        totalSales,
        voidedAmount: Number(metrics.voidedAmount.toFixed(2)),
        voidCount: metrics.voidCount,
        netRevenue: Number(metrics.netRevenue.toFixed(2)),
        completedCount: metrics.completedCount,
        totalOrdersCount: metrics.completedCount + metrics.voidCount,
        paymentBreakdown: {
          cash: Number(metrics.paymentBreakdown.cash.toFixed(2)),
          card: Number(metrics.paymentBreakdown.card.toFixed(2)),
          ecocash: Number(metrics.paymentBreakdown.ecocash.toFixed(2)),
        },
        cashTenderedTotal: metrics.cashTenderedTotal,
        cashChangeTotal: metrics.cashChangeTotal,
        tillShift: metrics.tillShift,
        expectedCashInDrawer: metrics.expectedCashInDrawer,
        cashVariance: metrics.cashVariance,
        voidedOrders: metrics.voidedOrders,
        calculatedAt: new Date().toISOString(),
        source: "firestore",
      });
    }

    // 13. CUSTOMER PORTAL & FEEDBACK
    if (pathname === "/api/portal/order" && method === "GET") {
      if (!auth.currentUser) {
        return jsonResponse({ order: null });
      }
      const rawTicket = (parsedUrl.searchParams.get("ticket") || "")
        .trim()
        .toUpperCase();
      const txParam = parsedUrl.searchParams.get("tx");
      const txIdParam = txParam ? parseInt(txParam, 10) : null;
      if (!rawTicket && (!txIdParam || Number.isNaN(txIdParam) || txIdParam <= 0)) {
        return jsonResponse({ order: null });
      }
      const [allTxsRaw, allItems, allFeedback] = await Promise.all([
        listCollectionDocs("pos_transactions"),
        listCollectionDocs("pos_transaction_items"),
        listCollectionDocs("customer_feedback"),
      ]);
      const allTxs = allTxsRaw.filter((t) => t.status !== "VOIDED");
      let targetTx: any = null;
      if (txIdParam && txIdParam > 0) {
        targetTx = allTxs.find((t) => t.id === txIdParam) || null;
      }
      if (!targetTx && rawTicket) {
        const normalizedSearch = rawTicket.startsWith("#")
          ? rawTicket
          : rawTicket.startsWith("ORD-")
            ? `#${rawTicket}`
            : `#ORD-${rawTicket.replace(/[^0-9]/g, "")}`;
        targetTx =
          allTxs.find((t) => {
            const label = String(
              t.ticketNumber || `#ORD-${1000 + t.id}`,
            ).toUpperCase();
            return label === rawTicket || label === normalizedSearch;
          }) || null;
      }
      if (!targetTx) {
        return jsonResponse({ order: null });
      }
      const normalizedTicket =
        targetTx.ticketNumber || `#ORD-${1000 + targetTx.id}`;
      const items = allItems
        .filter((i) => i.transactionId === targetTx.id)
        .map((i) => ({
          id: i.id,
          name: i.itemName || "Item",
          quantity: parseFloat(i.quantity || "1"),
        }));
      const feedback = allFeedback
        .filter((f) => f.ticketNumber === normalizedTicket)
        .map((f) => ({
          id: f.id,
          customerName: f.customerName,
          overallRating: f.overallRating,
          foodQualityRating: f.foodQualityRating,
          serviceSpeedRating: f.serviceSpeedRating,
          comment: f.comment,
          createdAt: toIso(f.createdAt),
        }));
      return jsonResponse({
        order: {
          id: targetTx.id,
          ticketNumber: normalizedTicket,
          orderType: targetTx.orderType,
          kitchenStatus: targetTx.kitchenStatus,
          timestamp: targetTx.date,
          items,
          feedback,
        },
      });
    }

    if (pathname === "/api/portal/feedback" && method === "POST") {
      if (!auth.currentUser) {
        return jsonResponse(
          { error: "Please open customer feedback from a signed-in terminal session." },
          401,
        );
      }
      const {
        transactionId,
        ticketNumber,
        customerName,
        customerPhone,
        foodQualityRating,
        serviceSpeedRating,
        comment,
      } = body;
      if (!ticketNumber || !String(ticketNumber).trim()) {
        return jsonResponse({ error: "Ticket number is required" }, 400);
      }
      const safeFood = Math.min(
        5,
        Math.max(1, parseInt(String(foodQualityRating), 10) || 5),
      );
      const safeSpeed = Math.min(
        5,
        Math.max(1, parseInt(String(serviceSpeedRating), 10) || 5),
      );
      const exactAverage = Number(((safeFood + safeSpeed) / 2).toFixed(1));
      const storedOverall = Math.min(5, Math.max(1, Math.round(exactAverage)));
      const parsedTxId = transactionId
        ? parseInt(String(transactionId), 10)
        : null;
      const id = generateFastUniqueIntId();
      const nowIso = new Date().toISOString();
      const record = {
        id,
        transactionId:
          parsedTxId && !Number.isNaN(parsedTxId) && parsedTxId > 0
            ? parsedTxId
            : null,
        ticketNumber: String(ticketNumber).trim().toUpperCase().slice(0, 40),
        customerName: String(customerName || "Valued Guest")
          .trim()
          .slice(0, 100),
        customerPhone: String(customerPhone || "").trim().slice(0, 30),
        overallRating: storedOverall,
        foodQualityRating: safeFood,
        serviceSpeedRating: safeSpeed,
        comment: String(comment || "").trim().slice(0, 1000),
        ownerEmail: getOwnerEmail(),
        createdAt: serverTimestamp(),
      };
      await safeSetDoc(doc(db, "customer_feedback", String(id)), record, {
        skipInvalidate: true,
      });
      upsertCacheDoc("customer_feedback", String(id), {
        ...record,
        createdAt: nowIso,
      });
      return jsonResponse({
        success: true,
        feedback: {
          ...record,
          createdAt: nowIso,
          averageRating: exactAverage,
        },
      });
    }

    if (pathname === "/api/portal/feedback" && method === "GET") {
      const op = requireStaffAuth();
      requireAdminRole(op);
      const startDateParam = (parsedUrl.searchParams.get("startDate") || "").trim();
      const endDateParam = (parsedUrl.searchParams.get("endDate") || "").trim();
      const startBounds = startDateParam ? parseLocalDayBounds(startDateParam) : null;
      const endBounds = endDateParam ? parseLocalDayBounds(endDateParam) : null;

      let list = await listCollectionDocs("customer_feedback");
      list = list.map((fb) => ({ ...fb, createdAt: toIso(fb.createdAt) }));
      if (startBounds) {
        list = list.filter((f) => new Date(f.createdAt) >= startBounds.start);
      }
      if (endBounds) {
        list = list.filter((f) => new Date(f.createdAt) <= endBounds.end);
      }
      list.sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      );
      return jsonResponse(
        list.slice(0, 300).map((fb) => {
          const food = fb.foodQualityRating || 0;
          const speed = fb.serviceSpeedRating || 0;
          const averageRating =
            food > 0 && speed > 0
              ? Number(((food + speed) / 2).toFixed(1))
              : Number((fb.overallRating || 0).toFixed(1));
          return { ...fb, averageRating };
        }),
      );
    }

    const fbIdMatch = /^\/api\/portal\/feedback\/(\d+)$/.exec(pathname);
    if (fbIdMatch && method === "DELETE") {
      const op = requireStaffAuth();
      requireAdminRole(op);
      await safeDeleteDoc(doc(db, "customer_feedback", fbIdMatch[1]), {
        skipInvalidate: true,
      });
      removeCacheDoc("customer_feedback", fbIdMatch[1]);
      return jsonResponse({ success: true });
    }

    // 14. ACTIVITY LOGS & SYNC STATUS
    if (pathname === "/api/activity-logs" && method === "GET") {
      const op = requireStaffAuth();
      requireAdminRole(op);
      const logs = await listCollectionDocs("activity_logs");
      logs.sort(
        (a, b) =>
          new Date(toIso(b.createdAt)).getTime() -
          new Date(toIso(a.createdAt)).getTime(),
      );
      return jsonResponse(
        logs.slice(0, 100).map((l) => ({ ...l, createdAt: toIso(l.createdAt) })),
      );
    }

    if (pathname === "/api/sync-status" && method === "GET") {
      requireStaffAuth();
      const statuses = await listCollectionDocs("device_sync_status");
      return jsonResponse(
        statuses.map((s) => ({ ...s, lastSyncDate: toIso(s.lastSyncDate) })),
      );
    }

    if (pathname === "/api/sync-status" && method === "POST") {
      requireStaffAuth();
      const deviceId = String(body.deviceId || "terminal-default")
        .replace(/[^a-zA-Z0-9_-]/g, "_")
        .slice(0, 120);
      await safeSetDoc(doc(db, "device_sync_status", deviceId), {
        deviceId,
        branch: String(body.branch || "MAIN").slice(0, 40),
        pendingSyncs: Math.max(0, Number(body.pendingSyncs) || 0),
        ownerEmail: getOwnerEmail(),
        lastSyncDate: serverTimestamp(),
      });
      return jsonResponse({ success: true });
    }

    // 15. CLOUD BACKUPS & WIPE
    if (pathname === "/api/backups" && method === "GET") {
      const op = requireStaffAuth();
      requireAdminRole(op);
      const [settingsRows, backups] = await Promise.all([
        listCollectionDocs("app_settings", { forceFresh: true }),
        listCollectionDocs("cloud_backups", { forceFresh: true }),
      ]);
      const map = new Map(settingsRows.map((r) => [r.key, r.value]));
      const now = new Date();
      const nextMid = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + 1,
        0,
        0,
        0,
        0,
      );
      backups.sort((a, b) => Number(b.id) - Number(a.id));
      return jsonResponse({
        config: {
          autoBackupEnabled: map.get("auto_backup_enabled") !== "false",
          lastBackupAt: map.get("last_cloud_backup_at") || null,
          lastMidnightBackupDate: map.get("last_midnight_backup_date") || null,
          nextMidnightAt: nextMid.toISOString(),
          retentionDays: CLOUD_BACKUP_RETENTION_DAYS,
          scheduleLabel: "Daily at 00:00 (Midnight)",
        },
        backups: backups.map((b) => ({
          id: b.id,
          backupDate: b.backupDate,
          triggerType: b.triggerType,
          status: b.status,
          storageTarget: b.storageTarget,
          checksum: b.checksum,
          sizeBytes: b.sizeBytes,
          recordCounts: b.recordCounts || {},
          createdBy: b.createdBy,
          createdAt: toIso(b.createdAt),
        })),
      });
    }

    if (pathname === "/api/backups/run" && method === "POST") {
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        return jsonResponse(
          { error: "Offline — cloud backup requires an internet connection." },
          503,
        );
      }
      const op = requireStaffAuth();
      requireAdminRole(op);
      const backup = await runCloudBackupSnapshot("MANUAL", op.name);
      await writeActivityLog(
        op.id,
        op.name,
        "CLOUD_BACKUP_MANUAL",
        `Created cloud backup #${backup.id} (${backup.backupDate}, ${backup.sizeBytes} bytes)`,
      );
      return jsonResponse({ success: true, backup });
    }

    if (pathname === "/api/backups/config" && method === "POST") {
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        return jsonResponse(
          { error: "Offline — backup schedule changes require an internet connection." },
          503,
        );
      }
      const op = requireStaffAuth();
      requireAdminRole(op);
      const enabled = Boolean(body?.autoBackupEnabled);
      await upsertSetting("auto_backup_enabled", enabled ? "true" : "false");
      await writeActivityLog(
        op.id,
        op.name,
        "CLOUD_BACKUP_CONFIG",
        `${enabled ? "Enabled" : "Disabled"} automated midnight cloud backups`,
      );
      if (enabled) {
        midnightBackupConfirmedDate = null;
        void ensureScheduledMidnightBackup({
          forceCheck: true,
          operator: op,
        }).catch(() => {});
      }
      const settingsRows = await listCollectionDocs("app_settings", {
        forceFresh: true,
      });
      const map = new Map(settingsRows.map((r) => [r.key, r.value]));
      const now = new Date();
      const nextMid = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + 1,
        0,
        0,
        0,
        0,
      );
      return jsonResponse({
        success: true,
        config: {
          autoBackupEnabled: map.get("auto_backup_enabled") !== "false",
          lastBackupAt: map.get("last_cloud_backup_at") || null,
          lastMidnightBackupDate: map.get("last_midnight_backup_date") || null,
          nextMidnightAt: nextMid.toISOString(),
          retentionDays: CLOUD_BACKUP_RETENTION_DAYS,
          scheduleLabel: "Daily at 00:00 (Midnight)",
        },
      });
    }

    const backupDownloadMatch = /^\/api\/backups\/(\d+)\/download$/.exec(
      pathname,
    );
    if (backupDownloadMatch && method === "GET") {
      const op = requireStaffAuth();
      requireAdminRole(op);
      const snap = await safeGetDoc(doc(db, "cloud_backups", backupDownloadMatch[1]));
      if (!snap.exists()) {
        return jsonResponse({ error: "Backup not found" }, 404);
      }
      return textResponse(snap.data().snapshotData, 200, {
        "Content-Type": "application/json; charset=utf-8",
      });
    }

    const backupRestoreMatch = /^\/api\/backups\/(\d+)\/restore$/.exec(
      pathname,
    );
    if (backupRestoreMatch && method === "POST") {
      const op = requireStaffAuth();
      if (op.role !== "SUPER_ADMIN") {
        return jsonResponse(
          { error: "Only Super Admin can restore database backups." },
          403,
        );
      }
      const backupId = backupRestoreMatch[1];
      const snap = await safeGetDoc(doc(db, "cloud_backups", backupId));
      if (!snap.exists()) {
        return jsonResponse({ error: "Backup snapshot not found" }, 404);
      }
      const backup = snap.data();
      const computed = await sha256Hex(backup.snapshotData);
      if (computed !== backup.checksum) {
        return jsonResponse(
          { error: "Backup integrity check failed (checksum mismatch)" },
          500,
        );
      }
      const parsed = JSON.parse(backup.snapshotData);
      const data = parsed?.data;
      if (!data || typeof data !== "object") {
        return jsonResponse(
          { error: "Backup snapshot payload is invalid" },
          500,
        );
      }

      await runCloudBackupSnapshot(
        "PRE_WIPE",
        `${op.name} (Pre-Restore Safety)`,
      );

      for (const colName of [
        "customer_feedback",
        "pos_transaction_items",
        "pos_transactions",
        "stock_movements",
        "expenses",
        "balance_sheet_entries",
        "inventory_items",
      ]) {
        await deleteCollectionForOwner(colName);
      }

      const ownerEmail = getOwnerEmail();
      const restoreGroup = async (
        colName: string,
        rows: any[],
        mapRow: (r: any) => any,
      ) => {
        if (!Array.isArray(rows) || rows.length === 0) return;
        let maxId = 0;
        const CHUNK = 400;
        for (let i = 0; i < rows.length; i += CHUNK) {
          const batch = writeBatch(db);
          for (const r of rows.slice(i, i + CHUNK)) {
            const docObj = mapRow(r);
            if (Number(docObj.id) > maxId) maxId = Number(docObj.id);
            batch.set(doc(db, colName, String(docObj.id)), docObj);
          }
          await safeCommitBatch(batch, colName);
        }
        await setCounterValue(colName, maxId);
      };

      await restoreGroup("inventory_items", data.inventoryItems || [], (i) => ({
        id: Number(i.id),
        name: String(i.name || "Item"),
        sku: i.sku ?? null,
        category: String(i.category || "RAW_STOCK"),
        subCategory: String(i.subCategory || ""),
        unit: String(i.unit || "unit"),
        currentStock: String(i.currentStock ?? "0"),
        lowStockThreshold: String(i.lowStockThreshold ?? "0"),
        price: String(i.price ?? "0"),
        cogs: String(i.cogs ?? "0"),
        supplier: String(i.supplier || ""),
        description: String(i.description || ""),
        branch: String(i.branch || "RETAIL"),
        ownerEmail,
        lastUpdated: serverTimestamp(),
      }));

      await restoreGroup("pos_transactions", data.posTransactions || [], (t) => ({
        id: Number(t.id),
        ticketNumber: String(t.ticketNumber || `#ORD-${1000 + Number(t.id)}`),
        orderType: String(t.orderType || "TAKEAWAY"),
        kitchenStatus: String(t.kitchenStatus || "COMPLETED"),
        cookingNotes: String(t.cookingNotes || ""),
        subtotalAmount: String(t.subtotalAmount ?? "0"),
        taxAmount: String(t.taxAmount ?? "0"),
        totalAmount: String(t.totalAmount ?? "0"),
        currency: String(t.currency || "USD"),
        exchangeRate: String(t.exchangeRate ?? "1.0000"),
        paymentMethod: String(t.paymentMethod || "CASH"),
        amountPaid: String(t.amountPaid ?? "0"),
        changeAmount: String(t.changeAmount ?? "0"),
        cashierId: Number(t.cashierId) || op.id,
        cashierName: String(t.cashierName || op.name),
        date: String(t.date || new Date().toISOString()),
        status: String(t.status || "COMPLETED"),
        voidedBy: t.voidedBy ?? null,
        voidedAt: t.voidedAt ?? null,
        ownerEmail,
        createdAt: serverTimestamp(),
      }));

      await restoreGroup(
        "pos_transaction_items",
        data.posTransactionItems || [],
        (ti) => ({
          id: Number(ti.id),
          transactionId: Number(ti.transactionId),
          itemId: Number(ti.itemId),
          itemName: String(ti.itemName || "Item"),
          itemCategory: String(ti.itemCategory || "MEAL"),
          addons: String(ti.addons || ""),
          cookingNotes: String(ti.cookingNotes || ""),
          quantity: String(ti.quantity ?? "1"),
          unitPrice: String(ti.unitPrice ?? "0"),
          cogsAtSale: String(ti.cogsAtSale ?? "0"),
          ownerEmail,
        }),
      );

      await restoreGroup("stock_movements", data.stockMovements || [], (m) => ({
        id: Number(m.id),
        itemId: Number(m.itemId),
        type: String(m.type || "IN"),
        quantity: String(m.quantity ?? "0"),
        date: String(m.date || new Date().toISOString()),
        reason: String(m.reason || ""),
        ownerEmail,
        createdAt: serverTimestamp(),
      }));

      await restoreGroup("expenses", data.expenses || [], (e) => ({
        id: Number(e.id),
        amount: String(e.amount ?? "0"),
        category: String(e.category || "OVERHEAD"),
        description: String(e.description || ""),
        supplier: String(e.supplier || ""),
        invoiceNumber: String(e.invoiceNumber || ""),
        quantityPurchased:
          e.quantityPurchased != null ? String(e.quantityPurchased) : null,
        unitCost: e.unitCost != null ? String(e.unitCost) : null,
        date: String(e.date || new Date().toISOString()),
        branch: String(e.branch || "MAIN"),
        ownerEmail,
        createdAt: serverTimestamp(),
      }));

      await restoreGroup(
        "balance_sheet_entries",
        data.balanceSheetEntries || [],
        (b) => ({
          id: Number(b.id),
          type: String(b.type || "ASSET"),
          name: String(b.name || "Entry"),
          amount: String(b.amount ?? "0"),
          date: String(b.date || new Date().toISOString()),
          branch: String(b.branch || "MAIN"),
          ownerEmail,
          createdAt: serverTimestamp(),
        }),
      );

      await restoreGroup(
        "customer_feedback",
        data.customerFeedback || [],
        (f) => ({
          id: Number(f.id),
          transactionId: f.transactionId ? Number(f.transactionId) : null,
          ticketNumber: String(f.ticketNumber || "#ORD-0000"),
          customerName: String(f.customerName || "Valued Guest"),
          customerPhone: String(f.customerPhone || ""),
          overallRating: Number(f.overallRating ?? 5),
          foodQualityRating: Number(f.foodQualityRating ?? 5),
          serviceSpeedRating: Number(f.serviceSpeedRating ?? 5),
          comment: String(f.comment || ""),
          ownerEmail,
          createdAt: serverTimestamp(),
        }),
      );

      await writeActivityLog(
        op.id,
        op.name,
        "RESTORE_CLOUD_BACKUP",
        `Restored cloud backup #${backupId} (${backup.backupDate})`,
      );
      return jsonResponse({
        success: true,
        restored: {
          backupId: Number(backupId),
          backupDate: backup.backupDate,
          counts: parsed.counts || {},
        },
      });
    }

    const backupDelMatch = /^\/api\/backups\/(\d+)$/.exec(pathname);
    if (backupDelMatch && method === "DELETE") {
      const op = requireStaffAuth();
      if (op.role !== "SUPER_ADMIN") {
        return jsonResponse(
          { error: "Only Super Admin can delete cloud backups." },
          403,
        );
      }
      await safeDeleteDoc(doc(db, "cloud_backups", backupDelMatch[1]));
      return jsonResponse({ success: true });
    }

    if (pathname === "/api/system/wipe-database" && method === "POST") {
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        return jsonResponse(
          {
            error:
              "Database wipe requires an active internet connection. Connect online and try again.",
          },
          503,
        );
      }

      const op = requireStaffAuth();
      if (op.role !== "SUPER_ADMIN") {
        return jsonResponse(
          { error: "Only Super Admin can wipe and reset the database." },
          403,
        );
      }
      const { confirmation, password, reseedDefaults } = body || {};
      if (String(confirmation || "").trim().toUpperCase() !== "WIPE DATABASE") {
        return jsonResponse(
          { error: 'Please type "WIPE DATABASE" exactly to confirm.' },
          400,
        );
      }
      if (!password) {
        return jsonResponse(
          { error: "Super Admin password is required." },
          400,
        );
      }

      // Live server probe: guarantee Super Admin is genuinely online before wiping
      try {
        await getDocFromServer(doc(db, "app_settings", "license_expiry_date"));
      } catch {
        return jsonResponse(
          {
            error:
              "Unable to reach the cloud database server. Super Admin must be online to wipe the database.",
          },
          503,
        );
      }

      const staffList = await listCollectionDocs("staff_accounts", { forceFresh: true });
      const superAdmin = staffList.find((u) => u.role === "SUPER_ADMIN");
      if (superAdmin) {
        const paddedPwd =
          String(password).length < 6
            ? String(password).padEnd(6, "0")
            : String(password);
        const valid =
          bcrypt.compareSync(String(password), superAdmin.passwordHash) ||
          (paddedPwd !== password &&
            bcrypt.compareSync(paddedPwd, superAdmin.passwordHash));
        if (!valid) {
          return jsonResponse(
            { error: "Incorrect Super Admin password." },
            401,
          );
        }
      }

      let safetyBackupId: number | null = null;
      try {
        const snap = await runCloudBackupSnapshot(
          "PRE_WIPE",
          `${op.name} (Pre-Wipe Safety)`,
        );
        safetyBackupId = snap.id;
      } catch {
        // continue
      }

      for (const colName of [
        "customer_feedback",
        "pos_transaction_items",
        "pos_transactions",
        "stock_movements",
        "expenses",
        "balance_sheet_entries",
        "till_shifts",
        "device_sync_status",
        "activity_logs",
        "inventory_items",
      ]) {
        await deleteCollectionForOwner(colName);
        await setCounterValue(colName, 0);
      }
      await deleteCollectionForOwner("staff_accounts", true);
      try {
        const dirQ = query(
          collection(db, "staff_login_directory"),
          where("ownerEmail", "==", getOwnerEmail()),
        );
        const dirSnap = await getDocsFromServer(dirQ);
        const dirBatch = writeBatch(db);
        let dirCount = 0;
        for (const d of dirSnap.docs) {
          if (d.id !== "methembe") {
            dirBatch.delete(doc(db, "staff_login_directory", d.id));
            dirCount++;
          }
        }
        if (dirCount > 0) {
          await safeCommitBatch(dirBatch, "staff_login_directory");
        }
      } catch {
        // ignore if staff_login_directory is empty
      }

      const wipeTimestamp = Date.now();
      // Persist wipe & anti-reseed markers so wiped items NEVER come back on reload or from other devices
      await upsertSetting("system_initialized", "true");
      await upsertSetting("skip_default_seed", reseedDefaults === true ? "false" : "true");
      await upsertSetting("db_wiped_at", String(wipeTimestamp));
      safeStorage.setItem("last_seen_db_wiped_at", String(wipeTimestamp));

      await writeActivityLog(
        op.id,
        op.name,
        "SYSTEM_WIPE_DATABASE",
        `Full database wipe executed (${reseedDefaults ? "with starter re-seed" : "clean empty slate"}). Pre-wipe backup #${safetyBackupId ?? "N/A"}.`,
      );

      invalidateCollectionCache();
      if (reseedDefaults === true) {
        seededForOwner = null;
        await seedDefaultDataInFirestore(true);
      } else {
        seededForOwner = getOwnerEmail();
      }

      // Immediately refresh synced_users with the exact post-wipe staff list (Super Admin preserved)
      await syncAllStaffForOfflineLogin({ replaceExisting: true }).catch(() => {});

      return jsonResponse({
        success: true,
        safetyBackupId,
        wipeTimestamp,
        reseeded: Boolean(reseedDefaults),
        message: reseedDefaults
          ? "Database wiped and restarted with clean starter menu and staff accounts."
          : "Database wiped cleanly. Your Super Admin account, license, and pre-wipe cloud backup were preserved.",
      });
    }

    return jsonResponse({ error: "API route not found" }, 404);
  } catch (err: any) {
    if (err instanceof ApiHttpError) {
      return jsonResponse(err.payload, err.status);
    }
    console.error("Firestore API error:", err);
    let cleanMsg = err?.message || "Database operation failed";
    if (typeof cleanMsg === "string" && cleanMsg.startsWith("{")) {
      try {
        const parsed = JSON.parse(cleanMsg);
        if (parsed?.error) {
          cleanMsg = String(parsed.error);
        }
      } catch {
        // keep original
      }
    }
    if (cleanMsg.toLowerCase().includes("missing or insufficient permissions")) {
      cleanMsg =
        "Permission denied by database rules. Please sign out and sign back in online as an Admin or Super Admin.";
    }
    return jsonResponse({ error: cleanMsg }, 500);
  }
}
