import crypto from "crypto";
import { desc, eq, inArray, lt, sql } from "drizzle-orm";
import { db } from "../db/index.ts";
import {
  activityLogs,
  balanceSheetEntries,
  cloudBackups,
  customerFeedback,
  expenses,
  inventoryItems,
  orders,
  posTransactionItems,
  posTransactions,
  settings,
  stockMovements,
  users,
} from "../db/schema.ts";

export type BackupTriggerType = "SCHEDULED_MIDNIGHT" | "MANUAL" | "PRE_WIPE";

const RETENTION_DAYS = 30;
let schedulerStarted = false;
let midnightTimer: ReturnType<typeof setTimeout> | null = null;
let backupInFlight = false;

export async function pruneExpiredCloudBackups(): Promise<number> {
  const cutoffDate = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const deleted = await db
    .delete(cloudBackups)
    .where(lt(cloudBackups.createdAt, cutoffDate))
    .returning({ id: cloudBackups.id });
  return deleted.length;
}

export function getLocalDateKey(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function getNextMidnightDate(now: Date = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
}

export async function getCloudBackupConfig() {
  const rows = await db
    .select()
    .from(settings)
    .where(
      inArray(settings.key, [
        "auto_backup_enabled",
        "last_cloud_backup_at",
        "last_midnight_backup_date",
      ]),
    );
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const autoBackupEnabled = map.get("auto_backup_enabled") !== "false";
  const lastBackupAt = map.get("last_cloud_backup_at") || null;
  const lastMidnightBackupDate = map.get("last_midnight_backup_date") || null;

  return {
    autoBackupEnabled,
    lastBackupAt,
    lastMidnightBackupDate,
    nextMidnightAt: getNextMidnightDate().toISOString(),
    retentionDays: RETENTION_DAYS,
    scheduleLabel: "Daily at 00:00 (Midnight)",
  };
}

export async function setAutoBackupEnabled(enabled: boolean): Promise<void> {
  const val = enabled ? "true" : "false";
  await db
    .insert(settings)
    .values({ key: "auto_backup_enabled", value: val, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: val, updatedAt: new Date() },
    });
}

export async function runCloudDatabaseBackup(
  triggerType: BackupTriggerType = "MANUAL",
  createdBy: string = "SYSTEM_MIDNIGHT_SCHEDULER",
) {
  const now = new Date();
  const backupDate = getLocalDateKey(now);

  const [
    settingsRows,
    userRows,
    invRows,
    movementRows,
    txRows,
    txItemRows,
    expenseRows,
    balanceRows,
    orderRows,
    feedbackRows,
  ] = await Promise.all([
    db.select().from(settings),
    db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        role: users.role,
        branch: users.branch,
        createdAt: users.createdAt,
      })
      .from(users),
    db.select().from(inventoryItems),
    db.select().from(stockMovements),
    db.select().from(posTransactions),
    db.select().from(posTransactionItems),
    db.select().from(expenses),
    db.select().from(balanceSheetEntries),
    db.select().from(orders),
    db.select().from(customerFeedback),
  ]);

  const counts = {
    inventory: invRows.length,
    transactions: txRows.length,
    transactionItems: txItemRows.length,
    stockMovements: movementRows.length,
    expenses: expenseRows.length,
    orders: orderRows.length,
    feedback: feedbackRows.length,
    users: userRows.length,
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
      settings: settingsRows,
      users: userRows,
      inventoryItems: invRows,
      stockMovements: movementRows,
      posTransactions: txRows,
      posTransactionItems: txItemRows,
      expenses: expenseRows,
      balanceSheetEntries: balanceRows,
      orders: orderRows,
      customerFeedback: feedbackRows,
    },
  };

  const snapshotJson = JSON.stringify(snapshotPayload);
  const checksum = crypto.createHash("sha256").update(snapshotJson).digest("hex");
  const sizeBytes = Buffer.byteLength(snapshotJson, "utf8");

  const [inserted] = await db
    .insert(cloudBackups)
    .values({
      backupDate,
      triggerType,
      status: "COMPLETED",
      storageTarget: "CLOUD_SQL_VAULT",
      checksum,
      sizeBytes,
      recordCounts: JSON.stringify(counts),
      snapshotData: snapshotJson,
      createdBy,
    })
    .returning({
      id: cloudBackups.id,
      backupDate: cloudBackups.backupDate,
      triggerType: cloudBackups.triggerType,
      status: cloudBackups.status,
      storageTarget: cloudBackups.storageTarget,
      checksum: cloudBackups.checksum,
      sizeBytes: cloudBackups.sizeBytes,
      recordCounts: cloudBackups.recordCounts,
      createdBy: cloudBackups.createdBy,
      createdAt: cloudBackups.createdAt,
    });

  // Update backup telemetry in settings
  await db
    .insert(settings)
    .values({ key: "last_cloud_backup_at", value: now.toISOString(), updatedAt: now })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: now.toISOString(), updatedAt: now },
    });

  if (triggerType === "SCHEDULED_MIDNIGHT") {
    await db
      .insert(settings)
      .values({ key: "last_midnight_backup_date", value: backupDate, updatedAt: now })
      .onConflictDoUpdate({
        target: settings.key,
        set: { value: backupDate, updatedAt: now },
      });
  }

  // Retention: automatically discard snapshots older than 1 month (30 days) to optimize database space
  await pruneExpiredCloudBackups();

  return {
    ...inserted,
    recordCounts: counts,
  };
}

