import React, { useState, useEffect } from "react";
import {
  Users,
  UserPlus,
  Trash2,
  Shield,
  KeyRound,
  CheckCircle2,
  X,
  Lock,
  AlertTriangle,
} from "lucide-react";
import { useAuth } from "./AuthContext";
import { getCacheItem, setCacheItem } from "../lib/offlineSync";
import {
  subscribeToStoreCollection,
  syncAllStaffForOfflineLogin,
} from "../lib/firestoreApi";

interface StaffUser {
  id: number;
  username: string;
  role: string;
  createdAt: string;
}

const ROLE_LABELS: Record<string, { title: string; badge: string; desc: string }> = {
  CASHIER: {
    title: "Cashier",
    badge: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30",
    desc: "POS Register & Kitchen Display.",
  },
  SHOPKEEPER: {
    title: "Cashier",
    badge: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30",
    desc: "POS Register & Kitchen Display.",
  },
  KITCHEN: {
    title: "Kitchen Staff",
    badge: "bg-orange-500/15 text-orange-600 dark:text-orange-400 border-orange-500/30",
    desc: "Kitchen Prep & Ready queue.",
  },
  ADMIN: {
    title: "Manager",
    badge: "bg-red-500/15 text-red-600 dark:text-red-400 border-red-500/30",
    desc: "Full operations, Feedback, Inventory, Finance, Analytics & Staff.",
  },
  SUPER_ADMIN: {
    title: "Super Admin",
    badge: "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30",
    desc: "Unrestricted access + System License Control.",
  },
};

const ALL_MODULES = [
  { id: "pos", label: "POS Register" },
  { id: "kitchen", label: "Kitchen (KDS)" },
  { id: "inventory", label: "Inventory" },
  { id: "finance", label: "Finance" },
  { id: "analytics", label: "Analytics & EOD" },
  { id: "users", label: "Staff & RBAC" },
  { id: "settings", label: "Settings" },
];

