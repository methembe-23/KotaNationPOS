import React, { useState, useEffect } from "react";
import {
  X,
  Bluetooth,
  Printer,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Loader2,
  Play,
  RefreshCw,
  ShieldCheck,
  WifiOff,
  Wrench,
} from "lucide-react";
import { bluetoothPrinter, type PairedPrinterInfo } from "../lib/bluetoothPrinter";

type CheckState = "idle" | "running" | "pass" | "warn" | "fail";

interface DiagnosticItem {
  id: string;
  label: string;
  status: CheckState;
  detail: string;
}

const INITIAL_CHECKS: DiagnosticItem[] = [
  {
    id: "bt_api",
    label: "Browser Bluetooth Support",
    status: "idle",
    detail: "Verifies Web Bluetooth API and radio adapter availability.",
  },
  {
    id: "context_offline",
    label: "Secure Context & Offline Storage",
    status: "idle",
    detail: "Confirms HTTPS context and local cache for offline receipt printing.",
  },
  {
    id: "paired_profile",
    label: "Saved Printer Profile",
    status: "idle",
    detail: "Checks whether a thermal printer is permanently saved on this terminal.",
  },
  {
    id: "gatt_link",
    label: "Live Printer Connection & Auto-Reconnect",
    status: "idle",
    detail: "Tests GATT connection and silent reconnect to the paired thermal printer.",
  },
  {
    id: "escpos_dispatch",
    label: "Diagnostic Slip Dispatch",
    status: "idle",
    detail: "Sends a short ESC/POS diagnostic confirmation line when connected.",
  },
];

