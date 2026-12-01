import type jsPDFType from "jspdf";

let pdfLibsPromise: Promise<{
  jsPDF: typeof import("jspdf").default;
  autoTable: typeof import("jspdf-autotable").default;
}> | null = null;

function loadPdfLibs() {
  if (!pdfLibsPromise) {
    pdfLibsPromise = Promise.all([import("jspdf"), import("jspdf-autotable")]).then(
      ([jspdfMod, autoTableMod]) => ({
        jsPDF: (jspdfMod as any).default ?? (jspdfMod as any).jsPDF,
        autoTable: (autoTableMod as any).default ?? autoTableMod,
      }),
    );
  }
  return pdfLibsPromise;
}

export interface ReportTableConfig {
  title: string;
  subtitle?: string;
  filename: string;
  summary?: { label: string; value: string }[];
  headers: string[];
  rows: (string | number)[][];
}

function escapeCsvCell(val: string | number): string {
  const s = String(val ?? "");
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function exportReportToCsv(config: ReportTableConfig) {
  const lines: string[] = [
    config.headers.map(escapeCsvCell).join(","),
    ...config.rows.map((row) => row.map(escapeCsvCell).join(",")),
  ];
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${config.filename}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export async function exportReportToPdf(config: ReportTableConfig) {
  const { jsPDF, autoTable } = await loadPdfLibs();
  const doc = new jsPDF({
    orientation: config.headers.length > 6 ? "landscape" : "portrait",
    unit: "pt",
    format: "a4",
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const generatedAt = new Date().toLocaleString();

  // Header band
  doc.setFillColor(11, 11, 12);
  doc.rect(0, 0, pageWidth, 64, "F");

  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.text("KOTA NATION", 36, 28);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.setTextColor(249, 115, 22);
  doc.text(config.title.toUpperCase(), 36, 46);

  doc.setTextColor(200, 200, 205);
  doc.setFontSize(8.5);
  doc.text(`Generated: ${generatedAt}`, pageWidth - 36, 28, { align: "right" });
  if (config.subtitle) {
    doc.text(config.subtitle, pageWidth - 36, 46, { align: "right" });
  }

  let startY = 82;

  if (config.summary && config.summary.length > 0) {
    const colCount = Math.min(config.summary.length, 4);
    const boxGap = 10;
    const usableW = pageWidth - 72;
    const boxW = (usableW - boxGap * (colCount - 1)) / colCount;

    config.summary.slice(0, 4).forEach((kpi, idx) => {
      const x = 36 + idx * (boxW + boxGap);
      doc.setFillColor(248, 249, 250);
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(x, startY, boxW, 42, 6, 6, "FD");
      doc.setFont("helvetica", "bold");
      doc.setFontSize(7.5);
      doc.setTextColor(100, 116, 139);
      doc.text(kpi.label.toUpperCase(), x + 10, startY + 15);
      doc.setFontSize(12);
      doc.setTextColor(15, 23, 42);
      doc.text(String(kpi.value), x + 10, startY + 32);
    });
    startY += 58;
  }

  autoTable(doc, {
    startY,
    head: [config.headers],
    body: config.rows.map((r) => r.map((c) => String(c ?? ""))),
    styles: {
      fontSize: 8.5,
      cellPadding: 5,
      textColor: [24, 24, 27],
    },
    headStyles: {
      fillColor: [220, 38, 38],
      textColor: [255, 255, 255],
      fontStyle: "bold",
    },
    alternateRowStyles: {
      fillColor: [248, 249, 250],
    },
    margin: { left: 36, right: 36, bottom: 40 },
    didDrawPage: () => {
      const pageHeight = doc.internal.pageSize.getHeight();
      doc.setFontSize(8);
      doc.setTextColor(113, 113, 122);
      doc.text(
        "Kota Nation • Powered by Sonic-Sync Solutions",
        pageWidth / 2,
        pageHeight - 18,
        { align: "center" }
      );
    },
  });

  doc.save(`${config.filename}.pdf`);
}

function escapeHtml(value: string | number): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Prints a formatted A4 report via a hidden iframe (no window.open popup).
 */
export function printReportDocument(config: ReportTableConfig) {
  const generatedAt = new Date().toLocaleString();
  const summaryHtml =
    config.summary && config.summary.length > 0
      ? `<div class="kpi-grid">${config.summary
          .map(
            (s) =>
              `<div class="kpi-card"><div class="kpi-label">${escapeHtml(s.label)}</div><div class="kpi-val">${escapeHtml(s.value)}</div></div>`
          )
          .join("")}</div>`
      : "";

  const tableHeaderHtml = config.headers
    .map((h) => `<th>${escapeHtml(h)}</th>`)
    .join("");
  const tableRowsHtml =
    config.rows.length === 0
      ? `<tr><td colspan="${config.headers.length}" style="text-align:center;padding:18px;color:#64748b;">No records available for this report.</td></tr>`
      : config.rows
          .map(
            (r) =>
              `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join("")}</tr>`
          )
          .join("");

  const html = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(config.title)} — Kota Nation</title>
    <style>
      @import url('https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@500;700&family=Plus+Jakarta+Sans:wght@400;600;700;800&display=swap');
      * { box-sizing: border-box; }
      body { font-family: 'Plus Jakarta Sans', sans-serif; margin: 24px; color: #0b0b0c; background: #fff; }
      .header { display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #dc2626; padding-bottom: 12px; margin-bottom: 16px; }
      .brand { display: flex; align-items: center; gap: 12px; }
      .brand img { width: 44px; height: 44px; object-fit: contain; border-radius: 8px; }
      .brand h1 { margin: 0; font-size: 18px; font-weight: 800; }
      .brand p { margin: 2px 0 0; font-size: 11px; font-weight: 700; color: #ea580c; text-transform: uppercase; }
      .meta { text-align: right; font-size: 11px; color: #52525b; font-family: 'JetBrains Mono', monospace; }
      .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; margin-bottom: 16px; }
      .kpi-card { border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px 12px; background: #f8fafc; }
      .kpi-label { font-size: 10px; font-weight: 700; text-transform: uppercase; color: #64748b; }
      .kpi-val { font-size: 15px; font-weight: 800; font-family: 'JetBrains Mono', monospace; margin-top: 4px; color: #0f172a; }
      table { width: 100%; border-collapse: collapse; font-size: 11px; }
      th { background: #0b0b0c; color: #ffffff; text-align: left; padding: 8px 10px; font-weight: 700; text-transform: uppercase; font-size: 10px; }
      td { border-bottom: 1px solid #e2e8f0; padding: 7px 10px; vertical-align: top; }
      tr:nth-child(even) td { background: #f8fafc; }
      .footer { margin-top: 20px; padding-top: 10px; border-top: 1px dashed #cbd5e1; text-align: center; font-size: 10px; color: #64748b; }
      @media print { body { margin: 10mm; } }
    </style>
  </head>
  <body>
    <div class="header">
      <div class="brand">
        <img src="${window.location.origin}/KOTA.png" alt="Kota Nation" />
        <div>
          <h1>Kota Nation</h1>
          <p>${escapeHtml(config.title)}</p>
        </div>
      </div>
      <div class="meta">
        <div>${escapeHtml(config.subtitle || "Operational Report")}</div>
        <div>Printed: ${escapeHtml(generatedAt)}</div>
      </div>
    </div>
    ${summaryHtml}
    <table>
      <thead><tr>${tableHeaderHtml}</tr></thead>
      <tbody>${tableRowsHtml}</tbody>
    </table>
    <div class="footer">Kota Nation • Powered by Sonic-Sync Solutions</div>
  </body>
</html>`;

  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  document.body.appendChild(iframe);

  const iframeDoc = iframe.contentWindow?.document;
  if (!iframeDoc) {
    document.body.removeChild(iframe);
    window.print();
    return;
  }

  iframeDoc.open();
  iframeDoc.write(html);
  iframeDoc.close();

  setTimeout(() => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } finally {
      setTimeout(() => {
        if (document.body.contains(iframe)) {
          document.body.removeChild(iframe);
        }
      }, 1500);
    }
  }, 300);
}

export interface DailyTransactionPdfRow {
  ticketNumber: string;
  time: string;
  cashier: string;
  orderType: string;
  itemsSummary: string;
  paymentMethod: string;
  status: string;
  totalFormatted: string;
}

export interface DailyTransactionsPdfConfig {
  date: string;
  storeName?: string;
  sourceLabel?: string;
  calculatedAt?: string;
  totals: {
    grossSales: string;
    voidedAmount: string;
    voidCount: number;
    netRevenue: string;
    completedCount: number;
    totalOrdersCount: number;
    cash: string;
    card: string;
    ecocash: string;
  };
  tillReconciliation?: {
    openingFloat: string;
    cashTendered: string;
    changeGiven: string;
    expectedCash: string;
    countedCash: string;
    varianceLabel: string;
    notes?: string;
  };
  transactions: DailyTransactionPdfRow[];
  voidedOrders: {
    ticketNumber: string;
    voidedBy: string;
    voidedAt?: string | null;
    amountFormatted: string;
  }[];
}

export async function buildDailyTransactionsPdfDoc(
  config: DailyTransactionsPdfConfig,
): Promise<jsPDFType> {
  const { jsPDF, autoTable } = await loadPdfLibs();
  const doc = new jsPDF({
    orientation: "portrait",
    unit: "pt",
    format: "a4",
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 34;
  const generatedAt = new Date().toLocaleString();
  const storeTitle = (config.storeName || "Kota Nation").toUpperCase();

  // Header band
  doc.setFillColor(11, 11, 12);
  doc.rect(0, 0, pageWidth, 68, "F");

  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.text(storeTitle, margin, 28);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(9.5);
  doc.setTextColor(249, 115, 22);
  doc.text(`DAILY TRANSACTIONS & EOD SUMMARY — ${config.date}`, margin, 47);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.setTextColor(200, 200, 205);
  doc.text(`Generated: ${generatedAt}`, pageWidth - margin, 28, { align: "right" });
  if (config.sourceLabel) {
    doc.text(config.sourceLabel, pageWidth - margin, 47, { align: "right" });
  }

  let cursorY = 84;

  // 4 KPI Summary Cards
  const kpis = [
    {
      label: "GROSS SALES",
      value: config.totals.grossSales,
      sub: `${config.totals.totalOrdersCount} order(s)`,
    },
    {
      label: `VOIDS (${config.totals.voidCount})`,
      value: `-${config.totals.voidedAmount}`,
      sub: "Excluded from net",
    },
    {
      label: "NET REVENUE",
      value: config.totals.netRevenue,
      sub: `${config.totals.completedCount} completed`,
    },
    {
      label: "CASH / DIGITAL",
      value: config.totals.cash,
      sub: `Card ${config.totals.card} · Eco ${config.totals.ecocash}`,
    },
  ];

  const gap = 8;
  const usableW = pageWidth - margin * 2;
  const boxW = (usableW - gap * 3) / 4;

  kpis.forEach((kpi, idx) => {
    const x = margin + idx * (boxW + gap);
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.roundedRect(x, cursorY, boxW, 50, 5, 5, "FD");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(7);
    doc.setTextColor(100, 116, 139);
    doc.text(kpi.label, x + 8, cursorY + 14);

    doc.setFontSize(11);
    doc.setTextColor(idx === 1 ? 185 : idx === 2 ? 5 : 15, idx === 1 ? 28 : idx === 2 ? 122 : 23, idx === 1 ? 28 : idx === 2 ? 85 : 42);
    doc.text(String(kpi.value), x + 8, cursorY + 30);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.8);
    doc.setTextColor(100, 116, 139);
    doc.text(String(kpi.sub).slice(0, 28), x + 8, cursorY + 42);
  });

  cursorY += 66;

  // Section 1: Payment Breakdown & EOD Reconciliation
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text("1. End of Day Reconciliation & Payment Breakdown", margin, cursorY);
  cursorY += 8;

  autoTable(doc, {
    startY: cursorY,
    head: [["Metric", "Orders / Method", "Amount"]],
    body: [
      ["Total Gross Sales", `${config.totals.totalOrdersCount} total order(s)`, config.totals.grossSales],
      ["Voided Transactions", `${config.totals.voidCount} voided`, `-${config.totals.voidedAmount}`],
      ["Net Revenue", `${config.totals.completedCount} completed`, config.totals.netRevenue],
      ["Cash Payments", "Counter Cash", config.totals.cash],
      ["Card Payments", "POS Card Terminal", config.totals.card],
      ["EcoCash Payments", "Mobile Money", config.totals.ecocash],
      ...(config.tillReconciliation
        ? [
            ["Opening Float", "Starting Drawer Cash", config.tillReconciliation.openingFloat],
            ["Cash Tendered", "Cash Received from Customers", config.tillReconciliation.cashTendered],
            ["Change Given", "Cash Change Returned", `-${config.tillReconciliation.changeGiven}`],
            ["Expected Cash in Till", "Opening Float + Net Cash Sales", config.tillReconciliation.expectedCash],
            ["Counted Drawer Cash", "Physical EOD Till Count", config.tillReconciliation.countedCash],
            [
              "Till Over / Short",
              config.tillReconciliation.notes || "Physical Count vs Expected",
              config.tillReconciliation.varianceLabel,
            ],
          ]
        : []),
    ],
    styles: { fontSize: 8.5, cellPadding: 4.5, textColor: [24, 24, 27] },
    headStyles: { fillColor: [24, 24, 27], textColor: [255, 255, 255], fontStyle: "bold" },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: { 2: { halign: "right", fontStyle: "bold" } },
    margin: { left: margin, right: margin },
  });

  cursorY = ((doc as any).lastAutoTable?.finalY || cursorY + 120) + 18;

  // Section 2: Daily Transactions Ledger
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text(
    `2. Daily Transactions (${config.transactions.length})`,
    margin,
    cursorY,
  );
  cursorY += 8;

  autoTable(doc, {
    startY: cursorY,
    head: [["Ticket", "Time", "Cashier", "Items", "Payment", "Status", "Total"]],
    body:
      config.transactions.length > 0
        ? config.transactions.map((t) => [
            t.ticketNumber,
            t.time,
            t.cashier,
            t.itemsSummary || "—",
            t.paymentMethod,
            t.status,
            t.totalFormatted,
          ])
        : [["—", "—", "—", "No completed transactions recorded for this date.", "—", "—", "—"]],
    styles: { fontSize: 7.8, cellPadding: 4, textColor: [24, 24, 27] },
    headStyles: { fillColor: [220, 38, 38], textColor: [255, 255, 255], fontStyle: "bold" },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: {
      0: { cellWidth: 54, fontStyle: "bold" },
      1: { cellWidth: 48 },
      2: { cellWidth: 58 },
      4: { cellWidth: 46 },
      5: { cellWidth: 40 },
      6: { halign: "right", cellWidth: 54, fontStyle: "bold" },
    },
    margin: { left: margin, right: margin, bottom: 42 },
  });

  // Section 3: Voided Orders Appendix (when applicable)
  if (config.voidedOrders.length > 0) {
    cursorY = ((doc as any).lastAutoTable?.finalY || cursorY + 60) + 18;
    const pageH = doc.internal.pageSize.getHeight();
    if (cursorY > pageH - 100) {
      doc.addPage();
      cursorY = 44;
    }

    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.setTextColor(185, 28, 28);
    doc.text(`3. Voided Orders (${config.voidedOrders.length})`, margin, cursorY);
    cursorY += 8;

    autoTable(doc, {
      startY: cursorY,
      head: [["Ticket #", "Voided By", "Timestamp", "Voided Amount"]],
      body: config.voidedOrders.map((v) => [
        v.ticketNumber,
        v.voidedBy || "Manager",
        v.voidedAt ? new Date(v.voidedAt).toLocaleTimeString() : "—",
        `-${v.amountFormatted}`,
      ]),
      styles: { fontSize: 8, cellPadding: 4, textColor: [24, 24, 27] },
      headStyles: { fillColor: [153, 27, 27], textColor: [255, 255, 255], fontStyle: "bold" },
      columnStyles: { 3: { halign: "right", fontStyle: "bold" } },
      margin: { left: margin, right: margin, bottom: 42 },
    });
  }

  // Footers & page numbering across all pages
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    const pageH = doc.internal.pageSize.getHeight();
    doc.setFontSize(8);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(113, 113, 122);
    doc.text(
      `Kota Nation • Daily Summary (${config.date}) • Powered by Sonic-Sync Solutions`,
      margin,
      pageH - 18,
    );
    doc.text(`Page ${p} of ${totalPages}`, pageWidth - margin, pageH - 18, {
      align: "right",
    });
  }

  return doc;
}

export async function exportDailyTransactionsPdf(
  config: DailyTransactionsPdfConfig,
): Promise<string> {
  const doc = await buildDailyTransactionsPdfDoc(config);
  const filename = `kota-nation-daily-summary-${config.date}.pdf`;
  doc.save(filename);
  return filename;
}

/**
 * Prints the daily transactions summary in a clean A4 layout via a hidden iframe
 * (safe inside sandboxed iframes — never uses window.open).
 */
export function printDailyTransactionsPdf(config: DailyTransactionsPdfConfig): void {
  printReportDocument({
    title: `Daily Transactions & EOD Summary — ${config.date}`,
    subtitle: `${config.sourceLabel || "EOD Reconciliation"} · ${config.totals.completedCount} completed / ${config.totals.voidCount} voided`,
    filename: `kota-nation-daily-summary-${config.date}`,
    summary: [
      { label: "Total Sales (Gross)", value: config.totals.grossSales },
      { label: `Voids (${config.totals.voidCount})`, value: `-${config.totals.voidedAmount}` },
      { label: "Net Revenue", value: config.totals.netRevenue },
      {
        label: "Cash / Card / EcoCash",
        value: `${config.totals.cash} / ${config.totals.card} / ${config.totals.ecocash}`,
      },
    ],
    headers: ["Ticket #", "Time", "Cashier", "Items", "Payment", "Status", "Total"],
    rows: [
      ...config.transactions.map((t) => [
        t.ticketNumber,
        t.time,
        t.cashier,
        t.itemsSummary || "—",
        t.paymentMethod,
        t.status,
        t.totalFormatted,
      ]),
      ...config.voidedOrders.map((v) => [
        v.ticketNumber,
        v.voidedAt ? new Date(v.voidedAt).toLocaleTimeString() : "—",
        v.voidedBy || "Manager",
        "Voided Order",
        "—",
        "VOIDED",
        `-${v.amountFormatted}`,
      ]),
    ],
  });
}

/**
 * Shares the generated Daily Transactions PDF directly via the Web Share API when supported
 * (mobile/tablet WhatsApp, Email, Drive), or falls back to saving the PDF and copying a
 * clean text summary to the clipboard.
 */
export async function shareDailyTransactionsPdf(
  config: DailyTransactionsPdfConfig,
): Promise<{ method: "native_share" | "download_and_copy" | "cancelled"; filename: string }> {
  const doc = await buildDailyTransactionsPdfDoc(config);
  const filename = `kota-nation-daily-summary-${config.date}.pdf`;
  const pdfBlob = doc.output("blob");
  const shareText = [
    `${config.storeName || "Kota Nation"} — Daily Summary (${config.date})`,
    `Gross Sales: ${config.totals.grossSales} (${config.totals.totalOrdersCount} orders)`,
    `Voids: -${config.totals.voidedAmount} (${config.totals.voidCount})`,
    `Net Revenue: ${config.totals.netRevenue} (${config.totals.completedCount} completed)`,
    `Cash: ${config.totals.cash} | Card: ${config.totals.card} | EcoCash: ${config.totals.ecocash}`,
  ].join("\n");

  const nav = typeof navigator !== "undefined" ? (navigator as any) : null;
  if (nav && typeof nav.share === "function") {
    try {
      const pdfFile = new File([pdfBlob], filename, { type: "application/pdf" });
      if (!nav.canShare || nav.canShare({ files: [pdfFile] })) {
        await nav.share({
          title: `Kota Nation Daily Summary — ${config.date}`,
          text: shareText,
          files: [pdfFile],
        });
        return { method: "native_share", filename };
      }
    } catch (err: any) {
      if (err?.name === "AbortError") {
        return { method: "cancelled", filename };
      }
      // Fall through to download + clipboard copy
    }
  }

  // Fallback for desktop browsers without Web Share file support
  doc.save(filename);
  if (nav?.clipboard && typeof nav.clipboard.writeText === "function") {
    try {
      await nav.clipboard.writeText(shareText);
    } catch {
      // ignore clipboard restrictions
    }
  }
  return { method: "download_and_copy", filename };
}

