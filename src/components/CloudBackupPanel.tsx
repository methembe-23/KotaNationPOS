import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  Cloud,
  CloudUpload,
  Download,
  RotateCcw,
  Trash2,
  Clock,
  CheckCircle2,
  AlertTriangle,
  ShieldCheck,
  RefreshCw,
  FolderOpen,
  HardDrive,
  X,
} from "lucide-react";
import { useAuth } from "./AuthContext";
import { auth } from "../lib/firebase";
import { clearAllOfflineCaches } from "../lib/offlineSync";
import {
  ensureScheduledMidnightBackup,
  subscribeCloudBackups,
} from "../lib/firestoreApi";

interface CloudBackupRecord {
  id: number;
  backupDate: string;
  triggerType: "SCHEDULED_MIDNIGHT" | "MANUAL" | "PRE_WIPE" | string;
  status: string;
  storageTarget: string;
  checksum: string;
  sizeBytes: number;
  recordCounts: Record<string, number>;
  createdBy: string;
  createdAt: string;
}

interface CloudBackupConfig {
  autoBackupEnabled: boolean;
  lastBackupAt: string | null;
  lastMidnightBackupDate: string | null;
  nextMidnightAt: string;
  retentionDays: number;
  scheduleLabel: string;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function CloudBackupPanel({
  onFeedback,
}: {
  onFeedback?: (msg: string, type?: "success" | "error") => void;
}) {
  const { fetchWithAuth, user, token, firebaseAuthLoading } = useAuth();
  const [config, setConfig] = useState<CloudBackupConfig | null>(null);
  const [backups, setBackups] = useState<CloudBackupRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [runningBackup, setRunningBackup] = useState(false);
  const [togglingAuto, setTogglingAuto] = useState(false);
  const [showVaultModal, setShowVaultModal] = useState(false);
  const [triggerFilter, setTriggerFilter] = useState<"ALL" | "SCHEDULED_MIDNIGHT" | "MANUAL" | "PRE_WIPE">("ALL");
  const [pendingRestore, setPendingRestore] = useState<CloudBackupRecord | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator === "undefined" ? true : navigator.onLine !== false,
  );

  const isSuperAdmin = user?.role === "SUPER_ADMIN";

  const notify = (msg: string, type: "success" | "error" = "success") => {
    if (onFeedback) onFeedback(msg, type);
  };

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  const fetchBackups = useCallback(async () => {
    if (firebaseAuthLoading) return;
    if (!auth.currentUser && (!token || token.startsWith("offline-token"))) {
      setLoading(false);
      return;
    }
    try {
      const res = await fetchWithAuth("/api/backups");
      if (res.ok) {
        const data = await res.json();
        setConfig(data.config || null);
        setBackups(Array.isArray(data.backups) ? data.backups : []);
      }
    } catch {
      // Offline — keep existing state
    } finally {
      setLoading(false);
    }
  }, [fetchWithAuth, firebaseAuthLoading, token]);

  useEffect(() => {
    if (firebaseAuthLoading) return;
    let unsubscribe: (() => void) | undefined;

    if (
      auth.currentUser &&
      user &&
      ["ADMIN", "SUPER_ADMIN"].includes(user.role)
    ) {
      unsubscribe = subscribeCloudBackups((payload) => {
        setConfig(payload.config);
        setBackups(payload.backups);
        setLoading(false);
      });
      if (isOnline) {
        ensureScheduledMidnightBackup()
          .then((ran) => {
            if (ran) void fetchBackups();
          })
          .catch(() => {});
      }
    }

    fetchBackups();
    const onSynced = () => fetchBackups();
    window.addEventListener("kota-data-synced", onSynced);
    return () => {
      window.removeEventListener("kota-data-synced", onSynced);
      if (unsubscribe) unsubscribe();
    };
  }, [fetchBackups, user, token, firebaseAuthLoading, isOnline]);

  const totalVaultBytes = useMemo(
    () => backups.reduce((sum, b) => sum + (Number(b.sizeBytes) || 0), 0),
    [backups],
  );

  const latestBackup = backups[0] || null;

