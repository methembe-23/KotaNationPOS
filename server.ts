import express from "express";
import http from "http";
import path from "path";
import zlib from "zlib";
import { createServer as createViteServer } from "vite";
import {
  requireAuth,
  invalidateAuthUserCache,
  invalidateLicenseCache,
  type AuthRequest,
} from "./src/middleware/auth.ts";
import { db } from "./src/db/index.ts";
import {
  inventoryItems,
  stockMovements,
  orders,
  posTransactions,
  posTransactionItems,
  users,
  settings,
  deviceSyncStatus,
  activityLogs,
  expenses,
  balanceSheetEntries,
  customerFeedback,
  cloudBackups,
} from "./src/db/schema.ts";
import { eq, desc, sum, sql, ne, and, gte, lte, inArray } from "drizzle-orm";
import crypto from "crypto";
import * as bcrypt from "bcryptjs";
import jwtpkg from "jsonwebtoken";
const jwt = "sign" in jwtpkg ? jwtpkg : (jwtpkg as any).default;
import { JWT_SECRET } from "./src/lib/jwtSecret.ts";
import {
  getCloudBackupConfig,
  getCloudBackupSnapshot,
  listCloudBackups,
  restoreFromCloudBackup,
  runCloudDatabaseBackup,
  setAutoBackupEnabled,
  startMidnightBackupScheduler,
} from "./src/lib/cloudBackupService.ts";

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

const LOGIN_RATE_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 20;
const loginFailureMap = new Map<string, { count: number; resetAt: number }>();

function getClientIp(req: express.Request): string {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.trim()) {
    return fwd.split(",")[0].trim();
  }
  return req.socket?.remoteAddress || "unknown";
}

function isLoginRateLimited(ip: string): boolean {
  const rec = loginFailureMap.get(ip);
  if (!rec) return false;
  if (Date.now() > rec.resetAt) {
    loginFailureMap.delete(ip);
    return false;
  }
  return rec.count >= LOGIN_MAX_FAILURES;
}

function recordLoginFailure(ip: string): void {
  const now = Date.now();
  const rec = loginFailureMap.get(ip);
  if (!rec || now > rec.resetAt) {
    loginFailureMap.set(ip, { count: 1, resetAt: now + LOGIN_RATE_WINDOW_MS });
  } else {
    rec.count += 1;
  }
}

function clearLoginFailures(ip: string): void {
  loginFailureMap.delete(ip);
}

const DEFAULT_LICENSE_EXPIRY = "2027-12-31";

function signLicensePayload(expiryDate: string, serverNow: number): string {
  return crypto
    .createHmac("sha256", JWT_SECRET)
    .update(`${expiryDate}|${serverNow}`)
    .digest("hex");
}

function getLocalTodayStr(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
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
  if (expired) {
    status = "EXPIRED";
  } else if (daysRemaining <= 5) {
    status = "EXPIRING_SOON";
  }
  return {
    expiryDate,
    expired,
    daysRemaining,
    status,
    serverNow,
    licenseSignature: signLicensePayload(expiryDate, serverNow),
  };
}

async function getLicenseExpiry(): Promise<string> {
  try {
    const res = await db
      .select()
      .from(settings)
      .where(eq(settings.key, "license_expiry_date"));
    if (res.length > 0 && res[0].value) {
      return res[0].value;
    }
    await db
      .insert(settings)
      .values({ key: "license_expiry_date", value: DEFAULT_LICENSE_EXPIRY })
      .onConflictDoNothing();
    return DEFAULT_LICENSE_EXPIRY;
  } catch (e) {
    return DEFAULT_LICENSE_EXPIRY;
  }
}

function isLicenseExpired(expiryDateStr: string): boolean {
  try {
    return getLocalTodayStr() > expiryDateStr;
  } catch (e) {
    return false;
  }
}

let defaultDataSeeded = false;

