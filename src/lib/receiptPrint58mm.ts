export interface Thermal58mmReceiptPayload {
  mode: "CUSTOMER_RECEIPT" | "KITCHEN_SLIP";
  storeName?: string;
  receiptFooter?: string;
  ticketNumber: string;
  orderType: string;
  timestamp: string;
  cashierName?: string;
  cookingNotes?: string;
  items: {
    name: string;
    category?: string;
    quantity: number;
    totalFormatted?: string;
  }[];
  subtotalFormatted?: string;
  surchargeLabel?: string;
  surchargeFormatted?: string;
  taxLabel?: string;
  taxFormatted?: string;
  totalFormatted?: string;
  paymentMethodLabel?: string;
  amountTenderedFormatted?: string;
  changeFormatted?: string;
  qrDataUrl?: string;
}

function escapeHtml(value: string): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

let cachedReceiptLogoDataUrl: string | null = null;
let logoPreloadPromise: Promise<string | null> | null = null;

/**
 * Preloads /NATION.png once and caches a crisp 280px-wide PNG Data URL for instant 58mm receipt printing.
 */
export function preloadReceiptLogo(): Promise<string | null> {
  if (cachedReceiptLogoDataUrl) return Promise.resolve(cachedReceiptLogoDataUrl);
  if (logoPreloadPromise) return logoPreloadPromise;
  if (typeof window === "undefined" || typeof Image === "undefined") {
    return Promise.resolve(null);
  }

  logoPreloadPromise = new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const targetWidth = Math.min(280, img.naturalWidth || 280);
        const ratio = img.naturalWidth > 0 ? img.naturalHeight / img.naturalWidth : 1;
        const targetHeight = Math.max(1, Math.round(targetWidth * ratio));
        const canvas = document.createElement("canvas");
        canvas.width = targetWidth;
        canvas.height = targetHeight;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(img, 0, 0, targetWidth, targetHeight);
          cachedReceiptLogoDataUrl = canvas.toDataURL("image/png");
          resolve(cachedReceiptLogoDataUrl);
          return;
        }
      } catch {
        // Fallback to raw URL
      }
      resolve(null);
    };
    img.onerror = () => resolve(null);
    img.src = `${window.location.origin}/NATION.png`;
  });

  return logoPreloadPromise;
}

/**
 * Prints a strict 58mm thermal receipt or kitchen prep slip using an isolated hidden iframe
 * with explicit `@page { size: 58mm auto; margin: 0; }` so browsers and thermal drivers output
 * true 58mm receipts. Uses /NATION.png exclusively for receipts.
 */