function StepIllustration({ step }: { step: 1 | 2 | 3 | 4 }) {
  if (step === 1) {
    // Thermal printer power & paper roll diagram
    return (
      <svg
        viewBox="0 0 120 72"
        className="w-full h-16 text-slate-700 dark:text-zinc-300"
        fill="none"
        aria-hidden="true"
      >
        <rect x="34" y="10" width="52" height="16" rx="2" className="fill-white dark:fill-zinc-800 stroke-slate-300 dark:stroke-zinc-600" strokeWidth="1.5" />
        <line x1="42" y1="16" x2="78" y2="16" className="stroke-slate-300 dark:stroke-zinc-600" strokeWidth="1.5" strokeDasharray="3 2" />
        <line x1="42" y1="21" x2="68" y2="21" className="stroke-slate-300 dark:stroke-zinc-600" strokeWidth="1.5" />
        <rect x="22" y="24" width="76" height="36" rx="7" className="fill-slate-100 dark:fill-zinc-900 stroke-slate-400 dark:stroke-zinc-600" strokeWidth="1.8" />
        <rect x="32" y="30" width="56" height="4" rx="2" className="fill-slate-300 dark:fill-zinc-700" />
        <circle cx="84" cy="46" r="4" className="fill-emerald-500" />
        <circle cx="72" cy="46" r="3" className="fill-blue-500" />
        <rect x="32" y="42" width="18" height="8" rx="3" className="fill-red-600/20 stroke-red-500" strokeWidth="1.4" />
        <line x1="41" y1="44" x2="41" y2="48" className="stroke-red-500" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  }
  if (step === 2) {
    // Tablet Bluetooth settings + PIN diagram
    return (
      <svg
        viewBox="0 0 120 72"
        className="w-full h-16 text-slate-700 dark:text-zinc-300"
        fill="none"
        aria-hidden="true"
      >
        <rect x="18" y="10" width="84" height="52" rx="7" className="fill-slate-100 dark:fill-zinc-900 stroke-slate-400 dark:stroke-zinc-600" strokeWidth="1.8" />
        <rect x="24" y="16" width="72" height="40" rx="4" className="fill-white dark:fill-zinc-950 stroke-slate-200 dark:stroke-zinc-800" strokeWidth="1.2" />
        <path d="M40 26L50 36L45 41V21L50 26L40 36" className="stroke-blue-500" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        <rect x="60" y="23" width="28" height="10" rx="5" className="fill-emerald-500/20 stroke-emerald-500" strokeWidth="1.4" />
        <circle cx="83" cy="28" r="3.5" className="fill-emerald-500" />
        <rect x="60" y="39" width="28" height="10" rx="3" className="fill-slate-100 dark:fill-zinc-800 stroke-slate-300 dark:stroke-zinc-700" strokeWidth="1" />
        <text x="74" y="46.5" textAnchor="middle" className="fill-slate-600 dark:fill-zinc-300 text-[7px] font-mono font-bold">0000</text>
      </svg>
    );
  }
  if (step === 3) {
    // Browser device picker -> Kota Nation permanent save
    return (
      <svg
        viewBox="0 0 120 72"
        className="w-full h-16 text-slate-700 dark:text-zinc-300"
        fill="none"
        aria-hidden="true"
      >
        <rect x="12" y="16" width="40" height="40" rx="6" className="fill-slate-100 dark:fill-zinc-900 stroke-slate-400 dark:stroke-zinc-600" strokeWidth="1.6" />
        <line x1="19" y1="26" x2="45" y2="26" className="stroke-slate-400 dark:stroke-zinc-500" strokeWidth="2" strokeLinecap="round" />
        <rect x="18" y="32" width="28" height="10" rx="3" className="fill-red-600/15 stroke-red-500" strokeWidth="1.4" />
        <line x1="23" y1="37" x2="41" y2="37" className="stroke-red-500" strokeWidth="1.8" strokeLinecap="round" />
        <path d="M56 36H68M64 31L69 36L64 41" className="stroke-orange-500" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        <rect x="72" y="16" width="36" height="40" rx="6" className="fill-emerald-500/10 stroke-emerald-500" strokeWidth="1.6" />
        <path d="M84 36L88.5 40.5L97 31.5" className="stroke-emerald-500" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  // Step 4: Offline auto-print readiness
  return (
    <svg
      viewBox="0 0 120 72"
      className="w-full h-16 text-slate-700 dark:text-zinc-300"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="34" cy="36" r="16" className="fill-amber-500/10 stroke-amber-500" strokeWidth="1.6" />
      <path d="M26 36C30 31 38 31 42 36" className="stroke-amber-500" strokeWidth="1.6" strokeLinecap="round" />
      <line x1="24" y1="26" x2="44" y2="46" className="stroke-red-500" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M54 36H68" className="stroke-emerald-500" strokeWidth="2" strokeDasharray="3 3" strokeLinecap="round" />
      <rect x="72" y="20" width="34" height="32" rx="6" className="fill-slate-100 dark:fill-zinc-900 stroke-emerald-500" strokeWidth="1.6" />
      <rect x="80" y="12" width="18" height="12" rx="1.5" className="fill-white dark:fill-zinc-800 stroke-slate-400 dark:stroke-zinc-600" strokeWidth="1.3" />
      <circle cx="98" cy="36" r="3" className="fill-emerald-500" />
    </svg>
  );
}

export default function OfflineHardwareSetupModal({
  isOpen,
  onClose,
  storeName,
  onPrinterUpdated,
  onTestPrintFallback,
}: {
  isOpen: boolean;
  onClose: () => void;
  storeName?: string;
  onPrinterUpdated?: () => void;
  onTestPrintFallback?: () => void;
}) {
  const [pairedPrinter, setPairedPrinter] = useState<PairedPrinterInfo | null>(() =>
    bluetoothPrinter.getPairedPrinter(),
  );
  const [connected, setConnected] = useState<boolean>(() =>
    bluetoothPrinter.isConnected(),
  );
  const [checks, setChecks] = useState<DiagnosticItem[]>(INITIAL_CHECKS);
  const [runningDiag, setRunningDiag] = useState(false);
  const [pairing, setPairing] = useState(false);
  const [diagSummary, setDiagSummary] = useState<{
    tone: "pass" | "warn" | "fail";
    message: string;
  } | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const sync = () => {
      setPairedPrinter(bluetoothPrinter.getPairedPrinter());
      setConnected(bluetoothPrinter.isConnected());
    };
    sync();
    const unsub = bluetoothPrinter.subscribe(sync);
    return () => unsub();
  }, [isOpen]);

  if (!isOpen) return null;

  const updateCheck = (id: string, status: CheckState, detail: string) => {
    setChecks((prev) =>
      prev.map((c) => (c.id === id ? { ...c, status, detail } : c)),
    );
  };

  const handlePairFromGuide = async () => {
    setPairing(true);
    setDiagSummary(null);
    try {
      await bluetoothPrinter.connect({ forcePicker: true, allowPicker: true });
      const info = bluetoothPrinter.getPairedPrinter();
      setPairedPrinter(info);
      setConnected(bluetoothPrinter.isConnected());
      onPrinterUpdated?.();
      setDiagSummary({
        tone: "pass",
        message: `Paired and connected to ${info?.name || "Bluetooth Thermal Printer"}. Ready for offline receipts.`,
      });
    } catch (err: any) {
      if (err?.message !== "CANCELLED") {
        setDiagSummary({
          tone: "fail",
          message:
            err?.message === "Web Bluetooth is not supported on this browser"
              ? "This browser does not support Web Bluetooth. Use Chrome or Edge on Android/Desktop, or use standard system printing."
              : "Could not pair printer. Make sure the printer is powered on, Bluetooth is enabled, and no other device holds its connection.",
        });
      }
    } finally {
      setPairing(false);
    }
  };

  const handleRunDiagnostics = async () => {
    if (runningDiag) return;
    setRunningDiag(true);
    setDiagSummary(null);
    setChecks(
      INITIAL_CHECKS.map((c) => ({
        ...c,
        status: "running",
        detail: "Checking...",
      })),
    );

    let passCount = 0;
    let failCount = 0;

    // 1. Browser Web Bluetooth Support & Radio Availability
    const navBt = typeof navigator !== "undefined" ? navigator.bluetooth : undefined;
    if (!navBt) {
      failCount += 1;
      updateCheck(
        "bt_api",
        "fail",
        "Web Bluetooth API unavailable in this browser. Switch to Chrome/Edge or use browser print.",
      );
    } else {
      let adapterAvailable: boolean | null = null;
      if (typeof navBt.getAvailability === "function") {
        try {
          adapterAvailable = await navBt.getAvailability();
        } catch {
          adapterAvailable = null;
        }
      }
      if (adapterAvailable === false) {
        failCount += 1;
        updateCheck(
          "bt_api",
          "fail",
          "Web Bluetooth is supported, but no active Bluetooth radio was detected on this device.",
        );
      } else {
        passCount += 1;
        updateCheck(
          "bt_api",
          "pass",
          adapterAvailable === true
            ? "Web Bluetooth API & Bluetooth radio detected."
            : "Web Bluetooth API available in this browser.",
        );
      }
    }

    // 2. Secure Context & Offline Cache Readiness
    const secure = typeof window !== "undefined" ? window.isSecureContext : false;
    const hasIdb = typeof indexedDB !== "undefined";
    if (secure && hasIdb) {
      passCount += 1;
      updateCheck(
        "context_offline",
        "pass",
        "HTTPS secure context active and local IndexedDB cache ready for offline shifts.",
      );
    } else {
      updateCheck(
        "context_offline",
        secure ? "warn" : "fail",
        !secure
          ? "Web Bluetooth requires HTTPS or localhost."
          : "Secure context active; IndexedDB offline cache is restricted in this browser.",
      );
      if (!secure) failCount += 1;
    }

    // 3. Saved Printer Profile
    const saved = bluetoothPrinter.getPairedPrinter();
    setPairedPrinter(saved);
    if (saved) {
      passCount += 1;
      updateCheck(
        "paired_profile",
        "pass",
        `Saved printer "${saved.name}" (paired ${new Date(saved.pairedAt).toLocaleDateString()}).`,
      );
    } else {
      updateCheck(
        "paired_profile",
        "warn",
        "No printer saved yet. Click 'Pair Printer' below to register your thermal printer once.",
      );
    }

    // 4. Live GATT Connection & Silent Auto-Reconnect
    let isLive = bluetoothPrinter.isConnected();
    if (!isLive && saved && navBt) {
      isLive = await bluetoothPrinter.tryAutoReconnect().catch(() => false);
    }
    setConnected(isLive);

    if (isLive) {
      passCount += 1;
      updateCheck(
        "gatt_link",
        "pass",
        `Active GATT connection to ${bluetoothPrinter.getConnectedDeviceName() || saved?.name || "Thermal Printer"}.`,
      );
    } else if (saved) {
      failCount += 1;
      updateCheck(
        "gatt_link",
        "fail",
        `Saved printer "${saved.name}" did not respond. Verify power LED, range (<5m), and reconnect.`,
      );
    } else {
      updateCheck(
        "gatt_link",
        "warn",
        "Waiting for initial pairing before testing GATT link.",
      );
    }

    // 5. ESC/POS Diagnostic Slip Dispatch
    if (isLive) {
      try {
        const divider = "--------------------------------";
        const diagLines = [
          "",
          `${(storeName || "KOTA NATION").toUpperCase()}`,
          "OFFLINE HARDWARE DIAGNOSTIC: OK",
          divider,
          `PRINTER: ${bluetoothPrinter.getConnectedDeviceName() || saved?.name || "Thermal"}`,
          `TIME: ${new Date().toLocaleTimeString()}`,
          "STATUS: READY FOR OFFLINE POS",
          divider,
          "",
          "",
        ].join("\n");
        await bluetoothPrinter.printRaw(new Uint8Array([0x1b, 0x40, 0x1b, 0x61, 0x00]));
        await bluetoothPrinter.print(diagLines);
        passCount += 1;
        updateCheck(
          "escpos_dispatch",
          "pass",
          "Diagnostic confirmation slip printed directly over Bluetooth.",
        );
      } catch {
        failCount += 1;
        updateCheck(
          "escpos_dispatch",
          "fail",
          "Connected to printer, but ESC/POS write failed. Check paper cover and re-pair.",
        );
      }
    } else {
      updateCheck(
        "escpos_dispatch",
        "warn",
        "Skipped direct ESC/POS test (printer not connected). Browser print fallback remains available.",
      );
    }

    onPrinterUpdated?.();

    if (failCount === 0 && isLive) {
      setDiagSummary({
        tone: "pass",
        message: `All ${passCount}/5 hardware checks passed. Your Bluetooth thermal printer is verified for offline printing.`,
      });
    } else if (failCount > 0) {
      setDiagSummary({
        tone: "fail",
        message: `${failCount} check(s) need attention. Follow steps 01–03 above or click Pair Printer to re-establish the link.`,
      });
    } else {
      setDiagSummary({
        tone: "warn",
        message: "Browser & offline storage are ready. Pair your Bluetooth printer in Step 03 to complete live hardware verification.",
      });
    }

    setRunningDiag(false);
  };

  const renderStatusIcon = (status: CheckState) => {
    if (status === "running") {
      return <Loader2 className="w-4 h-4 text-orange-500 animate-spin shrink-0" />;
    }
    if (status === "pass") {
      return <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />;
    }
    if (status === "warn") {
      return <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />;
    }
    if (status === "fail") {
      return <XCircle className="w-4 h-4 text-red-500 shrink-0" />;
    }
    return <ShieldCheck className="w-4 h-4 text-slate-400 dark:text-zinc-500 shrink-0" />;
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
      <div className="bg-white dark:bg-[#121214] border border-slate-200 dark:border-zinc-800 rounded-2xl max-w-3xl w-full max-h-[90vh] flex flex-col overflow-hidden shadow-2xl">
        {/* Pinned Modal Header */}
        <div className="shrink-0 px-5 py-3.5 border-b border-slate-200 dark:border-zinc-800 flex items-center justify-between gap-3 bg-slate-50/70 dark:bg-[#0B0B0C]/70">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-[#DC2626] to-[#EA580C] text-white flex items-center justify-center shrink-0">
              <Wrench className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white tracking-tight truncate">
                Offline Hardware Setup
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">
                Bluetooth thermal printer pairing guide &amp; diagnostic test ·{" "}
                <span
                  className={
                    connected
                      ? "font-bold text-emerald-600 dark:text-emerald-400"
                      : pairedPrinter
                        ? "font-bold text-amber-600 dark:text-amber-400"
                        : "font-semibold text-slate-500 dark:text-zinc-400"
                  }
                >
                  {connected
                    ? `Connected: ${bluetoothPrinter.getConnectedDeviceName() || pairedPrinter?.name}`
                    : pairedPrinter
                      ? `Paired (Offline): ${pairedPrinter.name}`
                      : "No printer paired"}
                </span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Offline Hardware Setup"
            className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-zinc-800 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Modal Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 space-y-5">
          {/* Step-by-Step Visual Pairing Guide */}
          <section className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-extrabold text-slate-900 dark:text-white">
                  Step-by-Step Pairing Guide
                </h4>
                <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                  Complete once per terminal — receipts continue printing even without internet.
                </p>
              </div>
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-500 dark:text-zinc-400">
                <WifiOff className="w-3.5 h-3.5 text-orange-500" />
                Works 100% Offline
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {[
                {
                  num: "01",
                  step: 1 as const,
                  title: "Power On & Load Thermal Paper",
                  desc: "Hold the power button until the green power LED is steady. Confirm thermal roll feeds cleanly and close the latch tightly.",
                },
                {
                  num: "02",
                  step: 2 as const,
                  title: "Enable Tablet Bluetooth",
                  desc: "Turn on Bluetooth in your tablet or PC settings. If prompted for a system pairing PIN on first setup, enter 0000 or 1234.",
                },
                {
                  num: "03",
                  step: 3 as const,
                  title: "Pair Permanently in Kota Nation",
                  desc: "Click Pair Printer below and select your thermal printer (e.g. MTP-II, RPP02N, BlueTooth Printer) in the browser chooser.",
                },
                {
                  num: "04",
                  step: 4 as const,
                  title: "Verify Offline Auto-Reconnect",
                  desc: "Run the Diagnostic Test below to confirm live ESC/POS output. Future orders auto-print silently without reopening any dialog.",
                },
              ].map((item) => (
                <div
                  key={item.num}
                  className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/60 p-3 flex flex-col gap-2"
                >
                  <div className="rounded-lg bg-white dark:bg-[#0B0B0C] border border-slate-200/80 dark:border-zinc-800/80 px-2 py-1.5">
                    <StepIllustration step={item.step} />
                  </div>
                  <div className="space-y-0.5">
                    <h5 className="text-xs font-extrabold text-slate-900 dark:text-white">
                      <span className="font-mono text-orange-500 mr-1.5">{item.num}.</span>
                      {item.title}
                    </h5>
                    <p className="text-[11px] leading-relaxed text-slate-600 dark:text-zinc-400">
                      {item.desc}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Diagnostic Test Section */}
          <section className="space-y-3 pt-2 border-t border-slate-200 dark:border-zinc-800">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-extrabold text-slate-900 dark:text-white">
                  Live Hardware Diagnostic Test
                </h4>
                <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                  Tests Bluetooth radio, offline storage, saved printer profile, GATT connection, and live ESC/POS output.
                </p>
              </div>
              <button
                type="button"
                onClick={handleRunDiagnostics}
                disabled={runningDiag}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-gradient-to-r from-[#DC2626] to-[#EA580C] hover:from-[#B91C1C] hover:to-[#C2410C] text-white text-xs font-extrabold cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                {runningDiag ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Play className="w-3.5 h-3.5" />
                )}
                <span>{runningDiag ? "Running Diagnostics..." : "Run Diagnostic Test"}</span>
              </button>
            </div>

            {diagSummary && (
              <div
                className={`px-3.5 py-2.5 rounded-xl border text-xs font-semibold flex items-start gap-2 ${
                  diagSummary.tone === "pass"
                    ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
                    : diagSummary.tone === "warn"
                      ? "bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-300"
                      : "bg-red-500/10 border-red-500/30 text-red-700 dark:text-red-300"
                }`}
              >
                {diagSummary.tone === "pass" ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                ) : diagSummary.tone === "warn" ? (
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                ) : (
                  <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
                )}
                <span>{diagSummary.message}</span>
              </div>
            )}

            <div className="divide-y divide-slate-200 dark:divide-zinc-800 rounded-xl border border-slate-200 dark:border-zinc-800 overflow-hidden bg-white dark:bg-[#0B0B0C]/60">
              {checks.map((check) => (
                <div
                  key={check.id}
                  className="px-3.5 py-2.5 flex items-start justify-between gap-3"
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div className="mt-0.5">{renderStatusIcon(check.status)}</div>
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-slate-900 dark:text-white">
                        {check.label}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                        {check.detail}
                      </p>
                    </div>
                  </div>
                  <span
                    className={`text-[10px] font-mono font-bold uppercase shrink-0 mt-0.5 ${
                      check.status === "pass"
                        ? "text-emerald-600 dark:text-emerald-400"
                        : check.status === "warn"
                          ? "text-amber-600 dark:text-amber-400"
                          : check.status === "fail"
                            ? "text-red-600 dark:text-red-400"
                            : "text-slate-400 dark:text-zinc-500"
                    }`}
                  >
                    {check.status === "idle"
                      ? "Ready"
                      : check.status === "running"
                        ? "Testing"
                        : check.status === "pass"
                          ? "Pass"
                          : check.status === "warn"
                            ? "Check"
                            : "Failed"}
                  </span>
                </div>
              ))}
            </div>
          </section>
        </div>

        {/* Pinned Modal Footer Actions */}
        <div className="shrink-0 px-5 py-3 border-t border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-[#0B0B0C]/70 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handlePairFromGuide}
              disabled={pairing}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 dark:bg-zinc-800 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer disabled:opacity-60 whitespace-nowrap"
            >
              {pairing ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin text-orange-400" />
              ) : (
                <Bluetooth className="w-3.5 h-3.5 text-orange-400" />
              )}
              <span>{pairedPrinter ? "Pair / Switch Printer" : "Pair Printer"}</span>
            </button>

            {onTestPrintFallback && (
              <button
                type="button"
                onClick={onTestPrintFallback}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-200 hover:border-red-500/50 text-xs font-bold cursor-pointer whitespace-nowrap"
              >
                <Printer className="w-3.5 h-3.5 text-red-600" />
                <span>Test Receipt</span>
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg border border-slate-200 dark:border-zinc-800 text-xs font-bold text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
