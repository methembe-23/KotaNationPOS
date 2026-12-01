import React, { useState, useEffect, useMemo } from "react";
import {
  MessageSquare,
  Star,
  Search,
  RefreshCw,
  Trash2,
  Printer,
  Download,
  FileText,
  Phone,
  Clock,
  CheckCircle2,
  Calendar,
  AlertTriangle,
  X,
} from "lucide-react";
import { useAuth } from "./AuthContext";
import {
  exportReportToCsv,
  exportReportToPdf,
  printReportDocument,
} from "../lib/reportExport";
import { getCacheItem, setCacheItem } from "../lib/offlineSync";
import { getLocalDateString } from "../lib/licenseStatus";

type FeedbackDatePreset = "ALL" | "TODAY" | "YESTERDAY" | "LAST_7" | "MTD" | "CUSTOM";

interface FeedbackItem {
  id: number;
  transactionId?: number | null;
  ticketNumber: string;
  customerName: string;
  customerPhone?: string;
  overallRating: number;
  averageRating?: number;
  foodQualityRating: number;
  serviceSpeedRating: number;
  comment?: string;
  createdAt: string;
}

/**
 * Always computes the exact average between Food Quality and Service Speed
 * (e.g. Food 2/5 + Speed 3/5 => 2.5/5, never added).
 */
export function computeFeedbackAverage(fb: {
  foodQualityRating?: number;
  serviceSpeedRating?: number;
  overallRating?: number;
}): number {
  const food = Number(fb.foodQualityRating || 0);
  const speed = Number(fb.serviceSpeedRating || 0);
  if (food > 0 && speed > 0) {
    return Number(((food + speed) / 2).toFixed(1));
  }
  return Number(Number(fb.overallRating || 0).toFixed(1));
}

function AverageStarDisplay({ rating }: { rating: number }) {
  const clamped = Math.max(0, Math.min(5, rating));
  return (
    <div className="flex items-center gap-1.5">
      <div className="flex items-center gap-0.5">
        {[1, 2, 3, 4, 5].map((s) => {
          const fillPercent =
            clamped >= s ? 100 : clamped >= s - 0.75 && clamped > s - 1 ? 50 : 0;
          if (fillPercent === 100) {
            return (
              <Star key={s} className="w-3.5 h-3.5 fill-orange-500 text-orange-500" />
            );
          }
          if (fillPercent === 50) {
            return (
              <span key={s} className="relative inline-block w-3.5 h-3.5">
                <Star className="w-3.5 h-3.5 text-slate-300 dark:text-zinc-700" />
                <span className="absolute inset-0 overflow-hidden w-1/2">
                  <Star className="w-3.5 h-3.5 fill-orange-500 text-orange-500" />
                </span>
              </span>
            );
          }
          return (
            <Star key={s} className="w-3.5 h-3.5 text-slate-300 dark:text-zinc-700" />
          );
        })}
      </div>
      <span className="text-[11px] font-mono font-extrabold text-orange-500 tabular-nums">
        {clamped.toFixed(1)}/5
      </span>
    </div>
  );
}

