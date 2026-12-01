import type { Request, Response, NextFunction } from "express";
import jwtpkg from "jsonwebtoken";
import { eq } from "drizzle-orm";
import { db } from "../db/index.ts";
import { settings } from "../db/schema.ts";
import { getUserById } from "../db/users.ts";
import { JWT_SECRET } from "../lib/jwtSecret.ts";

const jwt = "verify" in jwtpkg ? jwtpkg : (jwtpkg as any).default;

export interface AuthRequest extends Request {
  user?: any;
  dbUser?: any;
}

// Short-lived in-memory caches eliminate 2 redundant PostgreSQL round-trips per API request
// while keeping mutations immediately consistent via explicit invalidation hooks.
const AUTH_CACHE_TTL_MS = 15_000;
const userCache = new Map<number, { user: any; expiresAt: number }>();
let licenseCache: { expiryDate: string; expiresAt: number } | null = null;

export function invalidateAuthUserCache(userId?: number): void {
  if (typeof userId === "number") {
    userCache.delete(userId);
  } else {
    userCache.clear();
  }
}

export function invalidateLicenseCache(): void {
  licenseCache = null;
}

async function getCachedUser(userId: number) {
  const now = Date.now();
  const cached = userCache.get(userId);
  if (cached && cached.expiresAt > now) {
    return cached.user;
  }
  const fresh = await getUserById(userId);
  if (fresh) {
    userCache.set(userId, { user: fresh, expiresAt: now + AUTH_CACHE_TTL_MS });
  } else {
    userCache.delete(userId);
  }
  return fresh;
}

async function getCachedLicenseExpiry(): Promise<string> {
  const now = Date.now();
  if (licenseCache && licenseCache.expiresAt > now) {
    return licenseCache.expiryDate;
  }
  const licRows = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, "license_expiry_date"))
    .limit(1);
  const expiryDate = (licRows.length > 0 && licRows[0].value) || "2027-12-31";
  licenseCache = { expiryDate, expiresAt: now + AUTH_CACHE_TTL_MS };
  return expiryDate;
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    res.status(401).json({ error: "Unauthorized: Missing token" });
    return;
  }

  const token = authHeader.split("Bearer ")[1];
  if (!token || token === "null" || token === "undefined") {
    res.status(401).json({ error: "Unauthorized: Invalid token" });
    return;
  }

  try {
    const decodedToken = jwt.verify(token, JWT_SECRET) as any;
    req.user = decodedToken;

    let dbUser;
    try {
      dbUser = await getCachedUser(decodedToken.userId);
    } catch (dbError) {
      console.error("Database error during token verification:", dbError);
      res
        .status(503)
        .json({ error: "Service Unavailable: Database connection failed" });
      return;
    }

    if (!dbUser) {
      res.status(401).json({ error: "Unauthorized: User not found" });
      return;
    }

    // Enforce server-side license validity on all protected endpoints for non-SUPER_ADMIN users
    if (dbUser.role !== "SUPER_ADMIN") {
      try {
        const expiryDate = await getCachedLicenseExpiry();
        const now = new Date();
        const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
        if (todayStr > expiryDate) {
          res.status(403).json({
            error: "LICENSE_EXPIRED",
            message:
              "Your system license has expired. Please contact your Systems Administrator to extend the license.",
            expiryDate,
            serverNow: Date.now(),
          });
          return;
        }
      } catch {
        // If settings lookup fails transiently, allow through so DB doesn't false-lock
      }
    }

    req.dbUser = dbUser;
    next();
  } catch (error: any) {
    if (
      error.name !== "JsonWebTokenError" &&
      error.name !== "TokenExpiredError"
    ) {
      console.error("Error verifying JWT token:", error);
    }
    res.status(401).json({ error: "Unauthorized: Invalid token" });
    return;
  }
};
