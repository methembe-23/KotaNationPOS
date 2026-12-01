import React, { useState, useEffect } from "react";
import {
  Star,
  CheckCircle2,
  ChefHat,
  MessageSquarePlus,
  X,
  AlertCircle,
} from "lucide-react";
import { computeFeedbackAverage } from "./FeedbackManager";
import { apiFetch } from "../lib/firestoreApi";
import { auth } from "../lib/firebase";

interface PortalOrder {
  id: number;
  ticketNumber: string;
  orderType: string;
  kitchenStatus: string;
  timestamp: string;
  items: {
    id: number;
    name: string;
    quantity: number;
  }[];
  feedback?: {
    id: number;
    customerName: string;
    overallRating: number;
    foodQualityRating: number;
    serviceSpeedRating: number;
    comment: string;
    createdAt: string;
  }[];
}

function HalfStarRow({ rating }: { rating: number }) {
  const clamped = Math.max(0, Math.min(5, rating));
  return (
    <div className="inline-flex items-center gap-1">
      <div className="flex items-center gap-0.5">
        {[1, 2, 3, 4, 5].map((s) => {
          const isFull = clamped >= s;
          const isHalf = !isFull && clamped >= s - 0.75 && clamped > s - 1;
          if (isFull) {
            return <Star key={s} className="w-4 h-4 fill-orange-500 text-orange-500" />;
          }
          if (isHalf) {
            return (
              <span key={s} className="relative inline-block w-4 h-4">
                <Star className="w-4 h-4 text-zinc-700" />
                <span className="absolute inset-0 overflow-hidden w-1/2">
                  <Star className="w-4 h-4 fill-orange-500 text-orange-500" />
                </span>
              </span>
            );
          }
          return <Star key={s} className="w-4 h-4 text-zinc-700" />;
        })}
      </div>
      <span className="text-xs font-mono font-extrabold text-orange-400 tabular-nums">
        {clamped.toFixed(1)}/5
      </span>
    </div>
  );
}

