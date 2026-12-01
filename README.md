# Catera Delights

Catera Delights is a comprehensive full-stack Point of Sale (POS) and Bakery Management System designed for both retail stores and bakery kitchens. Built with a React/Vite frontend and an Express Node.js backend, it offers a suite of tools for managing inventory, tracking orders, processing sales, handling finances, and generating detailed analytics, with a strong focus on offline functionality.

## Features

### 1. Point of Sale (POS)
- **Offline-First Capabilities:** Complete sales and cache them locally using `IndexedDB` when the internet connection is lost.
- **Sync Engine:** A dedicated `Sync Data` button syncs all cached offline sales and transactions immediately once the device comes back online.
- **Receipt Printing:** Integration with thermal Bluetooth printers (using ESC/POS commands) to print receipts with business headers/footers and logos.
- **Cart Management:** Simple and intuitive interface for adding items to the cart, modifying quantities, applying discounts, and processing cash/card/transfer payments.

### 2. Baking & Picking Orders (Kanban Board)
- **Order Tracking:** A Kanban-style board to track baking and picking orders through various stages (Pending, In Progress, Ready, Completed).
- **Offline Order Actions:** Create, edit, and move orders across stages even while offline. Actions are queued and synced later.
- **Optimistic UI:** Instant UI updates without waiting for server responses, providing a fast and seamless user experience.

### 3. Inventory Management
- **Centralized Tracking:** Track items by SKUs, categories (Ingredients, Boxes/Packaging, Colourants, Sweets, Baking Equipment, Accessories, Other), and branches.
- **Stock Control:** Set `Low Stock Thresholds` and `Reorder Levels` for items.
- **Bulk Imports:** Import inventory from CSV files.
- **Purchase Lists:** Auto-generate PDF "Purchase / Reorder Lists" summarizing items that have fallen beneath their stock thresholds.

### 4. Finance Management
- **Expense Logging:** Track business expenses such as utilities, wages, ingredients purchases, etc.
- **Reconciliation & Reporting:** Filter financial reports by custom date ranges and view summarized charts (Revenue vs Expenses).

### 5. Analytics & Dashboard
- **Key Metrics:** View total sales, top-selling items, category breakdowns, and monthly trends.
- **Data Visualization:** Built-in charts (using `recharts`) to help visualize sales performance over time.

### 6. System Settings & User Management
- **Role-Based Access Control:** Differentiate access and views between `ADMIN`, `MANAGER`, and `CASHIER` roles.
- **Business Details Configuration:** Setup business name, contact info, and custom receipt footers.

## Tech Stack
- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS v4, Motion (Animations), Lucide React (Icons), `jspdf` & `jspdf-autotable` (PDF generation), `idb` (IndexedDB offline storage).
- **Backend:** Node.js, Express, `drizzle-orm`, PostgreSQL (via `pg`).

## Architecture Highlights
- **Single Page Application (SPA):** The app is structured as a client-side routed application with lazy-loaded modules (`Suspense` & `lazy`).
- **Offline Data Syncing (`lib/offlineSync.ts`):** 
  - Queues sales and baking order actions (`CREATE`, `UPDATE_STATUS`, `DELETE`) in IndexedDB.
  - Exposes manual and automatic triggers to push locally cached actions back to the backend.
- **Full-Stack Bundle:** The production build compiles the Express backend into a single `server.cjs` file using `esbuild`, which serves the Vite `dist/` directory securely.

## Scripts
- `npm run dev`: Starts the local development server (running `server.ts` via `tsx` with Vite middleware).
- `npm run build`: Builds the React frontend and bundles the Express server for production.
- `npm run start`: Runs the compiled production server (`dist/server.cjs`).