async function seedDefaultData(force = false) {
  if (defaultDataSeeded && !force) return;
  try {
    const existingUsers = await db.select().from(users);
    const superAdminPwd = process.env.SUPER_ADMIN_PASSWORD || "Solutions23@";

    if (existingUsers.length === 0) {
      const seedUsers = [
        {
          username: "METHEMBE",
          email: "methembe@mufasatakeaways.local",
          password: superAdminPwd,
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

      for (const u of seedUsers) {
        const fbPassword =
          u.password.length < 6 ? u.password.padEnd(6, "0") : u.password;
        const passwordHash = await bcrypt.hash(fbPassword, 10);
        await db
          .insert(users)
          .values({
            email: u.email,
            passwordHash,
            name: u.name,
            role: u.role,
            branch: u.branch,
          })
          .onConflictDoNothing();
      }
    } else {
      // Only overwrite an existing METHEMBE Super Admin password if SUPER_ADMIN_PASSWORD
      // is explicitly configured in environment secrets (never revert a changed password to a default).
      const explicitSuperAdminPwd = process.env.SUPER_ADMIN_PASSWORD?.trim();
      const methembeUser = existingUsers.find(
        (u) => u.email.split("@")[0].toLowerCase() === "methembe",
      );
      if (methembeUser) {
        if (explicitSuperAdminPwd) {
          const alreadyMatches = await bcrypt.compare(
            explicitSuperAdminPwd,
            methembeUser.passwordHash,
          );
          if (!alreadyMatches) {
            const updatedHash = await bcrypt.hash(explicitSuperAdminPwd, 10);
            await db
              .update(users)
              .set({ passwordHash: updatedHash, role: "SUPER_ADMIN" })
              .where(eq(users.id, methembeUser.id));
          }
        }
      } else {
        const passwordHash = await bcrypt.hash(superAdminPwd, 10);
        await db
          .insert(users)
          .values({
            email: "methembe@mufasatakeaways.local",
            passwordHash,
            name: "Methembe (Super Admin)",
            role: "SUPER_ADMIN",
            branch: "MAIN",
          })
          .onConflictDoNothing();
      }
    }

    const existingItems = await db.select().from(inventoryItems);
    if (existingItems.length === 0) {
      const seedItems = [
        // 1. MEALS (Constant straightforward takeaway meals, always available)
        {
          name: "Russian and Chips ($1.50)",
          sku: "MEAL-RUS-150",
          category: "MEAL",
          subCategory: "Meals",
          unit: "combo",
          currentStock: "999",
          lowStockThreshold: "0",
          price: "1.50",
          cogs: "0.75",
          description: "",
          branch: "RETAIL",
        },
        {
          name: "Russian and Chips ($1.00)",
          sku: "MEAL-RUS-100",
          category: "MEAL",
          subCategory: "Meals",
          unit: "combo",
          currentStock: "999",
          lowStockThreshold: "0",
          price: "1.00",
          cogs: "0.50",
          description: "",
          branch: "RETAIL",
        },
        {
          name: "Plain Chips ($1.00)",
          sku: "MEAL-CHP-100",
          category: "MEAL",
          subCategory: "Meals",
          unit: "portion",
          currentStock: "999",
          lowStockThreshold: "0",
          price: "1.00",
          cogs: "0.40",
          description: "",
          branch: "RETAIL",
        },
        {
          name: "Plain Chips ($1.50)",
          sku: "MEAL-CHP-150",
          category: "MEAL",
          subCategory: "Meals",
          unit: "portion",
          currentStock: "999",
          lowStockThreshold: "0",
          price: "1.50",
          cogs: "0.60",
          description: "",
          branch: "RETAIL",
        },
        {
          name: "Quarter ($1.00)",
          sku: "MEAL-QTR-100",
          category: "MEAL",
          subCategory: "Meals",
          unit: "portion",
          currentStock: "999",
          lowStockThreshold: "0",
          price: "1.00",
          cogs: "0.55",
          description: "",
          branch: "RETAIL",
        },

        // 2. DRINKS (Unit-tracked Retail Inventory)
        {
          name: "Mirinda 500ml",
          sku: "DRK-MIR-500",
          category: "DRINK",
          subCategory: "Drinks",
          unit: "bottle",
          currentStock: "48",
          lowStockThreshold: "12",
          price: "0.50",
          cogs: "0.30",
          supplier: "Beverage Distributor",
          branch: "RETAIL",
        },
        {
          name: "Mirinda 1L",
          sku: "DRK-MIR-1L",
          category: "DRINK",
          subCategory: "Drinks",
          unit: "bottle",
          currentStock: "30",
          lowStockThreshold: "8",
          price: "1.00",
          cogs: "0.65",
          supplier: "Beverage Distributor",
          branch: "RETAIL",
        },
        {
          name: "Coca-Cola 500ml",
          sku: "DRK-COK-500",
          category: "DRINK",
          subCategory: "Drinks",
          unit: "bottle",
          currentStock: "48",
          lowStockThreshold: "12",
          price: "0.50",
          cogs: "0.30",
          supplier: "Beverage Distributor",
          branch: "RETAIL",
        },
        {
          name: "Coca-Cola 1L",
          sku: "DRK-COK-1L",
          category: "DRINK",
          subCategory: "Drinks",
          unit: "bottle",
          currentStock: "30",
          lowStockThreshold: "8",
          price: "1.00",
          cogs: "0.65",
          supplier: "Beverage Distributor",
          branch: "RETAIL",
        },
        {
          name: "Still Water 500ml",
          sku: "DRK-WTR-500",
          category: "DRINK",
          subCategory: "Drinks",
          unit: "bottle",
          currentStock: "40",
          lowStockThreshold: "10",
          price: "0.50",
          cogs: "0.20",
          supplier: "Beverage Distributor",
          branch: "RETAIL",
        },

        // 2b. SNACKS & SWEETS (Unit-tracked Retail Inventory, supports sub-$1 Rand pricing)
        {
          name: "Simba Chips (Small)",
          sku: "SNK-SMB-SML",
          category: "SNACK",
          subCategory: "Snacks",
          unit: "pack",
          currentStock: "40",
          lowStockThreshold: "10",
          price: "0.2703", // R5.00 @ R18.50/$
          cogs: "0.1622", // R3.00 @ R18.50/$
          supplier: "Wholesale Snacks",
          branch: "RETAIL",
        },
        {
          name: "Assorted Sweets / Lollipop",
          sku: "SNK-SWT-01",
          category: "SNACK",
          subCategory: "Sweets",
          unit: "piece",
          currentStock: "100",
          lowStockThreshold: "20",
          price: "0.1081", // R2.00 @ R18.50/$
          cogs: "0.0541", // R1.00 @ R18.50/$
          supplier: "Wholesale Snacks",
          branch: "RETAIL",
        },

        // 3. RAW / COOKING STOCK (Kitchen Ingredients)
        {
          name: "Chipping Potatoes",
          sku: "RAW-POT-BAG",
          category: "RAW_STOCK",
          subCategory: "Produce",
          unit: "kg",
          currentStock: "120",
          lowStockThreshold: "30",
          price: "0",
          cogs: "0.95",
          supplier: "Farm Produce",
          description: "Potatoes for chips",
          branch: "KITCHEN",
        },
        {
          name: "Russians (Bulk Packs)",
          sku: "RAW-RUS-PCK",
          category: "RAW_STOCK",
          subCategory: "Meats",
          unit: "packs",
          currentStock: "40",
          lowStockThreshold: "10",
          price: "0",
          cogs: "3.50",
          supplier: "Local Butchery",
          description: "Russians for Russian and Chips combos",
          branch: "KITCHEN",
        },
        {
          name: "Chicken Quarters (Bulk)",
          sku: "RAW-CHK-QTR",
          category: "RAW_STOCK",
          subCategory: "Meats",
          unit: "units",
          currentStock: "60",
          lowStockThreshold: "15",
          price: "0",
          cogs: "0.55",
          supplier: "Poultry Supplier",
          description: "Quarters stock",
          branch: "KITCHEN",
        },
        {
          name: "Cooking Oil",
          sku: "RAW-OIL-20L",
          category: "RAW_STOCK",
          subCategory: "Oils",
          unit: "L",
          currentStock: "60",
          lowStockThreshold: "20",
          price: "0",
          cogs: "1.85",
          supplier: "Olivine Industries",
          description: "Frying oil",
          branch: "KITCHEN",
        },
        {
          name: "Salt & Vinegar",
          sku: "RAW-SLT-VIN",
          category: "RAW_STOCK",
          subCategory: "Seasoning",
          unit: "kg",
          currentStock: "20",
          lowStockThreshold: "5",
          price: "0",
          cogs: "0.75",
          supplier: "Wholesale Spices",
          description: "Seasoning for chips",
          branch: "KITCHEN",
        },
        {
          name: "Takeaway Boxes & Wraps",
          sku: "RAW-BOX-TA",
          category: "RAW_STOCK",
          subCategory: "Packaging",
          unit: "units",
          currentStock: "250",
          lowStockThreshold: "60",
          price: "0",
          cogs: "0.10",
          supplier: "Packaging Supplier",
          description: "Takeaway packaging",
          branch: "KITCHEN",
        },
      ];

      for (const item of seedItems) {
        await db.insert(inventoryItems).values(item).onConflictDoNothing();
      }
    }

    // Seed initial business settings
    await db
      .insert(settings)
      .values({ key: "business_name", value: "Kota Nation" })
      .onConflictDoUpdate({
        target: settings.key,
        set: { value: "Kota Nation", updatedAt: new Date() },
      });
    await db
      .insert(settings)
      .values({ key: "store_name", value: "Kota Nation" })
      .onConflictDoUpdate({
        target: settings.key,
        set: { value: "Kota Nation", updatedAt: new Date() },
      });
    await db
      .insert(settings)
      .values({ key: "store_tagline", value: "Kota Nation — Point of Sale" })
      .onConflictDoUpdate({
        target: settings.key,
        set: { value: "Kota Nation — Point of Sale", updatedAt: new Date() },
      });
    await db
      .insert(settings)
      .values({
        key: "business_address",
        value: "Kota Nation — Main Counter",
      })
      .onConflictDoUpdate({
        target: settings.key,
        set: { value: "Kota Nation — Main Counter", updatedAt: new Date() },
      });
    await db
      .insert(settings)
      .values({ key: "business_phone", value: "+263 78 554 2368" })
      .onConflictDoNothing();
    await db
      .insert(settings)
      .values({
        key: "receipt_footer",
        value: "Thank you for visiting Kota Nation!",
      })
      .onConflictDoUpdate({
        target: settings.key,
        set: {
          value: "Thank you for visiting Kota Nation!",
          updatedAt: new Date(),
        },
      });
    await db
      .insert(settings)
      .values({ key: "license_expiry_date", value: DEFAULT_LICENSE_EXPIRY })
      .onConflictDoNothing();

    // Seed sample expenses if empty
    const existingExpenses = await db.select().from(expenses);
    if (existingExpenses.length === 0) {
      await db.insert(expenses).values([
        {
          amount: "210.00",
          category: "RAW_INGREDIENTS",
          description: "50x Whole Fresh Broiler Chickens delivery",
          supplier: "Irvine's Poultry Farms",
          invoiceNumber: "INV-IRV-8821",
          quantityPurchased: "50",
          unitCost: "4.20",
          branch: "MAIN",
          date: new Date(),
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
          date: new Date(),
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
          date: new Date(),
        },
      ]);
    }
    defaultDataSeeded = true;
  } catch (err) {
    console.warn("Initial seed check warning:", err);
  }
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.disable("x-powered-by");
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader(
      "Permissions-Policy",
      "camera=(), microphone=(), geolocation=()",
    );
    next();
  });

  app.use(express.json({ limit: "5mb" }));
  app.use(express.urlencoded({ limit: "5mb", extended: true }));

  // Lightweight built-in gzip compression for API JSON payloads (>= 1 KB)
  app.use("/api", (req, res, next) => {
    const acceptEncoding = String(req.headers["accept-encoding"] || "");
    if (!acceptEncoding.includes("gzip")) {
      return next();
    }
    const origJson = res.json.bind(res);
    res.json = ((body: any) => {
      if (res.headersSent) return res;
      const payload = JSON.stringify(body);
      if (payload.length < 1024) {
        return origJson(body);
      }
      zlib.gzip(Buffer.from(payload, "utf8"), (err, compressed) => {
        if (err || res.headersSent) {
          if (!res.headersSent) origJson(body);
          return;
        }
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Content-Encoding", "gzip");
        res.setHeader("Vary", "Accept-Encoding");
        res.setHeader("Content-Length", String(compressed.length));
        res.end(compressed);
      });
      return res;
    }) as any;
    next();
  });

  // Cache static brand images aggressively so they load instantaneously on return visits
  app.use((req, res, next) => {
    if (req.path === "/KOTA.png" || req.path === "/NATION.png") {
      res.setHeader("Cache-Control", "public, max-age=604800, stale-while-revalidate=86400");
    }
    next();
  });
  app.use((err: any, req: any, res: any, next: any) => {
    if (err instanceof SyntaxError && "body" in err) {
      res.status(400).json({ error: "Invalid JSON payload" });
      return;
    }
    next(err);
  });

  // Run background seed and midnight cloud backup scheduler only when SQL DB is configured
  if (process.env.SQL_HOST) {
    seedDefaultData().catch(console.error);
    startMidnightBackupScheduler();
  }

  // API Routes
  app.get("/api/health", (req, res) => {
    res.json({ status: "ok" });
  });

  // Public License Check Endpoint
  app.get("/api/license", async (req, res) => {
    try {
      const expiryDate = await getLicenseExpiry();
      res.json(computeLicenseMeta(expiryDate));
    } catch (e: any) {
      res.status(500).json({ error: "Failed to check license" });
    }
  });

  // Super Admin License Update Endpoint
  app.post("/api/license", requireAuth, async (req: AuthRequest, res) => {
    try {
      if (req.dbUser.role !== "SUPER_ADMIN") {
        res
          .status(403)
          .json({ error: "Only Super Admin can modify the system license." });
        return;
      }
      const { expiryDate } = req.body;
      if (!expiryDate || !/^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) {
        res
          .status(400)
          .json({ error: "Valid YYYY-MM-DD expiry date is required." });
        return;
      }

      await db
        .insert(settings)
        .values({ key: "license_expiry_date", value: expiryDate })
        .onConflictDoUpdate({
          target: settings.key,
          set: { value: expiryDate, updatedAt: new Date() },
        });

      invalidateLicenseCache();

      await db.insert(activityLogs).values({
        userId: req.dbUser.id,
        userName: req.dbUser.name,
        action: "UPDATE_SYSTEM_LICENSE",
        details: `Extended system license expiry date to ${expiryDate}`,
      });

      res.json({
        success: true,
        ...computeLicenseMeta(expiryDate),
      });
    } catch (e: any) {
      res.status(500).json({ error: "Failed to update license" });
    }
  });

  // User Profile (Also returns current license status)
  app.get("/api/me", requireAuth, async (req: AuthRequest, res) => {
    try {
      const expiryDate = await getLicenseExpiry();
      const licMeta = computeLicenseMeta(expiryDate);
      if (licMeta.expired && req.dbUser.role !== "SUPER_ADMIN") {
        res.status(403).json({
          error: "LICENSE_EXPIRED",
          message:
            "Your system license has expired. Please contact your Systems Administrator to extend the license.",
          expiryDate,
          serverNow: licMeta.serverNow,
          licenseSignature: licMeta.licenseSignature,
        });
        return;
      }
      const normalizedMe = {
        ...req.dbUser,
        username: (
          req.dbUser.email?.split("@")[0] ||
          req.dbUser.name ||
          "USER"
        ).toUpperCase(),
        passwordHash: undefined,
      };
      res.json({
        user: normalizedMe,
        licenseExpiry: expiryDate,
        licenseExpired: licMeta.expired,
        serverNow: licMeta.serverNow,
        licenseSignature: licMeta.licenseSignature,
      });
    } catch (e) {
      res.status(500).json({ error: "Server error" });
    }
  });

  // --- AUTHENTICATION (Username & Password) ---
  app.post("/api/login", async (req, res) => {
    const clientIp = getClientIp(req);
    try {
      if (isLoginRateLimited(clientIp)) {
        res.status(429).json({
          error:
            "Too many failed sign-in attempts. Please wait 15 minutes and try again.",
        });
        return;
      }

      const { email, username, password } = req.body;
      if (!password) {
        res.status(400).json({ error: "Username and password are required" });
        return;
      }

      await seedDefaultData();

      const rawIdentifier = String(username || email || "")
        .toLowerCase()
        .trim();
      const usernamePart = rawIdentifier.split("@")[0].replace(/\s+/g, "");

      if (!usernamePart) {
        res.status(400).json({ error: "Username is required" });
        return;
      }

      const { getUserByEmail } = await import("./src/db/users.ts");
      let user = await getUserByEmail(`${usernamePart}@mufasatakeaways.local`);
      if (!user) {
        user = await getUserByEmail(`${usernamePart}@mufasarestaurant.local`);
      }
      if (!user) {
        user = await getUserByEmail(`${usernamePart}@cateradelights.local`);
      }
      if (!user && rawIdentifier.includes("@")) {
        user = await getUserByEmail(rawIdentifier);
      }
      if (!user) {
        const allUsers = await db.select().from(users);
        user =
          allUsers.find(
            (u) =>
              u.email.split("@")[0].toLowerCase() === usernamePart ||
              (u.name || "").toLowerCase().replace(/\s+/g, "") === usernamePart,
          ) || null;
      }

      if (!user) {
        recordLoginFailure(clientIp);
        res.status(401).json({ error: "Invalid username or password" });
        return;
      }

      const rawPwd = String(password);
      const paddedPwd = rawPwd.length < 6 ? rawPwd.padEnd(6, "0") : rawPwd;
      const pwdMatch =
        (await bcrypt.compare(rawPwd, user.passwordHash)) ||
        (paddedPwd !== rawPwd &&
          (await bcrypt.compare(paddedPwd, user.passwordHash)));

      if (!pwdMatch) {
        recordLoginFailure(clientIp);
        res.status(401).json({ error: "Invalid username or password" });
        return;
      }

      clearLoginFailures(clientIp);

      // Check License Lockout
      const expiryDate = await getLicenseExpiry();
      const licMeta = computeLicenseMeta(expiryDate);
      if (licMeta.expired && user.role !== "SUPER_ADMIN") {
        res.status(403).json({
          error: "LICENSE_EXPIRED",
          message:
            "Your system license has expired. Please contact your Systems Administrator to extend the license.",
          expiryDate,
          serverNow: licMeta.serverNow,
          licenseSignature: licMeta.licenseSignature,
        });
        return;
      }

      const token = jwt.sign(
        { userId: user.id, email: user.email, role: user.role },
        JWT_SECRET,
        { expiresIn: "1d" },
      );

      const normalizedUser = {
        ...user,
        username: (
          user.email.split("@")[0] ||
          user.name ||
          usernamePart
        ).toUpperCase(),
        passwordHash: undefined,
      };

      res.json({
        token,
        user: normalizedUser,
        licenseExpiry: expiryDate,
        licenseExpired: licMeta.expired,
        serverNow: licMeta.serverNow,
        licenseSignature: licMeta.licenseSignature,
      });
    } catch (error: any) {
      console.error(error);
      res.status(500).json({
        error: "Login failed",
      });
    }
  });

  // --- USER MANAGEMENT & BOOTSTRAP ---
  app.post("/api/bootstrap-system", async (req, res) => {
    try {
      const existingUsers = await db.select({ id: users.id }).from(users).limit(1);
      if (existingUsers.length > 0) {
        res.status(403).json({ error: "System is already initialized" });
        return;
      }
      await seedDefaultData();
      res.json({ success: true });
    } catch (error: any) {
      console.error(error);
      res.status(500).json({ error: "Bootstrap failed" });
    }
  });

  app.get("/api/users", requireAuth, async (req: AuthRequest, res) => {
    try {
      if (req.dbUser.role !== "SUPER_ADMIN" && req.dbUser.role !== "ADMIN") {
        res.status(403).json({ error: "Forbidden" });
        return;
      }
      const allUsers = await db.select().from(users).orderBy(users.id);
      const visibleUsers =
        req.dbUser.role === "SUPER_ADMIN"
          ? allUsers
          : allUsers.filter((u) => u.role !== "SUPER_ADMIN");
      res.json(
        visibleUsers.map((u) => ({
          ...u,
          username: (u.name || u.email.split("@")[0]).toUpperCase(),
          passwordHash: undefined,
        }))
      );
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch users" });
    }
  });

  app.get(
    "/api/sync-login-data",
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        // Least-privilege scoping: never leak higher-privilege password hashes to lower roles
        let scopedUsers;
        if (req.dbUser.role === "SUPER_ADMIN") {
          scopedUsers = await db.select().from(users).orderBy(users.email);
        } else if (req.dbUser.role === "ADMIN") {
          scopedUsers = await db
            .select()
            .from(users)
            .where(ne(users.role, "SUPER_ADMIN"))
            .orderBy(users.email);
        } else {
          scopedUsers = await db
            .select()
            .from(users)
            .where(eq(users.id, req.dbUser.id));
        }
        res.json(
          scopedUsers.map((u) => ({
            id: u.id,
            email: u.email,
            name: u.name,
            role: u.role,
            branch: u.branch,
            passwordHash: u.passwordHash,
          })),
        );
      } catch (error) {
        res.status(500).json({ error: "Failed to sync login data" });
      }
    },
  );

  app.post("/api/users", requireAuth, async (req: AuthRequest, res) => {
    try {
      if (req.dbUser.role !== "SUPER_ADMIN" && req.dbUser.role !== "ADMIN") {
        res.status(403).json({ error: "Forbidden" });
        return;
      }

      const { email, username, password, name, role, branch } = req.body;
      if (req.dbUser.role !== "SUPER_ADMIN" && role === "SUPER_ADMIN") {
        res.status(403).json({ error: "Only Super Admin can create Super Admin accounts" });
        return;
      }
      const cleanUser = (username || email || "")
        .split("@")[0]
        .toLowerCase()
        .trim()
        .replace(/\s+/g, "");
      const finalEmail = `${cleanUser}@mufasarestaurant.local`;
      const fbPassword =
        password.length < 6 ? password.padEnd(6, "0") : password;

      const passwordHash = await bcrypt.hash(fbPassword, 10);

      const displayName = (name || username || cleanUser).toUpperCase();
      const newUser = await db
        .insert(users)
        .values({
          email: finalEmail,
          passwordHash,
          name: displayName,
          role: role || "CASHIER",
          branch: branch || "MAIN",
        })
        .returning();

      res.json({
        ...newUser[0],
        username: displayName,
        passwordHash: undefined,
      });
    } catch (error: any) {
      console.error(error);
      res.status(500).json({ error: "Failed to create user" });
    }
  });

  app.put("/api/users/:id/password", requireAuth, async (req: AuthRequest, res) => {
    try {
      if (req.dbUser.role !== "SUPER_ADMIN" && req.dbUser.role !== "ADMIN") {
        res.status(403).json({ error: "Forbidden" });
        return;
      }
      const { id } = req.params;
      const { password } = req.body;
      if (!password) {
        res.status(400).json({ error: "Password is required" });
        return;
      }
      const targetUser = await db
        .select()
        .from(users)
        .where(eq(users.id, parseInt(id)));
      if (
        req.dbUser.role !== "SUPER_ADMIN" &&
        targetUser[0]?.role === "SUPER_ADMIN"
      ) {
        res.status(403).json({ error: "Forbidden" });
        return;
      }
      const fbPassword = password.length < 6 ? password.padEnd(6, "0") : password;
      const passwordHash = await bcrypt.hash(fbPassword, 10);
      await db
        .update(users)
        .set({ passwordHash })
        .where(eq(users.id, parseInt(id)));
      invalidateAuthUserCache(parseInt(id));
      res.json({ success: true });
    } catch (e: any) {
      res.status(500).json({ error: "Failed to reset password" });
    }
  });

  app.put("/api/users/:id", requireAuth, async (req: AuthRequest, res) => {
    try {
      if (req.dbUser.role !== "SUPER_ADMIN" && req.dbUser.role !== "ADMIN") {
        res.status(403).json({ error: "Forbidden" });
        return;
      }

      const { id } = req.params;
      const { email, username, password, name, role, branch } = req.body;

      const existingTarget = await db
        .select()
        .from(users)
        .where(eq(users.id, parseInt(id)));
      if (
        req.dbUser.role !== "SUPER_ADMIN" &&
        (existingTarget[0]?.role === "SUPER_ADMIN" || role === "SUPER_ADMIN")
      ) {
        res.status(403).json({ error: "Forbidden" });
        return;
      }

      const updateData: any = { name, role, branch: branch || "MAIN" };
      if (username || email) {
        const cleanUser = (username || email)
          .split("@")[0]
          .toLowerCase()
          .trim()
          .replace(/\s+/g, "");
        updateData.email = `${cleanUser}@mufasarestaurant.local`;
      }

      if (password) {
        const fbPassword =
          password.length < 6 ? password.padEnd(6, "0") : password;
        updateData.passwordHash = await bcrypt.hash(fbPassword, 10);
      }

      const updatedUser = await db
        .update(users)
        .set(updateData)
        .where(eq(users.id, parseInt(id)))
        .returning();

      if (updatedUser.length === 0) {
        res.status(404).json({ error: "User not found" });
        return;
      }

      invalidateAuthUserCache(parseInt(id));
      res.json({ ...updatedUser[0], passwordHash: undefined });
    } catch (error: any) {
      console.error(error);
      res.status(500).json({ error: "Failed to update user" });
    }
  });

  app.delete("/api/users/:id", requireAuth, async (req: AuthRequest, res) => {
    try {
      if (req.dbUser.role !== "SUPER_ADMIN" && req.dbUser.role !== "ADMIN") {
        res.status(403).json({ error: "Forbidden" });
        return;
      }

      const targetId = parseInt(req.params.id, 10);
      if (Number.isNaN(targetId) || targetId <= 0) {
        res.status(400).json({ error: "Invalid user ID" });
        return;
      }

      if (targetId === req.dbUser.id) {
        res.status(400).json({ error: "You cannot delete your own active account" });
        return;
      }

      const existingTarget = await db
        .select()
        .from(users)
        .where(eq(users.id, targetId));

      if (existingTarget.length === 0) {
        res.status(404).json({ error: "User not found" });
        return;
      }

      if (
        existingTarget[0].name?.toUpperCase() === "METHEMBE" ||
        (req.dbUser.role !== "SUPER_ADMIN" &&
          existingTarget[0].role === "SUPER_ADMIN")
      ) {
        res.status(403).json({ error: "Forbidden" });
        return;
      }

      // Reassign foreign key references before deleting so historical sales & audit logs remain intact
      await db
        .update(posTransactions)
        .set({ cashierId: req.dbUser.id })
        .where(eq(posTransactions.cashierId, targetId));

      await db
        .update(activityLogs)
        .set({ userId: req.dbUser.id })
        .where(eq(activityLogs.userId, targetId));

      await db.delete(users).where(eq(users.id, targetId));
      invalidateAuthUserCache(targetId);

      await db.insert(activityLogs).values({
        userId: req.dbUser.id,
        userName: req.dbUser.name,
        action: "DELETE_USER",
        details: `Deleted staff account ${existingTarget[0].name} (${existingTarget[0].role})`,
      });

      res.json({ message: "User deleted successfully" });
    } catch (error: any) {
      console.error(error);
      res.status(500).json({ error: "Failed to delete user" });
    }
  });

  // --- INVENTORY API ---
  app.get("/api/inventory", requireAuth, async (req: AuthRequest, res) => {
    try {
      const items = await db
        .select()
        .from(inventoryItems)
        .orderBy(inventoryItems.id);
      res.json(
        items.map((item) => ({
          ...item,
          sellingPrice: parseFloat(item.price || "0"),
          costPrice: parseFloat(item.cogs || "0"),
          currentStock: parseFloat(item.currentStock || "0"),
          minStockLevel: parseFloat(item.lowStockThreshold || "0"),
        }))
      );
    } catch (error: any) {
      res.status(500).json({ error: "Failed to fetch inventory" });
    }
  });

  app.post("/api/inventory", requireAuth, async (req: AuthRequest, res) => {
    try {
      if (!["SUPER_ADMIN", "ADMIN"].includes(req.dbUser.role)) {
        return res.status(403).json({ error: "Forbidden" });
      }
      const { sku, category } = req.body;
      if (sku && sku.trim() !== "") {
        const existing = await db
          .select()
          .from(inventoryItems)
          .where(eq(inventoryItems.sku, sku));
        if (existing.length > 0) {
          return res.status(400).json({
            error: `An item with SKU "${sku}" already exists.`,
          });
        }
      }
      const isMeal = category === "MEAL";
      const rawPrice = req.body.sellingPrice ?? req.body.price ?? 0;
      const rawCogs = req.body.costPrice ?? req.body.cogs ?? 0;
      const rawMinStock = req.body.minStockLevel ?? req.body.lowStockThreshold ?? 0;
      const itemData = {
        name: req.body.name,
        sku: sku && sku.trim() !== "" ? sku.trim() : null,
        category: category || "RAW_STOCK",
        subCategory: req.body.subCategory || "",
        unit: req.body.unit || "unit",
        price: rawPrice.toString(),
        cogs: rawCogs.toString(),
        currentStock: isMeal
          ? "999"
          : req.body.currentStock !== undefined
            ? req.body.currentStock.toString()
            : "0",
        lowStockThreshold: isMeal ? "0" : rawMinStock.toString(),
        supplier: req.body.supplier || "",
        description: req.body.description || "",
        branch: category === "RAW_STOCK" ? "KITCHEN" : "RETAIL",
      };
      const newItem = await db
        .insert(inventoryItems)
        .values(itemData)
        .returning();
      res.json({
        ...newItem[0],
        sellingPrice: parseFloat(newItem[0].price || "0"),
        costPrice: parseFloat(newItem[0].cogs || "0"),
        currentStock: parseFloat(newItem[0].currentStock || "0"),
        minStockLevel: parseFloat(newItem[0].lowStockThreshold || "0"),
      });
    } catch (error: any) {
      console.error(error);
      res.status(500).json({ error: "Failed to insert inventory" });
    }
  });

  app.put("/api/inventory/:id", requireAuth, async (req: AuthRequest, res) => {
    try {
      if (!["SUPER_ADMIN", "ADMIN"].includes(req.dbUser.role)) {
        return res.status(403).json({ error: "Forbidden" });
      }
      const itemId = parseInt(req.params.id, 10);
      if (Number.isNaN(itemId) || itemId <= 0) {
        return res.status(400).json({ error: "Invalid inventory item ID" });
      }
      const {
        name,
        sku,
        category,
        subCategory,
        unit,
        price,
        sellingPrice,
        cogs,
        costPrice,
        currentStock,
        reorderLevel,
        lowStockThreshold,
        minStockLevel,
        supplier,
        description,
      } = req.body;
      const finalPrice = (sellingPrice ?? price ?? "0").toString();
      const finalCogs = (costPrice ?? cogs ?? "0").toString();
      const thresholdVal = (
        minStockLevel ??
        lowStockThreshold ??
        reorderLevel ??
        "0"
      ).toString();
      await db
        .update(inventoryItems)
        .set({
          name,
          sku: sku && sku.trim() !== "" ? sku.trim() : null,
          category,
          subCategory: subCategory || "",
          unit,
          price: finalPrice,
          cogs: finalCogs,
          currentStock:
            category === "MEAL"
              ? "999"
              : currentStock !== undefined
                ? currentStock.toString()
                : "0",
          lowStockThreshold: thresholdVal || "0",
          supplier: supplier || "",
          description: description || "",
          lastUpdated: new Date(),
        })
        .where(eq(inventoryItems.id, itemId));

      await db.insert(activityLogs).values({
        userId: req.dbUser.id,
        userName: req.dbUser.name,
        action: "EDIT_INVENTORY",
        details: `Updated item: ${name} (${category})`,
      });

      res.json({ success: true });
    } catch (e) {
      res.status(500).json({ error: "Failed to update item" });
    }
  });

  // Add Stock (Restock Raw Stock or Drinks)
  app.post(
    "/api/inventory/:id/add-stock",
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        if (!["SUPER_ADMIN", "ADMIN"].includes(req.dbUser.role)) {
          return res.status(403).json({ error: "Forbidden" });
        }
        const itemId = parseInt(req.params.id, 10);
        if (Number.isNaN(itemId) || itemId <= 0) {
          return res.status(400).json({ error: "Invalid inventory item ID" });
        }
        const {
          amount,
          quantity,
          supplier,
          unitCost,
          costPrice,
          logAsExpense,
          invoiceNumber,
        } = req.body;
        const amountNum = parseFloat(quantity ?? amount);
        if (isNaN(amountNum) || amountNum <= 0)
          return res.status(400).json({ error: "Invalid quantity" });

        const itemRes = await db
          .select()
          .from(inventoryItems)
          .where(eq(inventoryItems.id, itemId))
          .limit(1);
        if (!itemRes.length)
          return res.status(404).json({ error: "Item not found" });

        const item = itemRes[0];
        const current = parseFloat(item.currentStock || "0");
        const updatedStock = current + amountNum;
        const rawUnitCost = costPrice ?? unitCost;
        const newCogs =
          rawUnitCost !== undefined && parseFloat(rawUnitCost) > 0
            ? parseFloat(rawUnitCost).toString()
            : item.cogs;

        await db
          .update(inventoryItems)
          .set({
            currentStock: updatedStock.toString(),
            cogs: newCogs,
            supplier: supplier || item.supplier,
            lastUpdated: new Date(),
          })
          .where(eq(inventoryItems.id, itemId));

        await db.insert(stockMovements).values({
          itemId,
          type: "IN",
          quantity: amountNum.toString(),
          reason: `Restock${supplier ? ` from ${supplier}` : ""}${invoiceNumber ? ` (Inv: ${invoiceNumber})` : ""}`,
        });

        if (logAsExpense) {
          const costPerUnit = parseFloat(newCogs || "0");
          const totalExpense = amountNum * costPerUnit;
          if (totalExpense > 0) {
            await db.insert(expenses).values({
              amount: totalExpense.toFixed(2),
              category:
                item.category === "DRINK"
                  ? "DRINK_RESTOCK"
                  : item.category === "SNACK"
                    ? "SNACK_RESTOCK"
                    : "RAW_INGREDIENTS",
              description: `Restocked ${amountNum} ${item.unit} of ${item.name}`,
              supplier: supplier || item.supplier || "",
              invoiceNumber: invoiceNumber || "",
              quantityPurchased: amountNum.toString(),
              unitCost: costPerUnit.toFixed(4),
              date: new Date(),
              branch: "MAIN",
            });
          }
        }

        await db.insert(activityLogs).values({
          userId: req.dbUser.id,
          userName: req.dbUser.name,
          action: "ADD_STOCK",
          details: `Added ${amountNum} ${item.unit} to ${item.name}. New Total: ${updatedStock}`,
        });

        res.json({ success: true, currentStock: updatedStock });
      } catch (e) {
        console.error(e);
        res.status(500).json({ error: "Failed to add stock" });
      }
    },
  );

  // Log Kitchen Stock Usage or Wastage
  app.post(
    "/api/inventory/:id/usage",
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        if (!["SUPER_ADMIN", "ADMIN", "KITCHEN"].includes(req.dbUser.role)) {
          return res.status(403).json({ error: "Forbidden" });
        }
        const itemId = parseInt(req.params.id, 10);
        if (Number.isNaN(itemId) || itemId <= 0) {
          return res.status(400).json({ error: "Invalid inventory item ID" });
        }
        const { quantity, type, movementType, reason } = req.body;
        const resolvedType = (movementType || type || "USAGE").toUpperCase();
        const qtyNum = parseFloat(quantity);
        if (isNaN(qtyNum) || qtyNum <= 0) {
          return res.status(400).json({ error: "Invalid quantity" });
        }

        const itemRes = await db
          .select()
          .from(inventoryItems)
          .where(eq(inventoryItems.id, itemId))
          .limit(1);
        if (!itemRes.length) {
          return res.status(404).json({ error: "Item not found" });
        }

        const item = itemRes[0];
        const current = parseFloat(item.currentStock || "0");
        const updatedStock = Math.max(0, current - qtyNum);

        await db
          .update(inventoryItems)
          .set({
            currentStock: updatedStock.toString(),
            lastUpdated: new Date(),
          })
          .where(eq(inventoryItems.id, itemId));

        await db.insert(stockMovements).values({
          itemId,
          type: resolvedType === "WASTAGE" ? "WASTAGE" : "USAGE",
          quantity: (-qtyNum).toString(),
          reason:
            reason ||
            (resolvedType === "WASTAGE"
              ? "Kitchen Wastage / Spoilage"
              : "Daily Kitchen Prep Usage"),
        });

        await db.insert(activityLogs).values({
          userId: req.dbUser.id,
          userName: req.dbUser.name,
          action:
            resolvedType === "WASTAGE" ? "LOG_WASTAGE" : "LOG_KITCHEN_USAGE",
          details: `Logged ${qtyNum} ${item.unit} ${resolvedType} for ${item.name}. Remaining: ${updatedStock}`,
        });

        res.json({ success: true, currentStock: updatedStock });
      } catch (e) {
        console.error(e);
        res.status(500).json({ error: "Failed to log stock usage" });
      }
    },
  );

  app.get(
    "/api/stock-movements",
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        const movements = await db
          .select({
            id: stockMovements.id,
            itemId: stockMovements.itemId,
            itemName: inventoryItems.name,
            category: inventoryItems.category,
            unit: inventoryItems.unit,
            type: stockMovements.type,
            quantity: stockMovements.quantity,
            date: stockMovements.date,
            reason: stockMovements.reason,
          })
          .from(stockMovements)
          .leftJoin(
            inventoryItems,
            eq(stockMovements.itemId, inventoryItems.id),
          )
          .orderBy(desc(stockMovements.date))
          .limit(200);
        res.json(
          movements.map((m) => ({
            ...m,
            itemUnit: m.unit || "unit",
            movementType: m.type,
            quantity: parseFloat(m.quantity || "0"),
            timestamp: m.date,
          }))
        );
      } catch (e) {
        res.status(500).json({ error: "Failed to fetch stock movements" });
      }
    },
  );

  app.delete(
    "/api/inventory/:id",
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        if (!["SUPER_ADMIN", "ADMIN"].includes(req.dbUser.role)) {
          return res.status(403).json({ error: "Forbidden" });
        }
        const itemId = parseInt(req.params.id, 10);
        if (Number.isNaN(itemId) || itemId <= 0) {
          return res.status(400).json({ error: "Invalid inventory item ID" });
        }
        await db
          .delete(posTransactionItems)
          .where(eq(posTransactionItems.itemId, itemId));
        await db
          .delete(stockMovements)
          .where(eq(stockMovements.itemId, itemId));
        await db.delete(inventoryItems).where(eq(inventoryItems.id, itemId));

        res.json({ success: true });
      } catch (e: any) {
        console.error(e);
        res.status(500).json({ error: "Failed to delete inventory item" });
      }
    },
  );

  // --- BUSINESS SETTINGS ---
  app.get("/api/settings", async (req, res) => {
    try {
      const result = await db.select().from(settings);
      const settingsMap = result.reduce(
        (acc, row) => {
          if (PUBLIC_SETTINGS_KEYS.has(row.key)) {
            acc[row.key] = row.value;
          }
          return acc;
        },
        {} as Record<string, string>,
      );
      res.json(settingsMap);
    } catch (e) {
      res.status(500).json({ error: "Failed to fetch settings" });
    }
  });

  app.post("/api/settings", requireAuth, async (req: AuthRequest, res) => {
    try {
      if (!["SUPER_ADMIN", "ADMIN"].includes(req.dbUser.role)) {
        return res.status(403).json({ error: "Forbidden" });
      }
      const entries = Object.entries(req.body || {});
      for (const [k, v] of entries) {
        if (!WRITABLE_SETTINGS_KEYS.has(k)) {
          return res
            .status(403)
            .json({ error: `Setting key "${k}" cannot be modified via this endpoint.` });
        }
        if (v !== undefined && v !== null) {
          await db
            .insert(settings)
            .values({ key: k, value: String(v) })
            .onConflictDoUpdate({
              target: settings.key,
              set: { value: String(v), updatedAt: new Date() },
            });
        }
      }
      res.json({ success: true });
    } catch (e) {
      res.status(500).json({ error: "Failed to save settings" });
    }
  });

  app.get(
    "/api/settings/business",
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        const result = await db.select().from(settings);
        const settingsMap = result.reduce(
          (acc, row) => {
            acc[row.key] = row.value;
            return acc;
          },
          {} as Record<string, string>,
        );

        res.json({
          businessName: settingsMap["business_name"] || "Kota Nation",
          businessAddress:
            settingsMap["business_address"] ||
            "Kota Nation — Main Counter",
          businessPhone: settingsMap["business_phone"] || "+263 78 554 2368",
          receiptFooter:
            settingsMap["receipt_footer"] ||
            "Thank you for visiting Kota Nation!",
          logoUrl: settingsMap["logo_url"] || "",
          autoReconcile: settingsMap["auto_reconcile"] === "true",
          role_permissions: settingsMap["role_permissions"] || "",
          taxRate: parseFloat(settingsMap["tax_rate"] || "0"),
          cardSurchargePercent: parseFloat(settingsMap["card_surcharge_percent"] || "0"),
          ecocashSurchargePercent: parseFloat(settingsMap["ecocash_surcharge_percent"] || "0"),
        });
      } catch (e) {
        res.status(500).json({ error: "Failed to fetch business settings" });
      }
    },
  );

  app.post(
    "/api/settings/business",
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        if (!["SUPER_ADMIN", "ADMIN"].includes(req.dbUser.role)) {
          return res.status(403).json({ error: "Forbidden" });
        }
        const {
          businessName,
          businessAddress,
          businessPhone,
          receiptFooter,
          logoUrl,
          role_permissions,
          autoReconcile,
          taxRate,
        } = req.body;

        const toUpdate: { key: string; value: string }[] = [];
        if (businessName !== undefined)
          toUpdate.push({
            key: "business_name",
            value: businessName || "Kota Nation",
          });
        if (businessAddress !== undefined)
          toUpdate.push({
            key: "business_address",
            value: businessAddress || "",
          });
        if (businessPhone !== undefined)
          toUpdate.push({ key: "business_phone", value: businessPhone || "" });
        if (receiptFooter !== undefined)
          toUpdate.push({
            key: "receipt_footer",
            value:
              receiptFooter || "Thank you for visiting Kota Nation!",
          });
        if (logoUrl !== undefined)
          toUpdate.push({ key: "logo_url", value: logoUrl || "" });
        if (autoReconcile !== undefined)
          toUpdate.push({
            key: "auto_reconcile",
            value: autoReconcile ? "true" : "false",
          });
        if (taxRate !== undefined)
          toUpdate.push({
            key: "tax_rate",
            value: String(taxRate),
          });
        if (role_permissions !== undefined)
          toUpdate.push({
            key: "role_permissions",
            value: role_permissions || "",
          });

        for (const item of toUpdate) {
          await db
            .insert(settings)
            .values({ key: item.key, value: item.value })
            .onConflictDoUpdate({
              target: settings.key,
              set: { value: item.value, updatedAt: new Date() },
            });
        }

        if (role_permissions !== undefined) {
          await db.insert(activityLogs).values({
            userId: req.dbUser.id,
            userName: req.dbUser.name,
            action: "UPDATE_ROLE_PERMISSIONS",
            details: `Updated role permissions`,
          });
        }

        res.json({ success: true });
      } catch (e) {
        res.status(500).json({ error: "Failed to update business settings" });
      }
    },
  );

  app.get(
    "/api/settings/exchange-rate",
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        const result = await db
          .select()
          .from(settings)
          .where(eq(settings.key, "exchange_rate"));
        const rate = result[0]?.value || "1";
        res.json({ exchangeRate: parseFloat(rate) });
      } catch (e) {
        res.status(500).json({ error: "Failed to fetch exchange rate" });
      }
    },
  );

  app.post(
    "/api/settings/exchange-rate",
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        if (!["SUPER_ADMIN", "ADMIN"].includes(req.dbUser.role)) {
          return res.status(403).json({ error: "Forbidden" });
        }
        const { rate } = req.body;
        await db
          .insert(settings)
          .values({ key: "exchange_rate", value: rate.toString() })
          .onConflictDoUpdate({
            target: settings.key,
            set: { value: rate.toString(), updatedAt: new Date() },
          });

        await db.insert(activityLogs).values({
          userId: req.dbUser.id,
          userName: req.dbUser.name,
          action: "UPDATE_EXCHANGE_RATE",
          details: `Updated exchange rate to ${rate}`,
        });

        res.json({ success: true, exchangeRate: rate });
      } catch (e) {
        res.status(500).json({ error: "Failed to update exchange rate" });
      }
    },
  );

  // --- EXPENSES API (Outflow) ---
  app.get("/api/expenses", requireAuth, async (req: AuthRequest, res) => {
    try {
      if (!["SUPER_ADMIN", "ADMIN"].includes(req.dbUser.role)) {
        return res.status(403).json({ error: "Forbidden" });
      }
      const result = await db
        .select()
        .from(expenses)
        .orderBy(desc(expenses.date));
      res.json(result);
    } catch (e: any) {
      console.error(e);
      res.status(500).json({ error: "Failed to fetch expenses" });
    }
  });

  app.post("/api/expenses", requireAuth, async (req: AuthRequest, res) => {
    try {
      if (!["SUPER_ADMIN", "ADMIN"].includes(req.dbUser.role)) {
        return res.status(403).json({ error: "Forbidden" });
      }
      const {
        amount,
        category,
        description,
        supplier,
        invoiceNumber,
        quantityPurchased,
        unitCost,
        date,
        branch,
      } = req.body;
      const numericAmount = Number(amount);
      if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
        return res.status(400).json({ error: "Valid positive expense amount is required" });
      }
      const [newExpense] = await db
        .insert(expenses)
        .values({
          amount: numericAmount.toFixed(2),
          category: category || "RAW_INGREDIENTS",
          description: description || "",
          supplier: supplier || "",
          invoiceNumber: invoiceNumber || "",
          quantityPurchased: quantityPurchased
            ? quantityPurchased.toString()
            : null,
          unitCost: unitCost ? unitCost.toString() : null,
          date: date ? new Date(date) : new Date(),
          branch: branch || "MAIN",
        })
        .returning();
      res.json(newExpense);
    } catch (e: any) {
      console.error(e);
      res.status(500).json({ error: "Failed to create expense" });
    }
  });

  app.put("/api/expenses/:id", requireAuth, async (req: AuthRequest, res) => {
    try {
      if (!["SUPER_ADMIN", "ADMIN"].includes(req.dbUser.role)) {
        return res.status(403).json({ error: "Forbidden" });
      }
      const expenseId = parseInt(req.params.id, 10);
      if (Number.isNaN(expenseId) || expenseId <= 0) {
        return res.status(400).json({ error: "Invalid expense ID" });
      }
      const {
        amount,
        category,
        description,
        supplier,
        invoiceNumber,
        quantityPurchased,
        unitCost,
        date,
      } = req.body;
      const numericAmount = Number(amount);
      if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
        return res.status(400).json({ error: "Valid positive expense amount is required" });
      }
      const [updated] = await db
        .update(expenses)
        .set({
          amount: numericAmount.toFixed(2),
          category: category || "RAW_INGREDIENTS",
          description: description || "",
          supplier: supplier || "",
          invoiceNumber: invoiceNumber || "",
          quantityPurchased:
            quantityPurchased !== undefined && quantityPurchased !== null && quantityPurchased !== ""
              ? String(quantityPurchased)
              : null,
          unitCost:
            unitCost !== undefined && unitCost !== null && unitCost !== ""
              ? String(unitCost)
              : null,
          date: date ? new Date(date) : new Date(),
        })
        .where(eq(expenses.id, expenseId))
        .returning();
      if (!updated) {
        return res.status(404).json({ error: "Expense not found" });
      }
      res.json(updated);
    } catch (e: any) {
      console.error(e);
      res.status(500).json({ error: "Failed to update expense" });
    }
  });

  app.delete(
    "/api/expenses/:id",
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        if (!["SUPER_ADMIN", "ADMIN"].includes(req.dbUser.role)) {
          return res.status(403).json({ error: "Forbidden" });
        }
        const expenseId = parseInt(req.params.id, 10);
        if (Number.isNaN(expenseId) || expenseId <= 0) {
          return res.status(400).json({ error: "Invalid expense ID" });
        }
        await db.delete(expenses).where(eq(expenses.id, expenseId));
        res.json({ success: true });
      } catch (e: any) {
        console.error(e);
        res.status(500).json({ error: "Failed to delete expense" });
      }
    },
  );

  // --- POS CHECKOUT & KDS TICKET CREATION ---
  app.post("/api/pos/checkout", requireAuth, async (req: AuthRequest, res) => {
    try {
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
      } = req.body;
      const transactionDate = timestamp ? new Date(timestamp) : new Date();

      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: "Cart items are required" });
      }

      // 1. Validate items, quantities, catalog pricing, and drink stock against DB
      const verifiedItems: Array<{
        raw: any;
        dbItem: typeof inventoryItems.$inferSelect;
        qty: number;
        unitPrice: number;
        cogs: number;
      }> = [];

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
          return res.status(400).json({ error: "Invalid item or quantity in checkout" });
        }

        const invItem = await db
          .select()
          .from(inventoryItems)
          .where(eq(inventoryItems.id, itemIdNum))
          .limit(1);
        if (invItem.length === 0) {
          return res
            .status(400)
            .json({ error: "One or more items were not found in inventory" });
        }
        const dbItem = invItem[0];
        if (dbItem.category === "DRINK" || dbItem.category === "SNACK") {
          const avail = parseFloat(dbItem.currentStock || "0");
          if (avail < reqQty) {
            return res.status(400).json({
              error: `Insufficient stock for ${dbItem.name}. Available: ${avail}`,
            });
          }
        }

        const dbBasePrice = Math.max(0, parseFloat(dbItem.price || "0") || 0);
        const clientUnitPrice = parseFloat(
          String(item.unitPrice ?? item.sellingPrice ?? item.price ?? dbBasePrice),
        );
        // Never allow client payloads to discount below authoritative DB catalog price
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
      const safeSubtotal = Math.max(computedMinSubtotal, Number(subtotalAmount) || 0);
      const safeTotal = Math.max(
        Number((safeSubtotal + safeTax).toFixed(2)),
        Number(totalAmount) || 0,
      );
      const safeAmountPaid = Math.max(0, Number(amountPaid ?? safeTotal) || safeTotal);
      const safeChange = Math.max(0, Number(changeAmount) || 0);
      const safeExchangeRate =
        Number.isFinite(Number(exchangeRate)) && Number(exchangeRate) > 0
          ? Number(exchangeRate)
          : 1;

      // 2. Determine whether order contains any MEAL items for KDS
      const hasMeals = verifiedItems.some(
        (v) => (v.dbItem.category || "").toUpperCase() === "MEAL",
      );

      // 3. Insert POS Transaction
      const tx = await db
        .insert(posTransactions)
        .values({
          cashierId: req.dbUser.id,
          date: transactionDate,
          orderType: orderType || "TAKEAWAY",
          kitchenStatus: hasMeals ? "PENDING" : "COMPLETED",
          cookingNotes: String(cookingNotes || "").slice(0, 500),
          subtotalAmount: safeSubtotal.toFixed(2),
          taxAmount: safeTax.toFixed(2),
          totalAmount: safeTotal.toFixed(2),
          currency: currency || "USD",
          exchangeRate: safeExchangeRate.toString(),
          paymentMethod: paymentMethod || "CASH",
          amountPaid: safeAmountPaid.toFixed(2),
          changeAmount: safeChange.toFixed(2),
        })
        .returning();

      const transactionId = tx[0].id;
      const ticketNumber = `#ORD-${1000 + transactionId}`;

      await db
        .update(posTransactions)
        .set({ ticketNumber })
        .where(eq(posTransactions.id, transactionId));

      // 4. Insert items and decrement stock for unit-tracked retail items (Drinks & Snacks)
      for (const v of verifiedItems) {
        const itemCategory = (v.dbItem.category || "MEAL").toUpperCase();
        const addonsStr = Array.isArray(v.raw.addons)
          ? v.raw.addons.map((a: any) => a.name || a).join(", ")
          : String(v.raw.addons || "");

        await db.insert(posTransactionItems).values({
          transactionId,
          itemId: v.dbItem.id,
          itemName: v.dbItem.name,
          itemCategory,
          addons: addonsStr.slice(0, 300),
          cookingNotes: String(v.raw.cookingNotes || "").slice(0, 300),
          quantity: v.qty.toString(),
          unitPrice: v.unitPrice.toFixed(4),
          cogsAtSale: v.cogs.toFixed(4),
        });

        if (itemCategory === "DRINK" || itemCategory === "SNACK") {
          const currentItem = await db
            .select()
            .from(inventoryItems)
            .where(eq(inventoryItems.id, v.dbItem.id))
            .limit(1);
          if (currentItem.length > 0) {
            const curStock = parseFloat(currentItem[0].currentStock || "0");
            const nextStock = Math.max(0, curStock - v.qty);
            await db
              .update(inventoryItems)
              .set({
                currentStock: nextStock.toString(),
                lastUpdated: new Date(),
              })
              .where(eq(inventoryItems.id, v.dbItem.id));
          }

          await db.insert(stockMovements).values({
            itemId: v.dbItem.id,
            type: "SALE",
            quantity: (-v.qty).toString(),
            date: transactionDate,
            reason: `POS Sale ${ticketNumber}`,
          });
        }
      }

      res.json({
        success: true,
        transactionId,
        ticketNumber,
        kitchenStatus: hasMeals ? "PENDING" : "COMPLETED",
      });
    } catch (error: any) {
      console.error(error);
      res.status(500).json({ error: "Checkout failed" });
    }
  });

  // --- KITCHEN DISPLAY SYSTEM (KDS) API ---
  app.get("/api/kds/tickets", requireAuth, async (req: AuthRequest, res) => {
    try {
      const includeCompleted = req.query.includeCompleted === "true";
      const requestedDate =
        typeof req.query.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
          ? req.query.date
          : new Date().toISOString().split("T")[0];

      const allTxs = await db
        .select({
          id: posTransactions.id,
          ticketNumber: posTransactions.ticketNumber,
          orderType: posTransactions.orderType,
          kitchenStatus: posTransactions.kitchenStatus,
          cookingNotes: posTransactions.cookingNotes,
          date: posTransactions.date,
          status: posTransactions.status,
          cashierName: users.name,
        })
        .from(posTransactions)
        .leftJoin(users, eq(posTransactions.cashierId, users.id))
        .where(ne(posTransactions.status, "VOIDED"))
        .orderBy(desc(posTransactions.date))
        .limit(250);

      const eligibleTxs = allTxs.filter((tx) => {
        if (tx.kitchenStatus !== "COMPLETED") return true;
        if (!includeCompleted) return false;
        const txDateObj = tx.date ? new Date(tx.date) : new Date();
        const txIsoDay = txDateObj.toISOString().split("T")[0];
        const reqDateObj = new Date(`${requestedDate}T12:00:00Z`);
        const diffHours = Math.abs(txDateObj.getTime() - reqDateObj.getTime()) / (1000 * 60 * 60);
        return txIsoDay === requestedDate || diffHours <= 36;
      });

      const txIds = eligibleTxs.map((t) => t.id);
      const itemsByTxId = new Map<number, any[]>();

      if (txIds.length > 0) {
        const allRawItems = await db
          .select({
            id: posTransactionItems.id,
            transactionId: posTransactionItems.transactionId,
            itemId: posTransactionItems.itemId,
            itemName: posTransactionItems.itemName,
            itemCategory: posTransactionItems.itemCategory,
            addons: posTransactionItems.addons,
            cookingNotes: posTransactionItems.cookingNotes,
            quantity: posTransactionItems.quantity,
            invName: inventoryItems.name,
            invCategory: inventoryItems.category,
            invSubCategory: inventoryItems.subCategory,
          })
          .from(posTransactionItems)
          .leftJoin(
            inventoryItems,
            eq(posTransactionItems.itemId, inventoryItems.id),
          )
          .where(inArray(posTransactionItems.transactionId, txIds));

        for (const ri of allRawItems) {
          const category = (ri.itemCategory || ri.invCategory || "MEAL").toUpperCase();
          if (category !== "MEAL") continue;
          const list = itemsByTxId.get(ri.transactionId) || [];
          list.push({
            id: ri.id,
            itemId: ri.itemId,
            name: ri.itemName || ri.invName || "Meal Item",
            category,
            subCategory: ri.invSubCategory || "",
            addons: ri.addons || "",
            cookingNotes: ri.cookingNotes || "",
            quantity: parseFloat(ri.quantity || "1"),
          });
          itemsByTxId.set(ri.transactionId, list);
        }
      }

      const tickets = [];
      for (const tx of eligibleTxs) {
        const mealItems = itemsByTxId.get(tx.id);
        if (mealItems && mealItems.length > 0) {
          tickets.push({
            ...tx,
            ticketNumber: tx.ticketNumber || `#ORD-${1000 + tx.id}`,
            items: mealItems,
          });
        }
      }

      res.json(tickets);
    } catch (error: any) {
      console.error("KDS error:", error);
      res.status(500).json({ error: "Failed to load kitchen tickets" });
    }
  });

  app.patch(
    "/api/kds/tickets/:id/status",
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        const txId = parseInt(req.params.id);
        const { kitchenStatus } = req.body;
        if (
          !["PENDING", "IN_PREPARATION", "READY", "COMPLETED"].includes(
            kitchenStatus,
          )
        ) {
          return res.status(400).json({ error: "Invalid kitchen status" });
        }

        await db
          .update(posTransactions)
          .set({ kitchenStatus })
          .where(eq(posTransactions.id, txId));

        res.json({ success: true, kitchenStatus });
      } catch (e: any) {
        console.error(e);
        res.status(500).json({ error: "Failed to update kitchen ticket" });
      }
    },
  );

  // --- POS TRANSACTIONS & VOID API ---
  app.get(
    "/api/pos/transactions",
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        const { startDate, endDate } = req.query;
        const allTxs = await db
          .select({
            id: posTransactions.id,
            ticketNumber: posTransactions.ticketNumber,
            orderType: posTransactions.orderType,
            kitchenStatus: posTransactions.kitchenStatus,
            cookingNotes: posTransactions.cookingNotes,
            subtotalAmount: posTransactions.subtotalAmount,
            taxAmount: posTransactions.taxAmount,
            totalAmount: posTransactions.totalAmount,
            currency: posTransactions.currency,
            exchangeRate: posTransactions.exchangeRate,
            paymentMethod: posTransactions.paymentMethod,
            amountPaid: posTransactions.amountPaid,
            changeAmount: posTransactions.changeAmount,
            date: posTransactions.date,
            status: posTransactions.status,
            cashierId: posTransactions.cashierId,
            cashierName: users.name,
          })
          .from(posTransactions)
          .leftJoin(users, eq(posTransactions.cashierId, users.id))
          .where(ne(posTransactions.status, "VOIDED"))
          .orderBy(desc(posTransactions.date));

        let filtered = allTxs;
        if (startDate && endDate) {
          const s = new Date(startDate as string);
          s.setHours(0, 0, 0, 0);
          const e = new Date(endDate as string);
          e.setHours(23, 59, 59, 999);
          filtered = allTxs.filter((t) => {
            const d = new Date(t.date);
            return d >= s && d <= e;
          });
        }

        const txIds = filtered.map((t) => t.id);
        const itemsByTxId = new Map<number, any[]>();
        if (txIds.length > 0) {
          const allItems = await db
            .select({
              id: posTransactionItems.id,
              transactionId: posTransactionItems.transactionId,
              itemId: posTransactionItems.itemId,
              quantity: posTransactionItems.quantity,
              unitPrice: posTransactionItems.unitPrice,
              cogsAtSale: posTransactionItems.cogsAtSale,
              addons: posTransactionItems.addons,
              cookingNotes: posTransactionItems.cookingNotes,
              itemName: posTransactionItems.itemName,
              itemCategory: posTransactionItems.itemCategory,
              name: inventoryItems.name,
              category: inventoryItems.category,
              unit: inventoryItems.unit,
            })
            .from(posTransactionItems)
            .leftJoin(
              inventoryItems,
              eq(posTransactionItems.itemId, inventoryItems.id),
            )
            .where(inArray(posTransactionItems.transactionId, txIds));

          for (const i of allItems) {
            const list = itemsByTxId.get(i.transactionId) || [];
            list.push({
              ...i,
              name: i.itemName || i.name || "Item",
              itemName: i.itemName || i.name || "Item",
              category: i.itemCategory || i.category || "MEAL",
              itemCategory: i.itemCategory || i.category || "MEAL",
              quantity: parseFloat(i.quantity || "1"),
              unitPrice: parseFloat(i.unitPrice || "0"),
              totalCost:
                parseFloat(i.quantity || "1") * parseFloat(i.unitPrice || "0"),
            });
            itemsByTxId.set(i.transactionId, list);
          }
        }

        const results = filtered.map((tx) => ({
          ...tx,
          timestamp: tx.date,
          totalAmount: parseFloat(tx.totalAmount || "0"),
          subtotalAmount: parseFloat(tx.subtotalAmount || tx.totalAmount || "0"),
          taxAmount: parseFloat(tx.taxAmount || "0"),
          amountPaid: parseFloat(tx.amountPaid || tx.totalAmount || "0"),
          changeAmount: parseFloat(tx.changeAmount || "0"),
          ticketNumber: tx.ticketNumber || `#ORD-${1000 + tx.id}`,
          items: itemsByTxId.get(tx.id) || [],
        }));
        res.json(results);
      } catch (error) {
        console.error(error);
        res.status(500).json({ error: "Failed to fetch transactions" });
      }
    },
  );

  // Alias /api/pos/sales -> /api/pos/transactions (batched single item query)
  app.get("/api/pos/sales", requireAuth, async (req: AuthRequest, res) => {
    try {
      const allTxs = await db
        .select({
          id: posTransactions.id,
          ticketNumber: posTransactions.ticketNumber,
          orderType: posTransactions.orderType,
          kitchenStatus: posTransactions.kitchenStatus,
          cookingNotes: posTransactions.cookingNotes,
          subtotalAmount: posTransactions.subtotalAmount,
          taxAmount: posTransactions.taxAmount,
          totalAmount: posTransactions.totalAmount,
          paymentMethod: posTransactions.paymentMethod,
          amountPaid: posTransactions.amountPaid,
          changeAmount: posTransactions.changeAmount,
          date: posTransactions.date,
          status: posTransactions.status,
          cashierName: users.name,
        })
        .from(posTransactions)
        .leftJoin(users, eq(posTransactions.cashierId, users.id))
        .where(ne(posTransactions.status, "VOIDED"))
        .orderBy(desc(posTransactions.date))
        .limit(100);

      const txIds = allTxs.map((t) => t.id);
      const itemsByTxId = new Map<number, any[]>();
      if (txIds.length > 0) {
        const allItems = await db
          .select({
            id: posTransactionItems.id,
            transactionId: posTransactionItems.transactionId,
            itemId: posTransactionItems.itemId,
            quantity: posTransactionItems.quantity,
            unitPrice: posTransactionItems.unitPrice,
            addons: posTransactionItems.addons,
            cookingNotes: posTransactionItems.cookingNotes,
            itemName: posTransactionItems.itemName,
            itemCategory: posTransactionItems.itemCategory,
            name: inventoryItems.name,
            category: inventoryItems.category,
          })
          .from(posTransactionItems)
          .leftJoin(
            inventoryItems,
            eq(posTransactionItems.itemId, inventoryItems.id),
          )
          .where(inArray(posTransactionItems.transactionId, txIds));

        for (const i of allItems) {
          const list = itemsByTxId.get(i.transactionId) || [];
          list.push({
            ...i,
            name: i.itemName || i.name || "Item",
            itemName: i.itemName || i.name || "Item",
            category: i.itemCategory || i.category || "MEAL",
            itemCategory: i.itemCategory || i.category || "MEAL",
            quantity: parseFloat(i.quantity || "1"),
            unitPrice: parseFloat(i.unitPrice || "0"),
            totalCost:
              parseFloat(i.quantity || "1") * parseFloat(i.unitPrice || "0"),
          });
          itemsByTxId.set(i.transactionId, list);
        }
      }

      const results = allTxs.map((tx) => ({
        ...tx,
        timestamp: tx.date,
        totalAmount: parseFloat(tx.totalAmount || "0"),
        subtotalAmount: parseFloat(tx.subtotalAmount || tx.totalAmount || "0"),
        taxAmount: parseFloat(tx.taxAmount || "0"),
        amountPaid: parseFloat(tx.amountPaid || tx.totalAmount || "0"),
        changeAmount: parseFloat(tx.changeAmount || "0"),
        ticketNumber: tx.ticketNumber || `#ORD-${1000 + tx.id}`,
        items: itemsByTxId.get(tx.id) || [],
      }));
      res.json(results);
    } catch (e) {
      res.status(500).json({ error: "Failed to fetch sales" });
    }
  });

  app.get(
    "/api/voided-receipts",
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        if (req.dbUser.role !== "ADMIN" && req.dbUser.role !== "SUPER_ADMIN") {
          return res.status(403).json({ error: "Unauthorized" });
        }
        const txs = await db
          .select()
          .from(posTransactions)
          .where(eq(posTransactions.status, "VOIDED"))
          .orderBy(desc(posTransactions.date));

        const results = [];
        for (const tx of txs) {
          const items = await db
            .select({
              id: posTransactionItems.id,
              itemId: posTransactionItems.itemId,
              quantity: posTransactionItems.quantity,
              unitPrice: posTransactionItems.unitPrice,
              name: inventoryItems.name,
              unit: inventoryItems.unit,
            })
            .from(posTransactionItems)
            .leftJoin(
              inventoryItems,
              eq(posTransactionItems.itemId, inventoryItems.id),
            )
            .where(eq(posTransactionItems.transactionId, tx.id));

          results.push({
            ...tx,
            ticketNumber: tx.ticketNumber || `#ORD-${1000 + tx.id}`,
            items,
          });
        }
        res.json(results);
      } catch (error) {
        console.error(error);
        res.status(500).json({ error: "Failed to fetch voided transactions" });
      }
    },
  );

  const handleVoidTransaction = async (req: AuthRequest, res: any) => {
    try {
      if (!["SUPER_ADMIN", "ADMIN"].includes(req.dbUser.role)) {
        return res.status(403).json({ error: "Only Managers or Super Admin can void orders" });
      }

      const transactionId = parseInt(req.params.id, 10);
      if (Number.isNaN(transactionId) || transactionId <= 0) {
        return res.status(400).json({ error: "Invalid order ID" });
      }

      const existing = await db
        .select()
        .from(posTransactions)
        .where(eq(posTransactions.id, transactionId))
        .limit(1);

      if (existing.length === 0) {
        return res.status(404).json({ error: "Order not found" });
      }

      if (existing[0].status === "VOIDED") {
        return res.status(400).json({ error: "Order has already been voided" });
      }

      const ticketLabel = existing[0].ticketNumber || `#ORD-${1000 + transactionId}`;
      const items = await db
        .select()
        .from(posTransactionItems)
        .where(eq(posTransactionItems.transactionId, transactionId));

      for (const item of items) {
        const inv = await db
          .select()
          .from(inventoryItems)
          .where(eq(inventoryItems.id, item.itemId))
          .limit(1);
        if (inv.length > 0 && (inv[0].category === "DRINK" || inv[0].category === "SNACK")) {
          const cur = parseFloat(inv[0].currentStock || "0");
          const next = cur + parseFloat(item.quantity || "0");
          await db
            .update(inventoryItems)
            .set({ currentStock: next.toString() })
            .where(eq(inventoryItems.id, item.itemId));

          await db.insert(stockMovements).values({
            itemId: item.itemId,
            type: "IN",
            quantity: item.quantity,
            reason: `Voided POS Order ${ticketLabel}`,
          });
        }
      }

      await db
        .update(posTransactions)
        .set({
          status: "VOIDED",
          kitchenStatus: "COMPLETED",
          voidedBy: req.dbUser.name,
          voidedAt: new Date(),
        })
        .where(eq(posTransactions.id, transactionId));

      await db.insert(activityLogs).values({
        userId: req.dbUser.id,
        userName: req.dbUser.name,
        action: "VOID_TRANSACTION",
        details: `Voided Order ${ticketLabel}`,
      });

      res.json({ success: true });
    } catch (error) {
      console.error(error);
      res.status(500).json({ error: "Failed to void transaction" });
    }
  };

  app.delete("/api/pos/transactions/:id", requireAuth, handleVoidTransaction);

  // Alias DELETE /api/pos/sales/:id -> void transaction
  app.delete("/api/pos/sales/:id", requireAuth, handleVoidTransaction);

  // --- FINANCIAL REPORT & ANALYTICS HELPER (Parallelized + Reusable Snapshot) ---
  async function fetchRawAnalyticsDataset() {
    const [allPosTxns, allPosItems, allExpenses, allInv] = await Promise.all([
      db
        .select({
          id: posTransactions.id,
          ticketNumber: posTransactions.ticketNumber,
          orderType: posTransactions.orderType,
          kitchenStatus: posTransactions.kitchenStatus,
          subtotalAmount: posTransactions.subtotalAmount,
          taxAmount: posTransactions.taxAmount,
          totalAmount: posTransactions.totalAmount,
          currency: posTransactions.currency,
          exchangeRate: posTransactions.exchangeRate,
          paymentMethod: posTransactions.paymentMethod,
          amountPaid: posTransactions.amountPaid,
          changeAmount: posTransactions.changeAmount,
          date: posTransactions.date,
          status: posTransactions.status,
          cashierId: posTransactions.cashierId,
          cashierName: users.name,
        })
        .from(posTransactions)
        .leftJoin(users, eq(posTransactions.cashierId, users.id))
        .where(ne(posTransactions.status, "VOIDED"))
        .orderBy(desc(posTransactions.date)),
      db
        .select({
          id: posTransactionItems.id,
          transactionId: posTransactionItems.transactionId,
          itemId: posTransactionItems.itemId,
          itemName: posTransactionItems.itemName,
          itemCategory: posTransactionItems.itemCategory,
          addons: posTransactionItems.addons,
          quantity: posTransactionItems.quantity,
          unitPrice: posTransactionItems.unitPrice,
          cogsAtSale: posTransactionItems.cogsAtSale,
          invName: inventoryItems.name,
          invCategory: inventoryItems.category,
        })
        .from(posTransactionItems)
        .leftJoin(
          inventoryItems,
          eq(posTransactionItems.itemId, inventoryItems.id),
        ),
      db.select().from(expenses).orderBy(desc(expenses.date)),
      db.select().from(inventoryItems),
    ]);
    return { allPosTxns, allPosItems, allExpenses, allInv };
  }

  async function buildAnalyticsAndFinancials(
    filterStart: Date | null,
    filterEnd: Date | null,
    preloaded?: Awaited<ReturnType<typeof fetchRawAnalyticsDataset>>,
  ) {
    const { allPosTxns, allPosItems, allExpenses, allInv } =
      preloaded ?? (await fetchRawAnalyticsDataset());

    const activeTxns = allPosTxns.filter((tx) => {
      const d = new Date(tx.date);
      if (filterStart && d < filterStart) return false;
      if (filterEnd && d > filterEnd) return false;
      return true;
    });

    const activeTxnMap = new Map(activeTxns.map((t) => [t.id, t]));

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

      const rate = parseFloat(parentTx.exchangeRate || "1") || 1;
      const qty = parseFloat(item.quantity || "0");
      const rawUnitPrice = parseFloat(item.unitPrice || "0");
      // unitPrice is stored in base USD
      const lineRevenueUSD = qty * rawUnitPrice;
      const cogs = parseFloat(item.cogsAtSale || "0");
      const cat = (
        item.itemCategory ||
        item.invCategory ||
        "MEAL"
      ).toUpperCase();
      const name = item.itemName || item.invName || "Menu Item";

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

      if (!itemsByTxId[item.transactionId]) {
        itemsByTxId[item.transactionId] = [];
      }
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

    // Filter expenses within period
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
      } else if (exp.category === "DRINK_RESTOCK" || exp.category === "SNACK_RESTOCK") {
        drinkRestockExpensesTotal += amt;
      } else {
        operationalOverheadTotal += amt;
      }
    });

    // Live Net Margin Calculation per prompt Section 5:
    // Net Profit = POS Gross Sales Revenue - (Ingredient Purchases + Direct Drink/Snack COGS)
    const netProfitPrimary =
      grossSalesRevenue - (ingredientPurchasesTotal + directDrinkCOGS);
    const netProfitAfterOverhead =
      netProfitPrimary - operationalOverheadTotal;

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

  app.get(
    "/api/financial/report",
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        if (!["SUPER_ADMIN", "ADMIN"].includes(req.dbUser.role)) {
          return res.status(403).json({ error: "Forbidden" });
        }
        const startParam = req.query.startDate as string;
        const endParam = req.query.endDate as string;
        const monthParam = req.query.month as string;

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
          const year = parseInt(yearStr);
          const monthNum = parseInt(monthStr);
          filterStart = new Date(year, monthNum - 1, 1, 0, 0, 0, 0);
          filterEnd = new Date(year, monthNum, 0, 23, 59, 59, 999);
        }

        const data = await buildAnalyticsAndFinancials(filterStart, filterEnd);
        res.json({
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
      } catch (e: any) {
        console.error(e);
        res.status(500).json({ error: "Failed to generate financial report" });
      }
    },
  );

  const parseLocalDayBounds = (dateStr: string): { start: Date; end: Date } | null => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
    if (!match) return null;
    const year = parseInt(match[1], 10);
    const month = parseInt(match[2], 10) - 1;
    const day = parseInt(match[3], 10);
    return {
      start: new Date(year, month, day, 0, 0, 0, 0),
      end: new Date(year, month, day, 23, 59, 59, 999),
    };
  };

  interface TillShiftRecord {
    date: string;
    openingFloat: number;
    openingFloatSetBy?: string | null;
    openingFloatSetAt?: string | null;
    closingCount: number | null;
    closingCountedBy?: string | null;
    closingCountedAt?: string | null;
    notes?: string;
    updatedAt: string;
  }

  const getTillShiftKey = (dateStr: string) => `till_shift_${dateStr}`;

  const loadTillShiftRecord = async (dateStr: string): Promise<TillShiftRecord | null> => {
    try {
      const rows = await db
        .select()
        .from(settings)
        .where(eq(settings.key, getTillShiftKey(dateStr)))
        .limit(1);
      if (rows.length === 0) return null;
      const parsed = JSON.parse(rows[0].value);
      if (!parsed || typeof parsed !== "object") return null;
      return {
        date: dateStr,
        openingFloat: Math.max(0, Number(parsed.openingFloat) || 0),
        openingFloatSetBy: parsed.openingFloatSetBy || null,
        openingFloatSetAt: parsed.openingFloatSetAt || null,
        closingCount:
          parsed.closingCount !== null &&
          parsed.closingCount !== undefined &&
          Number.isFinite(Number(parsed.closingCount))
            ? Math.max(0, Number(parsed.closingCount))
            : null,
        closingCountedBy: parsed.closingCountedBy || null,
        closingCountedAt: parsed.closingCountedAt || null,
        notes: typeof parsed.notes === "string" ? parsed.notes : "",
        updatedAt: parsed.updatedAt || new Date().toISOString(),
      };
    } catch {
      return null;
    }
  };

  const computeDailyCashMetrics = async (dateStr: string) => {
    const now = new Date();
    const defaultDateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const bounds = parseLocalDayBounds(dateStr) || parseLocalDayBounds(defaultDateStr)!;

    const dayTxs = await db
      .select({
        id: posTransactions.id,
        ticketNumber: posTransactions.ticketNumber,
        totalAmount: posTransactions.totalAmount,
        amountPaid: posTransactions.amountPaid,
        changeAmount: posTransactions.changeAmount,
        paymentMethod: posTransactions.paymentMethod,
        status: posTransactions.status,
        voidedBy: posTransactions.voidedBy,
        voidedAt: posTransactions.voidedAt,
        date: posTransactions.date,
      })
      .from(posTransactions)
      .where(
        and(
          gte(posTransactions.date, bounds.start),
          lte(posTransactions.date, bounds.end),
        ),
      )
      .orderBy(desc(posTransactions.date));

    let netRevenue = 0;
    let voidedAmount = 0;
    let completedCount = 0;
    let voidCount = 0;
    let cashOrdersCount = 0;
    let cashTenderedTotal = 0;
    let cashChangeTotal = 0;
    const paymentBreakdown = { cash: 0, card: 0, ecocash: 0 };
    const voidedOrders: {
      id: number;
      ticketNumber: string;
      totalAmount: number;
      voidedBy: string;
      voidedAt: string | null;
    }[] = [];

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
          voidedAt: tx.voidedAt ? new Date(tx.voidedAt).toISOString() : null,
        });
      } else {
        completedCount += 1;
        netRevenue += amt;
        const pm = (tx.paymentMethod || "CASH").toUpperCase();
        if (pm === "CARD") {
          paymentBreakdown.card += amt;
        } else if (pm === "ECOCASH" || pm === "MOBILE_MONEY") {
          paymentBreakdown.ecocash += amt;
        } else {
          paymentBreakdown.cash += amt;
          cashOrdersCount += 1;
          const paid = parseFloat(tx.amountPaid || tx.totalAmount || "0") || amt;
          const chg = Math.max(0, parseFloat(tx.changeAmount || "0") || 0);
          cashTenderedTotal += Math.max(amt, paid);
          cashChangeTotal += chg;
        }
      }
    }

    const tillShift = await loadTillShiftRecord(dateStr);
    const openingFloat = tillShift ? tillShift.openingFloat : 0;
    const expectedCashInDrawer = Number((openingFloat + paymentBreakdown.cash).toFixed(2));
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
  };

  app.get("/api/till/shift", requireAuth, async (req: AuthRequest, res) => {
    try {
      const now = new Date();
      const defaultDateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      const requestedDate =
        typeof req.query.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date.trim())
          ? req.query.date.trim()
          : defaultDateStr;

      const metrics = await computeDailyCashMetrics(requestedDate);
      res.json({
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
    } catch (error) {
      console.error("Get till shift error:", error);
      res.status(500).json({ error: "Failed to load shift till data" });
    }
  });

  app.post("/api/till/shift", requireAuth, async (req: AuthRequest, res) => {
    try {
      const now = new Date();
      const defaultDateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      const rawDate = typeof req.body?.date === "string" ? req.body.date.trim() : defaultDateStr;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
        return res.status(400).json({ error: "Valid shift date (YYYY-MM-DD) is required" });
      }

      const existing = await loadTillShiftRecord(rawDate);
      const actorName = req.dbUser?.name || req.dbUser?.email || "Staff";
      const nowIso = new Date().toISOString();

      let nextOpeningFloat = existing?.openingFloat ?? 0;
      let openingFloatSetBy = existing?.openingFloatSetBy ?? null;
      let openingFloatSetAt = existing?.openingFloatSetAt ?? null;

      if (req.body.openingFloat !== undefined && req.body.openingFloat !== "") {
        const parsedFloat = Number(req.body.openingFloat);
        if (!Number.isFinite(parsedFloat) || parsedFloat < 0) {
          return res.status(400).json({ error: "Opening float must be 0 or greater" });
        }
        nextOpeningFloat = Number(parsedFloat.toFixed(2));
        openingFloatSetBy = actorName;
        openingFloatSetAt = nowIso;
      }

      let nextClosingCount: number | null = existing?.closingCount ?? null;
      let closingCountedBy = existing?.closingCountedBy ?? null;
      let closingCountedAt = existing?.closingCountedAt ?? null;

      if (req.body.closingCount === null || req.body.closingCount === "") {
        if ("closingCount" in req.body) {
          nextClosingCount = null;
          closingCountedBy = null;
          closingCountedAt = null;
        }
      } else if (req.body.closingCount !== undefined) {
        const parsedCount = Number(req.body.closingCount);
        if (!Number.isFinite(parsedCount) || parsedCount < 0) {
          return res.status(400).json({ error: "Counted drawer cash must be 0 or greater" });
        }
        nextClosingCount = Number(parsedCount.toFixed(2));
        closingCountedBy = actorName;
        closingCountedAt = nowIso;
      }

      const nextNotes =
        typeof req.body.notes === "string"
          ? req.body.notes.trim().slice(0, 300)
          : existing?.notes || "";

      const record: TillShiftRecord = {
        date: rawDate,
        openingFloat: nextOpeningFloat,
        openingFloatSetBy,
        openingFloatSetAt,
        closingCount: nextClosingCount,
        closingCountedBy,
        closingCountedAt,
        notes: nextNotes,
        updatedAt: nowIso,
      };

      await db
        .insert(settings)
        .values({ key: getTillShiftKey(rawDate), value: JSON.stringify(record) })
        .onConflictDoUpdate({
          target: settings.key,
          set: { value: JSON.stringify(record), updatedAt: new Date() },
        });

      const metrics = await computeDailyCashMetrics(rawDate);

      if (req.dbUser?.id) {
        await db.insert(activityLogs).values({
          userId: req.dbUser.id,
          userName: actorName,
          action: "TILL_RECONCILIATION",
          details: `Shift ${rawDate}: Float $${nextOpeningFloat.toFixed(2)}, Expected $${metrics.expectedCashInDrawer.toFixed(2)}${nextClosingCount !== null ? `, Counted $${nextClosingCount.toFixed(2)}, Variance ${metrics.cashVariance !== null && metrics.cashVariance >= 0 ? "+" : ""}$${(metrics.cashVariance ?? 0).toFixed(2)}` : ""}`,
        });
      }

      res.json({
        date: rawDate,
        openingFloat: record.openingFloat,
        openingFloatSetBy: record.openingFloatSetBy,
        openingFloatSetAt: record.openingFloatSetAt,
        closingCount: record.closingCount,
        closingCountedBy: record.closingCountedBy,
        closingCountedAt: record.closingCountedAt,
        notes: record.notes,
        cashSales: Number(metrics.paymentBreakdown.cash.toFixed(2)),
        cashOrdersCount: metrics.cashOrdersCount,
        cashTenderedTotal: metrics.cashTenderedTotal,
        cashChangeTotal: metrics.cashChangeTotal,
        expectedCashInDrawer: metrics.expectedCashInDrawer,
        variance: metrics.cashVariance,
        hasRecord: true,
      });
    } catch (error) {
      console.error("Save till shift error:", error);
      res.status(500).json({ error: "Failed to save shift till reconciliation" });
    }
  });

  app.get("/api/eod/summary", requireAuth, async (req: AuthRequest, res) => {
    try {
      const now = new Date();
      const defaultDateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      const requestedDate =
        typeof req.query.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date.trim())
          ? req.query.date.trim()
          : defaultDateStr;

      const metrics = await computeDailyCashMetrics(requestedDate);
      const totalSales = Number((metrics.netRevenue + metrics.voidedAmount).toFixed(2));
      res.json({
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
        source: "server",
      });
    } catch (error) {
      console.error("EOD summary error:", error);
      res.status(500).json({ error: "Failed to calculate End of Day summary" });
    }
  });

  app.get("/api/analytics", requireAuth, async (req: AuthRequest, res) => {
    try {
      if (!["SUPER_ADMIN", "ADMIN"].includes(req.dbUser.role)) {
        return res.status(403).json({ error: "Forbidden" });
      }
      const { startDate, endDate } = req.query;
      let filterStart: Date | null = null;
      let filterEnd: Date | null = null;

      if (startDate && endDate) {
        const startBounds = parseLocalDayBounds(startDate as string);
        const endBounds = parseLocalDayBounds(endDate as string);
        if (startBounds && endBounds) {
          filterStart = startBounds.start;
          filterEnd = endBounds.end;
        } else {
          filterStart = new Date(startDate as string);
          filterStart.setHours(0, 0, 0, 0);
          filterEnd = new Date(endDate as string);
          filterEnd.setHours(23, 59, 59, 999);
        }
      }

      // Fetch raw tables ONCE in parallel and compute selected, 7-day, and 30-day slices in memory
      const rawDataset = await fetchRawAnalyticsDataset();
      const summary = await buildAnalyticsAndFinancials(filterStart, filterEnd, rawDataset);

      // Compute 7-day and 30-day moving average projections from all historical transactions
      const now = new Date();
      const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

      const last7Summary = await buildAnalyticsAndFinancials(sevenDaysAgo, now, rawDataset);
      const last30Summary = await buildAnalyticsAndFinancials(
        thirtyDaysAgo,
        now,
        rawDataset,
      );

      // Daily averages based on active days or window length
      const avgDaily7 =
        last7Summary.grossSalesRevenue > 0
          ? last7Summary.grossSalesRevenue / 7
          : summary.grossSalesRevenue;
      const avgDaily30 =
        last30Summary.grossSalesRevenue > 0
          ? last30Summary.grossSalesRevenue / 30
          : summary.grossSalesRevenue;

      const projected7DayRevenue = avgDaily7 * 7;
      const projected30DayRevenue = avgDaily30 * 30;

      const dailyIngredientBurnRate =
        last30Summary.ingredientPurchasesTotal > 0
          ? last30Summary.ingredientPurchasesTotal / 30
          : summary.ingredientPurchasesTotal / 7;

      const currentBurnRateRatio =
        summary.grossSalesRevenue > 0
          ? (summary.ingredientPurchasesTotal + summary.directDrinkCOGS) /
            summary.grossSalesRevenue
          : 0.42; // 42% baseline food & drink cost ratio
      const projectedMarginPercent = Math.max(
        0,
        Math.min(100, (1 - currentBurnRateRatio) * 100),
      );

      // Group sales by day for BarChart
      const dayMap: Record<string, { day: string; total: number; ordersCount: number }> = {};
      for (const tx of summary.posTransactionsList) {
        const dayKey = new Date(tx.date).toISOString().split("T")[0];
        if (!dayMap[dayKey]) {
          dayMap[dayKey] = { day: dayKey, total: 0, ordersCount: 0 };
        }
        dayMap[dayKey].total += parseFloat(tx.totalAmount || "0");
        dayMap[dayKey].ordersCount += 1;
      }
      const salesByDay = Object.values(dayMap).sort((a, b) =>
        a.day.localeCompare(b.day)
      );

      const topMeals = summary.topSellingItems.filter(
        (i) => i.category === "MEAL"
      );
      const topDrinks = summary.topSellingItems.filter(
        (i) => i.category === "DRINK" || i.category === "SNACK"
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

      res.json({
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
    } catch (error) {
      console.error(error);
      res.status(500).json({ error: "Failed to fetch analytics" });
    }
  });

  // --- CUSTOMER RECEIPT QR PORTAL API (Public Order Status Lookup & Feedback) ---
  app.get("/api/portal/order", async (req, res) => {
    try {
      const rawTicket = ((req.query.ticket as string) || "").trim().toUpperCase();
      const txIdParam = req.query.tx ? parseInt(req.query.tx as string, 10) : null;

      // Require an explicit ticket number or transaction ID — never enumerate unrelated orders
      if (!rawTicket && (!txIdParam || Number.isNaN(txIdParam) || txIdParam <= 0)) {
        return res.json({ order: null });
      }

      const allTxs = await db
        .select({
          id: posTransactions.id,
          ticketNumber: posTransactions.ticketNumber,
          orderType: posTransactions.orderType,
          kitchenStatus: posTransactions.kitchenStatus,
          date: posTransactions.date,
          status: posTransactions.status,
        })
        .from(posTransactions)
        .where(ne(posTransactions.status, "VOIDED"))
        .orderBy(desc(posTransactions.date))
        .limit(100);

      let targetTx = null;
      if (txIdParam && !Number.isNaN(txIdParam) && txIdParam > 0) {
        targetTx = allTxs.find((t) => t.id === txIdParam) || null;
      }
      if (!targetTx && rawTicket) {
        const normalizedSearch = rawTicket.startsWith("#")
          ? rawTicket
          : rawTicket.startsWith("ORD-")
            ? `#${rawTicket}`
            : `#ORD-${rawTicket.replace(/[^0-9]/g, "")}`;
        targetTx =
          allTxs.find(
            (t) =>
              (t.ticketNumber || `#ORD-${1000 + t.id}`).toUpperCase() ===
                rawTicket ||
              (t.ticketNumber || `#ORD-${1000 + t.id}`).toUpperCase() ===
                normalizedSearch,
          ) || null;
      }

      if (!targetTx) {
        return res.json({ order: null });
      }

      const items = await db
        .select({
          id: posTransactionItems.id,
          quantity: posTransactionItems.quantity,
          itemName: posTransactionItems.itemName,
          name: inventoryItems.name,
        })
        .from(posTransactionItems)
        .leftJoin(
          inventoryItems,
          eq(posTransactionItems.itemId, inventoryItems.id),
        )
        .where(eq(posTransactionItems.transactionId, targetTx.id));

      const normalizedTicket = targetTx.ticketNumber || `#ORD-${1000 + targetTx.id}`;
      // Return only non-PII feedback fields on the public QR lookup (never expose customerPhone)
      const existingFeedback = await db
        .select({
          id: customerFeedback.id,
          customerName: customerFeedback.customerName,
          overallRating: customerFeedback.overallRating,
          foodQualityRating: customerFeedback.foodQualityRating,
          serviceSpeedRating: customerFeedback.serviceSpeedRating,
          comment: customerFeedback.comment,
          createdAt: customerFeedback.createdAt,
        })
        .from(customerFeedback)
        .where(eq(customerFeedback.ticketNumber, normalizedTicket))
        .orderBy(desc(customerFeedback.createdAt));

      res.json({
        order: {
          id: targetTx.id,
          ticketNumber: normalizedTicket,
          orderType: targetTx.orderType,
          kitchenStatus: targetTx.kitchenStatus,
          timestamp: targetTx.date,
          items: items.map((i) => ({
            id: i.id,
            name: i.itemName || i.name || "Item",
            quantity: parseFloat(i.quantity || "1"),
          })),
          feedback: existingFeedback,
        },
      });
    } catch (e: any) {
      console.error("Portal order error:", e);
      res.status(500).json({ error: "Failed to load customer portal order" });
    }
  });

  app.post("/api/portal/feedback", async (req, res) => {
    try {
      const {
        transactionId,
        ticketNumber,
        customerName,
        customerPhone,
        foodQualityRating,
        serviceSpeedRating,
        comment,
      } = req.body;

      if (!ticketNumber || !String(ticketNumber).trim()) {
        return res.status(400).json({ error: "Ticket number is required" });
      }

      const safeFood = Math.min(5, Math.max(1, parseInt(String(foodQualityRating), 10) || 5));
      const safeSpeed = Math.min(5, Math.max(1, parseInt(String(serviceSpeedRating), 10) || 5));
      const exactAverage = Number(((safeFood + safeSpeed) / 2).toFixed(1));
      // overall_rating column is integer in DB; store rounded average and return exact averageRating
      const storedOverall = Math.min(5, Math.max(1, Math.round(exactAverage)));
      const parsedTxId = transactionId ? parseInt(String(transactionId), 10) : null;

      const [saved] = await db
        .insert(customerFeedback)
        .values({
          transactionId: parsedTxId && !Number.isNaN(parsedTxId) && parsedTxId > 0 ? parsedTxId : null,
          ticketNumber: String(ticketNumber).trim().toUpperCase().slice(0, 40),
          customerName: String(customerName || "Valued Guest").trim().slice(0, 100),
          customerPhone: String(customerPhone || "").trim().slice(0, 30),
          overallRating: storedOverall,
          foodQualityRating: safeFood,
          serviceSpeedRating: safeSpeed,
          comment: String(comment || "").trim().slice(0, 1000),
        })
        .returning();

      res.json({
        success: true,
        feedback: {
          id: saved.id,
          ticketNumber: saved.ticketNumber,
          customerName: saved.customerName,
          overallRating: saved.overallRating,
          foodQualityRating: saved.foodQualityRating,
          serviceSpeedRating: saved.serviceSpeedRating,
          comment: saved.comment,
          createdAt: saved.createdAt,
          averageRating: exactAverage,
        },
      });
    } catch (e: any) {
      console.error("Portal feedback error:", e);
      res.status(500).json({ error: "Failed to submit feedback" });
    }
  });

  app.get("/api/portal/feedback", requireAuth, async (req: AuthRequest, res) => {
    try {
      if (!["SUPER_ADMIN", "ADMIN"].includes(req.dbUser.role)) {
        return res.status(403).json({ error: "Forbidden" });
      }
      const startDateParam = typeof req.query.startDate === "string" ? req.query.startDate.trim() : "";
      const endDateParam = typeof req.query.endDate === "string" ? req.query.endDate.trim() : "";

      const startBounds = startDateParam ? parseLocalDayBounds(startDateParam) : null;
      const endBounds = endDateParam ? parseLocalDayBounds(endDateParam) : null;

      let list;
      if (startBounds && endBounds) {
        list = await db
          .select()
          .from(customerFeedback)
          .where(
            and(
              gte(customerFeedback.createdAt, startBounds.start),
              lte(customerFeedback.createdAt, endBounds.end),
            ),
          )
          .orderBy(desc(customerFeedback.createdAt))
          .limit(300);
      } else if (startBounds) {
        list = await db
          .select()
          .from(customerFeedback)
          .where(gte(customerFeedback.createdAt, startBounds.start))
          .orderBy(desc(customerFeedback.createdAt))
          .limit(300);
      } else if (endBounds) {
        list = await db
          .select()
          .from(customerFeedback)
          .where(lte(customerFeedback.createdAt, endBounds.end))
          .orderBy(desc(customerFeedback.createdAt))
          .limit(300);
      } else {
        list = await db
          .select()
          .from(customerFeedback)
          .orderBy(desc(customerFeedback.createdAt))
          .limit(300);
      }

      res.json(
        list.map((fb) => {
          const food = fb.foodQualityRating || 0;
          const speed = fb.serviceSpeedRating || 0;
          const averageRating =
            food > 0 && speed > 0
              ? Number(((food + speed) / 2).toFixed(1))
              : Number((fb.overallRating || 0).toFixed(1));
          return {
            ...fb,
            averageRating,
          };
        }),
      );
    } catch (e) {
      console.error("Load feedback error:", e);
      res.status(500).json({ error: "Failed to load feedback" });
    }
  });

  app.delete(
    "/api/portal/feedback/:id",
    requireAuth,
    async (req: AuthRequest, res) => {
      try {
        if (!["SUPER_ADMIN", "ADMIN"].includes(req.dbUser.role)) {
          return res.status(403).json({ error: "Forbidden" });
        }
        const id = parseInt(req.params.id);
        if (isNaN(id)) return res.status(400).json({ error: "Invalid ID" });
        await db.delete(customerFeedback).where(eq(customerFeedback.id, id));
        res.json({ success: true });
      } catch (e) {
        res.status(500).json({ error: "Failed to delete feedback" });
      }
    }
  );

  app.get("/api/activity-logs", requireAuth, async (req: AuthRequest, res) => {
    try {
      if (!["SUPER_ADMIN", "ADMIN"].includes(req.dbUser.role))
        return res.status(403).json({ error: "Forbidden" });
      const logs = await db
        .select()
        .from(activityLogs)
        .orderBy(desc(activityLogs.createdAt))
        .limit(100);
      res.json(logs);
    } catch (e) {
      res.status(500).json({ error: "Failed" });
    }
  });

  // --- SYNC STATUS API ---
  app.get("/api/sync-status", requireAuth, async (req: AuthRequest, res) => {
    try {
      const statuses = await db.select().from(deviceSyncStatus);
      res.json(statuses);
    } catch (e: any) {
      res.status(500).json({ error: "Failed to fetch sync statuses" });
    }
  });

  app.post("/api/sync-status", requireAuth, async (req: AuthRequest, res) => {
    try {
      const { deviceId, branch, pendingSyncs } = req.body;
      const existing = await db
        .select()
        .from(deviceSyncStatus)
        .where(eq(deviceSyncStatus.deviceId, deviceId));

      if (existing.length > 0) {
        await db
          .update(deviceSyncStatus)
          .set({
            branch: branch || "MAIN",
            pendingSyncs: pendingSyncs || 0,
            lastSyncDate: new Date(),
          })
          .where(eq(deviceSyncStatus.deviceId, deviceId));
      } else {
        await db.insert(deviceSyncStatus).values({
          deviceId,
          branch: branch || "MAIN",
          pendingSyncs: pendingSyncs || 0,
          lastSyncDate: new Date(),
        });
      }

      res.json({ success: true });
    } catch (e: any) {
      res.status(500).json({ error: "Failed to update sync status" });
    }
  });

  // --- AUTOMATED DAILY CLOUD BACKUP API ---
  app.get("/api/backups", requireAuth, async (req: AuthRequest, res) => {
    try {
      if (!["SUPER_ADMIN", "ADMIN"].includes(req.dbUser.role)) {
        return res.status(403).json({ error: "Forbidden" });
      }
      const [config, backups] = await Promise.all([
        getCloudBackupConfig(),
        listCloudBackups(),
      ]);
      res.json({ config, backups });
    } catch (e) {
      console.error("Failed to list cloud backups:", e);
      res.status(500).json({ error: "Failed to fetch cloud backups" });
    }
  });

  app.post("/api/backups/run", requireAuth, async (req: AuthRequest, res) => {
    try {
      if (!["SUPER_ADMIN", "ADMIN"].includes(req.dbUser.role)) {
        return res.status(403).json({ error: "Forbidden" });
      }
      const backup = await runCloudDatabaseBackup("MANUAL", req.dbUser.name);
      await db.insert(activityLogs).values({
        userId: req.dbUser.id,
        userName: req.dbUser.name,
        action: "CLOUD_BACKUP_MANUAL",
        details: `Created cloud backup #${backup.id} (${backup.backupDate}, ${backup.sizeBytes} bytes)`,
      });
      res.json({ success: true, backup });
    } catch (e) {
      console.error("Manual cloud backup error:", e);
      res.status(500).json({ error: "Failed to run cloud backup" });
    }
  });

  app.post("/api/backups/config", requireAuth, async (req: AuthRequest, res) => {
    try {
      if (!["SUPER_ADMIN", "ADMIN"].includes(req.dbUser.role)) {
        return res.status(403).json({ error: "Forbidden" });
      }
      const enabled = Boolean(req.body?.autoBackupEnabled);
      await setAutoBackupEnabled(enabled);
      await db.insert(activityLogs).values({
        userId: req.dbUser.id,
        userName: req.dbUser.name,
        action: "CLOUD_BACKUP_CONFIG",
        details: `${enabled ? "Enabled" : "Disabled"} automated midnight cloud backups`,
      });
      const config = await getCloudBackupConfig();
      res.json({ success: true, config });
    } catch (e) {
      console.error("Failed to update cloud backup config:", e);
      res.status(500).json({ error: "Failed to update backup configuration" });
    }
  });

  app.get("/api/backups/:id/download", requireAuth, async (req: AuthRequest, res) => {
    try {
      if (!["SUPER_ADMIN", "ADMIN"].includes(req.dbUser.role)) {
        return res.status(403).json({ error: "Forbidden" });
      }
      const backupId = parseInt(req.params.id, 10);
      if (Number.isNaN(backupId) || backupId <= 0) {
        return res.status(400).json({ error: "Invalid backup ID" });
      }
      const backup = await getCloudBackupSnapshot(backupId);
      if (!backup) {
        return res.status(404).json({ error: "Backup not found" });
      }
      const safeDate = String(backup.backupDate).replace(/[^0-9-]/g, "");
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="kota-nation-cloud-backup-${safeDate}-id${backup.id}.json"`,
      );
      res.send(backup.snapshotData);
    } catch (e) {
      console.error("Failed to download cloud backup:", e);
      res.status(500).json({ error: "Failed to download backup" });
    }
  });

  app.post("/api/backups/:id/restore", requireAuth, async (req: AuthRequest, res) => {
    try {
      if (req.dbUser.role !== "SUPER_ADMIN") {
        return res
          .status(403)
          .json({ error: "Only Super Admin can restore database backups." });
      }
      const backupId = parseInt(req.params.id, 10);
      if (Number.isNaN(backupId) || backupId <= 0) {
        return res.status(400).json({ error: "Invalid backup ID" });
      }
      const result = await restoreFromCloudBackup(backupId, {
        id: req.dbUser.id,
        name: req.dbUser.name,
      });
      res.json({ success: true, restored: result });
    } catch (e: any) {
      console.error("Failed to restore cloud backup:", e);
      const safeErrors = new Set([
        "Backup snapshot not found",
        "Backup integrity check failed (checksum mismatch)",
        "Backup snapshot payload is invalid",
      ]);
      const clientMsg = safeErrors.has(e?.message)
        ? e.message
        : "Failed to restore backup";
      res.status(500).json({ error: clientMsg });
    }
  });

  app.delete("/api/backups/:id", requireAuth, async (req: AuthRequest, res) => {
    try {
      if (req.dbUser.role !== "SUPER_ADMIN") {
        return res
          .status(403)
          .json({ error: "Only Super Admin can delete cloud backups." });
      }
      const backupId = parseInt(req.params.id, 10);
      if (Number.isNaN(backupId) || backupId <= 0) {
        return res.status(400).json({ error: "Invalid backup ID" });
      }
      await db.delete(cloudBackups).where(eq(cloudBackups.id, backupId));
      res.json({ success: true });
    } catch (e) {
      console.error("Failed to delete cloud backup:", e);
      res.status(500).json({ error: "Failed to delete backup" });
    }
  });

  // --- SUPER ADMIN ONLY: WIPE DATABASE & RESTART SYSTEM ---
  app.post("/api/system/wipe-database", requireAuth, async (req: AuthRequest, res) => {
    try {
      if (req.dbUser.role !== "SUPER_ADMIN") {
        return res
          .status(403)
          .json({ error: "Strictly restricted to Super Admin." });
      }

      const { confirmation, password, reseedDefaults } = req.body || {};
      if (String(confirmation || "").trim().toUpperCase() !== "WIPE DATABASE") {
        return res.status(400).json({
          error: 'Please type "WIPE DATABASE" to confirm this destructive action.',
        });
      }

      if (!password || typeof password !== "string") {
        return res.status(400).json({
          error: "Super Admin password is required to authorize a database wipe.",
        });
      }

      const paddedPwd = password.length < 6 ? password.padEnd(6, "0") : password;
      const passwordValid =
        (await bcrypt.compare(password, req.dbUser.passwordHash)) ||
        (paddedPwd !== password &&
          (await bcrypt.compare(paddedPwd, req.dbUser.passwordHash)));
      if (!passwordValid) {
        return res.status(401).json({ error: "Incorrect Super Admin password." });
      }

      // 1. Always capture a pre-wipe safety snapshot in the cloud backup vault first
      let safetyBackupId: number | null = null;
      try {
        const safetySnap = await runCloudDatabaseBackup(
          "PRE_WIPE",
          `${req.dbUser.name} (Pre-Wipe Safety)`,
        );
        safetyBackupId = safetySnap.id;
      } catch (snapErr) {
        console.warn("Pre-wipe safety snapshot warning:", snapErr);
      }

      // 2. Atomically wipe all operational tables while preserving Super Admin, license & cloud backups
      await db.transaction(async (tx) => {
        await tx.delete(customerFeedback);
        await tx.delete(posTransactionItems);
        await tx.delete(posTransactions);
        await tx.delete(stockMovements);
        await tx.delete(expenses);
        await tx.delete(balanceSheetEntries);
        await tx.delete(orders);
        await tx.delete(deviceSyncStatus);
        await tx.delete(activityLogs);
        await tx.delete(inventoryItems);
        await tx.delete(users).where(ne(users.role, "SUPER_ADMIN"));

        const tablesToResetSeq = [
          "inventory_items",
          "orders",
          "pos_transactions",
          "pos_transaction_items",
          "stock_movements",
          "expenses",
          "balance_sheet_entries",
          "customer_feedback",
          "device_sync_status",
        ];
        for (const tbl of tablesToResetSeq) {
          await tx.execute(
            sql.raw(
              `SELECT setval(pg_get_serial_sequence('${tbl}', 'id'), 1, false);`,
            ),
          );
        }

        await tx.insert(activityLogs).values({
          userId: req.dbUser.id,
          userName: req.dbUser.name,
          action: "SYSTEM_WIPE_DATABASE",
          details: `Full database wipe executed (${reseedDefaults ? "with starter re-seed" : "clean empty slate"}). Pre-wipe backup #${safetyBackupId ?? "N/A"}.`,
        });
      });

      invalidateAuthUserCache();
      defaultDataSeeded = false;

      // 3. Optionally re-seed starter menu, inventory & default staff accounts
      if (reseedDefaults === true) {
        await seedDefaultData(true);
      }

      res.json({
        success: true,
        safetyBackupId,
        reseeded: Boolean(reseedDefaults),
        message: reseedDefaults
          ? "Database wiped and restarted with clean starter menu and staff accounts."
          : "Database wiped cleanly. Your Super Admin account, license, and pre-wipe cloud backup were preserved.",
      });
    } catch (e) {
      console.error("Database wipe failed:", e);
      res.status(500).json({ error: "Failed to wipe database" });
    }
  });

  // Catch-all for API routes
  app.all("/api/*", (req, res) => {
    res.status(404).json({ error: "API route not found" });
  });

  // Global API error handler
  app.use("/api", (err: any, req: any, res: any, next: any) => {
    console.error("API Error:", err);
    res.status(500).json({ error: "Internal Server Error" });
  });

  const httpServer = http.createServer(app);

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    // HMR is disabled in this environment; intercept /@vite/client so Vite CSS & modules work
    // cleanly without attempting unreachable port-24678 HMR WebSocket connections.
    app.get("/@vite/client", (_req, res) => {
      res.setHeader("Content-Type", "application/javascript; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache");
      res.send(`
const sheetsMap = new Map();
if ("document" in globalThis) {
  document.querySelectorAll("style[data-vite-dev-id]").forEach((el) => {
    sheetsMap.set(el.getAttribute("data-vite-dev-id"), el);
  });
}
const cspNonce =
  "document" in globalThis
    ? document.querySelector("meta[property=csp-nonce]")?.nonce
    : undefined;
let lastInsertedStyle;

export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement("style");
    style.setAttribute("type", "text/css");
    style.setAttribute("data-vite-dev-id", id);
    style.textContent = content;
    if (cspNonce) style.setAttribute("nonce", cspNonce);
    if (!lastInsertedStyle) {
      document.head.appendChild(style);
      setTimeout(() => {
        lastInsertedStyle = undefined;
      }, 0);
    } else {
      lastInsertedStyle.insertAdjacentElement("afterend", style);
    }
    lastInsertedStyle = style;
  } else {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}

export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}

export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}

export function injectQuery(url, queryToInject) {
  if (url[0] !== "." && url[0] !== "/") return url;
  const pathname = url.replace(/[?#].*$/, "");
  const { search, hash } = new URL(url, "http://vite.dev");
  return \`\${pathname}?\${queryToInject}\${search ? "&" + search.slice(1) : ""}\${hash || ""}\`;
}

export class ErrorOverlay extends HTMLElement {}
`);
    });

    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(
      express.static(distPath, {
        maxAge: "7d",
        setHeaders: (res, filePath) => {
          if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
          } else if (filePath.endsWith(".html")) {
            res.setHeader("Cache-Control", "no-cache");
          }
        },
      }),
    );
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Kota Nation POS Server running on port ${PORT}`);
  });
}

startServer();
