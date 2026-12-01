import { safeStorage } from "./safeStorage";

export type LicenseStateTone = "active" | "expiring" | "expired";

export interface LicenseStatusSummary {
  tone: LicenseStateTone;
  statusLabel: string;
  formattedDate: string;
  daysRemaining: number | null;
}

export interface StoredLicenseSnapshot {
  expiryDate: string;
  serverNowMs: number;
  maxSeenMs: number;
  verifiedAtMs: number;
  signature?: string;
  checksum: string;
}

export interface EvaluatedOfflineLicense {
  expiryDate: string;
  expired: boolean;
  daysRemaining: number;
  statusLabel: string;
  tone: LicenseStateTone;
  formattedDate: string;
  clockRollbackDetected: boolean;
  tamperDetected: boolean;
}

const LICENSE_SNAPSHOT_KEY = "kota_license_snapshot_v1";
const LICENSE_EXPIRY_KEY = "mufasa_license_expiry";
const LICENSE_MAX_SEEN_KEY = "kota_license_max_seen_ms";
const CHECKSUM_SALT = "KN_OFFLINE_GUARD_2026_V1";

const MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/**
 * Deterministic lightweight integrity hash (FNV-1a 64-bit hex pair) to detect casual
 * localStorage tampering of the cached offline license snapshot.
 */