export default function UserManagement({
  isSidebarCollapsed = false,
  rolePermissions,
  onUpdatePermissions,
}: {
  isSidebarCollapsed?: boolean;
  rolePermissions?: Record<string, string[]>;
  onUpdatePermissions?: (perms: Record<string, string[]>) => void;
}) {
  const [users, setUsers] = useState<StaffUser[]>([]);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState("CASHIER");
  const [toastMsg, setToastMsg] = useState<{ text: string; type: "success" | "error" } | null>(
    null
  );

  const [resetUser, setResetUser] = useState<StaffUser | null>(null);
  const [newPassword, setNewPassword] = useState("");
  const [isCreatingUser, setIsCreatingUser] = useState(false);
  const [isResettingPassword, setIsResettingPassword] = useState(false);
  const [pendingDeleteUser, setPendingDeleteUser] = useState<StaffUser | null>(null);
  const [isDeletingUser, setIsDeletingUser] = useState(false);

  const { fetchWithAuth, user: currentUser } = useAuth();

  const showToast = (text: string, type: "success" | "error" = "success") => {
    setToastMsg({ text, type });
    setTimeout(() => setToastMsg(null), type === "error" ? 5500 : 3000);
  };

  useEffect(() => {
    getCacheItem<StaffUser[]>("staff_users")
      .then((cached) => {
        if (Array.isArray(cached) && cached.length > 0) {
          setUsers((prev) => (prev.length === 0 ? cached : prev));
        }
      })
      .catch(() => {});
    fetchUsers();

    const unsub = subscribeToStoreCollection<any>("staff_accounts", (rows) => {
      if (!Array.isArray(rows)) return;
      const mapped: StaffUser[] = [...rows]
        .sort((a, b) => Number(a.id) - Number(b.id))
        .map((u) => ({
          id: Number(u.id),
          username: String(
            u.username || u.name || String(u.email || "").split("@")[0] || "",
          ).toUpperCase(),
          role: String(u.role || "CASHIER"),
          createdAt:
            typeof u.createdAt?.toDate === "function"
              ? u.createdAt.toDate().toISOString()
              : typeof u.createdAt === "string"
                ? u.createdAt
                : "",
        }));
      setUsers(mapped);
      setCacheItem("staff_users", mapped).catch(() => {});
    });
    return () => unsub();
  }, []);

  const fetchUsers = async () => {
    try {
      const res = await fetchWithAuth("/api/users");
      if (res.ok) {
        const data = await res.json();
        setUsers(data);
        setCacheItem("staff_users", data).catch(() => {});
        return;
      }
    } catch {
      // Offline — load cached staff list
    }
    const cached = await getCacheItem<StaffUser[]>("staff_users");
    if (Array.isArray(cached)) {
      setUsers(cached);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isCreatingUser || !username.trim() || !password.trim()) return;

    setIsCreatingUser(true);
    try {
      const res = await fetchWithAuth("/api/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: username.trim().toUpperCase(),
          password,
          role,
        }),
      });

      if (res.ok) {
        showToast(`Created account ${username.trim().toUpperCase()}`);
        setUsername("");
        setPassword("");
        setRole("CASHIER");
        fetchUsers();
        syncAllStaffForOfflineLogin({ replaceExisting: true })
          .then((list) => {
            if (list.length > 0) setCacheItem("synced_users", list).catch(() => {});
          })
          .catch(() => {});
      } else {
        const err = await res.json().catch(() => ({}));
        showToast(err.error || "Failed to create user", "error");
      }
    } catch (err: any) {
      showToast(err?.message || "Error creating user", "error");
    } finally {
      setIsCreatingUser(false);
    }
  };

  const handleConfirmDeleteUser = async () => {
    if (!pendingDeleteUser || isDeletingUser) return;
    const u = pendingDeleteUser;
    setIsDeletingUser(true);
    try {
      const res = await fetchWithAuth(`/api/users/${u.id}`, { method: "DELETE" });
      if (res.ok) {
        showToast(`Removed user ${u.username}`);
        setPendingDeleteUser(null);
        fetchUsers();
        syncAllStaffForOfflineLogin({ replaceExisting: true })
          .then((list) => {
            setCacheItem("synced_users", list).catch(() => {});
          })
          .catch(() => {});
      } else {
        const err = await res.json().catch(() => ({}));
        showToast(err.error || "Failed to delete user", "error");
      }
    } catch (err: any) {
      showToast(
        err?.message || "Error deleting user — check your network connection",
        "error",
      );
    } finally {
      setIsDeletingUser(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isResettingPassword || !resetUser || !newPassword.trim()) return;

    setIsResettingPassword(true);
    try {
      const res = await fetchWithAuth(`/api/users/${resetUser.id}/password`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: newPassword }),
      });

      if (res.ok) {
        showToast(`Updated password for ${resetUser.username}`);
        setResetUser(null);
        setNewPassword("");
        syncAllStaffForOfflineLogin({ replaceExisting: true })
          .then((list) => {
            if (list.length > 0) setCacheItem("synced_users", list).catch(() => {});
          })
          .catch(() => {});
      } else {
        const err = await res.json().catch(() => ({}));
        showToast(err.error || "Failed to update password", "error");
      }
    } catch (err: any) {
      showToast(err?.message || "Error updating password", "error");
    } finally {
      setIsResettingPassword(false);
    }
  };

  const togglePermission = async (targetRole: string, moduleId: string) => {
    if (!rolePermissions || !onUpdatePermissions) return;
    const currentList = rolePermissions[targetRole] || [];
    const exists = currentList.includes(moduleId);
    const updatedList = exists
      ? currentList.filter((m) => m !== moduleId)
      : [...currentList, moduleId];

    const nextPerms = {
      ...rolePermissions,
      [targetRole]: updatedList,
    };

    onUpdatePermissions(nextPerms);
    try {
      await fetchWithAuth("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role_permissions: JSON.stringify(nextPerms) }),
      });
      showToast(`Updated ${targetRole} access`);
    } catch {
      // ignore
    }
  };

  const isSuperAdmin = currentUser?.role === "SUPER_ADMIN";
  const visibleUsers = isSuperAdmin
    ? users
    : users.filter((u) => u.role !== "SUPER_ADMIN");

  return (
    <div className="h-full min-h-0 w-full flex flex-col gap-3 overflow-hidden transition-all duration-300 ease-in-out">
      {toastMsg && (
        <div
          className={`fixed top-4 right-4 z-50 flex items-center gap-2 px-3.5 py-2.5 rounded-xl shadow-xl border text-xs font-bold ${
            toastMsg.type === "error"
              ? "bg-red-950/95 text-red-200 border-red-700"
              : "bg-emerald-950/95 text-emerald-200 border-emerald-700"
          }`}
        >
          {toastMsg.type === "error" ? (
            <AlertTriangle className="w-4 h-4 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          )}
          <span>{toastMsg.text}</span>
        </div>
      )}

      {/* Pinned Compact Tablet Header */}
      <div className="shrink-0">
        <h2 className="text-base font-extrabold text-slate-900 dark:text-white tracking-tight leading-tight">
          Staff &amp; Role Access (RBAC)
        </h2>
        <p className="text-[11px] text-slate-500 dark:text-zinc-400">
          Manage Kota Nation staff accounts and module permissions
        </p>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 min-h-0 overflow-y-auto pr-0.5 space-y-3">
      <div className="flex flex-col md:flex-row gap-2.5 lg:gap-3.5">
        {/* Compact Create Account Card */}
        <div
          className={`w-full shrink-0 bg-white dark:bg-[#121214] rounded-xl border border-slate-200 dark:border-zinc-800/80 p-3 lg:p-3.5 shadow-xs h-fit transition-[width,padding] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
            isSidebarCollapsed
              ? "md:w-[245px] lg:w-[295px] xl:w-[335px]"
              : "md:w-[215px] lg:w-[270px] xl:w-[310px]"
          }`}
        >
          <div className="flex items-center gap-2 border-b border-slate-200 dark:border-zinc-800 pb-2 lg:pb-2.5 mb-2.5 lg:mb-3">
            <div className="w-7 h-7 rounded-lg bg-red-600/10 text-red-600 dark:text-orange-400 flex items-center justify-center shrink-0">
              <UserPlus className="w-4 h-4" />
            </div>
            <h3 className="text-xs font-extrabold text-slate-900 dark:text-white truncate">
              Add Staff Member
            </h3>
          </div>

          <form onSubmit={handleCreateUser} className="space-y-2.5">
            <div>
              <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300 mb-1">
                Username
              </label>
              <input
                type="text"
                required
                placeholder="e.g. THABO"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs font-bold uppercase bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300 mb-1">
                Password
              </label>
              <input
                type="password"
                required
                placeholder="Enter password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300 mb-1">
                Role
              </label>
              <select
                value={role}
                onChange={(e) => setRole(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs font-bold bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white"
              >
                <option value="CASHIER">Cashier (POS &amp; Kitchen)</option>
                <option value="KITCHEN">Kitchen Staff (KDS Only)</option>
                <option value="ADMIN">Manager / Admin</option>
                {currentUser?.role === "SUPER_ADMIN" && (
                  <option value="SUPER_ADMIN">Super Admin</option>
                )}
              </select>
              <p className="text-[10px] text-slate-500 mt-1">{ROLE_LABELS[role]?.desc}</p>
            </div>

            <button
              type="submit"
              disabled={isCreatingUser}
              className="w-full py-2 rounded-lg bg-gradient-to-r from-[#DC2626] to-[#EA580C] hover:from-[#B91C1C] hover:to-[#C2410C] text-white text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>{isCreatingUser ? "Creating..." : "Create Account"}</span>
            </button>
          </form>
        </div>

        {/* Compact Scrollable Staff Table */}
        <div className="flex-1 min-w-0 bg-white dark:bg-[#121214] rounded-xl border border-slate-200 dark:border-zinc-800/80 shadow-xs overflow-hidden flex flex-col max-h-[340px]">
          <div className="p-2.5 lg:p-3 border-b border-slate-200 dark:border-zinc-800 flex items-center justify-between bg-slate-50/60 dark:bg-[#0B0B0C]/60 shrink-0">
            <div className="flex items-center gap-1.5">
              <Users className="w-4 h-4 text-red-600" />
              <h3 className="text-xs font-extrabold text-slate-900 dark:text-white">
                Registered Staff ({visibleUsers.length})
              </h3>
            </div>
          </div>

          <div className="overflow-auto flex-1 min-h-0">
            <table className="w-full text-left border-collapse">
              <thead className="sticky top-0 z-10 bg-slate-50 dark:bg-zinc-900">
                <tr className="border-b border-slate-200 dark:border-zinc-800 text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
                  <th className="py-2 px-2 lg:py-2.5 lg:px-3">Username</th>
                  <th className="py-2 px-2 lg:py-2.5 lg:px-3">Role</th>
                  <th className="py-2 px-2 lg:py-2.5 lg:px-3 whitespace-nowrap">Created</th>
                  <th className="py-2 px-2 lg:py-2.5 lg:px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/70 dark:divide-zinc-800/70 text-xs">
                {visibleUsers.map((u) => {
                  const roleMeta = ROLE_LABELS[u.role] || {
                    title: u.role,
                    badge: "bg-slate-500/10 text-slate-500",
                    desc: "",
                  };
                  return (
                    <tr key={u.id} className="hover:bg-slate-50/80 dark:hover:bg-zinc-900/40">
                      <td className="py-2 px-2 lg:py-2.5 lg:px-3 font-bold text-slate-900 dark:text-white whitespace-nowrap">
                        {u.username}
                      </td>
                      <td className="py-2 px-2 lg:py-2.5 lg:px-3 whitespace-nowrap">
                        <span
                          className={`px-1.5 lg:px-2 py-0.5 rounded text-[10px] font-bold border ${roleMeta.badge}`}
                        >
                          {roleMeta.title}
                        </span>
                      </td>
                      <td className="py-2 px-2 lg:py-2.5 lg:px-3 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                        {u.createdAt ? new Date(u.createdAt).toLocaleDateString() : "Default"}
                      </td>
                      <td className="py-2 px-2 lg:py-2.5 lg:px-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setResetUser(u);
                              setNewPassword("");
                            }}
                            className="px-2 py-1 rounded-md bg-slate-100 dark:bg-zinc-800 text-slate-700 dark:text-zinc-300 hover:bg-slate-200 font-bold text-[11px] flex items-center gap-1 cursor-pointer"
                          >
                            <KeyRound className="w-3 h-3" />
                            <span>Reset</span>
                          </button>

                          {u.username !== "METHEMBE" && u.id !== currentUser?.id && (
                            <button
                              type="button"
                              onClick={() => setPendingDeleteUser(u)}
                              title={`Delete ${u.username}`}
                              className="p-1.5 rounded-md bg-red-500/10 text-red-600 dark:text-red-400 hover:bg-red-500/20 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Compact RBAC Matrix (Hides Super Admin column & License Engine from Managers) */}
      {rolePermissions && (
        <div className="bg-white dark:bg-[#121214] rounded-xl border border-slate-200 dark:border-zinc-800/80 p-3.5 shadow-xs space-y-2.5">
          <div className="flex items-center gap-1.5 border-b border-slate-200 dark:border-zinc-800 pb-2">
            <Shield className="w-4 h-4 text-red-600" />
            <h3 className="text-xs font-extrabold text-slate-900 dark:text-white">
              Role Access Matrix
            </h3>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-zinc-800 text-[10px] font-extrabold uppercase text-slate-400">
                  <th className="py-2 px-2.5">Module</th>
                  <th className="py-2 px-2.5 text-center">Cashier</th>
                  <th className="py-2 px-2.5 text-center">Kitchen</th>
                  <th className="py-2 px-2.5 text-center">Manager</th>
                  {isSuperAdmin && (
                    <th className="py-2 px-2.5 text-center">Super Admin</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/70 dark:divide-zinc-800/70">
                {ALL_MODULES.map((mod) => (
                  <tr key={mod.id}>
                    <td className="py-2 px-2.5 font-bold text-slate-900 dark:text-white">
                      {mod.label}
                    </td>
                    {["CASHIER", "KITCHEN", "ADMIN"].map((r) => {
                      const checked = (rolePermissions[r] || []).includes(mod.id);
                      return (
                        <td key={r} className="py-2 px-2.5 text-center">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => togglePermission(r, mod.id)}
                            className="rounded text-red-600 focus:ring-red-500 cursor-pointer"
                          />
                        </td>
                      );
                    })}
                    {isSuperAdmin && (
                      <td className="py-2 px-2.5 text-center">
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-600 dark:text-amber-400">
                          <Lock className="w-3 h-3" /> Full
                        </span>
                      </td>
                    )}
                  </tr>
                ))}
                <tr className="bg-orange-500/5">
                  <td className="py-2 px-2.5 font-bold text-orange-600 dark:text-orange-400">
                    Customer Feedback (QR)
                  </td>
                  <td className="py-2 px-2.5 text-center text-slate-400">—</td>
                  <td className="py-2 px-2.5 text-center text-slate-400">—</td>
                  <td className="py-2 px-2.5 text-center text-[10px] font-bold text-emerald-600 dark:text-emerald-400">
                    Allowed
                  </td>
                  {isSuperAdmin && (
                    <td className="py-2 px-2.5 text-center text-[10px] font-bold text-amber-600 dark:text-amber-400">
                      Allowed
                    </td>
                  )}
                </tr>
                {isSuperAdmin && (
                  <tr className="bg-amber-500/5">
                    <td className="py-2 px-2.5 font-bold text-amber-600 dark:text-amber-400">
                      License Engine
                    </td>
                    <td className="py-2 px-2.5 text-center text-slate-400">—</td>
                    <td className="py-2 px-2.5 text-center text-slate-400">—</td>
                    <td className="py-2 px-2.5 text-center text-slate-400">—</td>
                    <td className="py-2 px-2.5 text-center text-[10px] font-bold text-amber-600 dark:text-amber-400">
                      SUPER_ADMIN
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
      </div>

      {/* Password Reset Modal */}
      {resetUser && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleResetPassword}
            className="bg-white dark:bg-[#121214] border border-slate-200 dark:border-zinc-800 rounded-2xl max-w-sm w-full p-4 shadow-2xl space-y-3"
          >
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-zinc-800 pb-2.5">
              <h3 className="text-xs font-extrabold text-slate-900 dark:text-white">
                Reset Password — {resetUser.username}
              </h3>
              <button
                type="button"
                onClick={() => setResetUser(null)}
                className="p-1 text-slate-400 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300 mb-1">
                New Password
              </label>
              <input
                type="password"
                required
                placeholder="Enter new password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="w-full px-3 py-1.5 text-xs bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white"
              />
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setResetUser(null)}
                className="flex-1 py-2 rounded-lg border border-slate-200 dark:border-zinc-800 text-xs font-bold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isResettingPassword}
                className="flex-1 py-2 rounded-lg bg-gradient-to-r from-[#DC2626] to-[#EA580C] text-white text-xs font-extrabold cursor-pointer disabled:opacity-50"
              >
                {isResettingPassword ? "Updating..." : "Update"}
              </button>
            </div>
          </form>
        </div>
      )}
      {/* Delete User Confirmation Modal */}
      {pendingDeleteUser && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#121214] border border-red-500/40 rounded-2xl max-w-sm w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-red-500/15 border border-red-500/30 text-red-600 dark:text-red-400 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  Confirm Delete User
                </h3>
                <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                  Are you sure you want to permanently delete{" "}
                  <strong className="text-slate-900 dark:text-white">
                    {pendingDeleteUser.username}
                  </strong>
                  ? This revokes their sign-in access immediately.
                </p>
              </div>
              <button
                type="button"
                disabled={isDeletingUser}
                onClick={() => setPendingDeleteUser(null)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl bg-slate-50 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 p-3 flex items-center justify-between text-xs">
              <span className="font-bold text-slate-900 dark:text-white">
                {pendingDeleteUser.username}
              </span>
              <span
                className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                  (ROLE_LABELS[pendingDeleteUser.role] || {
                    badge: "bg-slate-500/10 text-slate-500 border-slate-500/30",
                  }).badge
                }`}
              >
                {ROLE_LABELS[pendingDeleteUser.role]?.title || pendingDeleteUser.role}
              </span>
            </div>

            <div className="flex gap-2.5 pt-1">
              <button
                type="button"
                disabled={isDeletingUser}
                onClick={() => setPendingDeleteUser(null)}
                className="flex-1 py-2.5 px-3 rounded-xl border border-slate-200 dark:border-zinc-800 text-xs font-bold text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-900 cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDeletingUser}
                onClick={handleConfirmDeleteUser}
                className="flex-1 py-2.5 px-3 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{isDeletingUser ? "Deleting..." : "Confirm Delete"}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