export function print58mmThermalSlip(payload: Thermal58mmReceiptPayload): void {
  const isKitchen = payload.mode === "KITCHEN_SLIP";
  const slipItems = isKitchen
    ? payload.items.filter((i) => !i.category || i.category.toUpperCase() === "MEAL")
    : payload.items;

  const itemsHtml =
    slipItems.length === 0
      ? `<div class="center bold muted" style="padding: 4px 0;">(Drinks Only — No Prep Required)</div>`
      : slipItems
          .map((item) =>
            isKitchen
              ? `<div class="item-row kitchen-item"><span>${item.quantity}x ${escapeHtml(item.name)}</span></div>`
              : `<div class="item-row">
                  <span class="item-name">${item.quantity}x ${escapeHtml(item.name)}</span>
                  <span class="item-price">${escapeHtml(item.totalFormatted || "")}</span>
                </div>`,
          )
          .join("");

  const logoSrc = cachedReceiptLogoDataUrl || `${window.location.origin}/NATION.png`;
  if (!cachedReceiptLogoDataUrl) {
    void preloadReceiptLogo();
  }
  const footerMsg = payload.receiptFooter || "Thank you for visiting Kota Nation!";

  const totalsHtml = isKitchen
    ? ""
    : `
      <div class="divider"></div>
      <div class="totals">
        <div class="row"><span>SUBTOTAL:</span><span>${escapeHtml(payload.subtotalFormatted || "")}</span></div>
        ${
          payload.surchargeLabel && payload.surchargeFormatted
            ? `<div class="row"><span>${escapeHtml(payload.surchargeLabel)}:</span><span>${escapeHtml(payload.surchargeFormatted)}</span></div>`
            : ""
        }
        ${
          payload.taxFormatted
            ? `<div class="row"><span>${escapeHtml(payload.taxLabel || "TAX")}:</span><span>${escapeHtml(payload.taxFormatted)}</span></div>`
            : ""
        }
        <div class="row total-row"><span>TOTAL PAID:</span><span>${escapeHtml(payload.totalFormatted || "")}</span></div>
        <div class="row"><span>PAYMENT:</span><span>${escapeHtml(payload.paymentMethodLabel || "Cash")}</span></div>
        ${
          payload.amountTenderedFormatted && payload.paymentMethodLabel === "Cash"
            ? `<div class="row tendered-row"><span>TENDERED:</span><span>${escapeHtml(payload.amountTenderedFormatted)}</span></div>`
            : ""
        }
        ${
          payload.changeFormatted && payload.paymentMethodLabel === "Cash"
            ? `<div class="row change-row"><span>CHANGE DUE:</span><span>${escapeHtml(payload.changeFormatted)}</span></div>`
            : ""
        }
      </div>
    `;

  const qrHtml =
    !isKitchen && payload.qrDataUrl
      ? `
        <div class="divider"></div>
        <div class="center qr-block">
          <div class="qr-label">SCAN TO RATE &amp; GIVE FEEDBACK</div>
          <img src="${payload.qrDataUrl}" alt="Feedback QR" class="qr-img" />
        </div>
      `
      : "";

  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(payload.ticketNumber)} — 58mm Receipt</title>
  <style>
    @page {
      size: 58mm auto;
      margin: 0mm;
    }
    * {
      box-sizing: border-box;
    }
    html, body {
      width: 58mm;
      max-width: 58mm;
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: #000000;
      font-family: "JetBrains Mono", "Courier New", monospace;
      font-size: 9.5px;
      line-height: 1.3;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .slip {
      width: 54mm;
      margin: 0 auto;
      padding: 2mm 1.5mm 5mm 1.5mm;
    }
    .center { text-align: center; }
    .bold { font-weight: 700; }
    .muted { color: #333; }
    .logo {
      display: block;
      width: 32mm;
      max-width: 100%;
      height: auto;
      margin: 0 auto 3px auto;
      object-fit: contain;
    }
    .slip-title {
      font-size: 9.5px;
      font-weight: 800;
      letter-spacing: 0.03em;
      margin-top: 2px;
    }
    .ticket-badge {
      display: inline-block;
      margin-top: 3px;
      padding: 2px 6px;
      background: #000;
      color: #fff;
      font-size: 12px;
      font-weight: 800;
      border-radius: 3px;
    }
    .order-type {
      font-size: 9px;
      font-weight: 700;
      margin-top: 2px;
      text-transform: uppercase;
    }
    .divider {
      border-top: 1px dashed #000;
      margin: 5px 0;
    }
    .meta .row, .totals .row {
      display: flex;
      justify-content: space-between;
      gap: 4px;
      font-size: 8.5px;
    }
    .item-row {
      display: flex;
      justify-content: space-between;
      gap: 4px;
      font-size: 9.5px;
      font-weight: 700;
      margin: 2.5px 0;
    }
    .kitchen-item {
      font-size: 11px;
      font-weight: 800;
      padding: 2.5px 0;
      border-bottom: 1px dotted #999;
    }
    .item-name {
      flex: 1;
      word-break: break-word;
    }
    .item-price {
      white-space: nowrap;
      text-align: right;
    }
    .note-box {
      margin-top: 5px;
      padding: 3px 4px;
      border: 1px solid #000;
      font-size: 8.5px;
      font-weight: 700;
      text-transform: uppercase;
    }
    .total-row {
      border-top: 1px solid #000;
      margin-top: 3px;
      padding-top: 3px;
      font-size: 11px !important;
      font-weight: 800;
    }
    .tendered-row {
      margin-top: 2px;
      font-weight: 700;
    }
    .change-row {
      border-top: 1px dashed #000;
      margin-top: 2.5px;
      padding-top: 2.5px;
      font-size: 10.5px !important;
      font-weight: 800;
    }
    .qr-block {
      padding: 2px 0;
    }
    .qr-label {
      font-size: 8px;
      font-weight: 700;
      margin-bottom: 3px;
    }
    .qr-img {
      width: 24mm;
      height: 24mm;
      border: 1px solid #000;
      padding: 2px;
    }
    .footer {
      font-size: 8.5px;
      padding-top: 2px;
    }
    .powered {
      font-size: 8px;
      margin-top: 2px;
    }
  </style>
</head>
<body>
  <div class="slip">
    <div class="center">
      <img src="${logoSrc}" alt="Kota Nation" class="logo" />
      <div class="slip-title">${isKitchen ? "*** KITCHEN PREP SLIP ***" : "CUSTOMER RECEIPT"}</div>
      <div class="ticket-badge">${escapeHtml(payload.ticketNumber)}</div>
      <div class="order-type">[${escapeHtml(payload.orderType.replace("_", "-"))}]</div>
    </div>

    <div class="divider"></div>

    <div class="meta">
      <div class="row"><span>DATE:</span><span>${escapeHtml(new Date(payload.timestamp).toLocaleString())}</span></div>
      ${
        payload.cashierName
          ? `<div class="row"><span>CASHIER:</span><span>${escapeHtml(payload.cashierName)}</span></div>`
          : ""
      }
    </div>

    <div class="divider"></div>

    <div class="items">${itemsHtml}</div>

    ${
      payload.cookingNotes
        ? `<div class="note-box">NOTE: ${escapeHtml(payload.cookingNotes)}</div>`
        : ""
    }

    ${totalsHtml}
    ${qrHtml}

    <div class="divider"></div>
    <div class="center footer">
      <div class="bold">${escapeHtml(footerMsg)}</div>
      <div class="powered">Powered by Sonic-Sync Solutions</div>
    </div>
  </div>
</body>
</html>`;

  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "58mm";
  iframe.style.height = "0";
  iframe.style.border = "0";
  document.body.appendChild(iframe);

  const doc = iframe.contentWindow?.document;
  if (!doc) {
    document.body.removeChild(iframe);
    window.print();
    return;
  }

  doc.open();
  doc.write(html);
  doc.close();

  const triggerPrint = () => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } finally {
      setTimeout(() => {
        if (iframe.parentNode) {
          iframe.parentNode.removeChild(iframe);
        }
      }, 1500);
    }
  };

  // Wait briefly for /NATION.png and QR image inside the iframe to load before printing
  const imgs = Array.from(doc.images || []);
  if (imgs.length === 0) {
    setTimeout(triggerPrint, 20);
  } else {
    let loaded = 0;
    let printed = false;
    const done = () => {
      if (printed) return;
      printed = true;
      setTimeout(triggerPrint, 20);
    };
    const onImgReady = () => {
      loaded += 1;
      if (loaded >= imgs.length) done();
    };
    imgs.forEach((img) => {
      if (img.complete) {
        onImgReady();
      } else {
        img.addEventListener("load", onImgReady, { once: true });
        img.addEventListener("error", onImgReady, { once: true });
      }
    });
    setTimeout(done, 450);
  }
}
