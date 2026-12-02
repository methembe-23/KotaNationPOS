import React, {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
  useRef,
} from "react";
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
} from "firebase/auth";
import { auth } from "../lib/firebase";
import {
  apiFetch,
  clearRealtimeListeners,
  ensureAuthenticatedUserProfile,
  ensureScheduledMidnightBackup,
  seedDefaultDataInFirestore,
  setActivePosOperator,
  subscribeDbWipeMarker,
  subscribeLicenseExpiry,
  syncAllStaffForOfflineLogin,
} from "../lib/firestoreApi";
import { safeStorage } from "../lib/safeStorage";
import {
  evaluateOfflineLicense,
  persistVerifiedLicenseSnapshot,
  advanceMonotonicClock,
  getLocalDateString,
} from "../lib/licenseStatus";
import {
  saveLicenseSnapshotToIDB,
  getLicenseSnapshotFromIDB,
  setCacheItem,
  pruneOfflineQueuesBefore,
  clearOperationalCachesOnly,
} from "../lib/offlineSync";

// Volatile in-memory-only credentials (never persisted to storage) used solely to
// silently upgrade an offline-signed-in terminal to a live Firebase Auth session
// when connectivity returns so queued offline transactions auto-sync seamlessly.
interface PendingOnlineUpgradeCreds {
  email: string;
  password: string;
  user: any;
}
let pendingOnlineUpgradeCreds: PendingOnlineUpgradeCreds | null = null;

export function setPendingOnlineUpgradeCredentials(
  creds: PendingOnlineUpgradeCreds | null,
) {
  pendingOnlineUpgradeCreds = creds;
}

export interface AuthUser {
  id: number;
  email?: string;
  name?: string;
  username: string;
  role: string;
  branch?: string;
}

const SESSION_LOGIN_DATE_KEY = "kota_session_login_date";
const SESSION_LAST_ACTIVITY_KEY = "kota_session_last_activity_ms";
const INACTIVITY_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
const COUNTDOWN_SECONDS = 10; // 10-second warning countdown

interface AuthContextType {
  user: AuthUser | null;
  loading: boolean;
  firebaseAuthLoading: boolean;
  token: string | null;
  isAuthenticated: boolean;
  licenseExpiry: string | null;
  licenseExpired: boolean;
  showLicenseExpiredModal: boolean;
  setShowLicenseExpiredModal: (v: boolean) => void;
  logoutNotice: string | null;
  clearLogoutNotice: () => void;
  inactivityCountdown: number | null;
  staySignedIn: () => void;
  refreshLicense: () => Promise<void>;
  applyLicenseSnapshot: (data: {
    expiryDate: string;
    expired?: boolean;
    serverNow?: number;
    licenseSignature?: string;
  }) => void;
  loginState: (
    token: string,
    dbUser: any,
    licenseExpiry?: string,
    licenseExpired?: boolean,
    serverNow?: number,
    licenseSignature?: string,
  ) => void;
  logoutState: (notice?: string) => void;
  logout: () => void;
  beginInteractiveLogin: () => Promise<void>;
  endInteractiveLogin: () => void;
  fetchWithAuth: (url: string, options?: RequestInit) => Promise<Response>;
}

function normalizeUser(raw: any): AuthUser | null {
  if (!raw) return null;
  const emailPrefix =
    typeof raw.email === "string" && raw.email.includes("@")
      ? raw.email.split("@")[0].toUpperCase()
      : "";
  const resolvedUsername = (
    raw.username ||
    emailPrefix ||
    raw.name ||
    "USER"
  ).toUpperCase();
  return {
    ...raw,
    username: resolvedUsername,
    name: raw.name || resolvedUsername,
    role: raw.role || "CASHIER",
  };
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  loading: true,
  firebaseAuthLoading: true,
  token: null,
  isAuthenticated: false,
  licenseExpiry: null,
  licenseExpired: false,
  showLicenseExpiredModal: false,
  setShowLicenseExpiredModal: () => {},
  logoutNotice: null,
  clearLogoutNotice: () => {},
  inactivityCountdown: null,
  staySignedIn: () => {},
  refreshLicense: async () => {},
  applyLicenseSnapshot: () => {},
  loginState: () => {},
  logoutState: () => {},
  logout: () => {},
  beginInteractiveLogin: async () => {},
  endInteractiveLogin: () => {},
  fetchWithAuth: async (url: string, options?: RequestInit) =>
    apiFetch(url, options),
});