  const filteredBackups = useMemo(() => {
    if (triggerFilter === "ALL") return backups;
    return backups.filter((b) => b.triggerType === triggerFilter);
  }, [backups, triggerFilter]);

  const handleRunBackupNow = async () => {
    setRunningBackup(true);
    try {
      const res = await fetchWithAuth("/api/backups/run", { method: "POST" });
      const data = await res.json();
      if (res.ok) {
        notify("Cloud database backup snapshot saved successfully.", "success");
        await fetchBackups();
      } else {
        notify(data.error || "Failed to run cloud backup", "error");
      }
    } catch {
      notify("Offline — cloud backup requires an internet connection.", "error");
    } finally {
      setRunningBackup(false);
    }
  };

  const handleToggleAutoBackup = async () => {
    if (!config || togglingAuto) return;
    setTogglingAuto(true);
    try {
      const nextVal = !config.autoBackupEnabled;
      const res = await fetchWithAuth("/api/backups/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ autoBackupEnabled: nextVal }),
      });
      const data = await res.json();
      if (res.ok) {
        setConfig(data.config);
        notify(
          nextVal
            ? "Automated midnight cloud backups enabled (00:00 daily)."
            : "Automated midnight cloud backups paused.",
          "success",
        );
      } else {
        notify(data.error || "Failed to update backup schedule", "error");
      }
    } catch {
      notify("Network error updating backup schedule.", "error");
    } finally {
      setTogglingAuto(false);
    }
  };

  const handleDownloadBackup = async (b: CloudBackupRecord) => {
    try {
      const res = await fetchWithAuth(`/api/backups/${b.id}/download`);
      if (!res.ok) {
        notify("Failed to download backup file", "error");
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `kota-nation-cloud-backup-${b.backupDate}-id${b.id}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      notify(`Downloaded backup #${b.id} (${b.backupDate})`, "success");
    } catch {
      notify("Could not download cloud backup", "error");
    }
  };

  const handleConfirmRestore = async () => {
    if (!pendingRestore || restoring) return;
    setRestoring(true);
    try {
      const res = await fetchWithAuth(`/api/backups/${pendingRestore.id}/restore`, {
        method: "POST",
      });
      const data = await res.json();
      if (res.ok) {
        await clearAllOfflineCaches();
        notify(
          `Database restored to snapshot #${pendingRestore.id} (${pendingRestore.backupDate}).`,
          "success",
        );
        setPendingRestore(null);
        setShowVaultModal(false);
        await fetchBackups();
      } else {
        notify(data.error || "Restore failed", "error");
      }
    } catch {
      notify("Network error while restoring backup", "error");
    } finally {
      setRestoring(false);
    }
  };

  const handleDeleteBackup = async (id: number) => {
    try {
      const res = await fetchWithAuth(`/api/backups/${id}`, { method: "DELETE" });
      if (res.ok) {
        notify("Backup snapshot removed from vault", "success");
        setBackups((prev) => prev.filter((b) => b.id !== id));
      } else {
        const data = await res.json().catch(() => ({}));
        notify(data.error || "Failed to delete backup", "error");
      }
    } catch {
      notify("Network error deleting backup", "error");
    }
  };

  const retentionDays = config?.retentionDays || 30;
  const isSyncing = loading || runningBackup || restoring;
  const viewButtonLabel = loading
    ? "Syncing Backups..."
    : runningBackup
      ? "Updating Vault..."
      : restoring
        ? "Restoring Vault..."
        : backups.length === 0
          ? "No Backups Yet"
          : showVaultModal
            ? "Vault Open"
            : "View All Backups";
  const viewButtonTooltip = latestBackup
    ? `Latest: ${
        latestBackup.triggerType === "SCHEDULED_MIDNIGHT"
          ? "Midnight Auto"
          : latestBackup.triggerType === "PRE_WIPE"
            ? "Pre-Wipe Safety"
            : "Manual"
      } (${latestBackup.backupDate}) • ${backups.length} snapshot${backups.length === 1 ? "" : "s"} (${formatBytes(totalVaultBytes)})`
    : "Open Cloud Backup Vault to create or inspect snapshots";

  return (
    <>
      <div className="bg-white dark:bg-[#121214] rounded-2xl border border-neutral-200 dark:border-neutral-800 p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-neutral-200 dark:border-neutral-800 pb-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-sky-500/10 text-sky-500 flex items-center justify-center shrink-0">
              <Cloud className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-extrabold text-neutral-900 dark:text-white truncate">
                Automated Daily Cloud Backup (Midnight Vault)
              </h3>
              <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                Runs nightly at 00:00 &middot; Keeps last {retentionDays} days only (older snapshots
                auto-discarded)
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleToggleAutoBackup}
              disabled={togglingAuto || !config}
              className={`inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-bold border whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                config?.autoBackupEnabled
                  ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/15"
                  : "bg-neutral-100 dark:bg-neutral-900 border-neutral-200 dark:border-neutral-800 text-neutral-500 dark:text-neutral-400"
              }`}
            >
              <Clock className="w-3.5 h-3.5 shrink-0" />
              <span>{config?.autoBackupEnabled ? "00:00 Auto: ON" : "00:00 Auto: PAUSED"}</span>
            </button>

            <button
              type="button"
              onClick={handleRunBackupNow}
              disabled={runningBackup}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-neutral-900 dark:bg-neutral-800 hover:bg-neutral-800 dark:hover:bg-neutral-700 text-white text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
            >
              {runningBackup ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
              ) : (
                <CloudUpload className="w-3.5 h-3.5 text-sky-400 shrink-0" />
              )}
              <span>{runningBackup ? "Backing up..." : "Backup Now"}</span>
            </button>

            <button
              type="button"
              title={viewButtonTooltip}
              onClick={() => {
                setTriggerFilter("ALL");
                setShowVaultModal(true);
                fetchBackups();
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-white text-xs font-extrabold whitespace-nowrap shrink-0 cursor-pointer shadow-xs transition-all ${
                backups.length === 0 && !loading
                  ? "bg-neutral-700 hover:bg-neutral-600"
                  : showVaultModal
                    ? "bg-sky-700 ring-2 ring-sky-400/50"
                    : "bg-sky-600 hover:bg-sky-700"
              }`}
            >
              {isSyncing ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
              ) : (
                <FolderOpen className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{viewButtonLabel}</span>
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-black/25 font-mono text-[10px] tabular-nums">
                {!loading && isOnline && backups.length > 0 && (
                  <span
                    className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"
                    aria-hidden="true"
                  />
                )}
                {loading
                  ? "…"
                  : backups.length > 0
                    ? `${backups.length} · ${formatBytes(totalVaultBytes)}`
                    : "0"}
              </span>
            </button>
          </div>
        </div>

        {/* Compact Status Summary Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
          <div className="p-3 rounded-xl bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800">
            <p className="text-[10px] font-bold uppercase text-neutral-400">Next Scheduled Run</p>
            <p className="text-xs font-extrabold font-mono text-neutral-900 dark:text-white mt-1 truncate">
              {config?.autoBackupEnabled
                ? config?.nextMidnightAt
                  ? new Date(config.nextMidnightAt).toLocaleString(undefined, {
                      month: "short",
                      day: "2-digit",
                      hour: "2-digit",
                      minute: "2-digit",
                      hour12: false,
                    })
                  : "00:00 Tonight"
                : "Paused"}
            </p>
          </div>

          <div className="p-3 rounded-xl bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800">
            <p className="text-[10px] font-bold uppercase text-neutral-400">Last Cloud Snapshot</p>
            <p className="text-xs font-extrabold font-mono text-neutral-900 dark:text-white mt-1 truncate">
              {config?.lastBackupAt
                ? new Date(config.lastBackupAt).toLocaleString(undefined, {
                    month: "short",
                    day: "2-digit",
                    hour: "2-digit",
                    minute: "2-digit",
                    hour12: false,
                  })
                : "Pending initial run"}
            </p>
          </div>

          <div className="p-3 rounded-xl bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800">
            <p className="text-[10px] font-bold uppercase text-neutral-400">
              30-Day Vault Storage
            </p>
            <p className="text-xs font-extrabold font-mono text-emerald-600 dark:text-emerald-400 mt-1 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
              <span>
                {loading ? "..." : `${backups.length} Snapshot${backups.length === 1 ? "" : "s"}`}
              </span>
              {!loading && backups.length > 0 && (
                <span className="text-[10px] text-neutral-500 dark:text-neutral-400 font-normal">
                  ({formatBytes(totalVaultBytes)})
                </span>
              )}
            </p>
          </div>
        </div>
      </div>

      {/* All Cloud Backups Vault Modal */}
      {showVaultModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#121214] border border-neutral-200 dark:border-neutral-800 rounded-2xl max-w-2xl w-full max-h-[85vh] flex flex-col shadow-2xl overflow-hidden">
            {/* Modal Header */}
            <div className="px-5 py-4 border-b border-neutral-200 dark:border-neutral-800 flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-sky-500/15 text-sky-500 flex items-center justify-center shrink-0">
                  <Cloud className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm font-extrabold text-neutral-900 dark:text-white truncate">
                    Cloud Backup Vault — Last {retentionDays} Days
                  </h3>
                  <p className="text-[11px] text-neutral-500 dark:text-neutral-400 flex items-center gap-1.5 flex-wrap">
                    <span className="inline-flex items-center gap-1 font-mono">
                      <HardDrive className="w-3 h-3" />
                      {backups.length} snapshot{backups.length === 1 ? "" : "s"} &middot;{" "}
                      {formatBytes(totalVaultBytes)}
                    </span>
                    <span>&middot; Snapshots older than {retentionDays} days are auto-discarded</span>
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={handleRunBackupNow}
                  disabled={runningBackup}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-900 dark:bg-neutral-800 hover:bg-neutral-800 text-white text-xs font-bold whitespace-nowrap cursor-pointer disabled:opacity-60"
                >
                  {runningBackup ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <CloudUpload className="w-3.5 h-3.5 text-sky-400" />
                  )}
                  <span>{runningBackup ? "Backing up..." : "New Snapshot"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowVaultModal(false)}
                  className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Filter Bar */}
            <div className="px-5 py-2.5 bg-neutral-50 dark:bg-neutral-900/60 border-b border-neutral-200 dark:border-neutral-800 flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                {(
                  [
                    { id: "ALL", label: "All" },
                    { id: "SCHEDULED_MIDNIGHT", label: "Midnight Auto" },
                    { id: "MANUAL", label: "Manual" },
                    { id: "PRE_WIPE", label: "Pre-Wipe Safety" },
                  ] as const
                ).map((tab) => {
                  const count =
                    tab.id === "ALL"
                      ? backups.length
                      : backups.filter((b) => b.triggerType === tab.id).length;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setTriggerFilter(tab.id)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors cursor-pointer ${
                        triggerFilter === tab.id
                          ? "bg-sky-600 text-white"
                          : "bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-neutral-600 dark:text-neutral-300 hover:border-sky-500/40"
                      }`}
                    >
                      {tab.label} ({count})
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Scrollable Snapshots List */}
            <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-neutral-200/80 dark:divide-neutral-800/80">
              {loading ? (
                <div className="p-10 text-center text-xs text-neutral-400">
                  Loading cloud snapshots...
                </div>
              ) : filteredBackups.length === 0 ? (
                <div className="p-10 text-center text-xs text-neutral-400 space-y-2">
                  <p>
                    No cloud snapshots found in this category for the past {retentionDays} days.
                  </p>
                  {triggerFilter !== "ALL" && backups.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setTriggerFilter("ALL")}
                      className="text-sky-500 hover:underline font-bold cursor-pointer"
                    >
                      Show all {backups.length} backup{backups.length === 1 ? "" : "s"}
                    </button>
                  )}
                </div>
              ) : (
                filteredBackups.map((b) => (
                  <div
                    key={b.id}
                    className="px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs hover:bg-neutral-50/80 dark:hover:bg-neutral-900/40"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono font-bold text-neutral-900 dark:text-white">
                          {new Date(b.createdAt).toLocaleString(undefined, {
                            year: "numeric",
                            month: "short",
                            day: "2-digit",
                            hour: "2-digit",
                            minute: "2-digit",
                            hour12: false,
                          })}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9px] font-extrabold uppercase ${
                            b.triggerType === "SCHEDULED_MIDNIGHT"
                              ? "bg-sky-500/15 text-sky-600 dark:text-sky-400"
                              : b.triggerType === "PRE_WIPE"
                                ? "bg-amber-500/15 text-amber-700 dark:text-amber-400"
                                : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                          }`}
                        >
                          {b.triggerType === "SCHEDULED_MIDNIGHT"
                            ? "Midnight Auto"
                            : b.triggerType === "PRE_WIPE"
                              ? "Pre-Wipe Safety"
                              : "Manual"}
                        </span>
                        <span className="text-[10px] font-mono text-neutral-400">
                          {formatBytes(b.sizeBytes)}
                        </span>
                      </div>
                      <p className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-0.5">
                        {b.recordCounts?.transactions ?? 0} sales &middot;{" "}
                        {b.recordCounts?.inventory ?? 0} items &middot;{" "}
                        {b.recordCounts?.expenses ?? 0} expenses &middot; SHA-256{" "}
                        <span className="font-mono">{b.checksum.slice(0, 8)}</span>
                      </p>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleDownloadBackup(b)}
                        title="Download JSON Backup"
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-neutral-100 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-neutral-700 dark:text-neutral-200 hover:border-sky-500 text-[11px] font-bold cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5 text-sky-500" />
                        <span>JSON</span>
                      </button>

                      {isSuperAdmin && (
                        <>
                          <button
                            type="button"
                            onClick={() => setPendingRestore(b)}
                            title="Restore Database to This Snapshot"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 text-[11px] font-bold cursor-pointer"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>Restore</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteBackup(b.id)}
                            title="Delete Snapshot"
                            className="p-1.5 rounded-lg text-neutral-400 hover:text-red-500 hover:bg-red-500/10 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Modal Footer */}
            <div className="px-5 py-3 border-t border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-900/60 flex items-center justify-between gap-2 shrink-0">
              <span className="text-[11px] text-neutral-500 dark:text-neutral-400">
                Only snapshots within the last {retentionDays} days are kept to optimize database
                space.
              </span>
              <button
                type="button"
                onClick={() => setShowVaultModal(false)}
                className="px-4 py-1.5 rounded-lg bg-neutral-900 dark:bg-neutral-800 hover:bg-neutral-800 text-white text-xs font-bold cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Restore Confirmation Modal (Super Admin Only — layered above vault modal) */}
      {pendingRestore && (
        <div className="fixed inset-0 z-[60] bg-black/80 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#121214] border border-neutral-200 dark:border-neutral-800 rounded-2xl max-w-md w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-neutral-200 dark:border-neutral-800 pb-3">
              <div className="flex items-center gap-2 text-amber-600 dark:text-amber-400">
                <AlertTriangle className="w-5 h-5" />
                <h3 className="text-sm font-extrabold">Confirm Cloud Backup Restore</h3>
              </div>
              <button
                type="button"
                onClick={() => setPendingRestore(null)}
                className="p-1 text-neutral-400 hover:text-neutral-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="text-xs text-neutral-600 dark:text-neutral-300 space-y-2">
              <p>
                Restore the live database to snapshot{" "}
                <span className="font-mono font-bold text-neutral-900 dark:text-white">
                  #{pendingRestore.id} ({pendingRestore.backupDate})
                </span>
                ?
              </p>
              <div className="p-2.5 rounded-lg bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 font-mono text-[11px]">
                {pendingRestore.recordCounts?.transactions ?? 0} sales &middot;{" "}
                {pendingRestore.recordCounts?.inventory ?? 0} inventory items &middot;{" "}
                {pendingRestore.recordCounts?.expenses ?? 0} expenses
              </div>
              <p className="text-[11px] text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span>
                  A safety snapshot of the current database will be captured automatically before
                  restoring.
                </span>
              </p>
            </div>

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                disabled={restoring}
                onClick={() => setPendingRestore(null)}
                className="flex-1 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={restoring}
                onClick={handleConfirmRestore}
                className="flex-1 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-extrabold cursor-pointer disabled:opacity-60"
              >
                {restoring ? "Restoring..." : "Restore Snapshot"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
