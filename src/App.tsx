import React, { useState, createContext, useContext, useEffect, lazy, Suspense } from "react";
import {
  ShoppingCart,
  Package,
  BarChart3,
  DollarSign,
  Menu,
  X,
  LogOut,
  Users,
  Settings as SettingsIcon,
  Sun,
  Moon,
  ChefHat,
  ShieldAlert,
  ShieldCheck,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Wifi,
  WifiOff,
  Battery,
  BatteryCharging,
  BatteryLow,
  Clock,
  RefreshCw,
} from "lucide-react";
import POS from "./components/POS";
import Login from "./components/Login";
import { AuthProvider, useAuth } from "./components/AuthContext";

const loadKitchenDisplay = () => import("./components/KitchenDisplay");
const loadInventoryManager = () => import("./components/InventoryManager");
const loadAnalytics = () => import("./components/Analytics");
const loadFinanceManager = () => import("./components/FinanceManager");
const loadFeedbackManager = () => import("./components/FeedbackManager");
const loadUserManagement = () => import("./components/UserManagement");
const loadSettings = () => import("./components/Settings");
const loadLicenseManager = () => import("./components/LicenseManager");
const loadCustomerPortal = () => import("./components/CustomerPortal");

const KitchenDisplay = lazy(loadKitchenDisplay);
const InventoryManager = lazy(loadInventoryManager);
const Analytics = lazy(loadAnalytics);
const FinanceManager = lazy(loadFinanceManager);
const FeedbackManager = lazy(loadFeedbackManager);
const UserManagement = lazy(loadUserManagement);
const Settings = lazy(loadSettings);
const LicenseManager = lazy(loadLicenseManager);
const CustomerPortal = lazy(loadCustomerPortal);

const TAB_PREFETCHERS: Partial<Record<string, () => Promise<any>>> = {
  kitchen: loadKitchenDisplay,
  inventory: loadInventoryManager,
  analytics: loadAnalytics,
  finance: loadFinanceManager,
  feedback: loadFeedbackManager,
  users: loadUserManagement,
  settings: loadSettings,
  license: loadLicenseManager,
};

const prefetchedTabs = new Set<string>();
function prefetchTab(tabId: string) {
  if (prefetchedTabs.has(tabId)) return;
  const loader = TAB_PREFETCHERS[tabId];
  if (loader) {
    prefetchedTabs.add(tabId);
    loader().catch(() => {
      prefetchedTabs.delete(tabId);
    });
  }
}
import { safeStorage } from "./lib/safeStorage";
import {
  initDB,
  syncAllOnlineData,
  getTotalPendingSyncCount,
  getCacheItem,
} from "./lib/offlineSync";
import { bluetoothPrinter } from "./lib/bluetoothPrinter";
import { getLicenseStatusSummary } from "./lib/licenseStatus";

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  declare props: { children: React.ReactNode };
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      let parsedMsg = this.state.error.message;
      try {
        const parsed = JSON.parse(parsedMsg);
        if (parsed?.error) {
          parsedMsg = `${parsed.error} (${parsed.operationType} on ${parsed.path || "database"})`;
        }
      } catch {
        // non-json error message
      }
      return (
        <div className="min-h-screen bg-[#0B0B0C] text-white flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-[#121214] border border-red-800/60 rounded-2xl p-6 text-center space-y-4 shadow-2xl">
            <div className="w-12 h-12 rounded-xl bg-red-600/20 text-red-400 flex items-center justify-center mx-auto">
              <ShieldAlert className="w-6 h-6" />
            </div>
            <h2 className="text-lg font-extrabold">Unexpected Terminal Error</h2>
            <p className="text-xs text-neutral-400 break-words">{parsedMsg}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-[#DC2626] to-[#EA580C] text-xs font-extrabold text-white cursor-pointer"
            >
              Reload Application
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

type Currency = "USD" | "ZAR";

interface CurrencyContextType {
  currency: Currency;
  setCurrency: (c: Currency) => void;
  zarRate: number;
  setZarRate: (r: number) => void;
  formatCurrency: (amountInUSD: number) => string;
}

export const CurrencyContext = createContext<CurrencyContextType>({
  currency: "USD",
  setCurrency: () => {},
  zarRate: 18.5,
  setZarRate: () => {},
  formatCurrency: (amount) => `$${(Number(amount) || 0).toFixed(2)}`,
});

export const useCurrency = () => useContext(CurrencyContext);

type TabId =
  | "pos"
  | "kitchen"
  | "inventory"
  | "finance"
  | "analytics"
  | "feedback"
  | "users"
  | "settings"
  | "license";

const DEFAULT_PERMISSIONS: Record<string, string[]> = {
  SUPER_ADMIN: [
    "pos",
    "kitchen",
    "inventory",
    "analytics",
    "finance",
    "feedback",
    "users",
    "settings",
    "license",
  ],
  ADMIN: [
    "pos",
    "kitchen",
    "inventory",
    "analytics",
    "finance",
    "feedback",
    "users",
    "settings",
  ],
  CASHIER: ["pos", "kitchen"],
  SHOPKEEPER: ["pos", "kitchen"],
  KITCHEN: ["kitchen"],
};

function useDeviceSignals() {
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== "undefined" ? navigator.onLine : true
  );
  const [batteryLevel, setBatteryLevel] = useState<number | null>(null);
  const [batteryCharging, setBatteryCharging] = useState<boolean>(false);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    let batteryRef: any = null;
    const syncBattery = () => {
      if (!batteryRef) return;
      setBatteryLevel(Math.round((batteryRef.level ?? 1) * 100));
      setBatteryCharging(Boolean(batteryRef.charging));
    };

    const navAny = navigator as any;
    if (navAny && typeof navAny.getBattery === "function") {
      navAny
        .getBattery()
        .then((bat: any) => {
          batteryRef = bat;
          syncBattery();
          bat.addEventListener("levelchange", syncBattery);
          bat.addEventListener("chargingchange", syncBattery);
        })
        .catch(() => {});
    }

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      if (batteryRef) {
        batteryRef.removeEventListener("levelchange", syncBattery);
        batteryRef.removeEventListener("chargingchange", syncBattery);
      }
    };
  }, []);

  return { isOnline, batteryLevel, batteryCharging };
}

