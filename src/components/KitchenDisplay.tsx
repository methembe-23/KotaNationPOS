import React, { useState, useEffect } from "react";
import { useAuth } from "./AuthContext.tsx";
import {
  Clock,
  CheckCircle2,
  ChefHat,
  Utensils,
  ShoppingBag,
  ArrowUpDown,
  RefreshCw,
  Printer,
  AlertCircle,
} from "lucide-react";
import { print58mmThermalSlip } from "../lib/receiptPrint58mm";
import { apiFetch, subscribeKitchenTickets } from "../lib/firestoreApi";
import { auth } from "../lib/firebase";
import {
  getCacheItem,
  setCacheItem,
  queueOfflineMutation,
} from "../lib/offlineSync";

function getLocalDateKey(input: Date | string): string {
  const d = typeof input === "string" ? new Date(input) : input;
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export interface KitchenTicket {
  id: number;
  ticketNumber: string;
  orderType: string;
  kitchenStatus: "PENDING" | "IN_PREPARATION" | "READY" | "COMPLETED";
  cookingNotes?: string;
  date: string;
  cashierName?: string;
  items: {
    id: number;
    itemId: number;
    name: string;
    category: string;
    subCategory?: string;
    addons?: string;
    cookingNotes?: string;
    quantity: number;
  }[];
}

export default function KitchenDisplay({
  isSidebarCollapsed = false,
}: {
  isSidebarCollapsed?: boolean;
}) {
  const { token, fetchWithAuth } = useAuth();
  const [tickets, setTickets] = useState<KitchenTicket[]>([]);
  const [loading, setLoading] = useState(true);
  const [sortOrder, setSortOrder] = useState<"NEWEST" | "OLDEST">("OLDEST");
  const [showCompleted, setShowCompleted] = useState(false);
  const [updatingId, setUpdatingId] = useState<number | null>(null);
  const [slipTicket, setSlipTicket] = useState<KitchenTicket | null>(null);

  const applyTicketFilter = (list: KitchenTicket[], todayLocal: string) => {
    return list.filter((t: KitchenTicket) => {
      if (t.kitchenStatus === "COMPLETED") {
        return showCompleted && getLocalDateKey(t.date) === todayLocal;
      }
      return true;
    });
  };

  const fetchTickets = async () => {
    if (!token) return;
    const todayLocal = getLocalDateKey(new Date());
    try {
      if (!navigator.onLine) {
        throw new Error("OFFLINE");
      }
      const res = await fetchWithAuth(
        `/api/kds/tickets?includeCompleted=${showCompleted}&date=${todayLocal}`,
      );
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data)) {
          // Keep local offline-created tickets (negative IDs) merged until they sync
          const existingCache = (await getCacheItem<KitchenTicket[]>("kds_tickets")) || [];
          const offlineLocalTickets = existingCache.filter((t) => t.id < 0);
          const mergedAll = [...offlineLocalTickets, ...data];
          setCacheItem("kds_tickets", mergedAll).catch(() => {});
          setTickets(applyTicketFilter(mergedAll, todayLocal));
          setLoading(false);
          return;
        }
      }
    } catch {
      // Offline — load cached KDS tickets (includes offline POS orders)
    }
    const cached = await getCacheItem<KitchenTicket[]>("kds_tickets");
    if (Array.isArray(cached)) {
      setTickets(applyTicketFilter(cached, todayLocal));
    }
    setLoading(false);
  };

  useEffect(() => {
    const todayLocal = getLocalDateKey(new Date());
    getCacheItem<KitchenTicket[]>("kds_tickets")
      .then((cached) => {
        if (Array.isArray(cached) && cached.length > 0) {
          setTickets((prev) => (prev.length === 0 ? applyTicketFilter(cached, todayLocal) : prev));
          setLoading(false);
        }
      })
      .catch(() => {});

    let unsubLiveKds: (() => void) | null = null;
    if (auth.currentUser) {
      unsubLiveKds = subscribeKitchenTickets(
        { includeCompleted: showCompleted, date: todayLocal },
        (liveTickets) => {
          getCacheItem<KitchenTicket[]>("kds_tickets")
            .then((existingCache) => {
              const offlineLocalTickets = (existingCache || []).filter((t) => t.id < 0);
              const mergedAll = [...offlineLocalTickets, ...liveTickets];
              setCacheItem("kds_tickets", mergedAll).catch(() => {});
              setTickets(applyTicketFilter(mergedAll, getLocalDateKey(new Date())));
              setLoading(false);
            })
            .catch(() => {
              setTickets(applyTicketFilter(liveTickets, getLocalDateKey(new Date())));
              setLoading(false);
            });
        },
      );
    } else {
      fetchTickets();
    }

    const onSynced = (evt: Event) => {
      const detail = evt instanceof CustomEvent ? evt.detail : null;
      if (
        detail &&
        Array.isArray(detail.refreshedCaches) &&
        detail.refreshedCaches.includes("kds") &&
        !showCompleted
      ) {
        getCacheItem<KitchenTicket[]>("kds_tickets")
          .then((cached) => {
            if (Array.isArray(cached)) {
              setTickets(applyTicketFilter(cached, getLocalDateKey(new Date())));
              setLoading(false);
            }
          })
          .catch(() => {});
        return;
      }
      if (!auth.currentUser) {
        fetchTickets();
      }
    };
    const onOfflineUpdated = () => fetchTickets();
    window.addEventListener("kota-data-synced", onSynced);
    window.addEventListener("kota-offline-kds-updated", onOfflineUpdated);
    return () => {
      if (unsubLiveKds) unsubLiveKds();
      window.removeEventListener("kota-data-synced", onSynced);
      window.removeEventListener("kota-offline-kds-updated", onOfflineUpdated);
    };
  }, [token, showCompleted]);

  const updateTicketStatus = async (
    ticketId: number,
    nextStatus: "PENDING" | "IN_PREPARATION" | "READY" | "COMPLETED",
  ) => {
    setUpdatingId(ticketId);
    const updateLocalCacheAndState = async () => {
      const existingCache = (await getCacheItem<KitchenTicket[]>("kds_tickets")) || tickets;
      const updatedCache = existingCache.map((t) =>
        t.id === ticketId ? { ...t, kitchenStatus: nextStatus } : t,
      );
      await setCacheItem("kds_tickets", updatedCache);
      setTickets((prev) =>
        prev
          .map((t) =>
            t.id === ticketId ? { ...t, kitchenStatus: nextStatus } : t,
          )
          .filter((t) => showCompleted || t.kitchenStatus !== "COMPLETED"),
      );
    };

    try {
      if (
        ticketId < 0 ||
        !navigator.onLine ||
        !auth.currentUser ||
        Boolean(token && token.startsWith("offline-token"))
      ) {
        throw new Error("OFFLINE");
      }
      const res = await apiFetch(`/api/kds/tickets/${ticketId}/status`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ kitchenStatus: nextStatus }),
      });
      if (res.ok) {
        await updateLocalCacheAndState();
      } else if (res.status >= 500 || res.status === 401) {
        throw new Error("OFFLINE");
      }
    } catch {
      // Offline: update local KDS cache immediately & queue mutation for server tickets
      await updateLocalCacheAndState();
      if (ticketId > 0) {
        await queueOfflineMutation({
          method: "PATCH",
          url: `/api/kds/tickets/${ticketId}/status`,
          body: { kitchenStatus: nextStatus },
          description: `KDS Ticket #${ticketId} -> ${nextStatus}`,
        });
      }
    } finally {
      setUpdatingId(null);
    }
  };

  const sortedTickets = React.useMemo(() => {
    const copy = [...tickets];
    copy.sort((a, b) => {
      const tA = new Date(a.date).getTime();
      const tB = new Date(b.date).getTime();
      return sortOrder === "NEWEST" ? tB - tA : tA - tB;
    });
    return copy;
  }, [tickets, sortOrder]);

  const counts = React.useMemo(() => {
    return {
      prep: tickets.filter(
        (t) =>
          t.kitchenStatus === "PENDING" || t.kitchenStatus === "IN_PREPARATION",
      ).length,
      ready: tickets.filter((t) => t.kitchenStatus === "READY").length,
    };
  }, [tickets]);

  const getElapsedMinutes = (dateStr: string) => {
    const diff = Date.now() - new Date(dateStr).getTime();
    return Math.max(0, Math.floor(diff / 60000));
  };

  return (
    <div className="h-full min-h-0 w-full flex flex-col gap-3 overflow-hidden transition-all duration-300 ease-in-out">
      {/* Compact Tablet KDS Header */}
      <div className="bg-[#121214] text-white rounded-xl p-3 border border-neutral-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-[#DC2626] to-[#EA580C] flex items-center justify-center shrink-0">
            <ChefHat className="w-4 h-4 text-white" />
          </div>
          <div>
            <h1 className="text-sm font-extrabold tracking-tight text-white">
              Kitchen Display (KDS)
            </h1>
            <p className="text-[11px] text-neutral-400">
              Simple Prep &rarr; Ready workflow
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2.5 text-xs font-semibold bg-[#0B0B0C] px-3 py-1.5 rounded-lg border border-neutral-800 font-mono tabular-nums">
            <span className="text-orange-400">
              Prep: <strong>{counts.prep}</strong>
            </span>
            <span className="text-neutral-600">·</span>
            <span className="text-emerald-400">
              Ready: <strong>{counts.ready}</strong>
            </span>
          </div>

          <button
            type="button"
            onClick={() =>
              setSortOrder(sortOrder === "OLDEST" ? "NEWEST" : "OLDEST")
            }
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-xs font-bold text-white cursor-pointer whitespace-nowrap"
          >
            <ArrowUpDown size={13} className="text-orange-400" />
            <span>{sortOrder === "OLDEST" ? "Oldest" : "Newest"}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowCompleted(!showCompleted)}
            className={`px-2.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer whitespace-nowrap ${
              showCompleted
                ? "bg-[#EA580C] text-white"
                : "bg-neutral-800 text-neutral-300 hover:bg-neutral-700"
            }`}
          >
            {showCompleted ? "Showing Today's Done" : "Show Done (Today)"}
          </button>

          <button
            type="button"
            onClick={fetchTickets}
            className="p-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-300 hover:text-white cursor-pointer"
            title="Refresh Queue"
          >
            <RefreshCw size={14} />
          </button>
        </div>
      </div>

      {/* Scrollable Tickets Grid (Header stays pinned) */}
      <div className="flex-1 min-h-0 overflow-y-auto pr-1">
        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {[1, 2, 3].map((n) => (
              <div
                key={n}
                className="h-48 rounded-xl bg-white dark:bg-[#121214] border border-neutral-200 dark:border-neutral-800 p-4 animate-pulse"
              />
            ))}
          </div>
        ) : sortedTickets.length === 0 ? (
          <div className="h-full min-h-[260px] bg-white dark:bg-[#121214] rounded-xl border border-neutral-200 dark:border-neutral-800 flex flex-col items-center justify-center p-6 text-center">
            <div className="w-12 h-12 rounded-xl bg-neutral-100 dark:bg-neutral-900 text-neutral-400 flex items-center justify-center mb-2.5">
              <ChefHat size={24} />
            </div>
            <h3 className="text-sm font-bold text-neutral-900 dark:text-white mb-1">
              No Active Kitchen Tickets
            </h3>
            <p className="text-xs text-neutral-500 max-w-xs">
              New meal orders from the POS will appear here for Prep and Ready tracking.
            </p>
          </div>
        ) : (
          <div
            className={`grid gap-3 pb-4 transition-all duration-300 ease-in-out ${
              isSidebarCollapsed
                ? "grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4"
                : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4"
            }`}
          >
            {sortedTickets.map((ticket) => {
              const elapsed = getElapsedMinutes(ticket.date);
              const isPrepStage =
                ticket.kitchenStatus === "PENDING" ||
                ticket.kitchenStatus === "IN_PREPARATION";
              const isReady = ticket.kitchenStatus === "READY";
              const isCompleted = ticket.kitchenStatus === "COMPLETED";

              return (
                <div
                  key={ticket.id}
                  className={`flex flex-col justify-between rounded-xl bg-white dark:bg-[#121214] border transition-all overflow-hidden ${
                    isPrepStage
                      ? "border-orange-500/80 shadow-sm"
                      : isReady
                        ? "border-emerald-500/80 shadow-sm"
                        : "border-neutral-200 dark:border-neutral-800 opacity-75"
                  }`}
                >
                  <div>
                    <div
                      className={`px-3 py-2.5 flex items-center justify-between border-b ${
                        isPrepStage
                          ? "bg-orange-500/10 border-orange-500/20"
                          : isReady
                            ? "bg-emerald-500/10 border-emerald-500/20"
                            : "bg-neutral-100 dark:bg-neutral-900 border-neutral-200 dark:border-neutral-800"
                      }`}
                    >
                      <div>
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono font-extrabold text-sm text-neutral-900 dark:text-white tabular-nums">
                            {ticket.ticketNumber}
                          </span>
                          <span className="text-[11px] font-bold text-neutral-600 dark:text-neutral-300 inline-flex items-center gap-1">
                            {ticket.orderType === "DINE_IN" ? (
                              <>
                                <Utensils size={11} className="text-red-500" />
                                Dine-In
                              </>
                            ) : (
                              <>
                                <ShoppingBag size={11} className="text-orange-500" />
                                Takeaway
                              </>
                            )}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 text-[10px] text-neutral-500 mt-0.5 font-mono tabular-nums">
                          <Clock size={10} />
                          <span>
                            {new Date(ticket.date).toLocaleTimeString([], {
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </span>
                          <span>·</span>
                          <span
                            className={
                              elapsed >= 15 && !isReady && !isCompleted
                                ? "text-red-600 font-bold"
                                : ""
                            }
                          >
                            {elapsed === 0 ? "Just now" : `${elapsed}m ago`}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-1">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-extrabold uppercase ${
                            isPrepStage
                              ? "bg-[#EA580C] text-white"
                              : isReady
                                ? "bg-emerald-600 text-white"
                                : "bg-neutral-200 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-400"
                          }`}
                        >
                          {isPrepStage ? "Prep" : isReady ? "Ready" : "Done"}
                        </span>
                        <button
                          type="button"
                          onClick={() => setSlipTicket(ticket)}
                          className="p-1 rounded-md text-neutral-500 hover:text-neutral-900 dark:hover:text-white cursor-pointer"
                          title="Print Slip"
                        >
                          <Printer size={13} />
                        </button>
                      </div>
                    </div>

                    <div className="p-3 space-y-2">
                      {ticket.items.map((item, idx) => (
                        <div
                          key={idx}
                          className="pb-1.5 border-b border-neutral-100 dark:border-neutral-800/80 last:border-b-0 last:pb-0 flex items-center gap-2"
                        >
                          <span className="font-mono font-extrabold text-xs px-1.5 py-0.5 rounded bg-red-600/10 text-[#DC2626] dark:bg-red-500/20 dark:text-red-400 tabular-nums shrink-0">
                            {item.quantity}x
                          </span>
                          <span className="font-bold text-xs text-neutral-900 dark:text-white leading-snug">
                            {item.name}
                          </span>
                        </div>
                      ))}

                      {ticket.cookingNotes && (
                        <div className="p-2 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/50 text-[11px] text-amber-900 dark:text-amber-300 flex items-start gap-1.5">
                          <AlertCircle size={13} className="text-amber-600 shrink-0 mt-0.5" />
                          <span>{ticket.cookingNotes}</span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Straightforward Prep -> Ready -> Done Action Bar */}
                  <div className="p-2.5 bg-neutral-50 dark:bg-[#0B0B0C] border-t border-neutral-200 dark:border-neutral-800 flex items-center gap-1.5">
                    {isPrepStage && (
                      <>
                        {ticket.kitchenStatus === "PENDING" && (
                          <button
                            type="button"
                            disabled={updatingId === ticket.id}
                            onClick={() =>
                              updateTicketStatus(ticket.id, "IN_PREPARATION")
                            }
                            className="flex-1 py-2 px-2.5 rounded-lg bg-[#EA580C] hover:bg-[#DC2626] text-white font-bold text-xs transition-colors cursor-pointer"
                          >
                            Prep
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={updatingId === ticket.id}
                          onClick={() => updateTicketStatus(ticket.id, "READY")}
                          className="flex-1 py-2 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs transition-colors flex items-center justify-center gap-1 cursor-pointer"
                        >
                          <CheckCircle2 size={13} />
                          <span>Ready</span>
                        </button>
                      </>
                    )}

                    {isReady && (
                      <button
                        type="button"
                        disabled={updatingId === ticket.id}
                        onClick={() => updateTicketStatus(ticket.id, "COMPLETED")}
                        className="w-full py-2 px-3 rounded-lg bg-neutral-900 dark:bg-neutral-800 hover:bg-neutral-800 dark:hover:bg-neutral-700 text-white font-bold text-xs transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <CheckCircle2 size={13} />
                        <span>Done / Collect</span>
                      </button>
                    )}

                    {isCompleted && (
                      <button
                        type="button"
                        disabled={updatingId === ticket.id}
                        onClick={() =>
                          updateTicketStatus(ticket.id, "IN_PREPARATION")
                        }
                        className="w-full py-1.5 px-3 rounded-lg border border-neutral-300 dark:border-neutral-700 text-neutral-700 dark:text-neutral-300 font-semibold text-xs hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
                      >
                        Return to Prep
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 58mm Kitchen Slip Modal (Tablet-fitted & scrollable) */}
      {slipTicket && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-2.5 sm:p-4 animate-fade">
          <div className="bg-white text-black rounded-2xl shadow-2xl w-full max-w-[270px] max-h-[calc(100dvh-1.5rem)] flex flex-col overflow-hidden animate-modal">
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-3 font-mono text-[10px] border-b border-dashed border-neutral-300 print-only">
              <div className="text-center border-b-2 border-dashed border-black pb-2 mb-2">
                <img
                  src="/NATION.png"
                  alt="Kota Nation Receipt Logo"
                  className="w-20 h-auto mx-auto mb-1 object-contain"
                />
                <div className="text-[10px] font-bold">KITCHEN PREP SLIP</div>
                <div className="mt-1 text-sm font-extrabold">
                  {slipTicket.ticketNumber}
                </div>
                <div className="text-[9px] font-bold uppercase mt-0.5">
                  [{slipTicket.orderType.replace("_", "-")}]
                </div>
                <div className="text-[9px] text-neutral-600 mt-0.5">
                  {new Date(slipTicket.date).toLocaleString()}
                </div>
              </div>

              <div className="space-y-1.5 mb-2">
                {slipTicket.items.map((item, i) => (
                  <div key={i} className="border-b border-neutral-200 pb-1">
                    <div className="font-extrabold text-[11px]">
                      {item.quantity}x {item.name}
                    </div>
                  </div>
                ))}
              </div>

              {slipTicket.cookingNotes && (
                <div className="border-t-2 border-dashed border-black pt-1.5 text-[10px] font-bold">
                  NOTES: {slipTicket.cookingNotes}
                </div>
              )}
            </div>

            <div className="shrink-0 p-2.5 bg-neutral-100 flex items-center gap-2 no-print">
              <button
                type="button"
                onClick={() => setSlipTicket(null)}
                className="flex-1 py-2 px-2.5 rounded-lg bg-white border border-neutral-300 text-neutral-800 font-bold text-xs cursor-pointer"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() =>
                  print58mmThermalSlip({
                    mode: "KITCHEN_SLIP",
                    ticketNumber: slipTicket.ticketNumber,
                    orderType: slipTicket.orderType,
                    timestamp: slipTicket.date,
                    cashierName: slipTicket.cashierName,
                    cookingNotes: slipTicket.cookingNotes,
                    items: slipTicket.items.map((item) => ({
                      name: item.name,
                      category: item.category,
                      quantity: item.quantity,
                    })),
                  })
                }
                className="flex-1 py-2 px-2.5 rounded-lg bg-[#DC2626] hover:bg-[#B91C1C] text-white font-bold text-xs flex items-center justify-center gap-1 cursor-pointer"
              >
                <Printer size={13} />
                <span>Print Slip</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
