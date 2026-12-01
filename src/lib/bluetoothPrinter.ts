import { logoEscPosBase64 } from "./logoEscPos";
import { buildCustomerPortalUrl, generateEscPosQrBytes } from "./qrCodeGenerator";
import { safeStorage } from "./safeStorage";

const PAIRED_PRINTER_KEY = "mufasa_paired_bt_printer";
// Standard 58mm thermal paper (384 dots, Font A 12x24) = 32 characters per line
const LINE_WIDTH_58MM = 32;

const PRINTER_SERVICES = [
  "000018f0-0000-1000-8000-00805f9b34fb",
  "e7810a71-73ae-499d-8c15-faa9aef0c3f2",
  "0000ff00-0000-1000-8000-00805f9b34fb",
  "49535343-fe7d-4158-6415-cafb94e04907",
  "0000fee7-0000-1000-8000-00805f9b34fb",
  "0000af30-0000-1000-8000-00805f9b34fb",
  "00001101-0000-1000-8000-00805f9b34fb",
];

export interface PairedPrinterInfo {
  id: string;
  name: string;
  pairedAt: string;
}

function padTwoCol(left: string, right: string, width = LINE_WIDTH_58MM): string {
  const cleanLeft = String(left ?? "");
  const cleanRight = String(right ?? "");
  const maxLeft = Math.max(4, width - cleanRight.length - 1);
  const trimmedLeft =
    cleanLeft.length > maxLeft ? cleanLeft.slice(0, maxLeft - 1) + "." : cleanLeft;
  const spaces = Math.max(1, width - trimmedLeft.length - cleanRight.length);
  return `${trimmedLeft}${" ".repeat(spaces)}${cleanRight}`;
}

function centerLine(text: string, width = LINE_WIDTH_58MM): string {
  const clean = String(text ?? "").trim();
  if (clean.length >= width) return clean.slice(0, width);
  const pad = Math.floor((width - clean.length) / 2);
  return `${" ".repeat(pad)}${clean}`;
}

