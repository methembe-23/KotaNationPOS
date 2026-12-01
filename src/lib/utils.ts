import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { safeStorage } from "./safeStorage";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Accepts an amount in Rands and automatically converts it to USD using the
 * current cached exchange rate from safeStorage, returning a formatted USD string.
 */
export function formatCurrency(amountInRands: number | string): string {
  const amt = parseFloat(String(amountInRands)) || 0;
  const cachedRate = safeStorage.getItem("pos_exchange_rate_cache");
  const rate = parseFloat(cachedRate || "1") || 1;
  const usdAmount = amt / rate;
  return `$${usdAmount.toFixed(2)}`;
}

/**
 * Accepts an amount in Rands and automatically converts it to a raw USD number
 * using the current cached exchange rate from safeStorage.
 */
export function convertZarToUsd(amountInRands: number | string): number {
  const amt = parseFloat(String(amountInRands)) || 0;
  const cachedRate = safeStorage.getItem("pos_exchange_rate_cache");
  const rate = parseFloat(cachedRate || "1") || 1;
  return amt / rate;
}
