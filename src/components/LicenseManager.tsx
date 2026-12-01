import React, { useState, useEffect } from "react";
import { useAuth } from "./AuthContext.tsx";
import { apiFetch, syncAllStaffForOfflineLogin } from "../lib/firestoreApi";
import { clearAllOfflineCaches, setCacheItem } from "../lib/offlineSync";
import CloudBackupPanel from "./CloudBackupPanel";
import {
  ShieldCheck,
  ShieldAlert,
  Calendar,
  KeyRound,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Clock,
  Lock,
  Trash2,
  RotateCcw,
  X,
} from "lucide-react";

export default function LicenseManager() {
  const { user, token, refreshLicense, fetchWithAuth } = useAuth();
  const [expiryDate, setExpiryDate] = useState("2027-12-31");
  const [status, setStatus] = useState<"ACTIVE" | "EXPIRING_SOON" | "EXPIRED">(
    "ACTIVE",
  );
  const [daysRemaining, setDaysRemaining] = useState<number>(365);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  // Super Admin Wipe Database & Restart State
  const [showWipeModal, setShowWipeModal] = useState(false);
  const [wipeConfirmText, setWipeConfirmText] = useState("");
  const [wipePassword, setWipePassword] = useState("");
  const [reseedDefaults, setReseedDefaults] = useState(false);
  const [isWiping, setIsWiping] = useState(false);
  const [wipeError, setWipeError] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== "undefined" ? navigator.onLine : true,
  );

  useEffect(() => {
    const goOnline = () => setIsOnline(true);
    const goOffline = () => setIsOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
    };
  }, []);

  const fetchLicenseDetails = async () => {
    setLoading(true);
    try {
      const res = await apiFetch("/api/license");
      if (res.ok) {
        const data = await res.json();
        setExpiryDate(data.expiryDate);
        setStatus(data.status);
        setDaysRemaining(data.daysRemaining);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchLicenseDetails();
  }, []);

  if (user?.role !== "SUPER_ADMIN") {
    return (
      <div className="h-full flex flex-col items-center justify-center p-8 text-center">
        <div className="w-16 h-16 rounded-2xl bg-red-500/10 text-[#DC2626] flex items-center justify-center mb-4">
          <Lock size={32} />
        </div>
        <h2 className="text-xl font-extrabold text-neutral-900 dark:text-white mb-1">
          Super Admin Access Required
        </h2>
        <p className="text-xs text-neutral-500 max-w-sm">
          The Kota Nation License Management Engine is strictly restricted
          to the Super Admin role.
        </p>
      </div>
    );
  }

  const handleSaveLicense = async (customDate?: string) => {
    const targetDate = customDate || expiryDate;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await apiFetch("/api/license", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ expiryDate: targetDate }),
      });
      const data = await res.json();
      if (res.ok) {
        setExpiryDate(data.expiryDate);
        setStatus(data.status);
        setDaysRemaining(data.daysRemaining);
        await refreshLicense();
        setFeedback({
          type: "success",
          message: `System license validity updated to ${data.expiryDate}.`,
        });
      } else {
        setFeedback({
          type: "error",
          message: data.error || "Failed to update license date.",
        });
      }
    } catch (e: any) {
      setFeedback({
        type: "error",
        message: "Network error while updating system license.",
      });
    } finally {
      setSaving(false);
    }
  };

  const applyQuickPreset = (monthsToAdd: number) => {
    const d = new Date();
    d.setMonth(d.getMonth() + monthsToAdd);
    const formatted = d.toISOString().split("T")[0];
    setExpiryDate(formatted);
    handleSaveLicense(formatted);
  };

  const simulateExpiredLockout = () => {
    const yesterday = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
      .toISOString()
      .split("T")[0];
    setExpiryDate(yesterday);
    handleSaveLicense(yesterday);
  };

  const handleWipeDatabase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isWiping) return;
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setWipeError(
        "Super Admin must be online to wipe the database. Reconnect to the internet and try again.",
      );
      return;
    }
    if (wipeConfirmText.trim().toUpperCase() !== "WIPE DATABASE") {
      setWipeError('Please type "WIPE DATABASE" exactly to continue.');
      return;
    }
    if (!wipePassword.trim()) {
      setWipeError("Enter your Super Admin password to authorize the database wipe.");
      return;
    }

    setIsWiping(true);
    setWipeError(null);
    try {
      const res = await fetchWithAuth("/api/system/wipe-database", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          confirmation: wipeConfirmText.trim(),
          password: wipePassword,
          reseedDefaults,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        await clearAllOfflineCaches();
        syncAllStaffForOfflineLogin({ replaceExisting: true })
          .then((list) => {
            if (list.length > 0) setCacheItem("synced_users", list).catch(() => {});
          })
          .catch(() => {});
        setShowWipeModal(false);
        setWipeConfirmText("");
        setWipePassword("");
        setFeedback({
          type: "success",
          message:
            data.message ||
            "System database wiped and restarted cleanly. Pre-wipe backup saved in Cloud Vault.",
        });
      } else {
        setWipeError(data.error || "Failed to wipe database.");
      }
    } catch {
      setWipeError(
        "Super Admin must be online to wipe the database. Check your internet connection and try again.",
      );
    } finally {
      setIsWiping(false);
    }
  };

  return (
    <div className="h-full min-h-0 w-full flex flex-col gap-3 overflow-hidden transition-all duration-300 ease-in-out">
      {/* Header Banner */}
      <div className="shrink-0 bg-[#121214] text-white rounded-2xl p-4 sm:p-5 border border-neutral-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-[#DC2626] to-[#EA580C] flex items-center justify-center shrink-0">
            <KeyRound className="w-6 h-6 text-white" />
          </div>
          <div>
            <h1 className="text-xl font-extrabold tracking-tight">
              Super Admin License Management Engine
            </h1>
            <p className="text-xs text-neutral-400 mt-0.5">
              Control Kota Nation POS subscription validity and role
              access enforcement
            </p>
          </div>
        </div>

        {/* Status Badge */}
        <div className="shrink-0">
          {status === "ACTIVE" && (
            <span className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 text-xs font-extrabold uppercase tracking-wider">
              <ShieldCheck size={16} />
              License Active
            </span>
          )}
          {status === "EXPIRING_SOON" && (
            <span className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg bg-yellow-500/15 border border-yellow-500/40 text-yellow-400 text-xs font-extrabold uppercase tracking-wider">
              <AlertTriangle size={16} />
              License Expiring Soon
            </span>
          )}
          {status === "EXPIRED" && (
            <span className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg bg-red-500/20 border border-red-500/40 text-red-400 text-xs font-extrabold uppercase tracking-wider">
              <ShieldAlert size={16} />
              License Expired
            </span>
          )}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto pr-0.5 space-y-4 pb-2">
      {/* License Telemetry Summary */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="bg-white dark:bg-[#121214] p-5 rounded-xl border border-neutral-200 dark:border-neutral-800">
          <div className="text-xs font-semibold text-neutral-500">
            Current Expiry Date
          </div>
          <div className="text-2xl font-extrabold text-neutral-900 dark:text-white font-mono tabular-nums mt-1">
            {loading ? "..." : expiryDate}
          </div>
          <div className="text-xs text-neutral-400 mt-1">
            Enforced across all POS &amp; KDS terminals
          </div>
        </div>

        <div className="bg-white dark:bg-[#121214] p-5 rounded-xl border border-neutral-200 dark:border-neutral-800">
          <div className="text-xs font-semibold text-neutral-500">
            Days Remaining
          </div>
          <div
            className={`text-2xl font-extrabold font-mono tabular-nums mt-1 ${
              daysRemaining < 0
                ? "text-[#DC2626]"
                : daysRemaining <= 5
                  ? "text-yellow-500 dark:text-yellow-400"
                  : "text-emerald-600"
            }`}
          >
            {loading
              ? "..."
              : daysRemaining < 0
                ? `${Math.abs(daysRemaining)}d Overdue`
                : `${daysRemaining} Days`}
          </div>
          <div className="text-xs text-neutral-400 mt-1">
            Calculated against local system date
          </div>
        </div>

        <div className="bg-white dark:bg-[#121214] p-5 rounded-xl border border-neutral-200 dark:border-neutral-800">
          <div className="text-xs font-semibold text-neutral-500">
            Terminal Access State
          </div>
          <div className="text-lg font-extrabold text-neutral-900 dark:text-white mt-1.5">
            {status === "EXPIRED"
              ? "Non-Admin Roles Blocked"
              : "All Staff Terminals Unlocked"}
          </div>
          <div className="text-xs text-neutral-400 mt-1">
            Super Admin always retains override access
          </div>
        </div>
      </div>

      {/* License Expiry Configuration Card */}
      <div className="bg-white dark:bg-[#121214] rounded-2xl border border-neutral-200 dark:border-neutral-800 p-6 space-y-5">
        <div>
          <h2 className="text-base font-extrabold text-neutral-900 dark:text-white flex items-center gap-2">
            <Calendar size={18} className="text-[#EA580C]" />
            Set or Extend System Expiry Date
          </h2>
          <p className="text-xs text-neutral-500 mt-1">
            Choose a new expiration date for the Kota Nation POS software
            license. If set to a past date, Cashiers, Kitchen Staff, and
            Managers will be immediately blocked from signing in.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-end gap-4 max-w-xl">
          <div className="flex-1">
            <label className="block text-xs font-bold text-neutral-700 dark:text-neutral-300 mb-1.5">
              License Valid Until (YYYY-MM-DD)
            </label>
            <input
              type="date"
              value={expiryDate}
              onChange={(e) => setExpiryDate(e.target.value)}
              className="w-full bg-neutral-50 dark:bg-[#0B0B0C] border border-neutral-300 dark:border-neutral-800 rounded-xl px-3.5 py-2.5 text-sm font-mono font-bold text-neutral-900 dark:text-white focus:outline-none focus:border-[#DC2626]"
            />
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={() => handleSaveLicense()}
            className="px-6 py-2.5 rounded-xl bg-gradient-to-r from-[#DC2626] to-[#EA580C] hover:from-[#B91C1C] hover:to-[#DC2626] text-white font-bold text-sm shadow-md transition-all flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap shrink-0"
          >
            {saving ? (
              <>
                <RefreshCw size={15} className="animate-spin" />
                <span>Updating...</span>
              </>
            ) : (
              <>
                <CheckCircle2 size={15} />
                <span>Update License Expiry</span>
              </>
            )}
          </button>
        </div>

        {feedback && (
          <div
            className={`p-3.5 rounded-xl border text-xs font-bold flex items-center gap-2 ${
              feedback.type === "success"
                ? "bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300"
                : "bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-800 text-red-800 dark:text-red-300"
            }`}
          >
            {feedback.type === "success" ? (
              <CheckCircle2 size={16} />
            ) : (
              <ShieldAlert size={16} />
            )}
            <span>{feedback.message}</span>
          </div>
        )}

        {/* Quick Renewal & Lockout Simulation Presets */}
        <div className="pt-4 border-t border-neutral-200 dark:border-neutral-800">
          <div className="text-xs font-bold text-neutral-500 mb-3 flex items-center gap-1.5">
            <Clock size={13} />
            Quick Extension &amp; Enforcement Testing
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => applyQuickPreset(1)}
              className="px-3.5 py-2 rounded-lg bg-neutral-100 dark:bg-neutral-900 hover:bg-neutral-200 dark:hover:bg-neutral-800 text-xs font-bold text-neutral-800 dark:text-neutral-200 transition-colors cursor-pointer"
            >
              +1 Month Extension
            </button>
            <button
              type="button"
              onClick={() => applyQuickPreset(6)}
              className="px-3.5 py-2 rounded-lg bg-neutral-100 dark:bg-neutral-900 hover:bg-neutral-200 dark:hover:bg-neutral-800 text-xs font-bold text-neutral-800 dark:text-neutral-200 transition-colors cursor-pointer"
            >
              +6 Months Extension
            </button>
            <button
              type="button"
              onClick={() => {
                setExpiryDate("2027-12-31");
                handleSaveLicense("2027-12-31");
              }}
              className="px-3.5 py-2 rounded-lg bg-emerald-600/10 hover:bg-emerald-600/20 border border-emerald-500/30 text-xs font-bold text-emerald-700 dark:text-emerald-400 transition-colors cursor-pointer"
            >
              Extend to 2027-12-31
            </button>
            <button
              type="button"
              onClick={simulateExpiredLockout}
              className="px-3.5 py-2 rounded-lg bg-red-600/10 hover:bg-red-600/20 border border-red-500/30 text-xs font-bold text-[#DC2626] dark:text-red-400 transition-colors cursor-pointer"
            >
              Simulate Expired License Lockout
            </button>
          </div>
        </div>
      </div>

      {/* Automated Daily Cloud Backup Vault (Super Admin License Tab) */}
      <CloudBackupPanel
        onFeedback={(message, type = "success") => setFeedback({ type, message })}
      />

      {/* Danger Zone: Wipe Database & Restart System (Super Admin Only) */}
      <div className="bg-red-50/70 dark:bg-[#190D0E] rounded-2xl border border-red-300/80 dark:border-red-900/70 p-5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-red-600/15 text-red-600 dark:text-red-400 flex items-center justify-center shrink-0">
              <Trash2 className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-extrabold text-red-900 dark:text-red-200 flex items-center gap-2">
                Danger Zone — Wipe Database &amp; Restart System
              </h2>
              <p className="text-xs text-red-800/80 dark:text-red-300/80 mt-0.5 leading-relaxed">
                Permanently clears all POS sales, ticket history (restarts at{" "}
                <span className="font-mono font-bold">#ORD-1001</span>), expenses, inventory,
                feedback, and non-Super-Admin staff accounts to restart the entire system fresh.
                Your Super Admin login, system license, and an automatic pre-wipe cloud backup
                snapshot are always preserved.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={!isOnline}
            title={
              !isOnline
                ? "Super Admin must be online to wipe the database"
                : "Wipe Database & Restart"
            }
            onClick={() => {
              if (!isOnline) {
                setFeedback({
                  type: "error",
                  message: "Super Admin must be online to wipe the database.",
                });
                return;
              }
              setWipeConfirmText("");
              setWipePassword("");
              setWipeError(null);
              setShowWipeModal(true);
            }}
            className="px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-extrabold shadow-sm flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5 shrink-0" />
            <span>{isOnline ? "Wipe Database & Restart" : "Online Required to Wipe"}</span>
          </button>
        </div>
      </div>
      </div>

      {/* Super Admin Wipe Database Confirmation Modal */}
      {showWipeModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleWipeDatabase}
            className="bg-white dark:bg-[#121214] border border-red-300 dark:border-red-900/70 rounded-2xl max-w-md w-full p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between border-b border-neutral-200 dark:border-neutral-800 pb-3">
              <div className="flex items-center gap-2 text-red-600 dark:text-red-400">
                <ShieldAlert className="w-5 h-5 shrink-0" />
                <h3 className="text-sm font-extrabold">Confirm Full System Database Wipe</h3>
              </div>
              <button
                type="button"
                disabled={isWiping}
                onClick={() => setShowWipeModal(false)}
                className="p-1 text-neutral-400 hover:text-neutral-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 text-xs text-red-800 dark:text-red-200 space-y-1.5">
              <p className="font-bold">This will erase all operational data:</p>
              <ul className="list-disc pl-4 space-y-0.5 text-[11px]">
                <li>All POS sales, KDS tickets &amp; order numbers (reset to #ORD-1001)</li>
                <li>All expenses, financial ledger history &amp; customer feedback</li>
                <li>All inventory items, stock movements &amp; non-Super-Admin staff accounts</li>
              </ul>
              <p className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 pt-1">
                A Pre-Wipe safety snapshot will be saved automatically in the Cloud Backup Vault
                first.
              </p>
            </div>

            <label className="flex items-start gap-2.5 p-2.5 rounded-xl bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 cursor-pointer text-xs">
              <input
                type="checkbox"
                checked={reseedDefaults}
                onChange={(e) => setReseedDefaults(e.target.checked)}
                className="mt-0.5 rounded text-red-600"
              />
              <div>
                <span className="font-bold text-neutral-900 dark:text-white block">
                  Re-seed starter menu, stock &amp; default staff accounts
                </span>
                <span className="text-[10px] text-neutral-500">
                  Leave unchecked for a completely blank fresh restart (only your Super Admin
                  account remains).
                </span>
              </div>
            </label>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-neutral-700 dark:text-neutral-300 mb-1">
                  Type <span className="font-mono text-red-600">WIPE DATABASE</span> to confirm
                </label>
                <input
                  type="text"
                  required
                  autoComplete="off"
                  placeholder="WIPE DATABASE"
                  value={wipeConfirmText}
                  onChange={(e) => setWipeConfirmText(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-neutral-50 dark:bg-[#0B0B0C] border border-neutral-300 dark:border-neutral-800 text-xs font-mono font-bold text-neutral-900 dark:text-white focus:outline-none focus:border-red-600"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-neutral-700 dark:text-neutral-300 mb-1">
                  Super Admin Password
                </label>
                <input
                  type="password"
                  required
                  placeholder="Enter your password"
                  value={wipePassword}
                  onChange={(e) => setWipePassword(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg bg-neutral-50 dark:bg-[#0B0B0C] border border-neutral-300 dark:border-neutral-800 text-xs text-neutral-900 dark:text-white focus:outline-none focus:border-red-600"
                />
              </div>
            </div>

            {wipeError && (
              <div className="p-2.5 rounded-lg bg-red-100 dark:bg-red-950/60 border border-red-300 dark:border-red-800 text-[11px] font-bold text-red-700 dark:text-red-300">
                {wipeError}
              </div>
            )}

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                disabled={isWiping}
                onClick={() => setShowWipeModal(false)}
                className="flex-1 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-800 text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={
                  !isOnline ||
                  isWiping ||
                  wipeConfirmText.trim().toUpperCase() !== "WIPE DATABASE" ||
                  !wipePassword.trim()
                }
                className="flex-1 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-extrabold cursor-pointer flex items-center justify-center gap-1.5"
              >
                {isWiping ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Wiping...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Confirm Wipe &amp; Restart</span>
                  </>
                )}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
