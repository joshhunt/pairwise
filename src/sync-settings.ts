import { openDB, type IDBPDatabase } from "idb";

export interface SyncConnection {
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

export async function loadSyncConnection(): Promise<SyncConnection | undefined> {
  const db = await settingsDB();
  try {
    const tx = db.transaction("settings", "readwrite");
    const saved: unknown = await tx.store.get("sync");
    if (!saved || typeof saved !== "object" || !("workspaceId" in saved)) {
      await tx.done;
      return undefined;
    }
    const workspaceId = saved.workspaceId;
    if (typeof workspaceId !== "string" || !workspaceId) {
      await tx.done;
      return undefined;
    }
    if (Object.keys(saved).some((key) => key !== "workspaceId"))
      await tx.store.put({ workspaceId }, "sync");
    await tx.done;
    return { workspaceId };
  } finally {
    db.close();
  }
}

export async function saveSyncConnection(
  connection: SyncConnection,
): Promise<void> {
  const db = await settingsDB();
  try {
    const tx = db.transaction("settings", "readwrite");
    await tx.store.put({ workspaceId: connection.workspaceId }, "sync");
    await tx.done;
    signalOtherTabs();
  } finally {
    db.close();
  }
}

export async function forgetSyncConnection(): Promise<void> {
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