export async function listCloudBackups(limit = 200) {
  // Ensure any snapshots older than 30 days are purged before returning the vault list
  await pruneExpiredCloudBackups();

  const rows = await db
    .select({
      id: cloudBackups.id,
      backupDate: cloudBackups.backupDate,
      triggerType: cloudBackups.triggerType,
      status: cloudBackups.status,
      storageTarget: cloudBackups.storageTarget,
      checksum: cloudBackups.checksum,
      sizeBytes: cloudBackups.sizeBytes,
      recordCounts: cloudBackups.recordCounts,
      createdBy: cloudBackups.createdBy,
      createdAt: cloudBackups.createdAt,
    })
    .from(cloudBackups)
    .orderBy(desc(cloudBackups.createdAt), desc(cloudBackups.id))
    .limit(limit);

  return rows.map((row) => {
    let parsedCounts: Record<string, number> = {};
    try {
      parsedCounts = JSON.parse(row.recordCounts || "{}");
    } catch {
      parsedCounts = {};
    }
    return {
      ...row,
      recordCounts: parsedCounts,
    };
  });
}

export async function getCloudBackupSnapshot(backupId: number) {
  const rows = await db
    .select()
    .from(cloudBackups)
    .where(eq(cloudBackups.id, backupId))
    .limit(1);
  return rows[0] || null;
}