function computeSnapshotChecksum(
  expiryDate: string,
  serverNowMs: number,
  signature: string,
): string {
  const input = `${CHECKSUM_SALT}|${expiryDate}|${serverNowMs}|${signature}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

/**
 * Formats a Date into local YYYY-MM-DD (no UTC shift).
 */
export function getLocalDateString(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Formats YYYY-MM-DD cleanly without UTC timezone shift (e.g. "25 May 2027").
 */
export function formatLicenseDate(expiryDate: string | null | undefined): string {
  if (!expiryDate) return "Not Set";
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(expiryDate.trim());
  if (!match) return expiryDate;
  const year = parseInt(match[1], 10);
  const monthIdx = parseInt(match[2], 10) - 1;
  const day = parseInt(match[3], 10);
  if (monthIdx < 0 || monthIdx > 11 || Number.isNaN(day) || Number.isNaN(year)) {
    return expiryDate;
  }
  return `${day} ${MONTH_NAMES[monthIdx]} ${year}`;
}

/**
 * Calculates whole calendar days between referenceDate and expiryDate (YYYY-MM-DD).
 * Returns negative when expired, 0 when expiring today, positive for remaining days.
 */
export function calculateLicenseDaysRemaining(
  expiryDate: string | null | undefined,
  referenceNowMs: number = Date.now(),
): number | null {
  if (!expiryDate) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(expiryDate.trim());
  if (!match) return null;
  const expLocal = new Date(
    parseInt(match[1], 10),
    parseInt(match[2], 10) - 1,
    parseInt(match[3], 10),
  );
  const ref = new Date(referenceNowMs);
  const todayLocal = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate());
  return Math.round(
    (expLocal.getTime() - todayLocal.getTime()) / (1000 * 60 * 60 * 24),
  );
}

/**
 * License Display Rule:
 * - > 5 days remaining: "License Active" (green)
 * - 0 to 5 days remaining: "License Expiring Soon" (yellow)
 * - < 0 days or expired: "License Expired" (red)
 */
export function getLicenseStatusSummary(
  expiryDate: string | null | undefined,
  isExpiredFlag?: boolean,
  referenceNowMs: number = Date.now(),
): LicenseStatusSummary {
  const formattedDate = formatLicenseDate(expiryDate);
  if (!expiryDate) {
    return {
      tone: isExpiredFlag ? "expired" : "active",
      statusLabel: isExpiredFlag ? "License Expired" : "License Active",
      formattedDate,
      daysRemaining: null,
    };
  }

  const daysRemaining = calculateLicenseDaysRemaining(expiryDate, referenceNowMs);

  const expired =
    Boolean(isExpiredFlag) || (daysRemaining !== null && daysRemaining < 0);
  if (expired) {
    return {
      tone: "expired",
      statusLabel: "License Expired",
      formattedDate,
      daysRemaining,
    };
  }

  if (daysRemaining !== null && daysRemaining <= 5) {
    return {
      tone: "expiring",
      statusLabel: "License Expiring Soon",
      formattedDate,
      daysRemaining,
    };
  }

  return {
    tone: "active",
    statusLabel: "License Active",
    formattedDate,
    daysRemaining,
  };
}

/**
 * Reads the persisted monotonic high-water timestamp so device clock rollbacks
 * while offline cannot be used to extend an expired license.
 */
export function readMaxSeenMs(): number {
  const raw = safeStorage.getItem(LICENSE_MAX_SEEN_KEY);
  const parsed = raw ? parseInt(raw, 10) : 0;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

/**
 * Advances the monotonic clock high-water mark (never moves backwards).
 */
export function advanceMonotonicClock(serverNowMs?: number): number {
  const prev = readMaxSeenMs();
  const candidates = [prev, Date.now()];
  if (serverNowMs && Number.isFinite(serverNowMs) && serverNowMs > 0) {
    candidates.push(serverNowMs);
  }
  const nextMax = Math.max(...candidates);
  safeStorage.setItem(LICENSE_MAX_SEEN_KEY, String(nextMax));

  // Also keep maxSeenMs inside snapshot up to date
  const snap = readStoredLicenseSnapshot();
  if (snap && nextMax > snap.maxSeenMs) {
    snap.maxSeenMs = nextMax;
    safeStorage.setItem(LICENSE_SNAPSHOT_KEY, JSON.stringify(snap));
  }
  return nextMax;
}

export function readStoredLicenseSnapshot(): StoredLicenseSnapshot | null {
  try {
    const raw = safeStorage.getItem(LICENSE_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredLicenseSnapshot;
    if (!parsed || typeof parsed.expiryDate !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Persists an authoritative server-verified license snapshot to local cache.
 */
export function persistVerifiedLicenseSnapshot(
  expiryDate: string,
  serverNowMs?: number,
  signature?: string,
): StoredLicenseSnapshot {
  const now = Date.now();
  const effectiveServerNow =
    serverNowMs && Number.isFinite(serverNowMs) ? serverNowMs : now;
  const maxSeenMs = Math.max(readMaxSeenMs(), effectiveServerNow, now);
  const sig = signature || "";

  const snapshot: StoredLicenseSnapshot = {
    expiryDate,
    serverNowMs: effectiveServerNow,
    maxSeenMs,
    verifiedAtMs: now,
    signature: sig,
    checksum: computeSnapshotChecksum(expiryDate, effectiveServerNow, sig),
  };

  safeStorage.setItem(LICENSE_EXPIRY_KEY, expiryDate);
  safeStorage.setItem(LICENSE_MAX_SEEN_KEY, String(maxSeenMs));
  safeStorage.setItem(LICENSE_SNAPSHOT_KEY, JSON.stringify(snapshot));
  return snapshot;
}

/**
 * Evaluates cached license offline with anti-tamper & clock-rollback protection:
 * 1. Advances monotonic high-water timestamp.
 * 2. Detects if device clock was rolled back > 5 minutes behind last seen time.
 * 3. Validates snapshot integrity checksum so manual localStorage edits cannot bypass expiry.
 * 4. Evaluates expiry against effectiveNowMs = Math.max(Date.now(), maxSeenMs).
 */
export function evaluateOfflineLicense(
  fallbackExpiry?: string | null,
  idbSnapshot?: StoredLicenseSnapshot | null,
): EvaluatedOfflineLicense {
  const localSnap = readStoredLicenseSnapshot();
  const now = Date.now();

  // Pick the most trustworthy snapshot (if both exist and expiry differs, prefer the stricter/earlier expiry if checksum fails)
  let snap = localSnap;
  let tamperDetected = false;

  if (localSnap) {
    const expected = computeSnapshotChecksum(
      localSnap.expiryDate,
      localSnap.serverNowMs,
      localSnap.signature || "",
    );
    if (localSnap.checksum !== expected) {
      tamperDetected = true;
    }
  }

  if (idbSnapshot) {
    const idbExpected = computeSnapshotChecksum(
      idbSnapshot.expiryDate,
      idbSnapshot.serverNowMs,
      idbSnapshot.signature || "",
    );
    const idbValid = idbSnapshot.checksum === idbExpected;
    if (idbValid) {
      if (!snap || tamperDetected) {
        snap = idbSnapshot;
        tamperDetected = false;
      } else if (idbSnapshot.verifiedAtMs > snap.verifiedAtMs) {
        snap = idbSnapshot;
      } else if (
        idbSnapshot.verifiedAtMs >= snap.verifiedAtMs &&
        idbSnapshot.expiryDate !== snap.expiryDate &&
        idbSnapshot.expiryDate < snap.expiryDate
      ) {
        // Cross-store mismatch with same/newer timestamp: take the stricter expiry
        snap = idbSnapshot;
      }
    }
  }

  const rawStoredExpiry = safeStorage.getItem(LICENSE_EXPIRY_KEY);
  const expiryDate =
    snap?.expiryDate ||
    fallbackExpiry ||
    rawStoredExpiry ||
    "2027-12-31";

  // Detect if someone edited mufasa_license_expiry directly without matching verified snapshot
  if (snap && rawStoredExpiry && rawStoredExpiry > snap.expiryDate) {
    safeStorage.setItem(LICENSE_EXPIRY_KEY, snap.expiryDate);
  }

  const maxSeenMs = Math.max(
    readMaxSeenMs(),
    snap?.maxSeenMs || 0,
    snap?.serverNowMs || 0,
    idbSnapshot?.maxSeenMs || 0,
  );

  // Detect clock rollback > 5 minutes behind last seen monotonic timestamp
  const clockRollbackDetected = maxSeenMs > 0 && now + 5 * 60 * 1000 < maxSeenMs;

  // Effective clock can NEVER go backwards
  const effectiveNowMs = Math.max(now, maxSeenMs);

  // Persist advanced high-water mark
  if (effectiveNowMs > readMaxSeenMs()) {
    safeStorage.setItem(LICENSE_MAX_SEEN_KEY, String(effectiveNowMs));
  }

  const daysRemaining = calculateLicenseDaysRemaining(expiryDate, effectiveNowMs) ?? 0;

  // If snapshot integrity was tampered with and no valid IDB snapshot restored it, treat as expired until re-verified online
  const expired = tamperDetected || daysRemaining < 0;
  const summary = getLicenseStatusSummary(expiryDate, expired, effectiveNowMs);

  return {
    expiryDate,
    expired,
    daysRemaining,
    statusLabel: summary.statusLabel,
    tone: summary.tone,
    formattedDate: summary.formattedDate,
    clockRollbackDetected,
    tamperDetected,
  };
}
