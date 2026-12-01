// Safe local storage polyfill / wrapper for legacy devices and iframe environments
class SafeStorage {
  private isSupported: boolean = false;
  private inMemory: Record<string, string> = {};

  constructor() {
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        const testKey = "__storage_test_key__";
        window.localStorage.setItem(testKey, testKey);
        window.localStorage.removeItem(testKey);
        this.isSupported = true;
      }
    } catch (e) {
      console.warn(
        "[SafeStorage] Native localStorage access blocked or unsupported. Using memory fallback.",
      );
    }
  }

  getItem(key: string): string | null {
    if (this.isSupported) {
      try {
        return window.localStorage.getItem(key);
      } catch (e) {
        return this.inMemory[key] || null;
      }
    }
    return this.inMemory[key] || null;
  }

  setItem(key: string, value: string): void {
    if (this.isSupported) {
      try {
        window.localStorage.setItem(key, value);
        return;
      } catch (e) {
        // Fall through to in-memory
      }
    }
    this.inMemory[key] = String(value);
  }

  removeItem(key: string): void {
    if (this.isSupported) {
      try {
        window.localStorage.removeItem(key);
        return;
      } catch (e) {
        // Fall through to in-memory
      }
    }
    delete this.inMemory[key];
  }

  clear(): void {
    if (this.isSupported) {
      try {
        window.localStorage.clear();
        return;
      } catch (e) {
        // Fall through to in-memory
      }
    }
    this.inMemory = {};
  }
}

export const safeStorage = new SafeStorage();
