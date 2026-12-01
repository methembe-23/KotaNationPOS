import { relations } from "drizzle-orm";
import {
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  boolean,
  decimal,
} from "drizzle-orm/pg-core";

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  passwordHash: text("password_hash").notNull(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  role: text("role").notNull().default("CASHIER"), // SUPER_ADMIN, ADMIN, KITCHEN, CASHIER, SHOPKEEPER
  branch: text("branch").notNull().default("MAIN"), // MAIN, KITCHEN, BOTH, RETAIL
  createdAt: timestamp("created_at").defaultNow(),
});

export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const inventoryItems = pgTable("inventory_items", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  sku: text("sku").unique(),
  category: text("category"), // MEAL, DRINK, SNACK, RAW_STOCK
  subCategory: text("sub_category"), // Chicken, Burger, Combo, Platter, Soft Drink, Water, Juice, Sweets, Crisps, Ingredients, Packaging
  unit: text("unit").notNull(), // unit, portion, platter, can, bottle, pack, piece, kg, L, box
  currentStock: decimal("current_stock", { precision: 10, scale: 2 })
    .notNull()
    .default("0"),
  lowStockThreshold: decimal("low_stock_threshold", { precision: 10, scale: 2 })
    .notNull()
    .default("0"),
  price: decimal("price", { precision: 12, scale: 4 }).notNull().default("0"), // selling price USD (4 decimals for exact ZAR conversion)
  cogs: decimal("cogs", { precision: 12, scale: 4 }).notNull().default("0"), // cost of goods sold / purchase price USD
  supplier: text("supplier"),
  description: text("description"),
  expiryDate: timestamp("expiry_date"),
  branch: text("branch").notNull().default("RETAIL"), // RETAIL, KITCHEN, BOTH
  lastUpdated: timestamp("last_updated").defaultNow(),
});

