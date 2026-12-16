/// <reference types="vite/client" />

interface ChromeTab {
  id?: number;
  url?: string;
  active?: boolean;
  windowId?: number;
}

interface ChromeStorageChange {
  oldValue?: unknown;
  newValue?: unknown;
}

interface ChromeStorageArea {
  get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
  setAccessLevel?(options: { accessLevel: "TRUSTED_CONTEXTS" | "TRUSTED_AND_UNTRUSTED_CONTEXTS" }): Promise<void>;
}

interface ChromeStorageChangedEvent {
  addListener(callback: (changes: Record<string, ChromeStorageChange>, areaName: string) => void): void;
  removeListener(callback: (changes: Record<string, ChromeStorageChange>, areaName: string) => void): void;
}

interface ChromeTabEvent {
  addListener(callback: () => void): void;
  removeListener(callback: () => void): void;
}

declare namespace chrome {
  namespace tabs {
    function query(queryInfo: { active?: boolean; currentWindow?: boolean }): Promise<ChromeTab[]>;
    function create(createProperties: { url?: string; active?: boolean }): Promise<ChromeTab>;
    const onActivated: ChromeTabEvent;
    const onUpdated: ChromeTabEvent;
    const onRemoved: ChromeTabEvent;
  }

  namespace storage {
    const local: ChromeStorageArea;
    const onChanged: ChromeStorageChangedEvent;
  }

  namespace runtime {
    function getURL(path: string): string;
    function openOptionsPage(): Promise<void>;
    function getManifest(): {
      permissions?: string[];
      content_security_policy?: { extension_pages?: string };
      [key: string]: unknown;
    };
  }
}