export default function CustomerPortal({
  initialTicketNumber,
  initialTxId,
  onClosePortal,
}: {
  initialTicketNumber?: string;
  initialTxId?: number;
  onClosePortal?: () => void;
}) {
  const [ticketQuery, setTicketQuery] = useState(initialTicketNumber || "");
  const [activeOrder, setActiveOrder] = useState<PortalOrder | null>(null);
  const [loading, setLoading] = useState(Boolean(initialTicketNumber || initialTxId));

  // Feedback form state (Average rating is automatically calculated from Food & Speed)
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [foodQualityRating, setFoodQualityRating] = useState(5);
  const [serviceSpeedRating, setServiceSpeedRating] = useState(5);
  const [comment, setComment] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submittedSuccess, setSubmittedSuccess] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isClosed, setIsClosed] = useState(false);

  const isStandaloneQrPortal =
    typeof window !== "undefined" &&
    (new URLSearchParams(window.location.search).has("portal") ||
      new URLSearchParams(window.location.search).has("ticket"));

  const handleCloseFeedback = () => {
    if (onClosePortal && !isStandaloneQrPortal) {
      onClosePortal();
      return;
    }
    setIsClosed(true);
    try {
      window.close();
    } catch {
      // Browser blocked programmatic tab close; closed confirmation state handles it cleanly
    }
  };

  const calculatedAverage = Number(
    ((foodQualityRating + serviceSpeedRating) / 2).toFixed(1),
  );

  const fetchPortalOrder = async (ticket?: string, txId?: number) => {
    if (!ticket && !txId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (ticket) params.set("ticket", ticket);
      if (txId && txId > 0) params.set("tx", String(txId));
      const res = await apiFetch(`/api/portal/order?${params.toString()}`);
      if (res.ok) {
        const data = await res.json();
        setActiveOrder(data.order || null);
        if (data.order?.ticketNumber && !ticketQuery) {
          setTicketQuery(data.order.ticketNumber);
        }
      }
    } catch {
      // Allow submitting feedback even if order lookup fails
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPortalOrder(initialTicketNumber, initialTxId);
  }, [initialTicketNumber, initialTxId]);

  const handleSubmitFeedback = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    const targetTicket = activeOrder?.ticketNumber || ticketQuery.trim() || "#GUEST";
    setSubmitting(true);
    try {
      if (!auth.currentUser) {
        setSubmitError(
          "Please submit feedback on a signed-in store terminal session.",
        );
        setSubmitting(false);
        return;
      }
      const res = await apiFetch("/api/portal/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          transactionId: activeOrder?.id && activeOrder.id > 0 ? activeOrder.id : undefined,
          ticketNumber: targetTicket,
          customerName: customerName.trim() || "Valued Guest",
          customerPhone: customerPhone.trim(),
          overallRating: Math.round(calculatedAverage),
          foodQualityRating,
          serviceSpeedRating,
          comment: comment.trim(),
        }),
      });
      if (res.ok) {
        setSubmittedSuccess(true);
        setComment("");
        if (activeOrder?.ticketNumber || ticketQuery.trim()) {
          fetchPortalOrder(targetTicket, activeOrder?.id);
        }
        setTimeout(() => setSubmittedSuccess(false), 5000);
      } else {
        const err = await res.json().catch(() => ({}));
        setSubmitError(err.error || "Could not submit your feedback. Please try again.");
      }
    } catch {
      setSubmitError("Unable to reach server. Please check your internet connection.");
    } finally {
      setSubmitting(false);
    }
  };

  const renderStatusBadge = (status: string) => {
    const s = (status || "COMPLETED").toUpperCase();
    if (s === "PENDING" || s === "IN_PREPARATION" || s === "PREPARING") {
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-extrabold bg-orange-500/15 text-orange-400 border border-orange-500/30">
          <ChefHat className="w-3.5 h-3.5" /> Preparing Your Order
        </span>
      );
    }
    if (s === "READY") {
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-extrabold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
          <CheckCircle2 className="w-3.5 h-3.5" /> Ready for Collection
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-extrabold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
        <CheckCircle2 className="w-3.5 h-3.5" /> Completed
      </span>
    );
  };

  if (isClosed) {
    return (
      <div className="min-h-screen bg-[#0B0B0C] text-white font-sans flex items-center justify-center p-4">
        <div className="max-w-sm w-full bg-[#121214] border border-zinc-800 rounded-2xl p-6 text-center space-y-4 shadow-xl">
          <img
            src="/KOTA.png"
            alt="Kota Nation Logo"
            className="w-16 h-16 rounded-2xl object-contain bg-[#0B0B0C] border border-red-500/40 shadow-md mx-auto"
          />
          <div>
            <h2 className="text-lg font-black text-white">Thank You!</h2>
            <p className="text-xs text-zinc-400 mt-1">
              You may now close this window.
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0B0B0C] text-white font-sans flex flex-col">
      {/* Top Bar with KOTA.png as System Logo */}
      <header className="border-b border-zinc-800 bg-[#121214]/90 backdrop-blur-md sticky top-0 z-30">
        <div className="max-w-2xl mx-auto px-4 py-3.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <img
              src="/KOTA.png"
              alt="Kota Nation Logo"
              className="w-10 h-10 rounded-xl object-contain bg-[#0B0B0C] border border-red-500/40 shadow-md"
            />
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-black tracking-tight text-white">
                  Kota Nation
                </h1>
                <span className="px-2 py-0.5 rounded text-[10px] font-extrabold uppercase bg-red-600/20 text-orange-400 border border-red-500/30">
                  Feedback QR
                </span>
              </div>
              <p className="text-xs text-zinc-400">
                Rate Your Meal &amp; Counter Service
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleCloseFeedback}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs font-extrabold text-zinc-200 cursor-pointer"
          >
            <X className="w-3.5 h-3.5 text-orange-400" />
            <span>Close</span>
          </button>
        </div>
      </header>

      {/* Primary Guest Feedback Form */}
      <main className="flex-1 max-w-2xl w-full mx-auto px-4 py-6 space-y-5">
        <div className="bg-[#121214] border border-zinc-800 rounded-2xl p-5 sm:p-6 space-y-5 shadow-xl">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-800 pb-4">
            <div>
              <div className="inline-flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-orange-400">
                <MessageSquarePlus className="w-3.5 h-3.5" />
                <span>Guest Feedback</span>
              </div>
              <h2 className="text-lg sm:text-xl font-black text-white mt-0.5">
                How was your Kota Nation experience?
              </h2>
              <p className="text-xs text-zinc-400 mt-0.5">
                Your rating goes directly to our Kitchen &amp; Management team to keep improving.
              </p>
            </div>

            {activeOrder && !loading && (
              <div className="flex flex-col items-end gap-1.5">
                <span className="px-2.5 py-0.5 rounded bg-red-600/15 border border-red-500/30 text-orange-400 font-mono font-extrabold text-xs">
                  Order {activeOrder.ticketNumber}
                </span>
                {renderStatusBadge(activeOrder.kitchenStatus)}
              </div>
            )}
          </div>

          {submittedSuccess && (
            <div className="p-3.5 rounded-xl bg-emerald-950/80 border border-emerald-700 text-emerald-200 text-xs font-bold flex items-center gap-2.5">
              <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
              <span>
                Thank you! Your feedback for{" "}
                {activeOrder?.ticketNumber || ticketQuery || "your visit"} has been saved.
              </span>
            </div>
          )}

          {submitError && (
            <div className="p-3.5 rounded-xl bg-red-950/80 border border-red-700 text-red-200 text-xs font-bold flex items-center gap-2.5">
              <AlertCircle className="w-5 h-5 text-red-400 shrink-0" />
              <span>{submitError}</span>
            </div>
          )}

          <form onSubmit={handleSubmitFeedback} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-bold text-zinc-300 mb-1">
                  Order Ticket #
                </label>
                <input
                  type="text"
                  placeholder="#ORD-1001"
                  value={ticketQuery}
                  onChange={(e) => setTicketQuery(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono font-bold bg-zinc-900 border border-zinc-800 rounded-xl text-orange-400 placeholder-zinc-500"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-zinc-300 mb-1">
                  Your Name (Optional)
                </label>
                <input
                  type="text"
                  placeholder="e.g. Tendai M."
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-zinc-900 border border-zinc-800 rounded-xl text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-zinc-300 mb-1">
                  Phone / WhatsApp (Optional)
                </label>
                <input
                  type="text"
                  placeholder="e.g. +263 77..."
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-zinc-900 border border-zinc-800 rounded-xl text-white"
                />
              </div>
            </div>

            {/* Food & Speed Star Rating Pickers */}
            <div className="space-y-2.5">
              {[
                {
                  label: "Food Quality & Taste",
                  value: foodQualityRating,
                  setter: setFoodQualityRating,
                },
                {
                  label: "Prep & Counter Speed",
                  value: serviceSpeedRating,
                  setter: setServiceSpeedRating,
                },
              ].map((row) => (
                <div
                  key={row.label}
                  className="p-3.5 rounded-xl bg-zinc-900/90 border border-zinc-800 flex flex-wrap items-center justify-between gap-2"
                >
                  <div>
                    <span className="text-xs font-bold text-zinc-200">{row.label}</span>
                    <span className="ml-2 text-[11px] font-mono text-zinc-400">
                      {row.value}/5
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {[1, 2, 3, 4, 5].map((star) => (
                      <button
                        key={star}
                        type="button"
                        onClick={() => row.setter(star)}
                        className="p-1 rounded-lg transition-transform hover:scale-110 cursor-pointer"
                        aria-label={`Rate ${row.label} ${star} out of 5`}
                      >
                        <Star
                          className={`w-6 h-6 ${
                            star <= row.value
                              ? "fill-orange-500 text-orange-500"
                              : "text-zinc-700"
                          }`}
                        />
                      </button>
                    ))}
                  </div>
                </div>
              ))}

              {/* Auto-Calculated Average Rating Preview */}
              <div className="px-3.5 py-2.5 rounded-xl bg-orange-500/10 border border-orange-500/25 flex items-center justify-between gap-2">
                <span className="text-xs font-extrabold text-orange-300">
                  Average Rating (Food &amp; Speed)
                </span>
                <HalfStarRow rating={calculatedAverage} />
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-zinc-300 mb-1">
                Comments or Suggestions (Optional)
              </label>
              <textarea
                rows={3}
                placeholder="Tell us what you loved or how we can improve..."
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-zinc-900 border border-zinc-800 rounded-xl text-white"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-3 rounded-xl bg-gradient-to-r from-[#DC2626] to-[#EA580C] hover:from-[#B91C1C] hover:to-[#C2410C] text-white text-xs font-extrabold shadow-lg shadow-red-600/25 cursor-pointer disabled:opacity-50"
            >
              {submitting ? "Submitting Feedback..." : "Submit Feedback"}
            </button>
          </form>

          {/* Submitted Feedback on this Ticket */}
          {activeOrder?.feedback && activeOrder.feedback.length > 0 && (
            <div className="pt-4 border-t border-zinc-800 space-y-2.5">
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-zinc-400">
                Recent Feedback for {activeOrder.ticketNumber}
              </h4>
              {activeOrder.feedback.map((fb) => (
                <div
                  key={fb.id}
                  className="p-3 rounded-xl bg-zinc-900 border border-zinc-800 text-xs space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-white">{fb.customerName}</span>
                    <HalfStarRow rating={computeFeedbackAverage(fb)} />
                  </div>
                  <div className="text-[10px] font-mono text-zinc-400">
                    Food: {fb.foodQualityRating}/5 · Speed: {fb.serviceSpeedRating}/5
                  </div>
                  {fb.comment && <p className="text-zinc-300">{fb.comment}</p>}
                </div>
              ))}
            </div>
          )}
        </div>
      </main>

      <footer className="py-3 text-center text-[11px] text-zinc-500">
        Powered by Sonic-Sync Solutions
      </footer>
    </div>
  );
}