export class BluetoothPrinter {
  private device: BluetoothDevice | null = null;
  private server: BluetoothRemoteGATTServer | null = null;
  private characteristic: BluetoothRemoteGATTCharacteristic | null = null;
  private listeners = new Set<() => void>();
  private reconnectPromise: Promise<boolean> | null = null;
  private activePrintJobs = 0;

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    this.listeners.forEach((fn) => {
      try {
        fn();
      } catch {
        // ignore
      }
    });
  }

  getPairedPrinter(): PairedPrinterInfo | null {
    try {
      const raw = safeStorage.getItem(PAIRED_PRINTER_KEY);
      if (!raw) return null;
      return JSON.parse(raw) as PairedPrinterInfo;
    } catch {
      return null;
    }
  }

  private savePairedPrinter(device: BluetoothDevice): void {
    const info: PairedPrinterInfo = {
      id: device.id,
      name: device.name || "Thermal Printer",
      pairedAt: new Date().toISOString(),
    };
    safeStorage.setItem(PAIRED_PRINTER_KEY, JSON.stringify(info));
    this.notify();
  }

  forgetPairedPrinter(): void {
    this.disconnect();
    safeStorage.removeItem(PAIRED_PRINTER_KEY);
    this.notify();
  }

  private handleDisconnected = () => {
    this.server = null;
    this.characteristic = null;
    this.activePrintJobs = 0;
    this.notify();
  };

  private beginPrintJob(): void {
    this.activePrintJobs += 1;
    if (this.activePrintJobs === 1) {
      this.notify();
    }
  }

  private endPrintJob(): void {
    if (this.activePrintJobs > 0) {
      this.activePrintJobs -= 1;
      if (this.activePrintJobs === 0) {
        this.notify();
      }
    }
  }

  private async attachDeviceGatt(device: BluetoothDevice): Promise<boolean> {
    if (this.device && this.device !== device) {
      this.device.removeEventListener("gattserverdisconnected", this.handleDisconnected);
    }

    this.device = device;
    this.device.removeEventListener("gattserverdisconnected", this.handleDisconnected);
    this.device.addEventListener("gattserverdisconnected", this.handleDisconnected);

    const server = (await Promise.race([
      device.gatt?.connect(),
      new Promise<null>((_, reject) =>
        setTimeout(() => reject(new Error("TIMEOUT")), 4500),
      ),
    ])) as BluetoothRemoteGATTServer | null;

    if (!server) {
      throw new Error("Could not connect to printer GATT server");
    }

    let service: BluetoothRemoteGATTService | null = null;
    for (const uuid of PRINTER_SERVICES) {
      try {
        service = await server.getPrimaryService(uuid);
        if (service) break;
      } catch {
        // try next service UUID
      }
    }

    if (!service) {
      const services = await server.getPrimaryServices();
      service =
        services.find(
          (s) =>
            s.uuid !== "00001800-0000-1000-8000-00805f9b34fb" &&
            s.uuid !== "00001801-0000-1000-8000-00805f9b34fb",
        ) || null;
    }

    if (!service) {
      throw new Error("No writable printing service found on this printer.");
    }

    const characteristics = await service.getCharacteristics();
    const characteristic =
      characteristics.find(
        (c) => c.properties.writeWithoutResponse || c.properties.write,
      ) || null;

    if (!characteristic) {
      throw new Error("No writable characteristic found on this printer.");
    }

    this.server = server;
    this.characteristic = characteristic;
    this.savePairedPrinter(device);
    this.notify();
    return true;
  }

  /**
   * Silently reconnects to the permanently paired printer without ever opening
   * the browser Bluetooth chooser dialog.
   */
  async tryAutoReconnect(): Promise<boolean> {
    if (this.isConnected()) return true;

    if (this.reconnectPromise) {
      return this.reconnectPromise;
    }

    this.reconnectPromise = (async () => {
      try {
        // 1. If we already hold the BluetoothDevice reference in memory, reconnect its GATT directly
        if (this.device && this.device.gatt) {
          try {
            return await this.attachDeviceGatt(this.device);
          } catch {
            // fall through to getDevices()
          }
        }

        // 2. Query previously granted Web Bluetooth devices without prompting the user
        const navBt = typeof navigator !== "undefined" ? navigator.bluetooth : undefined;
        if (navBt && typeof navBt.getDevices === "function") {
          const devices = await navBt.getDevices();
          if (devices.length === 0) return false;

          const saved = this.getPairedPrinter();
          // Prioritize the exact saved paired printer by ID or Name
          const ordered = [...devices].sort((a, b) => {
            const aMatch = saved && (a.id === saved.id || (a.name && a.name === saved.name)) ? 1 : 0;
            const bMatch = saved && (b.id === saved.id || (b.name && b.name === saved.name)) ? 1 : 0;
            return bMatch - aMatch;
          });

          for (const dev of ordered) {
            try {
              await this.attachDeviceGatt(dev);
              return true;
            } catch {
              // try next permitted device
            }
          }
        }
        return false;
      } catch {
        return false;
      } finally {
        this.reconnectPromise = null;
      }
    })();

    return this.reconnectPromise;
  }

  /**
   * Connects to a printer.
   * - If `forcePicker` is false (default), attempts silent reconnect to the permanently paired printer first.
   * - If `forcePicker` is true (e.g. "Pair / Change Printer" in Settings), opens the browser device picker once
   *   and permanently remembers that printer for future orders.
   */
  async connect(options?: { forcePicker?: boolean; allowPicker?: boolean }): Promise<boolean> {
    const forcePicker = options?.forcePicker ?? false;
    const allowPicker = options?.allowPicker ?? true;

    if (!forcePicker) {
      if (this.isConnected()) return true;
      const reconnected = await this.tryAutoReconnect();
      if (reconnected) return true;
    }

    if (!allowPicker) {
      throw new Error("PAIRED_PRINTER_UNAVAILABLE");
    }

    if (typeof navigator === "undefined" || !navigator.bluetooth) {
      throw new Error("Web Bluetooth is not supported on this browser");
    }

    const pickedDevice = await navigator.bluetooth
      .requestDevice({
        acceptAllDevices: true,
        optionalServices: PRINTER_SERVICES,
      })
      .catch((e) => {
        if (e.name === "NotFoundError") {
          throw new Error("CANCELLED");
        }
        throw e;
      });

    return this.attachDeviceGatt(pickedDevice);
  }

  isConnected(): boolean {
    return Boolean(this.device && this.device.gatt?.connected && this.characteristic);
  }

  isPrinting(): boolean {
    return this.activePrintJobs > 0;
  }

  getConnectedDeviceName(): string | null {
    if (this.device?.name) return this.device.name;
    return this.getPairedPrinter()?.name || null;
  }

  async printRaw(data: Uint8Array) {
    this.beginPrintJob();
    try {
      if (!this.isConnected()) {
        const ok = await this.tryAutoReconnect();
        if (!ok || !this.characteristic) {
          throw new Error("Printer not connected");
        }
      }

      const char = this.characteristic!;
      const chunkSize = 128;
      for (let i = 0; i < data.length; i += chunkSize) {
        const chunk = data.slice(i, i + chunkSize);
        if (char.properties.writeWithoutResponse) {
          await char.writeValueWithoutResponse(chunk);
        } else {
          await char.writeValue(chunk);
        }
        await new Promise((res) => setTimeout(res, 20));
      }
    } finally {
      this.endPrintJob();
    }
  }

  async print(text: string) {
    const encoder = new TextEncoder();
    const textData = encoder.encode(text + "\n");
    await this.printRaw(textData);
  }

  async printReceipt(payload: {
    storeName: string;
    storeAddress: string;
    storePhone: string;
    receiptFooter?: string;
    transactionId: number;
    ticketNumber?: string;
    paymentMethod?: string;
    cashier: string;
    date: string;
    items: { name: string; quantity: number; price: string; total: string }[];
    subtotal: string;
    surchargeLabel?: string;
    surcharge?: string;
    taxLabel?: string;
    tax: string;
    total: string;
    amountTendered?: string;
    change?: string;
  }) {
    this.beginPrintJob();
    try {
      // Ensure permanently paired printer is connected silently (never pop up picker per order)
      if (!this.isConnected()) {
        const ok = await this.tryAutoReconnect();
        if (!ok) {
          throw new Error("PAIRED_PRINTER_UNAVAILABLE");
        }
      }

      const divider = "-".repeat(LINE_WIDTH_58MM);

      // 1. Initialize 58mm ESC/POS printer + Print NATION.png monochrome raster header centered
      await this.printRaw(new Uint8Array([0x1b, 0x40, 0x1b, 0x61, 0x01])); // ESC @ + Center
      try {
        if (logoEscPosBase64) {
          const binaryString = atob(logoEscPosBase64);
          const logoBytes = new Uint8Array(binaryString.length);
          for (let i = 0; i < binaryString.length; i++) {
            logoBytes[i] = binaryString.charCodeAt(i);
          }
          await this.printRaw(logoBytes);
          await this.printRaw(new Uint8Array([0x0a]));
        }
      } catch {
        // continue with text header
      }

      // Left align for crisp 58mm 32-char body
      await this.printRaw(new Uint8Array([0x1b, 0x61, 0x00]));

      const ticketLabel = payload.ticketNumber || `#ORD-${1000 + payload.transactionId}`;
      const portalUrl = buildCustomerPortalUrl(ticketLabel, payload.transactionId);

      const lines: string[] = [
        centerLine(payload.storeName.toUpperCase()),
        centerLine(payload.storeAddress),
        centerLine(payload.storePhone),
        divider,
        padTwoCol("TICKET:", ticketLabel),
        padTwoCol("DATE:", payload.date),
        padTwoCol("CASHIER:", payload.cashier),
        divider,
        ...payload.items.map((i) => padTwoCol(`${i.quantity}x ${i.name}`, i.total)),
        divider,
        padTwoCol("SUBTOTAL:", payload.subtotal),
      ];

      if (payload.surchargeLabel && payload.surcharge) {
        lines.push(padTwoCol(`${payload.surchargeLabel}:`, payload.surcharge));
      }
      if (payload.tax && payload.tax !== "$0.00" && payload.tax !== "R 0.00") {
        lines.push(padTwoCol(`${payload.taxLabel || "TAX"}:`, payload.tax));
      }

      lines.push(
        padTwoCol("TOTAL PAID:", payload.total),
        padTwoCol("PAYMENT:", payload.paymentMethod || "Cash"),
      );

      if (payload.paymentMethod === "Cash" && payload.amountTendered && payload.change) {
        lines.push(
          padTwoCol("TENDERED:", payload.amountTendered),
          padTwoCol("CHANGE DUE:", payload.change),
        );
      }

      lines.push(
        divider,
        centerLine("SCAN QR FOR FEEDBACK & RATING"),
      );

      await this.print(lines.join("\n"));

      // 2. Print scannable QR code centered on 58mm roll
      try {
        const qrBytes = generateEscPosQrBytes(portalUrl);
        await this.printRaw(qrBytes);
      } catch {
        await this.print(centerLine(portalUrl));
      }

      const footerLines = [
        "",
        centerLine(payload.receiptFooter || "Thank you for visiting Kota Nation!"),
        centerLine("Powered by Sonic-Sync Solutions"),
        "",
        "",
        "",
      ];
      await this.print(footerLines.join("\n"));

      // 3. Partial paper cut for 58mm thermal printers (ignored safely by printers without cutter)
      try {
        await this.printRaw(new Uint8Array([0x1d, 0x56, 0x42, 0x03]));
      } catch {
        // ignore
      }
    } finally {
      this.endPrintJob();
    }
  }

  disconnect() {
    if (this.device) {
      this.device.removeEventListener("gattserverdisconnected", this.handleDisconnected);
      if (this.device.gatt?.connected) {
        this.device.gatt.disconnect();
      }
    }
    this.device = null;
    this.server = null;
    this.characteristic = null;
    this.activePrintJobs = 0;
    this.notify();
  }
}

export const bluetoothPrinter = new BluetoothPrinter();