export async function restoreFromCloudBackup(
  backupId: number,
  restoredBy: { id: number; name: string },
) {
  const backup = await getCloudBackupSnapshot(backupId);
  if (!backup) {
    throw new Error("Backup snapshot not found");
  }

  // Verify SHA-256 integrity before restoring
  const computedChecksum = crypto
    .createHash("sha256")
    .update(backup.snapshotData)
    .digest("hex");
  if (computedChecksum !== backup.checksum) {
    throw new Error("Backup integrity check failed (checksum mismatch)");
  }

  const parsed = JSON.parse(backup.snapshotData);
  const data = parsed?.data;
  if (!data || typeof data !== "object") {
    throw new Error("Backup snapshot payload is invalid");
  }

  // Create a safety snapshot right before restoring
  await runCloudDatabaseBackup("PRE_WIPE", `${restoredBy.name} (Pre-Restore Safety)`);

  const safeDate = (val: any, fallback = new Date()) => {
    if (!val) return fallback;
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? fallback : d;
  };

  await db.transaction(async (tx) => {
    // Delete operational records in FK-safe order
    await tx.delete(customerFeedback);
    await tx.delete(posTransactionItems);
    await tx.delete(posTransactions);
    await tx.delete(stockMovements);
    await tx.delete(expenses);
    await tx.delete(balanceSheetEntries);
    await tx.delete(orders);
    await tx.delete(inventoryItems);

    // Fetch existing valid user IDs so FK references on posTransactions never break
    const currentUsers = await tx.select({ id: users.id }).from(users);
    const validUserIds = new Set(currentUsers.map((u) => u.id));
    const fallbackUserId = restoredBy.id;

    if (Array.isArray(data.inventoryItems) && data.inventoryItems.length > 0) {
      await tx.insert(inventoryItems).values(
        data.inventoryItems.map((i: any) => ({
          id: i.id,
          name: i.name,
          sku: i.sku ?? null,
          category: i.category ?? "RAW_STOCK",
          subCategory: i.subCategory ?? "",
          unit: i.unit ?? "unit",
          currentStock: String(i.currentStock ?? "0"),
          lowStockThreshold: String(i.lowStockThreshold ?? "0"),
          price: String(i.price ?? "0"),
          cogs: String(i.cogs ?? "0"),
          supplier: i.supplier ?? "",
          description: i.description ?? "",
          expiryDate: i.expiryDate ? safeDate(i.expiryDate) : null,
          branch: i.branch ?? "RETAIL",
          lastUpdated: safeDate(i.lastUpdated),
        })),
      );
    }

    if (Array.isArray(data.orders) && data.orders.length > 0) {
      await tx.insert(orders).values(
        data.orders.map((o: any) => ({
          id: o.id,
          customerName: o.customerName ?? "Customer",
          customerEmail: o.customerEmail ?? null,
          customerPhone: o.customerPhone ?? null,
          status: o.status ?? "PENDING",
          orderDate: safeDate(o.orderDate),
          deliveryDeadline: safeDate(o.deliveryDeadline),
          flavour: o.flavour ?? null,
          specialComments: o.specialComments ?? null,
          internalNotes: o.internalNotes ?? null,
          inspoImageUrl: o.inspoImageUrl ?? null,
          totalAmount: String(o.totalAmount ?? "0"),
          amountPaid: String(o.amountPaid ?? "0"),
          requiresReminder: Boolean(o.requiresReminder ?? true),
          createdAt: safeDate(o.createdAt),
        })),
      );
    }

    if (Array.isArray(data.posTransactions) && data.posTransactions.length > 0) {
      await tx.insert(posTransactions).values(
        data.posTransactions.map((t: any) => ({
          id: t.id,
          ticketNumber: t.ticketNumber ?? null,
          orderType: t.orderType ?? "TAKEAWAY",
          kitchenStatus: t.kitchenStatus ?? "COMPLETED",
          cookingNotes: t.cookingNotes ?? null,
          subtotalAmount: String(t.subtotalAmount ?? "0"),
          taxAmount: String(t.taxAmount ?? "0"),
          cashierId: validUserIds.has(t.cashierId) ? t.cashierId : fallbackUserId,
          date: safeDate(t.date),
          totalAmount: String(t.totalAmount ?? "0"),
          currency: t.currency ?? "USD",
          exchangeRate: String(t.exchangeRate ?? "1.0000"),
          paymentMethod: t.paymentMethod ?? "CASH",
          amountPaid: String(t.amountPaid ?? "0"),
          changeAmount: String(t.changeAmount ?? "0"),
          status: t.status ?? "COMPLETED",
          voidedBy: t.voidedBy ?? null,
          voidedAt: t.voidedAt ? safeDate(t.voidedAt) : null,
          createdAt: safeDate(t.createdAt),
        })),
      );
    }

    if (Array.isArray(data.posTransactionItems) && data.posTransactionItems.length > 0) {
      await tx.insert(posTransactionItems).values(
        data.posTransactionItems.map((ti: any) => ({
          id: ti.id,
          transactionId: ti.transactionId,
          itemId: ti.itemId,
          itemName: ti.itemName ?? null,
          itemCategory: ti.itemCategory ?? "MEAL",
          addons: ti.addons ?? null,
          cookingNotes: ti.cookingNotes ?? null,
          quantity: String(ti.quantity ?? "1"),
          unitPrice: String(ti.unitPrice ?? "0"),
          cogsAtSale: String(ti.cogsAtSale ?? "0"),
        })),
      );
    }

    if (Array.isArray(data.stockMovements) && data.stockMovements.length > 0) {
      await tx.insert(stockMovements).values(
        data.stockMovements.map((m: any) => ({
          id: m.id,
          itemId: m.itemId,
          type: m.type ?? "IN",
          quantity: String(m.quantity ?? "0"),
          date: safeDate(m.date),
          reason: m.reason ?? null,
          createdAt: safeDate(m.createdAt),
        })),
      );
    }

    if (Array.isArray(data.expenses) && data.expenses.length > 0) {
      await tx.insert(expenses).values(
        data.expenses.map((e: any) => ({
          id: e.id,
          amount: String(e.amount ?? "0"),
          category: e.category ?? "OVERHEAD",
          description: e.description ?? null,
          supplier: e.supplier ?? null,
          invoiceNumber: e.invoiceNumber ?? null,
          quantityPurchased: e.quantityPurchased != null ? String(e.quantityPurchased) : null,
          unitCost: e.unitCost != null ? String(e.unitCost) : null,
          date: safeDate(e.date),
          branch: e.branch ?? "MAIN",
          bakingOrderId: e.bakingOrderId ?? null,
          createdAt: safeDate(e.createdAt),
        })),
      );
    }

    if (Array.isArray(data.balanceSheetEntries) && data.balanceSheetEntries.length > 0) {
      await tx.insert(balanceSheetEntries).values(
        data.balanceSheetEntries.map((b: any) => ({
          id: b.id,
          type: b.type ?? "ASSET",
          name: b.name ?? "Entry",
          amount: String(b.amount ?? "0"),
          date: safeDate(b.date),
          branch: b.branch ?? "MAIN",
          createdAt: safeDate(b.createdAt),
        })),
      );
    }

    if (Array.isArray(data.customerFeedback) && data.customerFeedback.length > 0) {
      await tx.insert(customerFeedback).values(
        data.customerFeedback.map((f: any) => ({
          id: f.id,
          transactionId: f.transactionId ?? null,
          ticketNumber: f.ticketNumber ?? "#ORD-0000",
          customerName: f.customerName ?? null,
          customerPhone: f.customerPhone ?? null,
          overallRating: Number(f.overallRating ?? 5),
          foodQualityRating: Number(f.foodQualityRating ?? 5),
          serviceSpeedRating: Number(f.serviceSpeedRating ?? 5),
          comment: f.comment ?? null,
          createdAt: safeDate(f.createdAt),
        })),
      );
    }

    // Re-sync PostgreSQL sequences after explicit ID inserts
    const tablesToSync = [
      "inventory_items",
      "orders",
      "pos_transactions",
      "pos_transaction_items",
      "stock_movements",
      "expenses",
      "balance_sheet_entries",
      "customer_feedback",
    ];
    for (const tbl of tablesToSync) {
      await tx.execute(
        sql.raw(
          `SELECT setval(pg_get_serial_sequence('${tbl}', 'id'), COALESCE((SELECT MAX(id) FROM "${tbl}"), 0) + 1, false);`,
        ),
      );
    }

    await tx.insert(activityLogs).values({
      userId: restoredBy.id,
      userName: restoredBy.name,
      action: "RESTORE_CLOUD_BACKUP",
      details: `Restored cloud backup #${backupId} (${backup.backupDate})`,
    });
  });

  return {
    backupId,
    backupDate: backup.backupDate,
    counts: parsed.counts || {},
  };
}

