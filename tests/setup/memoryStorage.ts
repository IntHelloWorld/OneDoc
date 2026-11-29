export class MemoryStorage implements Storage {
  private readonly store = new Map<string, string>();

  get length(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }

  getItem(key: string): string | null {
    const normalized = String(key);
    return this.store.has(normalized) ? (this.store.get(normalized) ?? null) : null;
  }

  key(index: number): string | null {
    if (!Number.isInteger(index) || index < 0) return null;
    const keys = [...this.store.keys()];
    return index < keys.length ? keys[index] : null;
  }

  removeItem(key: string): void {
    this.store.delete(String(key));
  }

  setItem(key: string, value: string): void {
    this.store.set(String(key), String(value));
  }
}

let activeStorage = new MemoryStorage();

export function installMemoryStorage(): MemoryStorage {
  activeStorage = new MemoryStorage();
  Object.defineProperty(globalThis, "localStorage", {
    value: activeStorage,
    configurable: true,
    writable: true,
  });
  return activeStorage;
}

export function resetMemoryStorage(): MemoryStorage {
  if (globalThis.localStorage !== activeStorage) {
    return installMemoryStorage();
  }
  activeStorage.clear();
  return activeStorage;
}

export function getMemoryStorage(): MemoryStorage {
  return activeStorage;
}

installMemoryStorage();
