import React, { useState } from "react";
import { signInWithEmailAndPassword, signOut } from "firebase/auth";
import { useAuth, setPendingOnlineUpgradeCredentials } from "./AuthContext";
import {
  apiFetch,
  normalizeUsernameKey,
  resolveStaffLoginEmail,
  upsertSyncedUserForOfflineLogin,
} from "../lib/firestoreApi";
import { auth } from "../lib/firebase";
import {
  Loader2,
  Lock,
  User,
  ShieldAlert,
  ShieldCheck,
  ArrowRight,
  Power,
  RotateCcw,
  Clock,
} from "lucide-react";
import bcrypt from "bcryptjs";
import { safeStorage } from "../lib/safeStorage";
import {
  getLicenseStatusSummary,
  evaluateOfflineLicense,
  formatLicenseDate,
} from "../lib/licenseStatus";
import {
  getCacheItem,
  setCacheItem,
  getLicenseSnapshotFromIDB,
} from "../lib/offlineSync";

const LICENSE_EXPIRED_NOTICE =
  "Your system license has expired. Please contact your Systems Administrator to extend the license.";

export default function Login() {
  const {
    loading,
    loginState,
    firebaseAuthLoading,
    licenseExpiry,
    licenseExpired,
    showLicenseExpiredModal,
    setShowLicenseExpiredModal,
    logoutNotice,
    clearLogoutNotice,
    applyLicenseSnapshot,
    beginInteractiveLogin,
    endInteractiveLogin,
  } = useAuth();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isAppExited, setIsAppExited] = useState(false);

  const licenseSummary = getLicenseStatusSummary(licenseExpiry, licenseExpired);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    clearLogoutNotice();
    setStatus("Authenticating credentials...");

    const cleanUser = username.toLowerCase().trim().replace(/\s+/g, "");
    const userKey = normalizeUsernameKey(username);
    const userPart = userKey || cleanUser.split("@")[0];
    const trimmedPassword = password.trim();
    const fbPassword = password.length < 6 ? password.padEnd(6, "0") : password;
    const fbTrimmedPassword =
      trimmedPassword.length < 6
        ? trimmedPassword.padEnd(6, "0")
        : trimmedPassword;

    const loadMergedSyncedUsers = async (): Promise<any[]> => {
      const mergedMap = new Map<string, any>();
      const addUsers = (list: any) => {
        if (!Array.isArray(list)) return;
        for (const u of list) {
          if (!u) continue;
          const k =
            normalizeUsernameKey(u.username || u.name || u.email) ||
            String(u.email || u.username || u.id || "").trim().toLowerCase();
          if (!k) continue;
          const prev = mergedMap.get(k);
          if (!prev || (!prev.passwordHash && u.passwordHash)) {
            mergedMap.set(k, u);
          } else if (u.passwordHash) {
            mergedMap.set(k, u);
          }
        }
      };

      const idbUsers = await getCacheItem<any[]>("synced_users").catch(() => null);
      addUsers(idbUsers);

      const syncedData = safeStorage.getItem("synced_users");
      if (syncedData) {
        try {
          addUsers(JSON.parse(syncedData));
        } catch {
          // ignore parse failure
        }
      }

      return Array.from(mergedMap.values());
    };

    const matchUserRecord = (u: any): boolean => {
      const uName = String(u.username || "").trim().toLowerCase();
      const uNameKey = normalizeUsernameKey(u.username);
      const uEmail = String(u.email || "").trim().toLowerCase();
      const uEmailPrefix = uEmail.split("@")[0];
      const uEmailKey = normalizeUsernameKey(uEmail);
      const uFullName = String(u.name || "").trim().toLowerCase().replace(/\s+/g, "");
      const uFullNameKey = normalizeUsernameKey(u.name);
      return (
        (Boolean(uEmail) && uEmail === cleanUser) ||
        (Boolean(userKey) &&
          (uNameKey === userKey ||
            uFullNameKey === userKey ||
            uEmailKey === userKey)) ||
        (Boolean(uName) && uName.replace(/\s+/g, "") === userPart) ||
        (Boolean(uEmailPrefix) && uEmailPrefix === userPart) ||
        (Boolean(uFullName) && uFullName === userPart)
      );
    };

    const tryOfflineLogin = async (): Promise<boolean> => {
      try {
        const syncedUsers = await loadMergedSyncedUsers();

        // Anti-tamper & clock-rollback verified offline license evaluation
        const idbSnap = await getLicenseSnapshotFromIDB().catch(() => null);
        const evaluatedLicense = evaluateOfflineLicense(licenseExpiry, idbSnap);

        if (syncedUsers.length > 0) {
          const matchedUser = syncedUsers.find(matchUserRecord);

          if (matchedUser && matchedUser.passwordHash) {
            const pwdMatch =
              bcrypt.compareSync(password, matchedUser.passwordHash) ||
              (trimmedPassword !== password &&
                bcrypt.compareSync(trimmedPassword, matchedUser.passwordHash)) ||
              (fbPassword !== password &&
                bcrypt.compareSync(fbPassword, matchedUser.passwordHash)) ||
              (fbTrimmedPassword !== fbPassword &&
                bcrypt.compareSync(fbTrimmedPassword, matchedUser.passwordHash));
            if (pwdMatch) {
              if (evaluatedLicense.expired && matchedUser.role !== "SUPER_ADMIN") {
                setShowLicenseExpiredModal(true);
                setStatus(null);
                return true;
              }
              // Keep verified credentials in volatile RAM only so offline session auto-upgrades & syncs when online returns
              const upgradeEmail =
                matchedUser.email ||
                (cleanUser.includes("@")
                  ? cleanUser
                  : `${userPart}@mufasatakeaways.local`);
              setPendingOnlineUpgradeCredentials({
                email: upgradeEmail,
                password: fbPassword,
                user: matchedUser,
              });
              const dummyToken = `offline-token-${matchedUser.id}-${Date.now()}`;
              loginState(
                dummyToken,
                matchedUser,
                evaluatedLicense.expiryDate,
                evaluatedLicense.expired,
              );
              return true;
            }
          }
        }
      } catch (err) {
        console.error("Offline login error:", err);
      }
      return false;
    };

    try {
      if (!navigator.onLine) {
        if (!(await tryOfflineLogin())) {
          setStatus(
            "Offline login failed. Verify credentials or connect once to sync staff accounts.",
          );
        }
        return;
      }

      await beginInteractiveLogin();

      // Resolve the active internal login handle (supports accounts created, reset, or recreated after wipe)
      const [directoryHandle, cachedUsers] = await Promise.all([
        resolveStaffLoginEmail(username).catch(() => null),
        loadMergedSyncedUsers().catch(() => [] as any[]),
      ]);
      const cachedMatch = cachedUsers.find(matchUserRecord);
      const cachedHandle =
        cachedMatch && typeof cachedMatch.email === "string" && cachedMatch.email.includes("@")
          ? cachedMatch.email.trim().toLowerCase()
          : null;

      const candidateSet = new Set<string>();
      if (cleanUser.includes("@")) {
        candidateSet.add(cleanUser);
      }
      if (directoryHandle) {
        candidateSet.add(directoryHandle);
      }
      if (cachedHandle) {
        candidateSet.add(cachedHandle);
      }
      if (userPart) {
        candidateSet.add(`${userPart}@mufasatakeaways.local`);
        candidateSet.add(`${userPart}@mufasarestaurant.local`);
      }
      const candidates = Array.from(candidateSet);

      const passwordCandidates = Array.from(
        new Set(
          [fbPassword, fbTrimmedPassword].filter((p) => p.length > 0),
        ),
      );

      let signedIn = false;
      let matchedPwdForApi = password;
      let lastAuthErr: any = null;
      for (const candidateEmail of candidates) {
        for (const candidatePwd of passwordCandidates) {
          try {
            await signInWithEmailAndPassword(auth, candidateEmail, candidatePwd);
            signedIn = true;
            matchedPwdForApi =
              candidatePwd === fbTrimmedPassword && trimmedPassword !== password
                ? trimmedPassword
                : password;
            break;
          } catch (err: any) {
            lastAuthErr = err;
            const code = err?.code || "";
            if (
              code === "auth/user-not-found" ||
              code === "auth/invalid-credential" ||
              code === "auth/wrong-password" ||
              code === "auth/invalid-email"
            ) {
              continue;
            }
            break;
          }
        }
        if (signedIn) break;
        const code = lastAuthErr?.code || "";
        if (
          code !== "auth/user-not-found" &&
          code !== "auth/invalid-credential" &&
          code !== "auth/wrong-password" &&
          code !== "auth/invalid-email"
        ) {
          break;
        }
      }

      if (!signedIn) {
        const code = lastAuthErr?.code || "";
        if (code === "auth/network-request-failed") {
          if (!(await tryOfflineLogin())) {
            setStatus(
              "Offline login failed. Verify credentials or connect once to sync staff accounts.",
            );
          }
          return;
        }
        if (code === "auth/operation-not-allowed") {
          setStatus(
            "Email/Password sign-in is disabled in Firebase Console. Enable Email/Password under Authentication → Sign-in method.",
          );
          return;
        }
        if (code === "auth/too-many-requests") {
          setStatus(
            "Too many failed sign-in attempts. Please wait a moment and try again.",
          );
          return;
        }
        setStatus("Invalid username or password");
        return;
      }

      const res = await apiFetch("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: userPart,
          password: matchedPwdForApi,
        }),
      });

      if (res.ok) {
        const data = await res.json();
        // Immediately cache verified user credentials in both localStorage and IndexedDB for guaranteed offline login
        try {
          const updatedSyncedUsers = upsertSyncedUserForOfflineLogin(
            data.user || { username: userPart, email: auth.currentUser?.email || "" },
            matchedPwdForApi,
          );
          if (updatedSyncedUsers.length > 0) {
            setCacheItem("synced_users", updatedSyncedUsers).catch(() => {});
          }
        } catch {
          // ignore local cache write errors
        }
        setPendingOnlineUpgradeCredentials(null);
        loginState(
          data.token,
          data.user,
          data.licenseExpiry,
          data.licenseExpired,
          data.serverNow,
          data.licenseSignature,
        );
      } else if (res.status === 403) {
        await signOut(auth).catch(() => {});
        const data = await res.json().catch(() => ({}));
        if (data.error === "LICENSE_EXPIRED") {
          if (data.expiryDate) {
            applyLicenseSnapshot({
              expiryDate: data.expiryDate,
              expired: true,
              serverNow: data.serverNow,
              licenseSignature: data.licenseSignature,
            });
          }
          setShowLicenseExpiredModal(true);
          setStatus(null);
        } else {
          setStatus(data.message || data.error || LICENSE_EXPIRED_NOTICE);
        }
      } else if (res.status >= 500) {
        await signOut(auth).catch(() => {});
        if (!(await tryOfflineLogin())) {
          setStatus("Server unavailable. Please try again.");
        }
      } else {
        await signOut(auth).catch(() => {});
        const data = await res.json().catch(() => ({}));
        setStatus(data.error || "Invalid username or password");
      }
    } catch {
      if (!(await tryOfflineLogin())) {
        setStatus(
          "Offline login failed. Verify credentials or connect once to sync staff accounts.",
        );
      }
    } finally {
      endInteractiveLogin();
      setIsSubmitting(false);
    }
  };

  const handleExitApp = () => {
    setUsername("");
    setPassword("");
    setStatus(null);
    safeStorage.removeItem("token");
    safeStorage.removeItem("user");
    setIsAppExited(true);
    try {
      window.close();
    } catch {
      // browser prevented programmatic close; exited screen handles it cleanly
    }
  };

  if (isAppExited) {
    return (
      <div className="min-h-screen w-full flex flex-col justify-between bg-[#0B0B0C] text-white p-4 sm:p-6">
        <div className="flex-1 flex items-center justify-center w-full max-w-md mx-auto">
          <div className="w-full bg-[#121214] border border-neutral-800 rounded-2xl p-8 text-center shadow-2xl space-y-5">
            <img
              src="/KOTA.png"
              alt="Kota Nation System Logo"
              className="w-20 h-20 rounded-2xl object-contain bg-[#0B0B0C] p-1 mx-auto border border-red-500/30 shadow-lg"
            />
            <div>
              <h2 className="text-xl font-extrabold text-white">
                Session Closed
              </h2>
              <p className="text-xs text-neutral-400 mt-1.5">
                Kota Nation terminal has been safely exited. You may now
                close this window or return to sign in.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setIsAppExited(false)}
              className="w-full bg-gradient-to-r from-[#DC2626] to-[#EA580C] hover:from-[#B91C1C] hover:to-[#DC2626] text-white font-bold text-sm py-3 px-4 rounded-xl shadow-lg transition-all flex items-center justify-center gap-2 cursor-pointer"
            >
              <RotateCcw size={16} />
              <span>Return to Sign In</span>
            </button>
          </div>
        </div>
        <footer className="py-3 text-center text-xs text-neutral-500 font-medium">
          Powered by Sonic-Sync Solutions
        </footer>
      </div>
    );
  }

  return (
    <div className="min-h-screen w-full flex flex-col justify-between bg-[#0B0B0C] text-white p-4 sm:p-6 relative overflow-hidden">
      {/* Subtle ambient flame lighting in background */}
      <div
        className="pointer-events-none fixed inset-0 opacity-20"
        style={{
          background:
            "radial-gradient(circle at 50% 0%, #EA580C 0%, #DC2626 28%, transparent 65%)",
        }}
      />

      <div className="flex-1 flex items-center justify-center w-full max-w-md mx-auto z-10 my-auto">
        <div className="w-full bg-[#121214] border border-neutral-800 rounded-2xl p-6 sm:p-8 shadow-2xl">
          {/* Brand Header (Uses uploaded public/KOTA.png) */}
          <div className="flex flex-col items-center text-center mb-6">
            <img
              src="/KOTA.png"
              alt="Kota Nation System Logo"
              className="w-24 h-24 rounded-2xl object-contain bg-[#0B0B0C] p-1 shadow-lg shadow-red-950/50 mb-4 border border-red-500/30"
            />
            <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
              Kota Nation
            </h1>
            <p className="text-xs sm:text-sm text-neutral-400 font-medium mt-1">
              Point of Sale &amp; Kitchen Management
            </p>
          </div>

          {/* Automatic Logout Notice (00:00 Daily Reset or 30-min Inactivity) */}
          {logoutNotice && (
            <div className="mb-4 p-3 rounded-xl bg-amber-950/50 border border-amber-500/40 text-amber-200 text-xs font-medium flex items-start gap-2">
              <Clock className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <span>{logoutNotice}</span>
            </div>
          )}

          {/* Clear License Expired Notice (Instead of 'Access denied') */}
          {licenseSummary.tone === "expired" && (
            <div className="mb-4 p-3.5 rounded-xl bg-red-950/70 border border-red-500/50 text-red-100 text-xs leading-relaxed flex items-start gap-2.5">
              <ShieldAlert className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-extrabold text-red-300 uppercase tracking-wide text-[11px]">
                  License Expired
                </p>
                <p className="mt-0.5 text-red-100/90">
                  {LICENSE_EXPIRED_NOTICE}
                </p>
              </div>
            </div>
          )}

          {loading || firebaseAuthLoading ? (
            <div className="flex justify-center py-8 text-orange-500">
              <Loader2 className="w-7 h-7 animate-spin" />
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-neutral-300 mb-1.5">
                  Username
                </label>
                <div className="relative">
                  <User
                    size={16}
                    className="absolute left-3.5 top-1/2 -translate-y-1/2 text-neutral-500"
                  />
                  <input
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    required
                    autoComplete="username"
                    placeholder="Enter username"
                    className="w-full bg-[#0B0B0C] border border-neutral-800 rounded-xl pl-10 pr-3.5 py-2.5 text-sm text-white placeholder:text-neutral-600 focus:outline-none focus:border-[#EA580C] focus:ring-1 focus:ring-[#EA580C] transition-colors"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-neutral-300 mb-1.5">
                  Password
                </label>
                <div className="relative">
                  <Lock
                    size={16}
                    className="absolute left-3.5 top-1/2 -translate-y-1/2 text-neutral-500"
                  />
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    autoComplete="current-password"
                    placeholder="••••••••"
                    className="w-full bg-[#0B0B0C] border border-neutral-800 rounded-xl pl-10 pr-3.5 py-2.5 text-sm text-white placeholder:text-neutral-600 focus:outline-none focus:border-[#EA580C] focus:ring-1 focus:ring-[#EA580C] transition-colors"
                  />
                </div>
              </div>

              {status && (
                <div className="p-2.5 rounded-xl bg-red-950/60 border border-red-800/60 text-red-200 text-xs font-medium text-center">
                  {status}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="w-full bg-gradient-to-r from-[#DC2626] to-[#EA580C] hover:from-[#B91C1C] hover:to-[#DC2626] text-white font-bold text-sm py-3 px-4 rounded-xl shadow-lg shadow-red-950/40 transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 size={16} className="animate-spin" />
                      <span>Signing In...</span>
                    </>
                  ) : (
                    <>
                      <span>Sign In</span>
                      <ArrowRight size={16} />
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleExitApp}
                  className="w-full bg-[#0B0B0C] hover:bg-neutral-900 border border-neutral-700 hover:border-red-500/50 text-neutral-200 hover:text-white font-bold text-sm py-3 px-4 rounded-xl transition-all flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Power size={16} className="text-red-500" />
                  <span>Exit App</span>
                </button>
              </div>
            </form>
          )}

          {/* License Status & Expiry Banner */}
          <div className="mt-5 pt-4 border-t border-neutral-800/90 flex items-center justify-between gap-2 text-[11px]">
            <div
              className={`inline-flex items-center gap-1.5 font-bold ${
                licenseSummary.tone === "expired"
                  ? "text-red-400"
                  : licenseSummary.tone === "expiring"
                    ? "text-yellow-400"
                    : "text-emerald-400"
              }`}
            >
              {licenseSummary.tone === "expired" ? (
                <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{licenseSummary.statusLabel}</span>
            </div>
            <span className="font-mono tabular-nums text-neutral-400">
              {licenseSummary.tone === "expired" ? "Expired: " : "Exp: "}
              <strong className="text-neutral-200">{licenseSummary.formattedDate}</strong>
            </span>
          </div>
        </div>
      </div>

      {/* Clear License Expired Notice Modal (Instructs User to Contact Systems Administrator) */}
      {showLicenseExpiredModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4 animate-fade">
          <div className="bg-[#121214] border-2 border-[#DC2626] rounded-2xl shadow-2xl w-full max-w-md p-6 sm:p-8 text-center animate-modal">
            <div className="w-16 h-16 bg-red-950/80 border border-red-500/40 text-[#DC2626] rounded-2xl flex items-center justify-center mx-auto mb-5">
              <ShieldAlert size={34} />
            </div>
            <h2 className="text-xl sm:text-2xl font-extrabold text-white mb-3">
              License Expired
            </h2>
            <p className="text-neutral-300 text-sm leading-relaxed mb-6">
              Your Kota Nation system license has expired. Please contact your{" "}
              <strong className="text-white">Systems Administrator</strong> to
              extend the license and resume normal operations.
            </p>
            {licenseExpiry && (
              <div className="mb-6 py-2 px-3 rounded-lg bg-[#0B0B0C] border border-neutral-800 text-xs text-neutral-400 font-mono tabular-nums">
                Expired On:{" "}
                <span className="text-red-400 font-bold">
                  {formatLicenseDate(licenseExpiry)}
                </span>
              </div>
            )}
            <button
              type="button"
              onClick={() => setShowLicenseExpiredModal(false)}
              className="w-full py-3 px-4 bg-[#DC2626] hover:bg-[#B91C1C] text-white font-bold text-sm rounded-xl transition-colors cursor-pointer"
            >
              Understood — Return to Sign In
            </button>
          </div>
        </div>
      )}

      <footer className="py-3 text-center text-xs text-neutral-500 font-medium z-10">
        Powered by Sonic-Sync Solutions
      </footer>
    </div>
  );
}