function AppContent() {
  const [activeTab, setActiveTab] = useState<TabId>("pos");
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(() => {
    return safeStorage.getItem("sidebar_collapsed") === "true";
  });
  const [rolePermissions, setRolePermissions] =
    useState<Record<string, string[]>>(DEFAULT_PERMISSIONS);
  const [isDarkMode, setIsDarkMode] = useState(() => {
    return safeStorage.getItem("theme") === "dark";
  });

  const { isOnline, batteryLevel, batteryCharging } = useDeviceSignals();

  const [customerPortalTarget, setCustomerPortalTarget] = useState<{
    open: boolean;
    ticketNumber?: string;
    txId?: number;
  }>(() => {
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const portalParam = params.get("portal");
      const ticketParam = params.get("ticket");
      const txParam = params.get("tx");
      if (portalParam === "feedback" || portalParam === "customer" || ticketParam) {
        return {
          open: true,
          ticketNumber: ticketParam || undefined,
          txId: txParam ? parseInt(txParam, 10) : undefined,
        };
      }
    }
    return { open: false };
  });

  const [pendingSyncCount, setPendingSyncCount] = useState<number>(0);
  const [autoSyncToast, setAutoSyncToast] = useState<string | null>(null);

  const {
    user,
    token,
    firebaseAuthLoading,
    logout,
    isAuthenticated,
    fetchWithAuth,
    licenseExpiry,
    licenseExpired,
    inactivityCountdown,
    staySignedIn,
    applyLicenseSnapshot,
  } = useAuth();
  const { currency, setCurrency, setZarRate } = useCurrency();
  const licenseSummary = getLicenseStatusSummary(licenseExpiry, licenseExpired);

  useEffect(() => {
    if (firebaseAuthLoading || !isAuthenticated) return;
    fetchWithAuth("/api/settings")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && data.zar_rate) {
          const parsed = parseFloat(data.zar_rate);
          if (!isNaN(parsed) && parsed > 0) {
            setZarRate(parsed);
            safeStorage.setItem("zar_rate", String(parsed));
          }
        }
        if (data && data.quick_print_enabled !== undefined) {
          safeStorage.setItem("quick_print_enabled", String(data.quick_print_enabled));
        }
        if (data && data.tax_enabled !== undefined) {
          safeStorage.setItem("tax_enabled", String(data.tax_enabled));
        }
        if (data && data.tax_rate !== undefined) {
          safeStorage.setItem("tax_rate", String(data.tax_rate));
        }
      })
      .catch(() => {});
  }, [firebaseAuthLoading, isAuthenticated, fetchWithAuth, setZarRate]);

  const toggleSidebarCollapse = () => {
    setIsSidebarCollapsed((prev) => {
      const next = !prev;
      safeStorage.setItem("sidebar_collapsed", String(next));
      return next;
    });
  };

  useEffect(() => {
    if (isDarkMode) {
      document.documentElement.classList.add("dark");
      safeStorage.setItem("theme", "dark");
    } else {
      document.documentElement.classList.remove("dark");
      safeStorage.setItem("theme", "light");
    }
    const metaThemeColor = document.getElementById("theme-color-meta");
    if (metaThemeColor) {
      metaThemeColor.setAttribute("content", isDarkMode ? "#0B0B0C" : "#F8F9FA");
    }
  }, [isDarkMode]);

  // Track pending offline queue count
  useEffect(() => {
    const updatePending = () => {
      getTotalPendingSyncCount()
        .then(setPendingSyncCount)
        .catch(() => {});
    };
    updatePending();
    window.addEventListener("kota-pending-sync-changed", updatePending);
    window.addEventListener("kota-data-synced", updatePending);
    return () => {
      window.removeEventListener("kota-pending-sync-changed", updatePending);
      window.removeEventListener("kota-data-synced", updatePending);
    };
  }, []);

  // Load settings/RBAC + Full Offline Cache Sync when online & Auto-Sync on Reconnect
  useEffect(() => {
    if (!isAuthenticated) return;

    // Silently reconnect permanently paired thermal printer (never triggers picker dialog)
    bluetoothPrinter.tryAutoReconnect().catch(() => {});

    const applyCachedRolePermissions = () => {
      const cached = safeStorage.getItem("role_permissions_cache");
      if (cached) {
        try {
          const parsed = JSON.parse(cached);
          setRolePermissions({
            ...DEFAULT_PERMISSIONS,
            ...parsed,
            SUPER_ADMIN: DEFAULT_PERMISSIONS.SUPER_ADMIN,
          });
        } catch {
          // ignore
        }
      }
    };

    const runSync = async (isReconnectEvent = false) => {
      if (!navigator.onLine) {
        applyCachedRolePermissions();
        return;
      }

      const result = await syncAllOnlineData({
        token,
        userRole: user?.role,
        fetchWithAuth,
        onLicenseRefreshed: (licData) => {
          applyLicenseSnapshot(licData);
        },
      });

      // Apply refreshed settings (role_permissions + zar_rate)
      const cachedSettings = await getCacheItem<any>("settings").catch(() => null);
      if (cachedSettings) {
        if (cachedSettings.zar_rate) {
          const r = parseFloat(cachedSettings.zar_rate);
          if (!isNaN(r) && r > 0) setZarRate(r);
        }
        if (cachedSettings.role_permissions) {
          try {
            const parsed = JSON.parse(cachedSettings.role_permissions);
            setRolePermissions({
              ...DEFAULT_PERMISSIONS,
              ...parsed,
              SUPER_ADMIN: DEFAULT_PERMISSIONS.SUPER_ADMIN,
            });
          } catch {
            // ignore
          }
        }
      } else {
        applyCachedRolePermissions();
      }

      if (result.pushedCount > 0) {
        setAutoSyncToast(
          `Auto-synced ${result.pushedCount} offline record(s) & refreshed local cache`,
        );
        window.setTimeout(() => setAutoSyncToast(null), 4000);
      } else if (result.offlineTokenSkippedPush) {
        const pending = await getTotalPendingSyncCount().catch(() => 0);
        if (pending > 0) {
          setAutoSyncToast(
            `Back online — ${pending} offline record(s) waiting. Sign in online to sync.`,
          );
          window.setTimeout(() => setAutoSyncToast(null), 5000);
        }
      } else if (isReconnectEvent && result.refreshedCaches.length > 0) {
        setAutoSyncToast("Back online — local cache & license status synced");
        window.setTimeout(() => setAutoSyncToast(null), 3500);
      }
    };

    // Apply cached permissions synchronously first, then run full background sync after initial paint
    applyCachedRolePermissions();
    let initialSyncTimer: number | null = null;
    getTotalPendingSyncCount()
      .then((count) => {
        const delayMs = count > 0 ? 350 : 1500;
        initialSyncTimer = window.setTimeout(() => {
          runSync(count > 0);
        }, delayMs);
      })
      .catch(() => {
        initialSyncTimer = window.setTimeout(() => {
          runSync(false);
        }, 1500);
      });

    // Pre-warm lazy tab chunks gently during idle time so switching tabs is instant
    const idlePrefetchTimer = window.setTimeout(() => {
      const role = user?.role || "CASHIER";
      const tabsToWarm =
        role === "SUPER_ADMIN"
          ? ["kitchen", "inventory", "finance", "analytics", "settings", "users", "feedback", "license"]
          : role === "ADMIN"
            ? ["kitchen", "inventory", "finance", "analytics", "settings", "users", "feedback"]
            : ["kitchen"];
      tabsToWarm.forEach((id, idx) => {
        window.setTimeout(() => prefetchTab(id), idx * 180);
      });
    }, 900);

    // Immediate auto-sync whenever tablet reconnects to the internet
    const handleReconnect = () => {
      window.setTimeout(() => {
        runSync(true);
      }, 450);
    };
    window.addEventListener("online", handleReconnect);

    // Periodic silent background cache sync every 3 minutes while online
    const syncInterval = window.setInterval(() => {
      if (navigator.onLine) runSync(false);
    }, 3 * 60 * 1000);

    return () => {
      if (initialSyncTimer !== null) window.clearTimeout(initialSyncTimer);
      window.clearTimeout(idlePrefetchTimer);
      window.removeEventListener("online", handleReconnect);
      window.clearInterval(syncInterval);
    };
  }, [isAuthenticated, token, user?.role, fetchWithAuth, applyLicenseSnapshot, setZarRate]);

  const allNavigation: { id: TabId; name: string; icon: any; badge?: string }[] = [
    { id: "pos", name: "POS Register", icon: ShoppingCart },
    { id: "kitchen", name: "Kitchen (KDS)", icon: ChefHat },
    { id: "inventory", name: "Inventory", icon: Package },
    { id: "finance", name: "Finance", icon: DollarSign },
    { id: "analytics", name: "Reports & EOD", icon: BarChart3 },
    { id: "feedback", name: "Feedback", icon: MessageSquare },
    { id: "users", name: "Staff & RBAC", icon: Users },
    { id: "settings", name: "Settings", icon: SettingsIcon },
    { id: "license", name: "License", icon: ShieldAlert },
  ];

  const navigation = allNavigation.filter((item) => {
    if (!user) return false;
    if (item.id === "license") {
      return user.role === "SUPER_ADMIN";
    }
    if (item.id === "feedback") {
      return user.role === "SUPER_ADMIN" || user.role === "ADMIN";
    }
    if (user.role === "SUPER_ADMIN") return true;
    const allowed = rolePermissions[user.role] || DEFAULT_PERMISSIONS[user.role] || ["pos"];
    return allowed.includes(item.id);
  });

  useEffect(() => {
    if (user && navigation.length > 0 && !navigation.some((n) => n.id === activeTab)) {
      setActiveTab(navigation[0].id);
    }
  }, [user, navigation, activeTab]);

  if (customerPortalTarget.open) {
    return (
      <Suspense fallback={null}>
        <CustomerPortal
          initialTicketNumber={customerPortalTarget.ticketNumber}
          initialTxId={customerPortalTarget.txId}
          onClosePortal={() => {
            setCustomerPortalTarget({ open: false });
            if (typeof window !== "undefined" && window.location.search) {
              window.history.replaceState({}, "", window.location.pathname);
            }
          }}
        />
      </Suspense>
    );
  }

  if (!isAuthenticated) {
    return <Login />;
  }

  const getRoleDisplayName = (role?: string) => {
    switch (role) {
      case "SUPER_ADMIN":
        return "Super Admin";
      case "ADMIN":
        return "Manager";
      case "KITCHEN":
        return "Kitchen";
      case "CASHIER":
      case "SHOPKEEPER":
        return "Cashier";
      default:
        return role;
    }
  };

  const BatteryIcon = batteryCharging
    ? BatteryCharging
    : batteryLevel !== null && batteryLevel <= 20
      ? BatteryLow
      : Battery;

  const batteryColorClass = batteryCharging
    ? "text-emerald-400"
    : batteryLevel !== null && batteryLevel <= 20
      ? "text-red-400"
      : "text-emerald-400";

  return (
    <div className="h-[100dvh] overflow-hidden bg-[#F8F9FA] dark:bg-[#0B0B0C] flex flex-col md:flex-row font-sans text-slate-900 dark:text-zinc-100">
      {/* Mobile Header */}
      <div className="md:hidden bg-[#0B0B0C] border-b border-zinc-800 px-3.5 py-2.5 flex items-center justify-between shrink-0 z-30 text-white">
        <div className="flex items-center gap-2">
          <img
            src="/KOTA.png"
            alt="Kota Nation"
            className="w-8 h-8 rounded-lg object-contain bg-[#0B0B0C] border border-red-500/30"
          />
          <div>
            <span className="font-extrabold text-sm tracking-tight block leading-none">
              Kota Nation
            </span>
            <span className="text-[10px] font-bold text-orange-400 uppercase">POS</span>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono font-bold ${
              isOnline ? "bg-emerald-500/15 text-emerald-400" : "bg-red-500/15 text-red-400"
            }`}
          >
            {isOnline ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
            {isOnline ? "ON" : "OFF"}
          </span>
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-zinc-900 text-[10px] font-mono font-bold text-zinc-200">
            <BatteryIcon className={`w-3.5 h-3.5 ${batteryColorClass}`} />
            {batteryLevel !== null ? `${batteryLevel}%` : "AC"}
          </span>
          <button
            type="button"
            onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
            className="p-1.5 text-zinc-400 hover:text-white rounded-lg cursor-pointer"
          >
            {isMobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {/* Collapsible Obsidian Left Panel */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 h-full bg-[#0B0B0C] text-white border-r border-zinc-800/90 transform transition-[width,transform] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] md:relative md:translate-x-0 flex flex-col justify-between shrink-0 overflow-hidden ${
          isMobileMenuOpen ? "translate-x-0 w-[208px]" : "-translate-x-full md:translate-x-0"
        } ${isSidebarCollapsed ? "md:w-[60px]" : "md:w-[168px] lg:w-[188px] xl:w-[196px]"}`}
      >
        <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
          {/* Brand Logo + Collapse Toggle (Smooth Collapse Transition) */}
          <div
            className={`p-2 lg:p-2.5 border-b border-zinc-800/90 flex items-center shrink-0 transition-all duration-300 ease-in-out ${
              isSidebarCollapsed ? "justify-center flex-col gap-1.5" : "justify-between gap-1"
            }`}
          >
            <div
              className={`flex items-center min-w-0 transition-all duration-300 ease-in-out ${
                isSidebarCollapsed ? "justify-center gap-0" : "flex-1 gap-1.5 lg:gap-2"
              }`}
            >
              <img
                src="/KOTA.png"
                alt="Kota Nation System Logo"
                className="w-8 h-8 rounded-lg object-contain bg-[#0B0B0C] border border-red-500/30 shrink-0 transition-transform duration-300"
              />
              <div
                className={`leading-tight min-w-0 overflow-hidden transition-all duration-300 ease-in-out ${
                  isSidebarCollapsed ? "max-w-0 opacity-0" : "max-w-[140px] opacity-100"
                }`}
              >
                <h1 className="font-extrabold text-white text-[12px] lg:text-[13px] leading-snug tracking-tight whitespace-nowrap">
                  Kota Nation
                </h1>
                <p className="text-[8.5px] lg:text-[9px] text-orange-400 font-bold uppercase tracking-wider whitespace-nowrap mt-0.5">
                  Point of Sale
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={toggleSidebarCollapse}
              className="hidden md:flex items-center justify-center p-1 rounded-md bg-zinc-900 hover:bg-zinc-800 text-zinc-400 hover:text-white border border-zinc-800 transition-colors duration-200 cursor-pointer shrink-0"
              title={isSidebarCollapsed ? "Expand Left Panel" : "Collapse Left Panel"}
            >
              {isSidebarCollapsed ? (
                <PanelLeftOpen className="w-3.5 h-3.5 transition-transform duration-200" />
              ) : (
                <PanelLeftClose className="w-3.5 h-3.5 transition-transform duration-200" />
              )}
            </button>
          </div>

          {/* Active Operator (Smoothly Collapses) */}
          <div
            className={`overflow-hidden shrink-0 transition-all duration-300 ease-in-out ${
              isSidebarCollapsed
                ? "max-h-0 opacity-0 px-2.5 py-0 border-b-0"
                : "max-h-12 opacity-100 px-2.5 py-1.5 border-b border-zinc-800/80"
            }`}
          >
            <div className="flex items-center justify-between gap-1.5">
              <p className="text-[11px] font-bold text-white truncate">{user?.username}</p>
              <span className="px-1.5 py-0.5 text-[9px] font-bold rounded bg-red-600/20 text-orange-400 border border-red-500/30 shrink-0 whitespace-nowrap">
                {getRoleDisplayName(user?.role)}
              </span>
            </div>
          </div>

          {/* Navigation Items (Consistent 18px Icon Size + Smooth Label Glide) */}
          <nav className="p-1.5 space-y-0.5 flex-1 min-h-0 overflow-y-auto no-scrollbar">
            {navigation.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  title={isSidebarCollapsed ? item.name : undefined}
                  onMouseEnter={() => prefetchTab(item.id)}
                  onFocus={() => prefetchTab(item.id)}
                  onClick={() => {
                    setActiveTab(item.id);
                    setIsMobileMenuOpen(false);
                  }}
                  className={`w-full flex items-center ${
                    isSidebarCollapsed ? "justify-center px-0" : "justify-start px-2 lg:px-2.5"
                  } py-2 rounded-lg text-[11px] lg:text-xs font-bold transition-all duration-300 ease-in-out cursor-pointer ${
                    isActive
                      ? "bg-gradient-to-r from-[#DC2626] to-[#EA580C] text-white shadow-sm"
                      : "text-zinc-400 hover:bg-zinc-900 hover:text-white"
                  }`}
                >
                  <Icon
                    className={`w-[18px] h-[18px] shrink-0 transition-colors duration-200 ${
                      isActive ? "text-white" : "text-zinc-400"
                    }`}
                  />
                  <span
                    className={`truncate whitespace-nowrap overflow-hidden transition-all duration-300 ease-in-out ${
                      isSidebarCollapsed ? "max-w-0 opacity-0 ml-0" : "max-w-[140px] opacity-100 ml-2"
                    }`}
                  >
                    {item.name}
                  </span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom Controls */}
        <div className="p-2 border-t border-zinc-800/90 space-y-1.5 bg-[#0B0B0C] transition-all duration-300">
          {/* Currency Switcher */}
          {isSidebarCollapsed ? (
            <button
              type="button"
              onClick={() => setCurrency(currency === "USD" ? "ZAR" : "USD")}
              title={`Currency: ${currency} (Click to switch)`}
              className="w-full py-1 rounded-md bg-[#121214] border border-zinc-800 text-[10px] font-mono font-extrabold text-orange-400 hover:border-orange-500 transition-all duration-200 cursor-pointer"
            >
              {currency === "USD" ? "$" : "R"}
            </button>
          ) : (
            <div className="grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-[#121214] border border-zinc-800 transition-all duration-200">
              <button
                type="button"
                onClick={() => setCurrency("USD")}
                className={`py-1 text-[10px] font-extrabold rounded-md transition-all duration-200 cursor-pointer whitespace-nowrap ${
                  currency === "USD"
                    ? "bg-gradient-to-r from-[#DC2626] to-[#EA580C] text-white"
                    : "text-zinc-400 hover:text-white"
                }`}
              >
                USD ($)
              </button>
              <button
                type="button"
                onClick={() => setCurrency("ZAR")}
                className={`py-1 text-[10px] font-extrabold rounded-md transition-all duration-200 cursor-pointer whitespace-nowrap ${
                  currency === "ZAR"
                    ? "bg-gradient-to-r from-[#DC2626] to-[#EA580C] text-white"
                    : "text-zinc-400 hover:text-white"
                }`}
              >
                ZAR (R)
              </button>
            </div>
          )}

          {/* Online & Battery Signals (Bottom, Right Below Currency) */}
          <div
            className={`flex transition-all duration-300 ${
              isSidebarCollapsed
                ? "flex-col items-center gap-1"
                : "items-center justify-between gap-1"
            }`}
          >
            <div
              className={`flex items-center justify-center gap-1 px-1.5 py-1 rounded-md text-[10px] font-mono font-bold transition-all duration-200 ${
                isSidebarCollapsed ? "w-full" : "flex-1"
              } ${
                isOnline
                  ? "bg-emerald-500/15 text-emerald-400 border border-emerald-500/25"
                  : "bg-red-500/15 text-red-400 border border-red-500/25"
              }`}
              title={isOnline ? "Terminal Online" : "Terminal Offline"}
            >
              {isOnline ? (
                <Wifi className="w-3 h-3 shrink-0" />
              ) : (
                <WifiOff className="w-3 h-3 shrink-0" />
              )}
              {!isSidebarCollapsed && (
                <span className="whitespace-nowrap">
                  {isOnline
                    ? pendingSyncCount > 0
                      ? `Sync (${pendingSyncCount})`
                      : "Online"
                    : pendingSyncCount > 0
                      ? `Off (${pendingSyncCount})`
                      : "Offline"}
                </span>
              )}
            </div>

            <div
              className={`flex items-center justify-center gap-0.5 px-1.5 py-1 rounded-md bg-zinc-900 border border-zinc-800 text-[9px] font-mono font-bold text-zinc-200 transition-all duration-200 ${
                isSidebarCollapsed ? "w-full" : ""
              }`}
              title={
                batteryLevel !== null
                  ? `Battery ${batteryLevel}%${batteryCharging ? " (Charging)" : ""}`
                  : "Power Connected"
              }
            >
              <BatteryIcon className={`w-3 h-3 shrink-0 ${batteryColorClass}`} />
              <span>{batteryLevel !== null ? `${batteryLevel}%` : "100%"}</span>
            </div>
          </div>

          <div
            className={`flex transition-all duration-300 ${
              isSidebarCollapsed ? "flex-col" : ""
            } items-center gap-1`}
          >
            <button
              type="button"
              onClick={() => setIsDarkMode(!isDarkMode)}
              title={isDarkMode ? "Switch to Light Mode" : "Switch to Dark Mode"}
              className={`${
                isSidebarCollapsed ? "w-full" : "flex-1"
              } flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-bold text-zinc-300 bg-[#121214] border border-zinc-800 hover:text-white transition-all duration-200 cursor-pointer`}
            >
              {isDarkMode ? (
                <Sun className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              ) : (
                <Moon className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
              )}
              {!isSidebarCollapsed && <span className="whitespace-nowrap">{isDarkMode ? "Light" : "Dark"}</span>}
            </button>

            <button
              type="button"
              onClick={logout}
              title="Sign Out"
              className={`${
                isSidebarCollapsed ? "w-full" : ""
              } flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-bold text-red-400 bg-red-950/30 border border-red-900/50 hover:bg-red-900/40 transition-all duration-200 cursor-pointer`}
            >
              <LogOut className="w-3.5 h-3.5 shrink-0" />
              {!isSidebarCollapsed && <span className="whitespace-nowrap">Exit</span>}
            </button>
          </div>
        </div>
      </aside>

      {/* Main Workspace Area (Fully Dynamic Across All Screen Sizes & Sidebar States) */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]">
        <main className="flex-1 min-h-0 flex flex-col overflow-hidden p-2 md:p-2.5 lg:p-3.5 transition-[padding] duration-300">
          <div
            key={activeTab}
            className="w-full flex-1 min-h-0 flex flex-col overflow-hidden animate-tab-enter"
          >
            {activeTab === "pos" && (
              <POS
                isSidebarCollapsed={isSidebarCollapsed}
                onNavigateToKitchen={() => setActiveTab("kitchen")}
                onOpenCustomerPortal={(ticketNumber, txId) =>
                  setCustomerPortalTarget({ open: true, ticketNumber, txId })
                }
              />
            )}
            <Suspense fallback={null}>
              {activeTab === "kitchen" && (
                <KitchenDisplay isSidebarCollapsed={isSidebarCollapsed} />
              )}
              {activeTab === "inventory" && <InventoryManager />}
              {activeTab === "finance" && (
                <FinanceManager isSidebarCollapsed={isSidebarCollapsed} />
              )}
              {activeTab === "analytics" && <Analytics />}
              {activeTab === "feedback" &&
                (user?.role === "SUPER_ADMIN" || user?.role === "ADMIN") && <FeedbackManager />}
              {activeTab === "users" && (
                <UserManagement
                  isSidebarCollapsed={isSidebarCollapsed}
                  rolePermissions={rolePermissions}
                  onUpdatePermissions={setRolePermissions}
                />
              )}
              {activeTab === "settings" && <Settings isSidebarCollapsed={isSidebarCollapsed} />}
              {activeTab === "license" && user?.role === "SUPER_ADMIN" && <LicenseManager />}
            </Suspense>
          </div>
        </main>

        {/* Always-Visible System Footer with License Status & Expiry */}
        <footer className="no-print border-t border-slate-200 dark:border-zinc-800/80 bg-white/90 dark:bg-[#0B0B0C]/95 px-3.5 py-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[10px] font-semibold text-slate-500 dark:text-zinc-400 shrink-0">
          <span>Powered by Sonic-Sync Solutions</span>
          <div className="flex items-center gap-2 font-mono tabular-nums">
            <span
              className={`inline-flex items-center gap-1 font-bold ${
                licenseSummary.tone === "expired"
                  ? "text-red-600 dark:text-red-400"
                  : licenseSummary.tone === "expiring"
                    ? "text-yellow-600 dark:text-yellow-400"
                    : "text-emerald-600 dark:text-emerald-400"
              }`}
            >
              {licenseSummary.tone === "expired" ? (
                <ShieldAlert className="w-3 h-3 shrink-0" />
              ) : (
                <ShieldCheck className="w-3 h-3 shrink-0" />
              )}
              <span>{licenseSummary.statusLabel}</span>
            </span>
            <span className="text-slate-300 dark:text-zinc-700">|</span>
            <span className="text-slate-600 dark:text-zinc-300">
              {licenseSummary.tone === "expired" ? "Expired: " : "Exp: "}
              <strong>{licenseSummary.formattedDate}</strong>
            </span>
          </div>
        </footer>
      </div>

      {/* Auto-Sync Toast */}
      {autoSyncToast && (
        <div className="fixed top-3 right-3 z-50 flex items-center gap-2 px-3.5 py-2 rounded-xl shadow-xl border bg-emerald-950/95 text-emerald-200 border-emerald-700 text-xs font-bold">
          <RefreshCw className="w-3.5 h-3.5 shrink-0" />
          <span>{autoSyncToast}</span>
        </div>
      )}

      {/* 30-Minute Inactivity 10-Second Auto-Logout Countdown Modal */}
      {inactivityCountdown !== null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-xs p-4">
          <div className="w-full max-w-sm rounded-2xl bg-[#121214] border-2 border-amber-500/70 p-6 text-center text-white shadow-2xl space-y-4">
            <div className="w-16 h-16 mx-auto rounded-full bg-amber-500/15 border-2 border-amber-400 flex flex-col items-center justify-center">
              <span className="text-2xl font-extrabold font-mono tabular-nums text-amber-400 leading-none">
                {inactivityCountdown}
              </span>
              <span className="text-[9px] font-bold uppercase text-amber-300">sec</span>
            </div>
            <div>
              <h3 className="text-lg font-extrabold tracking-tight flex items-center justify-center gap-1.5">
                <Clock className="w-4 h-4 text-amber-400" />
                <span>Session Timing Out</span>
              </h3>
              <p className="text-xs text-neutral-300 mt-1.5 leading-relaxed">
                No activity detected for 30 minutes. You will be automatically signed out in{" "}
                <strong className="text-amber-400 font-mono">
                  {inactivityCountdown} second{inactivityCountdown === 1 ? "" : "s"}
                </strong>
                .
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                onClick={logout}
                className="py-2.5 px-3 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs font-bold text-zinc-300 cursor-pointer"
              >
                Sign Out Now
              </button>
              <button
                type="button"
                onClick={staySignedIn}
                className="py-2.5 px-3 rounded-xl bg-gradient-to-r from-[#DC2626] to-[#EA580C] hover:from-[#B91C1C] hover:to-[#DC2626] text-xs font-extrabold text-white shadow-md cursor-pointer"
              >
                Stay Signed In
              </button>
            </div>
          </div>
        </div>
      )}

      {isMobileMenuOpen && (
        <div
          className="fixed inset-0 bg-black/60 z-30 md:hidden backdrop-blur-xs"
          onClick={() => setIsMobileMenuOpen(false)}
        />
      )}
    </div>
  );
}

export default function App() {
  const [currency, setCurrency] = useState<Currency>("USD");
  const [zarRate, setZarRate] = useState<number>(() => {
    const cached = safeStorage.getItem("zar_rate");
    const parsed = cached ? parseFloat(cached) : NaN;
    return !isNaN(parsed) && parsed > 0 ? parsed : 18.5;
  });

  useEffect(() => {
    initDB().catch(() => {});
  }, []);

  const formatCurrency = (amountInUSD: number) => {
    const num = Number(amountInUSD) || 0;
    if (currency === "ZAR") {
      return `R ${(num * zarRate).toFixed(2)}`;
    }
    return `$${num.toFixed(2)}`;
  };

  return (
    <AppErrorBoundary>
      <AuthProvider>
        <CurrencyContext.Provider
          value={{ currency, setCurrency, zarRate, setZarRate, formatCurrency }}
        >
          <AppContent />
        </CurrencyContext.Provider>
      </AuthProvider>
    </AppErrorBoundary>
  );
}