export default function FeedbackManager() {
  const [feedbackList, setFeedbackList] = useState<FeedbackItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [ratingFilter, setRatingFilter] = useState<number>(0);
  const [datePreset, setDatePreset] = useState<FeedbackDatePreset>("ALL");
  const [startDate, setStartDate] = useState<string>("");
  const [endDate, setEndDate] = useState<string>("");
  const [pendingDeleteFeedback, setPendingDeleteFeedback] = useState<FeedbackItem | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [toastMsg, setToastMsg] = useState<{ text: string; type: "success" | "error" } | null>(
    null,
  );

  const { fetchWithAuth } = useAuth();

  const showToast = (text: string, type: "success" | "error" = "success") => {
    setToastMsg({ text, type });
    setTimeout(() => setToastMsg(null), 3000);
  };

  const applyDatePreset = (preset: FeedbackDatePreset) => {
    setDatePreset(preset);
    const now = new Date();
    const todayStr = getLocalDateString(now);

    if (preset === "ALL") {
      setStartDate("");
      setEndDate("");
    } else if (preset === "TODAY") {
      setStartDate(todayStr);
      setEndDate(todayStr);
    } else if (preset === "YESTERDAY") {
      const y = new Date(now);
      y.setDate(y.getDate() - 1);
      const yStr = getLocalDateString(y);
      setStartDate(yStr);
      setEndDate(yStr);
    } else if (preset === "LAST_7") {
      const d7 = new Date(now);
      d7.setDate(d7.getDate() - 6);
      setStartDate(getLocalDateString(d7));
      setEndDate(todayStr);
    } else if (preset === "MTD") {
      const firstOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
      setStartDate(getLocalDateString(firstOfMonth));
      setEndDate(todayStr);
    }
  };

  const fetchFeedback = async () => {
    let hydrated = false;
    try {
      const cached = await getCacheItem<FeedbackItem[]>("feedback");
      if (Array.isArray(cached) && cached.length > 0) {
        setFeedbackList(cached);
        setLoading(false);
        hydrated = true;
      }
    } catch {
      // ignore cache error
    }
    if (!hydrated) {
      setLoading(true);
    }
    try {
      const res = await fetchWithAuth("/api/portal/feedback");
      if (res.ok) {
        const data = await res.json();
        const list = Array.isArray(data) ? data : [];
        setFeedbackList(list);
        setCacheItem("feedback", list).catch(() => {});
        setLoading(false);
        return;
      }
    } catch {
      // Offline — fall back to cached feedback
    }
    if (!hydrated) {
      const cached = await getCacheItem<FeedbackItem[]>("feedback");
      if (Array.isArray(cached)) {
        setFeedbackList(cached);
      }
    }
    setLoading(false);
  };

  useEffect(() => {
    fetchFeedback();
    const onSynced = (evt: Event) => {
      const detail = evt instanceof CustomEvent ? evt.detail : null;
      if (detail && Array.isArray(detail.refreshedCaches) && detail.refreshedCaches.includes("feedback")) {
        getCacheItem<FeedbackItem[]>("feedback")
          .then((cached) => {
            if (Array.isArray(cached)) {
              setFeedbackList(cached);
              setLoading(false);
            }
          })
          .catch(() => {});
        return;
      }
      fetchFeedback();
    };
    window.addEventListener("kota-data-synced", onSynced);
    return () => window.removeEventListener("kota-data-synced", onSynced);
  }, []);

  const handleConfirmDelete = async () => {
    if (!pendingDeleteFeedback || isDeleting) return;
    const id = pendingDeleteFeedback.id;
    setIsDeleting(true);
    try {
      const res = await fetchWithAuth(`/api/portal/feedback/${id}`, {
        method: "DELETE",
      });
      if (res.ok) {
        setFeedbackList((prev) => {
          const next = prev.filter((f) => f.id !== id);
          setCacheItem("feedback", next).catch(() => {});
          return next;
        });
        setPendingDeleteFeedback(null);
        showToast("Feedback entry removed");
      } else {
        const err = await res.json().catch(() => ({}));
        showToast(err.error || "Failed to delete feedback", "error");
      }
    } catch {
      showToast("Network error deleting feedback", "error");
    } finally {
      setIsDeleting(false);
    }
  };

  const filtered = useMemo(() => {
    return feedbackList.filter((fb) => {
      // Date range filter (local calendar YYYY-MM-DD)
      if (startDate || endDate) {
        const fbDate = new Date(fb.createdAt);
        if (!Number.isNaN(fbDate.getTime())) {
          const fbDayStr = getLocalDateString(fbDate);
          if (startDate && fbDayStr < startDate) return false;
          if (endDate && fbDayStr > endDate) return false;
        }
      }

      // Average star filter (e.g. 2.5 falls into 2★ bucket, 5.0 into 5★)
      if (ratingFilter > 0) {
        const avg = computeFeedbackAverage(fb);
        if (Math.floor(avg) !== ratingFilter) return false;
      }

      if (search.trim()) {
        const q = search.toLowerCase();
        return (
          (fb.ticketNumber || "").toLowerCase().includes(q) ||
          (fb.customerName || "").toLowerCase().includes(q) ||
          (fb.customerPhone || "").toLowerCase().includes(q) ||
          (fb.comment || "").toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [feedbackList, startDate, endDate, ratingFilter, search]);

  const stats = useMemo(() => {
    const count = filtered.length;
    if (count === 0) {
      return { count: 0, avgOverall: 0, avgFood: 0, avgService: 0 };
    }
    const sumOverall = filtered.reduce((s, f) => s + computeFeedbackAverage(f), 0);
    const sumFood = filtered.reduce((s, f) => s + (f.foodQualityRating || 0), 0);
    const sumService = filtered.reduce((s, f) => s + (f.serviceSpeedRating || 0), 0);
    return {
      count,
      avgOverall: sumOverall / count,
      avgFood: sumFood / count,
      avgService: sumService / count,
    };
  }, [filtered]);

  const dateRangeLabel =
    startDate || endDate
      ? `${startDate || "Start"} to ${endDate || "Today"}`
      : "All Dates";

  const buildReportConfig = () => ({
    title: "Customer QR Feedback Report",
    subtitle: `${dateRangeLabel} · ${filtered.length} Review(s)`,
    filename: `kota-nation-customer-feedback-${startDate || getLocalDateString()}`,
    summary: [
      { label: "Total Reviews", value: String(stats.count) },
      { label: "Avg Rating", value: `${stats.avgOverall.toFixed(1)} / 5` },
      { label: "Food Quality", value: `${stats.avgFood.toFixed(1)} / 5` },
      { label: "Service Speed", value: `${stats.avgService.toFixed(1)} / 5` },
    ],
    headers: [
      "Ticket #",
      "Date",
      "Customer",
      "Phone",
      "Average",
      "Food",
      "Speed",
      "Comment",
    ],
    rows: filtered.map((f) => [
      f.ticketNumber,
      new Date(f.createdAt).toLocaleString(),
      f.customerName || "Valued Guest",
      f.customerPhone || "—",
      `${computeFeedbackAverage(f).toFixed(1)}/5`,
      `${f.foodQualityRating}/5`,
      `${f.serviceSpeedRating}/5`,
      f.comment || "—",
    ]),
  });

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

      {/* Header & Date + Export Controls */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-extrabold text-slate-900 dark:text-white tracking-tight leading-tight">
            Customer Feedback (QR Portal)
          </h2>
          <p className="text-[11px] text-slate-500 dark:text-zinc-400">
            Ratings submitted via QR code · Stars show average of Food &amp; Speed
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Date Preset Switcher */}
          <div className="inline-flex flex-wrap p-0.5 rounded-lg bg-white dark:bg-[#121214] border border-slate-200 dark:border-zinc-800">
            {[
              { id: "ALL", label: "All" },
              { id: "TODAY", label: "Today" },
              { id: "YESTERDAY", label: "Yesterday" },
              { id: "LAST_7", label: "7D" },
              { id: "MTD", label: "MTD" },
            ].map((btn) => (
              <button
                key={btn.id}
                type="button"
                onClick={() => applyDatePreset(btn.id as FeedbackDatePreset)}
                className={`px-2 py-1 rounded-md text-xs font-bold cursor-pointer ${
                  datePreset === btn.id
                    ? "bg-gradient-to-r from-[#DC2626] to-[#EA580C] text-white"
                    : "text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white"
                }`}
              >
                {btn.label}
              </button>
            ))}
          </div>

          {/* Custom Date Range Inputs */}
          <div className="flex items-center gap-1 bg-white dark:bg-[#121214] px-2 py-1 rounded-lg border border-slate-200 dark:border-zinc-800">
            <Calendar className="w-3.5 h-3.5 text-red-600 shrink-0" />
            <input
              type="date"
              value={startDate}
              onChange={(e) => {
                setDatePreset("CUSTOM");
                setStartDate(e.target.value);
              }}
              aria-label="Feedback start date"
              className="text-[11px] font-mono bg-transparent text-slate-900 dark:text-white focus:outline-none"
            />
            <span className="text-xs text-slate-400">-</span>
            <input
              type="date"
              value={endDate}
              onChange={(e) => {
                setDatePreset("CUSTOM");
                setEndDate(e.target.value);
              }}
              aria-label="Feedback end date"
              className="text-[11px] font-mono bg-transparent text-slate-900 dark:text-white focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={() => printReportDocument(buildReportConfig())}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-200 text-xs font-bold hover:border-red-500 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5 text-red-600" />
            <span>Print</span>
          </button>
          <button
            type="button"
            onClick={() => exportReportToPdf(buildReportConfig())}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-200 text-xs font-bold hover:border-red-500 cursor-pointer"
          >
            <FileText className="w-3.5 h-3.5 text-orange-500" />
            <span>PDF</span>
          </button>
          <button
            type="button"
            onClick={() => exportReportToCsv(buildReportConfig())}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 dark:bg-zinc-800 text-white text-xs font-bold hover:bg-slate-800 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>CSV</span>
          </button>
          <button
            type="button"
            onClick={fetchFeedback}
            className="p-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-300 hover:text-red-600 cursor-pointer"
            title="Refresh Feedback"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Compact Tablet KPI Strip (Reflects Active Date & Search Filter) */}
      <div className="shrink-0 grid grid-cols-2 sm:grid-cols-4 gap-2">
        <div className="px-3 py-2 rounded-lg bg-white dark:bg-[#121214] border border-slate-200 dark:border-zinc-800">
          <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400">
            Total Reviews
          </p>
          <p className="text-base font-extrabold font-mono tabular-nums text-slate-900 dark:text-white mt-0.5 leading-tight">
            {stats.count}
          </p>
        </div>
        <div className="px-3 py-2 rounded-lg bg-white dark:bg-[#121214] border border-slate-200 dark:border-zinc-800">
          <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400">
            Average Rating
          </p>
          <p className="text-base font-extrabold font-mono tabular-nums text-orange-500 mt-0.5 leading-tight">
            {stats.avgOverall.toFixed(1)} ★
          </p>
        </div>
        <div className="px-3 py-2 rounded-lg bg-white dark:bg-[#121214] border border-slate-200 dark:border-zinc-800">
          <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400">
            Food Quality
          </p>
          <p className="text-base font-extrabold font-mono tabular-nums text-emerald-600 dark:text-emerald-400 mt-0.5 leading-tight">
            {stats.avgFood.toFixed(1)} ★
          </p>
        </div>
        <div className="px-3 py-2 rounded-lg bg-white dark:bg-[#121214] border border-slate-200 dark:border-zinc-800">
          <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400">
            Service Speed
          </p>
          <p className="text-base font-extrabold font-mono tabular-nums text-red-600 dark:text-red-400 mt-0.5 leading-tight">
            {stats.avgService.toFixed(1)} ★
          </p>
        </div>
      </div>

      {/* Filter & Feedback Table */}
      <div className="flex-1 min-h-0 bg-white dark:bg-[#121214] rounded-xl border border-slate-200 dark:border-zinc-800 overflow-hidden flex flex-col">
        <div className="shrink-0 p-2.5 border-b border-slate-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-2 bg-slate-50/60 dark:bg-[#0B0B0C]/60">
          <div className="flex items-center gap-1 flex-wrap">
            {[0, 5, 4, 3, 2, 1].map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRatingFilter(r)}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                  ratingFilter === r
                    ? "bg-gradient-to-r from-[#DC2626] to-[#EA580C] text-white"
                    : "bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-400"
                }`}
              >
                {r === 0 ? "All Stars" : `${r} ★`}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search ticket, guest, comment..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-red-600"
            />
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-auto">
          <table className="w-full text-left border-collapse">
            <thead className="sticky top-0 z-10 bg-slate-50 dark:bg-zinc-900">
              <tr className="border-b border-slate-200 dark:border-zinc-800 text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
                <th className="py-2.5 px-3">Ticket &amp; Date</th>
                <th className="py-2.5 px-3">Customer</th>
                <th className="py-2.5 px-3">Average Rating</th>
                <th className="py-2.5 px-3">Comment</th>
                <th className="py-2.5 px-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/70 dark:divide-zinc-800/70 text-xs">
              {loading ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-slate-400">
                    Loading customer feedback...
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-slate-400">
                    <MessageSquare className="w-7 h-7 mx-auto mb-1.5 opacity-40" />
                    No customer feedback found for the selected filter.
                  </td>
                </tr>
              ) : (
                filtered.map((fb) => {
                  const avg = computeFeedbackAverage(fb);
                  return (
                    <tr
                      key={fb.id}
                      className="hover:bg-slate-50/80 dark:hover:bg-zinc-900/40"
                    >
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span className="px-2 py-0.5 rounded bg-red-600/10 text-red-600 dark:text-orange-400 font-mono font-bold text-[11px]">
                          {fb.ticketNumber}
                        </span>
                        <div className="flex items-center gap-1 text-[10px] text-slate-400 font-mono mt-1">
                          <Clock className="w-3 h-3" />
                          {new Date(fb.createdAt).toLocaleString()}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-bold text-slate-900 dark:text-white">
                          {fb.customerName || "Valued Guest"}
                        </div>
                        {fb.customerPhone && (
                          <div className="flex items-center gap-1 text-[10px] text-slate-500 font-mono">
                            <Phone className="w-2.5 h-2.5" /> {fb.customerPhone}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <AverageStarDisplay rating={avg} />
                        <div className="text-[10px] text-slate-500 font-mono mt-0.5">
                          Food: {fb.foodQualityRating}/5 · Speed: {fb.serviceSpeedRating}/5
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-slate-700 dark:text-zinc-300 max-w-md">
                        {fb.comment ? (
                          <p className="leading-snug">{fb.comment}</p>
                        ) : (
                          <span className="italic text-slate-400">No written comment</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        <button
                          type="button"
                          onClick={() => setPendingDeleteFeedback(fb)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-500/10 cursor-pointer"
                          title="Delete feedback"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Delete Feedback Confirmation Modal */}
      {pendingDeleteFeedback && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#121214] border border-red-500/40 rounded-2xl max-w-sm w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-red-500/15 border border-red-500/30 text-red-600 dark:text-red-400 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  Delete Feedback Entry
                </h3>
                <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                  Remove feedback for{" "}
                  <strong className="font-mono text-slate-900 dark:text-white">
                    {pendingDeleteFeedback.ticketNumber}
                  </strong>{" "}
                  by {pendingDeleteFeedback.customerName || "Valued Guest"}?
                </p>
              </div>
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => setPendingDeleteFeedback(null)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex gap-2.5">
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => setPendingDeleteFeedback(null)}
                className="flex-1 py-2 rounded-xl border border-slate-200 dark:border-zinc-800 text-xs font-bold text-slate-700 dark:text-zinc-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDeleting}
                onClick={handleConfirmDelete}
                className="flex-1 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-extrabold cursor-pointer disabled:opacity-50"
              >
                {isDeleting ? "Deleting..." : "Confirm Delete"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