export const AuthProvider = ({ children }: { children: React.ReactNode }) => {
  // Check whether a persisted session crossed midnight (00:00) before mounting
  const initialDateExpired = (() => {
    const savedToken = safeStorage.getItem("token");
    if (!savedToken || savedToken === "null" || savedToken === "undefined") {
      return false;
    }
    const savedLoginDate = safeStorage.getItem(SESSION_LOGIN_DATE_KEY);
    const today = getLocalDateString(new Date());
    if (savedLoginDate && savedLoginDate !== today) {
      safeStorage.removeItem("token");
      safeStorage.removeItem("user");
      safeStorage.removeItem(SESSION_LOGIN_DATE_KEY);
      safeStorage.removeItem(SESSION_LAST_ACTIVITY_KEY);
      return true;
    }
    return false;
  })();

  const [user, setUser] = useState<AuthUser | null>(() => {
    if (initialDateExpired) return null;
    try {
      const cached = safeStorage.getItem("user");
      return cached ? normalizeUser(JSON.parse(cached)) : null;
    } catch {
      return null;
    }
  });
  const [loading, setLoading] = useState(true);
  const [licenseExpiry, setLicenseExpiry] = useState<string | null>(() => {
    const evaluated = evaluateOfflineLicense();
    return evaluated.expiryDate;
  });
  const [licenseExpired, setLicenseExpired] = useState<boolean>(() => {
    return evaluateOfflineLicense().expired;
  });
  const [showLicenseExpiredModal, setShowLicenseExpiredModal] =
    useState<boolean>(false);
  const [logoutNotice, setLogoutNotice] = useState<string | null>(() =>
    initialDateExpired
      ? "Daily 00:00 hrs automatic sign-out completed. Please sign in to start a new shift."
      : null,
  );
  const [inactivityCountdown, setInactivityCountdown] = useState<number | null>(
    null,
  );

  const [token, setToken] = useState<string | null>(() => {
    if (initialDateExpired) return null;
    const t = safeStorage.getItem("token");
    return t === "null" || t === "undefined" ? null : t;
  });

  const [firebaseAuthLoading, setFirebaseAuthLoading] = useState(true);

  const lastActivityRef = useRef<number>(Date.now());
  const countdownActiveRef = useRef<boolean>(false);
  const justLoggedInTokenRef = useRef<string | null>(null);
  const inflightGetRef = useRef<Map<string, Promise<Response>>>(new Map());
  const initialExpiredRef = useRef<boolean>(initialDateExpired);
  const isSigningOutRef = useRef<boolean>(false);
  const signOutPromiseRef = useRef<Promise<void> | null>(null);
  const interactiveLoginRef = useRef<boolean>(false);
  const midnightLogoutInProgressRef = useRef<boolean>(false);

  const performFirebaseSignOut = useCallback(async () => {
    if (signOutPromiseRef.current) return signOutPromiseRef.current;
    isSigningOutRef.current = true;
    const p = signOut(auth)
      .catch(() => {})
      .finally(() => {
        isSigningOutRef.current = false;
        signOutPromiseRef.current = null;
      });
    signOutPromiseRef.current = p;
    return p;
  }, []);

  const beginInteractiveLogin = useCallback(async () => {
    if (signOutPromiseRef.current) {
      await signOutPromiseRef.current;
    }
    interactiveLoginRef.current = true;
  }, []);

  const endInteractiveLogin = useCallback(() => {
    interactiveLoginRef.current = false;
  }, []);

  const clearLogoutNotice = useCallback(() => {
    setLogoutNotice(null);
  }, []);

  const logoutState = useCallback(
    (notice?: string) => {
      safeStorage.removeItem("token");
      safeStorage.removeItem("user");
      safeStorage.removeItem(SESSION_LOGIN_DATE_KEY);
      safeStorage.removeItem(SESSION_LAST_ACTIVITY_KEY);
      setActivePosOperator(null);
      setPendingOnlineUpgradeCredentials(null);
      clearRealtimeListeners();
      setToken(null);
      setUser(null);
      setInactivityCountdown(null);
      countdownActiveRef.current = false;
      performFirebaseSignOut();
      if (typeof notice === "string" && notice.trim().length > 0) {
        setLogoutNotice(notice);
      }
    },
    [performFirebaseSignOut],
  );

  const applyLicenseSnapshot = useCallback(
    (data: {
      expiryDate: string;
      expired?: boolean;
      serverNow?: number;
      licenseSignature?: string;
    }) => {
      if (!data?.expiryDate) return;
      const snap = persistVerifiedLicenseSnapshot(
        data.expiryDate,
        data.serverNow,
        data.licenseSignature,
      );
      saveLicenseSnapshotToIDB(snap).catch(() => {});
      const evaluated = evaluateOfflineLicense(data.expiryDate, snap);
      const isExp = Boolean(data.expired) || evaluated.expired;
      setLicenseExpiry(data.expiryDate);
      setLicenseExpired(isExp);

      // Immediately enforce lockout for active non-SUPER_ADMIN users if expired
      const currentUserStr = safeStorage.getItem("user");
      if (isExp && currentUserStr) {
        try {
          const parsed = normalizeUser(JSON.parse(currentUserStr));
          if (parsed && parsed.role !== "SUPER_ADMIN") {
            setShowLicenseExpiredModal(true);
            logoutState();
          }
        } catch {
          // ignore
        }
      }
    },
    [logoutState],
  );

  const evaluateAndEnforceOfflineLicense = useCallback(async () => {
    advanceMonotonicClock();
    const idbSnap = await getLicenseSnapshotFromIDB().catch(() => null);
    const evaluated = evaluateOfflineLicense(licenseExpiry, idbSnap);
    setLicenseExpiry(evaluated.expiryDate);
    setLicenseExpired(evaluated.expired);

    if (evaluated.expired) {
      const currentUserStr = safeStorage.getItem("user");
      if (currentUserStr) {
        try {
          const parsed = normalizeUser(JSON.parse(currentUserStr));
          if (parsed && parsed.role !== "SUPER_ADMIN") {
            setShowLicenseExpiredModal(true);
            logoutState();
          }
        } catch {
          // ignore
        }
      }
    }
    return evaluated;
  }, [licenseExpiry, logoutState]);

  const refreshLicense = useCallback(async () => {
    try {
      const res = await apiFetch("/api/license");
      if (res.ok) {
        const data = await res.json();
        applyLicenseSnapshot({
          expiryDate: data.expiryDate,
          expired: Boolean(data.expired),
          serverNow: data.serverNow,
          licenseSignature: data.licenseSignature,
        });
        return;
      }
    } catch {
      // Offline — evaluate from verified local cache with anti-tamper & clock-rollback protection
    }
    await evaluateAndEnforceOfflineLicense();
  }, [applyLicenseSnapshot, evaluateAndEnforceOfflineLicense]);

  useEffect(() => {
    // Live Firestore listener keeps Login screen & active sessions in instant sync with actual license
    const unsubLicense = subscribeLicenseExpiry((meta) => {
      applyLicenseSnapshot({
        expiryDate: meta.expiryDate,
        expired: Boolean(meta.expired),
        serverNow: meta.serverNow,
        licenseSignature: meta.licenseSignature,
      });
    });
    return () => unsubLicense();
  }, [applyLicenseSnapshot]);

  useEffect(() => {
    // Wait until Firebase Auth settles then verify authoritative license from Firestore
    if (!token && !firebaseAuthLoading) {
      refreshLicense();
    }
    const handleOnlineLicenseSync = () => {
      void refreshLicense();
    };
    window.addEventListener("online", handleOnlineLicenseSync);
    return () => window.removeEventListener("online", handleOnlineLicenseSync);
  }, [token, firebaseAuthLoading, refreshLicense]);

  const fetchWithAuth = useCallback(
    async (url: string, options: RequestInit = {}) => {
      const activeToken = token || safeStorage.getItem("token");
      const method = (options.method || "GET").toUpperCase();
      const isOfflineSession = Boolean(activeToken && activeToken.startsWith("offline-token"));
      const isOnlineOnlyAdminRoute =
        url === "/api/system/wipe-database" || url.startsWith("/api/users");

      if (
        !auth.currentUser &&
        (typeof navigator === "undefined" || navigator.onLine) &&
        typeof (auth as any).authStateReady === "function"
      ) {
        await (auth as any).authStateReady().catch(() => {});
      }

      // Prevent offline mutations from returning 401 and accidentally kicking the cashier out
      if (
        method !== "GET" &&
        !isOnlineOnlyAdminRoute &&
        ((typeof navigator !== "undefined" && !navigator.onLine) ||
          (isOfflineSession && !auth.currentUser))
      ) {
        throw new TypeError("Offline: transaction queued locally");
      }

      const headers = new Headers(options.headers || {});
      if (activeToken && activeToken !== "null" && activeToken !== "undefined") {
        headers.set("Authorization", `Bearer ${activeToken}`);
      }

      const executeFetch = () =>
        apiFetch(url, {
          ...options,
          headers,
        });

      let res: Response;
      if (method === "GET" && !options.signal) {
        const dedupeKey = `${activeToken || "anon"}::${url}`;
        const existing = inflightGetRef.current.get(dedupeKey);
        if (existing) {
          const sharedRes = await existing;
          return sharedRes.clone();
        }
        const promise = executeFetch();
        inflightGetRef.current.set(dedupeKey, promise);
        try {
          res = await promise;
        } finally {
          inflightGetRef.current.delete(dedupeKey);
        }
      } else {
        res = await executeFetch();
      }

      if (res.status === 401) {
        // Never log out a user who is operating offline with an offline session token
        if (isOfflineSession || (typeof navigator !== "undefined" && !navigator.onLine)) {
          if (isOnlineOnlyAdminRoute) {
            return res;
          }
          throw new TypeError("Offline session: deferring cloud call until online");
        }
        logoutState();
      } else if (res.status === 403) {
        try {
          const cloned = res.clone();
          const body = await cloned.json();
          if (body?.error === "LICENSE_EXPIRED") {
            if (body.expiryDate) {
              applyLicenseSnapshot({
                expiryDate: body.expiryDate,
                expired: true,
                serverNow: body.serverNow,
                licenseSignature: body.licenseSignature,
              });
            } else {
              setLicenseExpired(true);
            }
            setShowLicenseExpiredModal(true);
            logoutState();
          }
        } catch {
          // ignore non-json 403
        }
      }

      return method === "GET" && !options.signal ? res.clone() : res;
    },
    [token, logoutState, applyLicenseSnapshot],
  );

  useEffect(() => {
    if (firebaseAuthLoading) return;

    const fetchMe = async () => {
      if (token) {
        // Skip duplicate /api/me call right after interactive login already verified user & license
        if (justLoggedInTokenRef.current === token) {
          justLoggedInTokenRef.current = null;
          setLoading(false);
          return;
        }
        // Check if session crossed midnight (00:00 hrs)
        const savedLoginDate = safeStorage.getItem(SESSION_LOGIN_DATE_KEY);
        const todayStr = getLocalDateString(new Date());
        if (savedLoginDate && savedLoginDate !== todayStr) {
          logoutState(
            "Daily 00:00 hrs automatic sign-out completed. Please sign in to start a new shift.",
          );
          setLoading(false);
          return;
        }
        if (!savedLoginDate) {
          safeStorage.setItem(SESSION_LOGIN_DATE_KEY, todayStr);
        }

        if (token.startsWith("offline-token")) {
          const cachedUserStr = safeStorage.getItem("user");
          const evaluated = await evaluateAndEnforceOfflineLicense();

          if (cachedUserStr) {
            try {
              const parsed = normalizeUser(JSON.parse(cachedUserStr));
              if (parsed && evaluated.expired && parsed.role !== "SUPER_ADMIN") {
                logoutState();
                setShowLicenseExpiredModal(true);
              } else {
                setUser(parsed);
              }
            } catch {
              setUser(null);
            }
          } else {
            setUser(null);
          }
          setLoading(false);
          return;
        }

        try {
          const res = await apiFetch("/api/me", {
            headers: { Authorization: `Bearer ${token}` },
          });
          if (res.ok) {
            const data = await res.json();
            const normalized = normalizeUser(data.user);
            setUser(normalized);
            if (normalized) {
              safeStorage.setItem("user", JSON.stringify(normalized));
              setActivePosOperator({
                id: Number(normalized.id) || 1,
                email: normalized.email || auth.currentUser?.email || "",
                name: normalized.name || normalized.username,
                username: normalized.username,
                role: normalized.role,
                branch: normalized.branch || "MAIN",
              });
            }
            if (data.licenseExpiry) {
              applyLicenseSnapshot({
                expiryDate: data.licenseExpiry,
                expired: Boolean(data.licenseExpired),
                serverNow: data.serverNow,
                licenseSignature: data.licenseSignature,
              });
            }

            syncAllStaffForOfflineLogin()
              .then((usersList) => {
                if (usersList.length > 0) {
                  setCacheItem("synced_users", usersList).catch(() => {});
                }
              })
              .catch(() => {});
          } else if (res.status === 403) {
            const errData = await res.json().catch(() => ({}));
            logoutState();
            if (errData.error === "LICENSE_EXPIRED") {
              if (errData.expiryDate) {
                applyLicenseSnapshot({
                  expiryDate: errData.expiryDate,
                  expired: true,
                  serverNow: errData.serverNow,
                  licenseSignature: errData.licenseSignature,
                });
              } else {
                setLicenseExpired(true);
              }
              setShowLicenseExpiredModal(true);
            }
          } else if (res.status === 401) {
            logoutState();
          } else {
            throw new Error(`Server returned ${res.status}`);
          }
        } catch {
          const cachedUser = safeStorage.getItem("user");
          const evaluated = await evaluateAndEnforceOfflineLicense();
          if (cachedUser) {
            try {
              const parsed = normalizeUser(JSON.parse(cachedUser));
              if (parsed && evaluated.expired && parsed.role !== "SUPER_ADMIN") {
                setUser(null);
                setShowLicenseExpiredModal(true);
              } else {
                setUser(parsed);
              }
            } catch {
              setUser(null);
            }
          } else {
            setUser(null);
          }
        }
      } else {
        setUser(null);
      }
      setLoading(false);
    };

    fetchMe();
  }, [token, firebaseAuthLoading, logoutState, applyLicenseSnapshot, evaluateAndEnforceOfflineLicense]);

  const loginState = useCallback(
    (
      newToken: string,
      dbUser: any,
      licExpiry?: string,
      licExpired?: boolean,
      serverNow?: number,
      licenseSignature?: string,
    ) => {
      const normalized = normalizeUser(dbUser);
      const now = Date.now();
      safeStorage.setItem("token", newToken);
      safeStorage.setItem(SESSION_LOGIN_DATE_KEY, getLocalDateString(new Date()));
      safeStorage.setItem(SESSION_LAST_ACTIVITY_KEY, String(now));
      lastActivityRef.current = now;
      setLogoutNotice(null);
      setInactivityCountdown(null);
      countdownActiveRef.current = false;

      if (normalized) {
        safeStorage.setItem("user", JSON.stringify(normalized));
        setActivePosOperator({
          id: Number(normalized.id) || 1,
          email: normalized.email || auth.currentUser?.email || "",
          name: normalized.name || normalized.username,
          username: normalized.username,
          role: normalized.role,
          branch: normalized.branch || "MAIN",
        });
      }
      if (licExpiry) {
        const snap = persistVerifiedLicenseSnapshot(
          licExpiry,
          serverNow,
          licenseSignature,
        );
        saveLicenseSnapshotToIDB(snap).catch(() => {});
        setLicenseExpiry(licExpiry);
        if (licExpired !== undefined) {
          setLicenseExpired(licExpired);
        }
      }
      justLoggedInTokenRef.current = newToken;
      setToken(newToken);
      setUser(normalized);

      if (newToken && !newToken.startsWith("offline-token")) {
        syncAllStaffForOfflineLogin()
          .then((usersList) => {
            if (usersList.length > 0) {
              setCacheItem("synced_users", usersList).catch(() => {});
            }
          })
          .catch(() => {});
        if (normalized && ["ADMIN", "SUPER_ADMIN"].includes(normalized.role)) {
          void ensureScheduledMidnightBackup({ forceCheck: true }).catch(() => {});
        }
      }
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    let unsub: (() => void) | undefined;

    const initAuthListener = async () => {
      if (initialExpiredRef.current) {
        await performFirebaseSignOut();
      }
      if (cancelled) return;

      unsub = onAuthStateChanged(auth, async (fbUser) => {
        if (cancelled) return;

        if (!fbUser) {
          const existingToken = safeStorage.getItem("token");
          if (
            existingToken &&
            !existingToken.startsWith("offline-token") &&
            navigator.onLine &&
            !interactiveLoginRef.current
          ) {
            logoutState();
          }
          setFirebaseAuthLoading(false);
          return;
        }

        if (isSigningOutRef.current) {
          return;
        }

        const hasPasswordProvider = fbUser.providerData?.some(
          (p) => p.providerId === "password",
        );
        const activeSavedToken = safeStorage.getItem("token");
        const hasPosSession =
          Boolean(
            activeSavedToken &&
              activeSavedToken !== "null" &&
              activeSavedToken !== "undefined",
          ) || interactiveLoginRef.current;

        if (!hasPasswordProvider || !hasPosSession) {
          if (activeSavedToken && !activeSavedToken.startsWith("offline-token")) {
            logoutState(
              !hasPasswordProvider
                ? "Please sign in with your username and password."
                : undefined,
            );
          } else {
            await performFirebaseSignOut();
          }
          if (!cancelled) {
            setFirebaseAuthLoading(false);
          }
          return;
        }

        try {
          if (auth.currentUser?.uid !== fbUser.uid || isSigningOutRef.current) {
            return;
          }
          if (typeof navigator !== "undefined" && !navigator.onLine) {
            return;
          }
          const profile = await ensureAuthenticatedUserProfile();
          if (cancelled || isSigningOutRef.current) return;
          if (profile.isAuthorizedAdmin) {
            seedDefaultDataInFirestore().catch((err) =>
              console.error("Firestore seed warning:", err),
            );
            void ensureScheduledMidnightBackup().catch(() => {});
          }
          // Seed complete staff directory for offline login on first online connection
          syncAllStaffForOfflineLogin()
            .then((usersList) => {
              if (usersList.length > 0) {
                setCacheItem("synced_users", usersList).catch(() => {});
              }
            })
            .catch(() => {});
        } catch (err: any) {
          if (
            err?.status !== 401 &&
            !isSigningOutRef.current &&
            auth.currentUser
          ) {
            console.error("Profile initialization failed:", err);
          }
        } finally {
          if (!cancelled) {
            setFirebaseAuthLoading(false);
          }
        }
      });
    };

    initAuthListener();

    const attemptOfflineSessionUpgrade = async () => {
      if (typeof navigator !== "undefined" && !navigator.onLine) return;
      const activeToken = safeStorage.getItem("token");
      if (!activeToken || !activeToken.startsWith("offline-token")) return;

      try {
        if (!auth.currentUser && pendingOnlineUpgradeCreds) {
          const { email, password } = pendingOnlineUpgradeCreds;
          const userPart = email.split("@")[0];
          const candidates = email.includes("@")
            ? [email, `${userPart}@mufasatakeaways.local`, `${userPart}@mufasarestaurant.local`]
            : [`${userPart}@mufasatakeaways.local`, `${userPart}@mufasarestaurant.local`];
          const uniqueCandidates = Array.from(new Set(candidates));
          for (const candidateEmail of uniqueCandidates) {
            try {
              await signInWithEmailAndPassword(auth, candidateEmail, password);
              break;
            } catch {
              // try next candidate
            }
          }
        }

        if (auth.currentUser) {
          const cachedUserStr = safeStorage.getItem("user");
          const parsedUser = cachedUserStr ? normalizeUser(JSON.parse(cachedUserStr)) : null;
          if (parsedUser) {
            setActivePosOperator({
              id: Number(parsedUser.id) || 1,
              email: parsedUser.email || auth.currentUser.email || "",
              name: parsedUser.name || parsedUser.username,
              username: parsedUser.username,
              role: parsedUser.role,
              branch: parsedUser.branch || "MAIN",
            });
            const upgradedToken = `fb-staff-${parsedUser.id}-${Date.now()}`;
            safeStorage.setItem("token", upgradedToken);
            justLoggedInTokenRef.current = upgradedToken;
            setPendingOnlineUpgradeCredentials(null);
            setToken(upgradedToken);
            syncAllStaffForOfflineLogin()
              .then((usersList) => {
                if (usersList.length > 0) {
                  setCacheItem("synced_users", usersList).catch(() => {});
                }
              })
              .catch(() => {});
            void ensureScheduledMidnightBackup({ forceCheck: true }).catch(() => {});
          }
        }
      } catch {
        // Retry on next online event
      }
    };

    const handleOnlineReconnect = () => {
      void attemptOfflineSessionUpgrade();
      if (auth.currentUser) {
        syncAllStaffForOfflineLogin()
          .then((usersList) => {
            if (usersList.length > 0) {
              setCacheItem("synced_users", usersList).catch(() => {});
            }
          })
          .catch(() => {});
        void ensureScheduledMidnightBackup({ forceCheck: true }).catch(() => {});
      }
    };
    window.addEventListener("online", handleOnlineReconnect);

    // Also upgrade immediately if we opened/reconnected while holding an offline token
    if (typeof navigator === "undefined" || navigator.onLine) {
      void attemptOfflineSessionUpgrade();
    }

    return () => {
      cancelled = true;
      window.removeEventListener("online", handleOnlineReconnect);
      if (unsub) unsub();
    };
  }, [logoutState, performFirebaseSignOut]);

  // Real-time anti-backslide listener: if Super Admin wipes DB on another terminal,
  // immediately discard pre-wipe queued offline items and flush stale operational caches
  useEffect(() => {
    if (!token || token.startsWith("offline-token") || !auth.currentUser) return;
    const unsubWipe = subscribeDbWipeMarker((wipeTs) => {
      const lastSeen = parseInt(safeStorage.getItem("last_seen_db_wiped_at") || "0", 10);
      if (wipeTs > (Number.isFinite(lastSeen) ? lastSeen : 0)) {
        safeStorage.setItem("last_seen_db_wiped_at", String(wipeTs));
        void pruneOfflineQueuesBefore(wipeTs)
          .then(() => clearOperationalCachesOnly())
          .catch(() => {});
      }
    });
    return () => unsubWipe();
  }, [token]);

  const isAuthenticated = Boolean(user && token);

  const staySignedIn = useCallback(() => {
    const now = Date.now();
    lastActivityRef.current = now;
    safeStorage.setItem(SESSION_LAST_ACTIVITY_KEY, String(now));
    countdownActiveRef.current = false;
    setInactivityCountdown(null);
  }, []);

  // 1. Daily 00:00 hrs Auto-Logout + Continuous Offline License Enforcement
  useEffect(() => {
    if (!isAuthenticated) return;

    const storedDate = safeStorage.getItem(SESSION_LOGIN_DATE_KEY);
    if (!storedDate) {
      safeStorage.setItem(SESSION_LOGIN_DATE_KEY, getLocalDateString(new Date()));
    }

    const checkMidnightAndLicense = () => {
      const loginDate = safeStorage.getItem(SESSION_LOGIN_DATE_KEY);
      const currentDate = getLocalDateString(new Date());
      if (loginDate && loginDate !== currentDate) {
        if (midnightLogoutInProgressRef.current) return;
        midnightLogoutInProgressRef.current = true;
        const finishLogout = () => {
          midnightLogoutInProgressRef.current = false;
          logoutState(
            "Daily 00:00 hrs automatic sign-out completed. Please sign in to start a new shift.",
          );
        };
        const isOnlineAdmin =
          (user?.role === "ADMIN" || user?.role === "SUPER_ADMIN") &&
          Boolean(auth.currentUser) &&
          (typeof navigator === "undefined" || navigator.onLine !== false);
        if (isOnlineAdmin) {
          Promise.race([
            ensureScheduledMidnightBackup({ forceCheck: true }).catch(() => false),
            new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 8000)),
          ]).finally(finishLogout);
        } else {
          finishLogout();
        }
        return;
      }
      // Advance monotonic clock & verify cached license cannot be bypassed offline
      evaluateAndEnforceOfflineLicense().catch(() => {});
      // Ensure daily automated midnight cloud backup runs if pending
      if (
        (user?.role === "ADMIN" || user?.role === "SUPER_ADMIN") &&
        auth.currentUser &&
        (typeof navigator === "undefined" || navigator.onLine !== false)
      ) {
        ensureScheduledMidnightBackup().catch(() => {});
      }
    };

    // Exact timer to next local 00:00:00
    const now = new Date();
    const nextMidnight = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + 1,
      0,
      0,
      1,
    );
    const msUntilMidnight = Math.max(1000, nextMidnight.getTime() - now.getTime());
    const midnightTimeout = window.setTimeout(checkMidnightAndLicense, msUntilMidnight);

    // Periodic guard (also catches tablet waking up after midnight or expiry)
    const periodicGuard = window.setInterval(checkMidnightAndLicense, 30000);

    const onVisibilityOrFocus = () => {
      if (document.visibilityState === "visible") {
        checkMidnightAndLicense();
      }
    };
    window.addEventListener("focus", onVisibilityOrFocus);
    document.addEventListener("visibilitychange", onVisibilityOrFocus);

    return () => {
      midnightLogoutInProgressRef.current = false;
      window.clearTimeout(midnightTimeout);
      window.clearInterval(periodicGuard);
      window.removeEventListener("focus", onVisibilityOrFocus);
      document.removeEventListener("visibilitychange", onVisibilityOrFocus);
    };
  }, [isAuthenticated, user?.role, logoutState, evaluateAndEnforceOfflineLicense]);

  // 2. 30-Minute Inactivity Auto-Logout with 10-Second Countdown
  useEffect(() => {
    if (!isAuthenticated) {
      countdownActiveRef.current = false;
      setInactivityCountdown(null);
      return;
    }

    const now = Date.now();
    lastActivityRef.current = now;
    safeStorage.setItem(SESSION_LAST_ACTIVITY_KEY, String(now));

    let lastRecorded = now;
    const handleActivity = () => {
      // Once the 10s countdown warning modal is visible, user must click "Stay Signed In"
      if (countdownActiveRef.current) return;
      const t = Date.now();
      if (t - lastRecorded >= 1000) {
        lastRecorded = t;
        lastActivityRef.current = t;
        safeStorage.setItem(SESSION_LAST_ACTIVITY_KEY, String(t));
      }
    };

    const activityEvents: (keyof WindowEventMap)[] = [
      "mousedown",
      "mousemove",
      "keydown",
      "touchstart",
      "pointerdown",
      "click",
      "wheel",
      "scroll",
    ];
    activityEvents.forEach((evt) =>
      window.addEventListener(evt, handleActivity, { passive: true }),
    );

    const checkInactivity = () => {
      const idleMs = Date.now() - lastActivityRef.current;

      if (idleMs >= INACTIVITY_TIMEOUT_MS + COUNTDOWN_SECONDS * 1000) {
        // Full 30 min + 10s elapsed (e.g., tablet slept or countdown reached 0)
        logoutState(
          "You were automatically signed out after 30 minutes of inactivity.",
        );
        return;
      }

      if (idleMs >= INACTIVITY_TIMEOUT_MS) {
        countdownActiveRef.current = true;
        const elapsedIntoCountdown = Math.floor(
          (idleMs - INACTIVITY_TIMEOUT_MS) / 1000,
        );
        const remaining = Math.max(0, COUNTDOWN_SECONDS - elapsedIntoCountdown);
        if (remaining <= 0) {
          logoutState(
            "You were automatically signed out after 30 minutes of inactivity.",
          );
        } else {
          setInactivityCountdown(remaining);
        }
      } else if (countdownActiveRef.current) {
        countdownActiveRef.current = false;
        setInactivityCountdown(null);
      }
    };

    const tickInterval = window.setInterval(checkInactivity, 1000);
    const onWake = () => {
      if (document.visibilityState === "visible") {
        checkInactivity();
      }
    };
    window.addEventListener("focus", onWake);
    document.addEventListener("visibilitychange", onWake);

    return () => {
      activityEvents.forEach((evt) =>
        window.removeEventListener(evt, handleActivity),
      );
      window.clearInterval(tickInterval);
      window.removeEventListener("focus", onWake);
      document.removeEventListener("visibilitychange", onWake);
    };
  }, [isAuthenticated, logoutState]);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        firebaseAuthLoading,
        token,
        isAuthenticated,
        licenseExpiry,
        licenseExpired,
        showLicenseExpiredModal,
        setShowLicenseExpiredModal,
        logoutNotice,
        clearLogoutNotice,
        inactivityCountdown,
        staySignedIn,
        refreshLicense,
        applyLicenseSnapshot,
        loginState,
        logoutState,
        logout: () => logoutState(),
        beginInteractiveLogin,
        endInteractiveLogin,
        fetchWithAuth,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
