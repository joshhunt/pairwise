import { openDB, type IDBPDatabase } from "idb";

export interface SyncCredentials {
  secret: string;
  workspaceId: string;
}
const listeners = new Set<() => void>();
const signalKey = "pairwise.device-settings-changed";
let channel: BroadcastChannel | undefined;

function signalOtherTabs() {
  try {
    channel?.postMessage("changed");
  } catch {
    /* Storage events remain available if a channel closes. */
  }
  try {
    localStorage.setItem(signalKey, `${Date.now()}-${Math.random()}`);
  } catch {
    /* IndexedDB remains authoritative when signals are unavailable. */
  }
}

export function subscribeSyncSettings(listener: () => void): () => void {
  listeners.add(listener);
  if (
    listeners.size === 1 &&
    !channel &&
    typeof BroadcastChannel !== "undefined"
  ) {
    try {
      channel = new BroadcastChannel("pairwise.device-settings");
      channel.onmessage = () => {
        for (const current of listeners) current();
      };
    } catch {
      /* Cross-tab storage events remain available below. */
    }
  }
  if (listeners.size === 1)
    window.addEventListener("storage", onSettingsStorage);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      channel?.close();
      channel = undefined;
      window.removeEventListener("storage", onSettingsStorage);
    }
  };
}

function onSettingsStorage(event: StorageEvent) {
  if (event.key === signalKey) for (const current of listeners) current();
}

function settingsDB() {
  return new Promise<IDBPDatabase>((resolve, reject) => {
    let blocked = false;
    void openDB("pairwise-device-settings", 1, {
      upgrade(db) {
        db.createObjectStore("settings");
      },
      blocked() {
        blocked = true;
        reject(
          new Error(
            "Close other Pairwise tabs to unlock device sync settings, then retry.",
          ),
        );
      },
    }).then((db) => {
      if (blocked) db.close();
      else resolve(db);
    }, reject);
  });
}

export async function loadSyncCredentials(): Promise<
  SyncCredentials | undefined
> {
  const db = await settingsDB();
  try {
    return (await db.get("settings", "sync")) as SyncCredentials | undefined;
  } finally {
    db.close();
  }
}

export async function saveSyncCredentials(
  credentials: SyncCredentials,
): Promise<void> {
  const db = await settingsDB();
  try {
    const tx = db.transaction("settings", "readwrite");
    await tx.store.put(credentials, "sync");
    await tx.done;
    signalOtherTabs();
  } finally {
    db.close();
  }
}

export async function forgetSyncCredentials(): Promise<void> {
  const db = await settingsDB();
  try {
    const tx = db.transaction("settings", "readwrite");
    await tx.store.delete("sync");
    await tx.done;
    signalOtherTabs();
  } finally {
    db.close();
  }
}
