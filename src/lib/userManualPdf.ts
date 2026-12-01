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

export async function buildUserManualPdfDoc(customLibs?: {
  jsPDF: any;
  autoTable: any;
}): Promise<jsPDFType> {
  const { jsPDF, autoTable } = customLibs || (await loadPdfLibs());

  const doc = new jsPDF({
    orientation: "portrait",
    unit: "pt",
    format: "a4",
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 40;
  const contentWidth = pageWidth - margin * 2;

  const BRAND_DARK: [number, number, number] = [11, 11, 12];
  const BRAND_RED: [number, number, number] = [220, 38, 38];
  const BRAND_ORANGE: [number, number, number] = [234, 88, 12];
  const TEXT_DARK: [number, number, number] = [24, 24, 27];
  const TEXT_MUTED: [number, number, number] = [100, 116, 139];
  const SURFACE_LIGHT: [number, number, number] = [248, 250, 252];
  const BORDER_LIGHT: [number, number, number] = [226, 232, 240];

  let y = margin;

  const ensureSpace = (needed: number) => {
    if (y + needed > pageHeight - 54) {
      doc.addPage();
      y = 58;
    }
  };

  const addSectionHeader = (num: string, title: string, subtitle?: string) => {
    ensureSpace(58);
    if (y > 68) y += 10;

    // Accent pill + section title
    doc.setFillColor(...BRAND_RED);
    doc.roundedRect(margin, y, 28, 22, 4, 4, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.setTextColor(255, 255, 255);
    doc.text(num, margin + 14, y + 14.5, { align: "center" });

    doc.setFont("helvetica", "bold");
    doc.setFontSize(14);
    doc.setTextColor(...TEXT_DARK);
    doc.text(title, margin + 36, y + 15);

    y += 34;
    if (subtitle) {
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9.2);
      doc.setTextColor(...TEXT_MUTED);
      const lines = doc.splitTextToSize(subtitle, contentWidth);
      doc.text(lines, margin, y);
      y += lines.length * 12 + 4;
    }

    doc.setDrawColor(...BORDER_LIGHT);
    doc.setLineWidth(0.75);
    doc.line(margin, y, pageWidth - margin, y);
    y += 12;
  };

  const addSubheading = (text: string) => {
    ensureSpace(26);
    y += 4;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.setTextColor(...BRAND_ORANGE);
    doc.text(text, margin, y);
    y += 14;
  };

  const addParagraph = (text: string) => {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9.5);
    doc.setTextColor(...TEXT_DARK);
    const lines = doc.splitTextToSize(text, contentWidth);
    ensureSpace(lines.length * 13 + 8);
    doc.text(lines, margin, y);
    y += lines.length * 13 + 6;
  };

  const addBullets = (items: string[]) => {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9.3);
    doc.setTextColor(...TEXT_DARK);
    for (const item of items) {
      const lines = doc.splitTextToSize(item, contentWidth - 16);
      ensureSpace(lines.length * 13 + 5);
      doc.setFillColor(...BRAND_RED);
      doc.circle(margin + 5, y - 3, 2.2, "F");
      doc.text(lines, margin + 14, y);
      y += lines.length * 13 + 4;
    }
    y += 3;
  };

  const addCallout = (label: string, text: string, tone: "tip" | "note" = "tip") => {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    const lines = doc.splitTextToSize(text, contentWidth - 24);
    const boxH = lines.length * 12.5 + 26;
    ensureSpace(boxH + 10);

    const fill: [number, number, number] =
      tone === "tip" ? [255, 247, 237] : [241, 245, 249];
    const bar: [number, number, number] = tone === "tip" ? BRAND_ORANGE : [71, 85, 105];

    doc.setFillColor(...fill);
    doc.setDrawColor(...BORDER_LIGHT);
    doc.roundedRect(margin, y, contentWidth, boxH, 5, 5, "FD");
    doc.setFillColor(...bar);
    doc.rect(margin, y, 4, boxH, "F");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.setTextColor(...bar);
    doc.text(label.toUpperCase(), margin + 12, y + 14);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(...TEXT_DARK);
    doc.text(lines, margin + 12, y + 27);

    y += boxH + 10;
  };

  const addStyledTable = (head: string[], body: string[][], colStyles?: Record<number, any>) => {
    ensureSpace(64);
    autoTable(doc, {
      startY: y,
      head: [head],
      body,
      theme: "grid",
      styles: {
        fontSize: 8.6,
        cellPadding: 6,
        textColor: TEXT_DARK,
        lineColor: BORDER_LIGHT,
        lineWidth: 0.5,
      },
      headStyles: {
        fillColor: BRAND_DARK,
        textColor: [255, 255, 255],
        fontStyle: "bold",
      },
      alternateRowStyles: {
        fillColor: SURFACE_LIGHT,
      },
      columnStyles: colStyles,
      margin: { left: margin, right: margin, bottom: 52 },
    });
    y = ((doc as any).lastAutoTable?.finalY || y + 80) + 14;
  };

  // =========================================================================
  // PAGE 1: COVER PAGE
  // =========================================================================
  doc.setFillColor(...BRAND_DARK);
  doc.rect(0, 0, pageWidth, 270, "F");

  // Top red/orange accent bar
  doc.setFillColor(...BRAND_RED);
  doc.rect(0, 0, pageWidth * 0.6, 8, "F");
  doc.setFillColor(...BRAND_ORANGE);
  doc.rect(pageWidth * 0.6, 0, pageWidth * 0.4, 8, "F");

  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.setTextColor(251, 146, 60);
  doc.text("OFFICIAL OPERATIONS & STAFF HANDBOOK", margin, 68);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(32);
  doc.setTextColor(255, 255, 255);
  doc.text("KOTA NATION POS", margin, 114);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(20);
  doc.setTextColor(229, 231, 235);
  doc.text("System User Manual", margin, 146);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(10.5);
  doc.setTextColor(161, 161, 170);
  const coverDesc = doc.splitTextToSize(
    "Step-by-step guide for Cashiers, Kitchen Staff, and Store Managers covering Point of Sale checkout, Kitchen Display (KDS), Inventory & Pricing, Finance & Cash Flow, Daily Reports & EOD, Customer Feedback, Staff Management, and Offline Hardware Setup.",
    contentWidth,
  );
  doc.text(coverDesc, margin, 178);

  // Audience badges on cover
  const roles = ["Cashiers", "Kitchen Staff", "Store Managers"];
  let badgeX = margin;
  for (const r of roles) {
    const w = doc.getTextWidth(r) + 24;
    doc.setFillColor(39, 39, 42);
    doc.setDrawColor(82, 82, 91);
    doc.roundedRect(badgeX, 224, w, 24, 4, 4, "FD");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(255, 255, 255);
    doc.text(r, badgeX + w / 2, 239.5, { align: "center" });
    badgeX += w + 10;
  }

  // Table of Contents on Cover Page
  y = 304;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(13);
  doc.setTextColor(...TEXT_DARK);
  doc.text("What You Will Learn in This Manual", margin, y);
  y += 16;

  addStyledTable(
    ["Section", "Module / Topic", "Primary Users"],
    [
      ["01", "Getting Started, Sign-In, Workspace & Security Timers", "All Staff"],
      ["02", "Staff Roles & Access Overview", "Manager, Cashier, Kitchen"],
      ["03", "POS Register: Meals, Drinks, Snacks, Checkout & Voids", "Cashier, Manager"],
      ["04", "Kitchen Display System (KDS) Order Workflow", "Kitchen Staff, Cashier"],
      ["05", "Inventory Management, Restocking & USD/ZAR Pricing", "Manager"],
      ["06", "Finance, Expenses & Combined Cash Flow Reporting", "Manager"],
      ["07", "Reports, Analytics & Daily End-of-Day (EOD) PDF", "Manager"],
      ["08", "Customer Receipt QR Portal & Feedback Management", "Manager"],
      ["09", "Staff Accounts & Role Permissions", "Manager"],
      ["10", "Settings, Offline Sync & Bluetooth Thermal Printer Setup", "Manager"],
      ["11", "Daily Shift Checklists & Quick Troubleshooting", "All Staff"],
    ],
    {
      0: { cellWidth: 50, fontStyle: "bold", halign: "center" },
      2: { cellWidth: 135, textColor: TEXT_MUTED },
    },
  );

  // Footer note on cover
  doc.setFillColor(...SURFACE_LIGHT);
  doc.setDrawColor(...BORDER_LIGHT);
  doc.roundedRect(margin, pageHeight - 98, contentWidth, 42, 6, 6, "FD");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  doc.setTextColor(...TEXT_DARK);
  doc.text("Kota Nation Point of Sale & Kitchen Management System", margin + 14, pageHeight - 80);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.setTextColor(...TEXT_MUTED);
  doc.text(
    "Powered by Sonic-Sync Solutions  |  Works seamlessly online & offline with automatic sync.",
    margin + 14,
    pageHeight - 66,
  );

  // =========================================================================
  // SECTION 01: GETTING STARTED & WORKSPACE
  // =========================================================================
  doc.addPage();
  y = 58;

  addSectionHeader(
    "01",
    "Getting Started & Workspace Navigation",
    "How to sign in, navigate the tablet or desktop workspace, switch currencies, and understand automatic shift security.",
  );

  addSubheading("1.1 Signing In (Online & Offline)");
  addBullets([
    "Open the Kota Nation POS app in your browser or installed home-screen app.",
    "Enter your assigned Username and Password, then tap Sign In.",
    "Online Sign-In: Authenticates directly against the store server and refreshes your product menu, prices, and staff settings.",
    "Offline Sign-In: If Wi-Fi or mobile data is temporarily unavailable, you can still sign in using your previously synced staff profile and continue serving customers without interruption.",
  ]);

  addSubheading("1.2 Left Navigation Panel & Quick Controls");
  addBullets([
    "Collapse / Expand Sidebar: Tap the panel button next to the Kota Nation logo to shrink the sidebar into icons and maximize screen space on tablets.",
    "Currency Toggle (USD $ / ZAR R): Switch display prices instantly between US Dollars ($) and South African Rands (R) using the store's configured exchange rate.",
    "Connection & Battery Indicators: Located at the bottom of the left panel. Shows live Online/Offline status, any queued offline orders waiting to sync, and tablet battery percentage.",
    "Light / Dark Theme: Toggle between Light Mode (bright counter visibility) and Dark Mode (low-glare evening service).",
    "Sign Out (Exit): Tap Exit at the end of your shift so the next team member can sign in under their own account.",
  ]);

  addSubheading("1.3 Automatic Shift Security Timers");
  addBullets([
    "30-Minute Inactivity Auto Sign-Out: If the terminal is left untouched for 30 minutes, a 10-second countdown modal appears. Tap Stay Signed In to keep working, or let the timer finish to lock the register safely.",
    "Midnight (00:00) Shift Reset: Sessions automatically sign out after midnight so each business day starts with a fresh staff sign-in.",
  ]);

  // =========================================================================
  // SECTION 02: STAFF ROLES & ACCESS
  // =========================================================================
  addSectionHeader(
    "02",
    "Staff Roles & Access Overview",
    "Each staff member sees only the modules needed for their job, keeping the workspace fast and secure.",
  );

  addStyledTable(
    ["Role", "Default Modules", "Primary Responsibilities"],
    [
      [
        "Cashier",
        "POS Register, Kitchen (KDS)",
        "Ring up Meals, Drinks & Snacks, collect Cash / Card / EcoCash payments, print receipts, check order status.",
      ],
      [
        "Kitchen Staff",
        "Kitchen (KDS)",
        "View incoming meal tickets in real time, advance preparation statuses, and print kitchen prep slips.",
      ],
      [
        "Manager",
        "POS, KDS, Inventory, Finance, Reports & EOD, Feedback, Staff & RBAC, Settings",
        "Full store operations: manage menu & stock, void incorrect receipts, log expenses, run EOD PDFs, manage staff, and configure printers & rates.",
      ],
    ],
    {
      0: { cellWidth: 85, fontStyle: "bold" },
      1: { cellWidth: 160 },
    },
  );

  // =========================================================================
  // SECTION 03: POS REGISTER
  // =========================================================================
  addSectionHeader(
    "03",
    "POS Register (Sales, Receipts & Voids)",
    "Fast counter checkout designed for high-volume takeaway and dine-in service.",
  );

  addSubheading("3.1 Browsing Meals, Drinks & Snacks");
  addBullets([
    "Use the three category tabs at the top of the catalog: Meals, Drinks, and Snacks, or type in the Search box to filter items immediately.",
    "Live Stock Visibility: Drinks and Snacks show remaining stock right underneath the item name (e.g., a green dot with '45 left', an amber dot when running low, or red 'Sold Out' when stock reaches zero). Meals are prepared to order and stay available.",
    "In-Cart Counter: Adding an item displays a red quantity badge on the top-right corner of the product tile.",
  ]);

  addSubheading("3.2 Building an Order & Taking Payment");
  addBullets([
    "Tap any product tile to add it to the right-hand cart. Use the + / - buttons in the cart to adjust quantities or the trash icon to remove a line.",
    "Select Order Type: Choose Takeaway or Dine-In.",
    "Optional Cooking Notes: Add special instructions (e.g., 'No chilli', 'Extra sauce') that appear on both the Kitchen Display and the printed Kitchen Slip.",
    "Choose Payment Method: Select Cash, Card, or EcoCash. If the Manager configured a Card or EcoCash percentage charge in Settings, the POS automatically calculates and displays the surcharge.",
    "Cash Tendered & Change: Enter the cash received (or tap a quick-cash button) to see the exact Change Due, then tap Complete Sale.",
  ]);

  addSubheading("3.3 Thermal Printer Badge & Printing");
  addBullets([
    "POS Header Printer Badge: Shows your Bluetooth thermal printer status at a glance — Connected (green), Disconnected (amber), Not Paired (grey), or Printing... (pulsing blue while transmitting receipt data).",
    "Tap the badge anytime to reconnect a paired printer or pair a new one.",
    "After checkout, the receipt modal lets you print a 58mm Customer Receipt (with order status & feedback QR code) or a 58mm Kitchen Slip. If no Bluetooth printer is paired, the system falls back cleanly to browser printing.",
  ]);

  addSubheading("3.4 Recent Orders, Reprints & Voids");
  addBullets([
    "Tap the Orders button in the POS toolbar to open recent transactions.",
    "Cashiers and Managers can reprint any Customer Receipt or Kitchen Slip.",
    "Voiding an Order (Manager): Tap Void on an erroneous transaction and confirm. Voided orders are excluded from Net Revenue, recorded on the Daily EOD audit log, and automatically restore sold Drink and Snack stock back to inventory.",
  ]);

  addCallout(
    "Offline Checkout Guarantee",
    "If the store loses internet during a rush, keep ringing up sales normally. Every offline order receives a temporary ticket, deducts local Drink/Snack stock immediately, prints receipts over Bluetooth, and automatically syncs to the server as soon as the connection returns.",
    "tip",
  );

  // =========================================================================
  // SECTION 04: KITCHEN DISPLAY SYSTEM (KDS)
  // =========================================================================
  addSectionHeader(
    "04",
    "Kitchen Display System (KDS)",
    "Real-time cooking queue for meal preparation — standalone Drinks and Snacks are automatically kept off the kitchen screen.",
  );

  addBullets([
    "Automatic Meal Filtering: Only Meal items appear on KDS tickets so cooks never have to sort through cold drink or snack sales.",
    "Ticket Status Workflow: Tap the action button on each ticket card to move orders cleanly through Pending -> Preparing -> Ready -> Completed.",
    "Order Details: Each card displays the ticket number (e.g., #ORD-1001), Takeaway/Dine-In badge, elapsed wait time, item quantities, and highlighted cooking notes.",
    "Sorting & Completed History: Switch between Oldest First (recommended during rush hours) and Newest First. Toggle Show Done to inspect meals completed earlier today.",
    "Print Kitchen Slip: Tap the printer icon on any ticket card to print a 58mm thermal kitchen prep slip.",
  ]);

  // =========================================================================
  // SECTION 05: INVENTORY MANAGEMENT
  // =========================================================================
  addSectionHeader(
    "05",
    "Inventory Management & USD / ZAR Pricing",
    "Track kitchen ingredients, drinks, snacks, and menu meals, log supplier deliveries, and enter prices in USD or Rands.",
  );

  addSubheading("5.1 Inventory Categories & Low-Stock Alerts");
  addBullets([
    "Raw Stock: Kitchen ingredients (potatoes, oil, chicken, polony, rolls, etc.) tracked by weight, litres, or packs.",
    "Drinks: Cold beverages tracked per unit/bottle/can and deducted automatically on every POS sale.",
    "Snacks: Sweets, crisps, and counter add-ons tracked per unit and deducted automatically on POS sale.",
    "Meals: Prepared menu items sold on the POS Register.",
    "Stock Movements Tab: Complete timestamped history of every restock, kitchen usage, wastage entry, and sale deduction.",
    "Low-Stock Alerts Banner: Highlights any Raw Stock, Drink, or Snack at or below its minimum threshold with one-tap Restock.",
  ]);

  addSubheading("5.2 Adding or Editing Items (USD $ or Rands R)");
  addBullets([
    "Tap Add Item (or Add Snack / Add Drink / Add Meal) to open the item form.",
    "Price Currency Toggle: Switch between USD ($) and Rands (R) when typing Cost Price and Selling Price. This is especially helpful for low-cost snacks or sweets priced under $1 (for example, R1.00, R2.00, or R5.00).",
    "Automatic Precision Conversion: The system shows the live USD equivalent using your store exchange rate and stores prices to 4 decimal places so Rand values stay exact without rounding drift.",
  ]);

  addSubheading("5.3 Restocking & Logging Kitchen Usage / Wastage");
  addBullets([
    "Restock (+ Stock): Tap Restock on any item, enter quantity received, supplier, invoice number, and unit cost (in USD or Rands). Keep 'Log as Finance Expense' checked to record the purchase automatically in Finance.",
    "Usage / Wastage (- Usage): For kitchen ingredients, log daily prep usage or spoilage/wastage with a reason so stock levels stay accurate.",
    "Exports: Use the CSV, PDF, or Print buttons at the top of Inventory to generate printable stocktake sheets.",
  ]);

  // =========================================================================
  // SECTION 06: FINANCE & CASH FLOW
  // =========================================================================
  addSectionHeader(
    "06",
    "Finance, Expenses & Cash Flow",
    "Monitor store profitability, log operating outflows, and review mixed inflows and outflows in one place.",
  );

  addSubheading("6.1 Profit & Loss Overview");
  addBullets([
    "Top KPI cards summarize Gross POS Revenue, Direct COGS & Purchases, Gross Profit, Total Outflows/Expenses, and Net Profit.",
    "Use the Start Date and End Date pickers to narrow all financial figures and ledgers to any custom period.",
  ]);

  addSubheading("6.2 Recording Expenses (Outflows)");
  addBullets([
    "Fill in the Log Expense form with Description, Category (Raw Ingredients, Drink Restock, Snack Restock, Packaging, Utilities, Rent, Staff Wages, Equipment, or Overhead), Amount, Date, and optional Supplier / Invoice #.",
    "Tap Record Expense to update Net Profit and Cash Flow immediately (queues automatically if offline).",
  ]);

  addSubheading("6.3 Three Ledger Views");
  addStyledTable(
    ["Ledger Tab", "What It Shows"],
    [
      ["Outflows (Expenses)", "All recorded supplier purchases, stock restocks, wages, and store overhead expenses."],
      ["POS Inflows (Sales)", "All completed POS sales with ticket number, payment method, cashier, and amount collected."],
      ["Cash Flow (Combined)", "Unified chronological statement combining both POS Inflows (+) and Outflows (-) with a running net balance."],
    ],
    {
      0: { cellWidth: 145, fontStyle: "bold" },
    },
  );
  addParagraph(
    "Use the CSV, PDF, or Print buttons in the Finance header to export whichever ledger view is currently selected.",
  );

  // =========================================================================
  // SECTION 07: REPORTS & EOD ANALYTICS
  // =========================================================================
  addSectionHeader(
    "07",
    "Reports, Analytics & Daily End-of-Day (EOD)",
    "Track daily revenue trends, reconcile cash drawers at closing time, and export shareable Daily Summary PDFs.",
  );

  addSubheading("7.1 Sales Analytics & Projections");
  addBullets([
    "Quick Date Presets: Switch between Today, Yesterday, Last 7 Days, Month-to-Date (MTD), All Time, or Custom dates.",
    "Charts & Rankings: View Daily Sales Bar Chart, Meals vs. Drinks & Snacks revenue split, Top-Selling Meals, Top-Selling Drinks & Snacks, and projected 7-day / 30-day revenue.",
    "Order Audit Table: Searchable breakdown of every completed order within the selected period.",
  ]);

  addSubheading("7.2 Daily End-of-Day (EOD) Reconciliation & Summary PDF");
  addBullets([
    "Pick any business date in the Daily EOD panel to see Gross Sales, Voided Orders count & amount, Net Revenue, and exact totals for Cash, Card, and EcoCash.",
    "Offline EOD Support: Even without internet, EOD summaries are calculated and cached locally from today's sales.",
    "Daily Summary PDF (Print / Download / Share): Click Daily Summary PDF to preview the day's full transactions and EOD reconciliation, then choose Download PDF, Print A4, or Share (to send directly via WhatsApp or Email on supported tablets/phones).",
  ]);

  // =========================================================================
  // SECTION 08: CUSTOMER RECEIPT PORTAL & FEEDBACK
  // =========================================================================
  addSectionHeader(
    "08",
    "Customer Feedback & Receipt QR Portal",
    "Let customers check their order readiness and submit ratings directly from their printed receipt.",
  );

  addBullets([
    "Every printed customer receipt includes a scannable QR code linked to that order's ticket number.",
    "When a customer scans the QR code, they see their live Kitchen Status (Pending, Preparing, Ready, Completed) and can rate Overall Experience, Food Quality, and Service Speed out of 5 stars with optional comments.",
    "Managers can view average star ratings, read customer feedback, remove spam entries, and export Feedback reports (CSV/PDF/Print) from the Feedback tab.",
  ]);

  // =========================================================================
  // SECTION 09: STAFF & ROLE PERMISSIONS
  // =========================================================================
  addSectionHeader(
    "09",
    "Staff Management & Role Permissions",
    "Add team members, reset forgotten passwords, and control which tabs each staff role can open.",
  );

  addBullets([
    "Add Staff Member: Open Staff & RBAC, enter Full Name, Username, Password, and Role (Manager, Cashier, or Kitchen Staff), then save.",
    "Edit or Reset Password: Click Edit or Reset Password next to any staff member to update their credentials immediately.",
    "Remove Staff: Delete former staff accounts cleanly—historical sales receipts remain intact for financial auditing.",
    "Role Permissions Matrix: Check or uncheck allowed tabs for Cashiers, Kitchen Staff, and Managers, then save. Changes take effect across terminals automatically.",
  ]);

  // =========================================================================
  // SECTION 10: SETTINGS, OFFLINE SYNC & HARDWARE
  // =========================================================================
  addSectionHeader(
    "10",
    "Settings, Offline Sync & Printer Setup",
    "Configure store branding, exchange rates, payment surcharges, offline sync, and 58mm Bluetooth thermal printers.",
  );

  addSubheading("10.1 Data & Offline Sync");
  addBullets([
    "Monitor Online/Offline status, Pending Queue count (offline sales/edits waiting to upload), and Last Synced time.",
    "Tap Sync Now anytime to immediately upload queued offline transactions and refresh local menus, settings, and staff profiles.",
    "Use Install App (when available) to install Kota Nation POS onto your tablet or desktop home screen for full-screen offline operation.",
  ]);

  addSubheading("10.2 Permanent Bluetooth Thermal Printer & Hardware Diagnostics");
  addBullets([
    "Tap Pair Printer (or Change Printer) in Settings and choose your 58mm Bluetooth ESC/POS thermal printer from the browser picker. Once paired, it is remembered permanently and auto-reconnects.",
    "Tap Test Print to print a sample 58mm thermal slip immediately.",
    "Offline Hardware Setup Modal: Tap Offline Hardware Setup (or Setup & Diagnostics) for a step-by-step visual pairing guide, Bluetooth browser compatibility checks, connection status, and a built-in diagnostic test print.",
  ]);

  addSubheading("10.3 Payment Surcharges, Exchange Rate & Receipt Branding");
  addBullets([
    "Card & EcoCash Percentage Charges: Set optional surcharge percentages (preview updates live for a $10.00 sample order).",
    "Exchange Rate (USD -> ZAR): Set how many South African Rands equal $1.00 USD. Updates POS, Inventory, Finance, and Reports instantly.",
    "Store & Receipt Details: Edit Business Name, Tagline, and Receipt Footer message, then click Save Settings.",
  ]);

  // =========================================================================
  // SECTION 11: DAILY CHECKLISTS & TROUBLESHOOTING
  // =========================================================================
  addSectionHeader(
    "11",
    "Daily Shift Checklists & Troubleshooting",
    "Quick reference for opening the counter, closing the till, and resolving common day-to-day issues.",
  );

  addStyledTable(
    ["Shift Routine", "Recommended Steps"],
    [
      [
        "Opening Shift",
        "1. Sign in with your personal staff credentials.\n2. Verify green Online badge and Bluetooth Printer Connected badge in POS header.\n3. Check Low-Stock Alerts in Inventory and confirm Drink/Snack counts.\n4. Confirm Kitchen Display (KDS) tablet is signed in and ready.",
      ],
      [
        "Closing Shift (EOD)",
        "1. Tap Sync Now in Settings to confirm 0 pending offline orders.\n2. Open Reports & EOD -> select today's date -> reconcile Cash, Card & EcoCash against physical till & machine totals.\n3. Tap Daily Summary PDF to download, print, or share the daily EOD report.\n4. Tap Exit to sign out of all terminals.",
      ],
    ],
    {
      0: { cellWidth: 115, fontStyle: "bold" },
    },
  );

  addSubheading("Quick Troubleshooting");
  addStyledTable(
    ["Issue", "How to Resolve"],
    [
      [
        "Internet disconnects mid-shift",
        "Keep serving customers normally. Sales queue offline automatically. Once Wi-Fi returns, the system auto-syncs (or tap Sync Now in Settings).",
      ],
      [
        "Bluetooth printer shows Disconnected",
        "Confirm the thermal printer is powered on, loaded with 58mm paper, and Bluetooth is enabled on the tablet. Tap the amber printer badge in the POS header or open Settings -> Offline Hardware Setup -> Reconnect / Test Print.",
      ],
      [
        "Drink or Snack shows Sold Out",
        "A Manager should open Inventory -> Drinks or Snacks -> tap Restock to add newly delivered units. POS updates immediately.",
      ],
      [
        "Wrong item rung up on a sale",
        "Open POS -> Orders -> ask a Manager to tap Void on that ticket. Stock is restored automatically and the void appears transparently in EOD reports.",
      ],
      [
        "Staff member signed out automatically",
        "Normal security behavior after 30 minutes of inactivity or after 00:00 midnight. Sign back in to resume your shift.",
      ],
    ],
    {
      0: { cellWidth: 165, fontStyle: "bold" },
    },
  );

  // =========================================================================
  // RUNNING HEADERS & PAGE FOOTERS ON ALL CONTENT PAGES (PAGE 2+)
  // =========================================================================
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    if (p > 1) {
      // Subtle top header line
      doc.setFont("helvetica", "bold");
      doc.setFontSize(8);
      doc.setTextColor(...BRAND_RED);
      doc.text("KOTA NATION POS", margin, 28);
      doc.setFont("helvetica", "normal");
      doc.setTextColor(...TEXT_MUTED);
      doc.text("Staff & Operations User Manual", pageWidth - margin, 28, { align: "right" });
      doc.setDrawColor(...BORDER_LIGHT);
      doc.setLineWidth(0.5);
      doc.line(margin, 35, pageWidth - margin, 35);

      // Footer
      doc.setDrawColor(...BORDER_LIGHT);
      doc.line(margin, pageHeight - 36, pageWidth - margin, pageHeight - 36);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(8);
      doc.setTextColor(...TEXT_MUTED);
      doc.text("Kota Nation POS User Manual  •  Powered by Sonic-Sync Solutions", margin, pageHeight - 22);
      doc.text(`Page ${p} of ${totalPages}`, pageWidth - margin, pageHeight - 22, { align: "right" });
    }
  }

  return doc;
}

export async function downloadUserManualPdf(): Promise<string> {
  const doc = await buildUserManualPdfDoc();
  const filename = "Kota-Nation-POS-User-Manual.pdf";
  doc.save(filename);
  return filename;
}