async function maybeExecuteMidnightBackup(): Promise<void> {
  if (backupInFlight) return;
  backupInFlight = true;
  try {
    await pruneExpiredCloudBackups();
    const cfg = await getCloudBackupConfig();
    if (!cfg.autoBackupEnabled) return;
    const todayKey = getLocalDateKey();
    if (cfg.lastMidnightBackupDate === todayKey) return;

    await runCloudDatabaseBackup("SCHEDULED_MIDNIGHT", "SYSTEM_MIDNIGHT_SCHEDULER");
    console.log(`[CloudBackup] Automated midnight backup completed for ${todayKey}`);
  } catch (err) {
    console.error("[CloudBackup] Automated midnight backup error:", err);
  } finally {
    backupInFlight = false;
  }
}

export function startMidnightBackupScheduler(): void {
  if (schedulerStarted) return;
  schedulerStarted = true;

  const scheduleNextRun = () => {
    if (midnightTimer) clearTimeout(midnightTimer);
    const now = new Date();
    const nextMidnight = getNextMidnightDate(now);
    const delayMs = Math.max(1000, nextMidnight.getTime() - now.getTime());

    midnightTimer = setTimeout(async () => {
      await maybeExecuteMidnightBackup();
      scheduleNextRun();
    }, delayMs);

    if (typeof midnightTimer.unref === "function") {
      midnightTimer.unref();
    }
  };

  scheduleNextRun();

  // Safety 60s check in case system clock drifts or container resumed right after 00:00
  const heartbeat = setInterval(async () => {
    const now = new Date();
    if (now.getHours() === 0 && now.getMinutes() <= 5) {
      await maybeExecuteMidnightBackup();
    }
  }, 60 * 1000);
  if (typeof heartbeat.unref === "function") {
    heartbeat.unref();
  }

  // On initial boot, discard any expired (>30-day) snapshots and capture a baseline if vault is empty.
  setTimeout(async () => {
    try {
      const pruned = await pruneExpiredCloudBackups();
      if (pruned > 0) {
        console.log(`[CloudBackup] Discarded ${pruned} expired backup(s) older than ${RETENTION_DAYS} days`);
      }
      const existing = await db
        .select({ id: cloudBackups.id })
        .from(cloudBackups)
        .limit(1);
      if (existing.length === 0) {
        const cfg = await getCloudBackupConfig();
        if (cfg.autoBackupEnabled) {
          await runCloudDatabaseBackup("SCHEDULED_MIDNIGHT", "SYSTEM_MIDNIGHT_SCHEDULER");
          console.log("[CloudBackup] Initial baseline cloud snapshot created");
        }
      }
    } catch (err) {
      console.warn("[CloudBackup] Initial baseline check skipped:", err);
    }
  }, 5000);
}
