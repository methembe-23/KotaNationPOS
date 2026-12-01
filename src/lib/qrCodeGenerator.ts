import QRCode from "qrcode";

export interface ReceiptQrCodePayload {
  ticketNumber: string;
  transactionId?: number;
  portalUrl: string;
  dataUrl: string;
}

/**
 * Builds the Customer Feedback QR Portal URL encoded inside printed receipt QR codes.
 */
export function buildCustomerPortalUrl(ticketNumber: string, transactionId?: number): string {
  const origin =
    typeof window !== "undefined" && window.location?.origin
      ? window.location.origin
      : "https://kota-nation.pos";
  const normalizedTicket = ticketNumber.startsWith("#") ? ticketNumber : `#${ticketNumber}`;
  const params = new URLSearchParams();
  params.set("portal", "feedback");
  params.set("ticket", normalizedTicket);
  if (transactionId) {
    params.set("tx", String(transactionId));
  }
  return `${origin}/?${params.toString()}`;
}

const qrDataUrlCache = new Map<string, ReceiptQrCodePayload>();

/**
 * Generates a high-contrast monochrome QR code PNG Data URL for 58mm POS receipt printing.
 */
export async function generateReceiptQrDataUrl(
  ticketNumber: string,
  transactionId?: number
): Promise<ReceiptQrCodePayload> {
  const portalUrl = buildCustomerPortalUrl(ticketNumber, transactionId);
  const cached = qrDataUrlCache.get(portalUrl);
  if (cached) {
    return cached;
  }

  const dataUrl = await QRCode.toDataURL(portalUrl, {
    errorCorrectionLevel: "M",
    margin: 1,
    width: 180,
    color: {
      dark: "#000000",
      light: "#FFFFFF",
    },
  });

  const payload: ReceiptQrCodePayload = {
    ticketNumber,
    transactionId,
    portalUrl,
    dataUrl,
  };
  if (qrDataUrlCache.size >= 100) {
    const oldestKey = qrDataUrlCache.keys().next().value;
    if (oldestKey) qrDataUrlCache.delete(oldestKey);
  }
  qrDataUrlCache.set(portalUrl, payload);
  return payload;
}

/**
 * Generates native ESC/POS GS ( k QR Code command bytes for Bluetooth thermal receipt printers.
 */
export function generateEscPosQrBytes(content: string): Uint8Array {
  const encoder = new TextEncoder();
  const urlBytes = encoder.encode(content);
  const storeLen = urlBytes.length + 3;
  const pL = storeLen % 256;
  const pH = Math.floor(storeLen / 256);

  // Center align
  const alignCenter = [0x1b, 0x61, 0x01];
  // Select QR model 2
  const modelCmd = [0x1d, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00];
  // Set module size (4 dots — optimal for 58mm / 384-dot thermal rolls)
  const sizeCmd = [0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, 0x04];
  // Set error correction level M (49)
  const eccCmd = [0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31];
  // Store data in symbol storage area
  const storeHeader = [0x1d, 0x28, 0x6b, pL, pH, 0x31, 0x50, 0x30];
  // Print QR symbol
  const printCmd = [0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30];
  // Reset align left
  const alignLeft = [0x1b, 0x61, 0x00];

  const totalLength =
    alignCenter.length +
    modelCmd.length +
    sizeCmd.length +
    eccCmd.length +
    storeHeader.length +
    urlBytes.length +
    printCmd.length +
    alignLeft.length;

  const result = new Uint8Array(totalLength);
  let offset = 0;

  for (const arr of [alignCenter, modelCmd, sizeCmd, eccCmd, storeHeader]) {
    result.set(arr, offset);
    offset += arr.length;
  }
  result.set(urlBytes, offset);
  offset += urlBytes.length;

  result.set(printCmd, offset);
  offset += printCmd.length;
  result.set(alignLeft, offset);

  return result;
}