export const stockMovements = pgTable("stock_movements", {
  id: serial("id").primaryKey(),
  itemId: integer("item_id")
    .references(() => inventoryItems.id)
    .notNull(),
  type: text("type").notNull(), // IN, OUT, WASTAGE, USAGE, WRITE_OFF, SALE
  quantity: decimal("quantity", { precision: 10, scale: 2 }).notNull(),
  date: timestamp("date").defaultNow().notNull(),
  reason: text("reason"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const orders = pgTable("orders", {
  id: serial("id").primaryKey(),
  customerName: text("customer_name").notNull(),
  customerEmail: text("customer_email"),
  customerPhone: text("customer_phone"),
  status: text("status").notNull().default("PENDING"),
  orderDate: timestamp("order_date").defaultNow().notNull(),
  deliveryDeadline: timestamp("delivery_deadline").notNull(),
  flavour: text("flavour"),
  specialComments: text("special_comments"),
  internalNotes: text("internal_notes"),
  inspoImageUrl: text("inspo_image_url"),
  totalAmount: decimal("total_amount", { precision: 10, scale: 2 }).notNull(),
  amountPaid: decimal("amount_paid", { precision: 10, scale: 2 })
    .notNull()
    .default("0"),
  requiresReminder: boolean("requires_reminder").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const posTransactions = pgTable("pos_transactions", {
  id: serial("id").primaryKey(),
  ticketNumber: text("ticket_number"), // e.g., #ORD-1042
  orderType: text("order_type").notNull().default("TAKEAWAY"), // DINE_IN, TAKEAWAY
  kitchenStatus: text("kitchen_status").notNull().default("PENDING"), // PENDING, IN_PREPARATION, READY, COMPLETED
  cookingNotes: text("cooking_notes"),
  subtotalAmount: decimal("subtotal_amount", { precision: 10, scale: 2 })
    .notNull()
    .default("0"),
  taxAmount: decimal("tax_amount", { precision: 10, scale: 2 })
    .notNull()
    .default("0"),
  cashierId: integer("cashier_id")
    .references(() => users.id)
    .notNull(),
  date: timestamp("date").defaultNow().notNull(),
  totalAmount: decimal("total_amount", { precision: 10, scale: 2 }).notNull(),
  currency: text("currency").notNull().default("USD"),
  exchangeRate: decimal("exchange_rate", { precision: 10, scale: 4 })
    .notNull()
    .default("1.0000"),
  paymentMethod: text("payment_method"), // CASH, CARD, MOBILE_MONEY
  amountPaid: decimal("amount_paid", { precision: 10, scale: 2 })
    .notNull()
    .default("0"),
  changeAmount: decimal("change_amount", { precision: 10, scale: 2 })
    .notNull()
    .default("0"),
  status: text("status").notNull().default("COMPLETED"), // COMPLETED, VOIDED
  voidedBy: text("voided_by"),
  voidedAt: timestamp("voided_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const posTransactionItems = pgTable("pos_transaction_items", {
  id: serial("id").primaryKey(),
  transactionId: integer("transaction_id")
    .references(() => posTransactions.id)
    .notNull(),
  itemId: integer("item_id")
    .references(() => inventoryItems.id)
    .notNull(),
  itemName: text("item_name"),
  itemCategory: text("item_category"), // MEAL, DRINK, SNACK
  addons: text("addons"), // JSON or comma-separated add-ons & spice level
  cookingNotes: text("cooking_notes"),
  quantity: decimal("quantity", { precision: 10, scale: 2 }).notNull(),
  unitPrice: decimal("unit_price", { precision: 12, scale: 4 }).notNull(),
  cogsAtSale: decimal("cogs_at_sale", { precision: 12, scale: 4 }).notNull(),
});

export const deviceSyncStatus = pgTable("device_sync_status", {
  id: serial("id").primaryKey(),
  deviceId: text("device_id").notNull().unique(),
  branch: text("branch").notNull(),
  lastSyncDate: timestamp("last_sync_date").defaultNow().notNull(),
  pendingSyncs: integer("pending_syncs").notNull().default(0),
});

export const activityLogs = pgTable("activity_logs", {
  id: serial("id").primaryKey(),
  userId: integer("user_id")
    .references(() => users.id)
    .notNull(),
  userName: text("user_name").notNull(),
  action: text("action").notNull(),
  details: text("details"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const posTransactionsRelations = relations(
  posTransactions,
  ({ many, one }) => ({
    items: many(posTransactionItems),
    cashier: one(users, {
      fields: [posTransactions.cashierId],
      references: [users.id],
    }),
  }),
);

export const posTransactionItemsRelations = relations(
  posTransactionItems,
  ({ one }) => ({
    transaction: one(posTransactions, {
      fields: [posTransactionItems.transactionId],
      references: [posTransactions.id],
    }),
    item: one(inventoryItems, {
      fields: [posTransactionItems.itemId],
      references: [inventoryItems.id],
    }),
  }),
);

export const inventoryItemsRelations = relations(
  inventoryItems,
  ({ many }) => ({
    movements: many(stockMovements),
  }),
);

export const stockMovementsRelations = relations(stockMovements, ({ one }) => ({
  item: one(inventoryItems, {
    fields: [stockMovements.itemId],
    references: [inventoryItems.id],
  }),
}));

export const expenses = pgTable("expenses", {
  id: serial("id").primaryKey(),
  amount: decimal("amount", { precision: 10, scale: 2 }).notNull(),
  category: text("category").notNull(), // RAW_INGREDIENTS, DRINK_RESTOCK, PACKAGING, UTILITIES, LABOR, OVERHEAD
  description: text("description"),
  supplier: text("supplier"),
  invoiceNumber: text("invoice_number"),
  quantityPurchased: decimal("quantity_purchased", { precision: 10, scale: 2 }),
  unitCost: decimal("unit_cost", { precision: 10, scale: 2 }),
  date: timestamp("date").defaultNow().notNull(),
  branch: text("branch").notNull().default("MAIN"),
  bakingOrderId: integer("baking_order_id").references(() => orders.id),
  createdAt: timestamp("created_at").defaultNow(),
});

export const balanceSheetEntries = pgTable("balance_sheet_entries", {
  id: serial("id").primaryKey(),
  type: text("type").notNull(), // ASSET, LIABILITY, EQUITY
  name: text("name").notNull(),
  amount: decimal("amount", { precision: 10, scale: 2 }).notNull(),
  date: timestamp("date").defaultNow().notNull(),
  branch: text("branch").notNull().default("MAIN"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const customerFeedback = pgTable("customer_feedback", {
  id: serial("id").primaryKey(),
  transactionId: integer("transaction_id").references(() => posTransactions.id),
  ticketNumber: text("ticket_number").notNull(),
  customerName: text("customer_name"),
  customerPhone: text("customer_phone"),
  overallRating: integer("overall_rating").notNull().default(5), // 1 to 5
  foodQualityRating: integer("food_quality_rating").notNull().default(5), // 1 to 5
  serviceSpeedRating: integer("service_speed_rating").notNull().default(5), // 1 to 5
  comment: text("comment"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const cloudBackups = pgTable("cloud_backups", {
  id: serial("id").primaryKey(),
  backupDate: text("backup_date").notNull(), // YYYY-MM-DD
  triggerType: text("trigger_type").notNull().default("SCHEDULED_MIDNIGHT"), // SCHEDULED_MIDNIGHT, MANUAL, PRE_WIPE
  status: text("status").notNull().default("COMPLETED"), // COMPLETED, FAILED
  storageTarget: text("storage_target").notNull().default("CLOUD_SQL_VAULT"),
  checksum: text("checksum").notNull(),
  sizeBytes: integer("size_bytes").notNull().default(0),
  recordCounts: text("record_counts").notNull().default("{}"), // JSON summary
  snapshotData: text("snapshot_data").notNull(), // Full JSON recovery snapshot (excludes password hashes)
  createdBy: text("created_by").notNull().default("SYSTEM_MIDNIGHT_SCHEDULER"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const tillReconciliations = pgTable("till_reconciliations", {
  id: serial("id").primaryKey(),
  shiftDate: text("shift_date").notNull().unique(), // YYYY-MM-DD
  openingFloat: decimal("opening_float", { precision: 10, scale: 2 })
    .notNull()
    .default("0"),
  countedCash: decimal("counted_cash", { precision: 10, scale: 2 }),
  cashSalesExpected: decimal("cash_sales_expected", { precision: 10, scale: 2 })
    .notNull()
    .default("0"),
  expectedCashInDrawer: decimal("expected_cash_in_drawer", {
    precision: 10,
    scale: 2,
  })
    .notNull()
    .default("0"),
  variance: decimal("variance", { precision: 10, scale: 2 }),
  status: text("status").notNull().default("OPEN"), // OPEN, CLOSED
  notes: text("notes"),
  openedBy: text("opened_by"),
  closedBy: text("closed_by"),
  openedAt: timestamp("opened_at").defaultNow().notNull(),
  closedAt: timestamp("closed_at"),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});



