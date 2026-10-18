import { Subject, type Subscription } from "rxjs";
import {
  replicateRxCollection,
  type RxReplicationState,
} from "rxdb/plugins/replication";
import {
  parseSyncDocument,
  type CompetitionRecord,
  type SyncCheckpoint,
  type SyncDocument,
  type SyncPushRow,
} from "./sync-protocol";
import { getStorageDatabase } from "./storage";
import {
  forgetSyncCredentials,
  loadSyncCredentials,
  saveSyncCredentials,
  subscribeSyncSettings,
  type SyncCredentials,
} from "./sync-settings";

export interface SyncStatus {
  phase: "local" | "connecting" | "syncing" | "synced" | "offline" | "error";
  message: string;
  connected: boolean;
  lastSyncedAt?: string;
}

const listeners = new Set<(status: SyncStatus) => void>();
let status: SyncStatus = {
  phase: "local",
  message: "Saved on this device only.",
  connected: false,
};
let replication:
  RxReplicationState<CompetitionRecord, SyncCheckpoint> | undefined;
let credentials: SyncCredentials | undefined;
let bootstrap: Promise<void> | undefined;
let timer: number | undefined;
let epoch = 0;
let failure = 0;
let settling = false;
let checkpointReset = false;
let observingSettings = false;
let settingsQueue = Promise.resolve();
let controlVersion = 0;
let pendingCredentialSave: Promise<void> | undefined;

function setStatus(next: SyncStatus) {
  status = next;
  for (const listener of listeners) {
    try {
      listener(status);
    } catch {
      /* Subscribers cannot break sync. */
    }
  }
}

function reportError(error: unknown) {
  failure++;
  const message =
    error instanceof Error ? error.message : "Unable to sync right now.";
  const permanent =
    error instanceof SyncRequestError &&
    ((error.status >= 400 &&
      error.status < 500 &&
      error.status !== 408 &&
      error.status !== 429) ||
      (error.status === 503 && error.code === "sync_disabled"));
  if (error instanceof SyncRequestError && error.code === "checkpoint_reset")
    checkpointReset = true;
  if (status.phase === "error" && !permanent) return;
  setStatus({
    phase: permanent ? "error" : "offline",
    message: permanent
      ? message
      : "Sync server unavailable. Changes remain saved here and will retry.",
    connected: Boolean(credentials),
    lastSyncedAt: status.lastSyncedAt,
  });
  if (permanent) void replication?.pause();
}

class SyncRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = "SyncRequestError";
  }
}

async function request<T>(
  path: string,
  auth: SyncCredentials | string,
  options?: RequestInit,
): Promise<T> {
  const secret = typeof auth === "string" ? auth : auth.secret;
  const workspaceId = typeof auth === "string" ? undefined : auth.workspaceId;
  const response = await fetch(path, {
    ...options,
    headers: {
      Authorization: `Bearer ${secret}`,
      ...(workspaceId && { "X-Pairwise-Workspace": workspaceId }),
      ...(options?.body && { "Content-Type": "application/json" }),
    },
  });
  if (!response.ok) {
    const errorBody: unknown = await response.json().catch(() => undefined);
    const code =
      errorBody &&
      typeof errorBody === "object" &&
      "code" in errorBody &&
      typeof errorBody.code === "string"
        ? errorBody.code
        : undefined;
    const generic =
      response.status === 401
        ? "Sync secret was rejected. Reconnect with the current secret."
        : code === "checkpoint_reset"
          ? "The server checkpoint was reset. Reconnect to sync again."
          : response.status === 409
            ? "The server workspace changed. Reconnect to sync again."
            : response.status === 503 && code === "sync_disabled"
              ? "Sync is disabled on this server. Your local data is safe."
              : response.status === 413
                ? "Sync upload is too large. Local data is safe. Check the server upload limit."
                : response.status >= 400 &&
                    response.status < 500 &&
                    response.status !== 408 &&
                    response.status !== 429
                  ? `Sync server rejected the request (${response.status}). Local data is safe. Check the server configuration.`
                  : `Sync server returned ${response.status}.`;
    throw new SyncRequestError(response.status, generic, code);
  }
  return response.json() as Promise<T>;
}

async function identity(secret: string): Promise<string> {
  const result = await request<{ workspaceId: string }>(
    "/api/sync/identity",
    secret,
  );
  if (typeof result.workspaceId !== "string" || !result.workspaceId)
    throw new Error("Invalid sync server identity.");
  return result.workspaceId;
}

function updateInSync(
  current: RxReplicationState<CompetitionRecord, SyncCheckpoint>,
) {
  if (settling || status.phase === "error" || status.phase === "offline")
    return;
  settling = true;
  const atFailure = failure;
  const atEpoch = epoch;
  void current
    .awaitInSync()
    .then(() => {
      if (
        replication === current &&
        epoch === atEpoch &&
        failure === atFailure &&
        !current.isPaused()
      ) {
        setStatus({
          phase: "synced",
          message: "All changes synced.",
          connected: true,
          lastSyncedAt: new Date().toISOString(),
        });
      }
    })
    .catch((error) => {
      if (replication === current && epoch === atEpoch) reportError(error);
    })
    .finally(() => {
      if (replication === current && epoch === atEpoch) settling = false;
    });
}

function attachTriggers(resync$: Subject<"RESYNC">) {
  if (timer) return;
  timer = window.setInterval(() => {
    if (replication && !replication.isPaused()) {
      resync$.next("RESYNC");
      updateInSync(replication);
    }
  }, 5000);
  window.addEventListener("online", onReturn);
  window.addEventListener("focus", onReturn);
}

function detachTriggers() {
  clearInterval(timer);
  timer = undefined;
  window.removeEventListener("online", onReturn);
  window.removeEventListener("focus", onReturn);
}

function onReturn() {
  settingsChanged();
  void settingsQueue.then(() => {
    if (credentials && status.phase !== "error") return syncNow();
  });
}

async function start(saved: SyncCredentials) {
  const currentEpoch = ++epoch;
  const lastSyncedAt =
    credentials?.workspaceId === saved.workspaceId
      ? status.lastSyncedAt
      : undefined;
  detachTriggers();
  const previous = replication;
  replication = undefined;
  if (previous) {
    if (checkpointReset && credentials?.workspaceId === saved.workspaceId)
      await previous.remove();
    else await previous.cancel();
  }
  if (epoch !== currentEpoch) return;
  checkpointReset = false;
  settling = false;
  const db = await getStorageDatabase();
  if (epoch !== currentEpoch) return;
  credentials = saved;
  const resync$ = new Subject<"RESYNC">();
  const current = replicateRxCollection<CompetitionRecord, SyncCheckpoint>({
    collection: db.competitions,
    replicationIdentifier: `pairwise:${location.origin}:${saved.workspaceId}`,
    deletedField: "_deleted",
    live: true,
    retryTime: 5000,
    waitForLeadership: false,
    autoStart: false,
    pull: {
      batchSize: 100,
      stream$: resync$,
      handler: async (checkpoint) => {
        try {
          const after = checkpoint?.sequence ?? 0;
          const token = checkpoint?.token ?? "";
          const result = await request<{
            documents: SyncDocument[];
            checkpoint: SyncCheckpoint;
          }>(
            `/api/sync/pull?after=${after}&token=${encodeURIComponent(token)}&limit=100`,
            saved,
          );
          if (
            !Array.isArray(result.documents) ||
            !Number.isSafeInteger(result.checkpoint?.sequence) ||
            typeof result.checkpoint.token !== "string" ||
            (result.checkpoint.sequence > 0 && !result.checkpoint.token)
          )
            throw new Error("Invalid sync server response.");
          const documents = result.documents.map(parseSyncDocument);
          if (status.phase === "offline" && replication === current)
            setStatus({
              phase: "syncing",
              message: "Syncing changes…",
              connected: true,
              lastSyncedAt: status.lastSyncedAt,
            });
          queueMicrotask(() => updateInSync(current));
          return { documents, checkpoint: result.checkpoint };
        } catch (error) {
          if (
            replication === current &&
            epoch === currentEpoch &&
            credentials === saved
          )
            reportError(error);
          throw error;
        }
      },
    },
    push: {
      batchSize: 5,
      handler: async (rows) => {
        try {
          const payload: SyncPushRow[] = rows.map((row) => ({
            newDocumentState: parseSyncDocument(row.newDocumentState),
            ...(row.assumedMasterState && {
              assumedMasterState: parseSyncDocument(row.assumedMasterState),
            }),
          }));
          const result = await request<SyncDocument[]>(
            "/api/sync/push",
            saved,
            {
              method: "POST",
              body: JSON.stringify(payload),
            },
          );
          if (!Array.isArray(result))
            throw new Error("Invalid sync server response.");
          if (status.phase === "offline" && replication === current)
            setStatus({
              phase: "syncing",
              message: "Syncing changes…",
              connected: true,
              lastSyncedAt: status.lastSyncedAt,
            });
          queueMicrotask(() => updateInSync(current));
          return result.map(parseSyncDocument);
        } catch (error) {
          if (
            replication === current &&
            epoch === currentEpoch &&
            credentials === saved
          )
            reportError(error);
          throw error;
        }
      },
    },
  });
  replication = current;
  current.error$.subscribe((error) => {
    if (replication === current && epoch === currentEpoch) reportError(error);
  });
  current.received$.subscribe(() => {
    if (replication === current) updateInSync(current);
  });
  current.sent$.subscribe(() => {
    if (replication === current) updateInSync(current);
  });
  const changes = db.competitions.$.subscribe(() => {
    if (replication === current && status.phase === "synced")
      setStatus({
        phase: "syncing",
        message: "Syncing changes…",
        connected: true,
        lastSyncedAt: status.lastSyncedAt,
      });
  });
  current.onCancel.push(() => changes.unsubscribe());
  attachTriggers(resync$);
  setStatus({
    phase: "syncing",
    message: "Syncing changes…",
    connected: true,
    lastSyncedAt,
  });
  await current.start();
  if (replication === current && epoch === currentEpoch) updateInSync(current);
}

function settingsChanged() {
  settingsQueue = settingsQueue
    .then(async () => {
      const saved = await loadSyncCredentials();
      if (!saved) {
        ++controlVersion;
        ++epoch;
        detachTriggers();
        const previous = replication;
        replication = undefined;
        credentials = undefined;
        checkpointReset = false;
        settling = false;
        await previous?.cancel();
        setStatus({
          phase: "local",
          message: "Saved on this device only.",
          connected: false,
        });
      } else if (
        saved.secret !== credentials?.secret ||
        saved.workspaceId !== credentials.workspaceId
      ) {
        ++controlVersion;
        await start(saved);
      }
    })
    .catch(reportError);
}

function ensureBootstrap(): Promise<void> {
  if (!observingSettings) {
    subscribeSyncSettings(settingsChanged);
    observingSettings = true;
  }
  if (!bootstrap)
    bootstrap = (async () => {
      const saved = await loadSyncCredentials();
      if (saved && !credentials) await start(saved);
    })()
      .catch(reportError)
      .finally(() => {
        bootstrap = undefined;
      });
  return bootstrap;
}

export function subscribeSync(
  listener: (status: SyncStatus) => void,
): () => void {
  listeners.add(listener);
  listener(status);
  void ensureBootstrap();
  return () => {
    listeners.delete(listener);
  };
}

export async function connectSync(secret: string): Promise<void> {
  const intent = ++controlVersion;
  await ensureBootstrap();
  if (intent !== controlVersion) return;
  const connectingEpoch = ++epoch;
  setStatus({
    phase: "connecting",
    message: "Checking sync credentials…",
    connected: Boolean(credentials),
    lastSyncedAt: status.lastSyncedAt,
  });
  try {
    const workspaceId = await identity(secret);
    if (intent !== controlVersion || epoch !== connectingEpoch) return;
    const next = { secret, workspaceId };
    const saving = saveSyncCredentials(next);
    pendingCredentialSave = saving;
    try {
      await saving;
    } finally {
      if (pendingCredentialSave === saving) pendingCredentialSave = undefined;
    }
    if (intent !== controlVersion || epoch !== connectingEpoch) return;
    await start(next);
  } catch (error) {
    if (intent !== controlVersion) return;
    reportError(error);
    throw error;
  }
}

export async function disconnectSync(): Promise<void> {
  const intent = ++controlVersion;
  ++epoch;
  await ensureBootstrap();
  if (intent !== controlVersion) return;
  await pendingCredentialSave?.catch(() => {});
  if (intent !== controlVersion) return;
  ++epoch;
  detachTriggers();
  const previous = replication;
  replication = undefined;
  credentials = undefined;
  await previous?.cancel();
  await forgetSyncCredentials();
  if (intent === controlVersion)
    setStatus({
      phase: "local",
      message: "Saved on this device only.",
      connected: false,
    });
}

export async function syncNow(): Promise<void> {
  await ensureBootstrap();
  const saved = credentials;
  if (!saved) return;
  let expectedEpoch = epoch;
  try {
    const actual = await identity(saved.secret);
    if (epoch !== expectedEpoch || credentials !== saved) return;
    if (actual !== saved.workspaceId)
      throw new SyncRequestError(
        409,
        "The server workspace changed. Reconnect to sync again.",
      );
    if (!replication || replication.isPaused()) {
      expectedEpoch = epoch + 1;
      await start(saved);
    }
    if (epoch !== expectedEpoch || credentials !== saved || !replication)
      return;
    const current = replication;
    const atFailure = failure;
    setStatus({
      phase: "syncing",
      message: "Syncing changes…",
      connected: true,
      lastSyncedAt: status.lastSyncedAt,
    });
    let errorSubscription: Subscription | undefined;
    const failed = new Promise<never>((_resolve, reject) => {
      errorSubscription = current.error$.subscribe((error) => reject(error));
    });
    try {
      current.reSync();
      await Promise.race([current.awaitInSync(), failed]);
    } finally {
      errorSubscription?.unsubscribe();
    }
    if (
      replication === current &&
      epoch === expectedEpoch &&
      credentials === saved &&
      failure === atFailure &&
      !current.isPaused() &&
      status.phase !== "error" &&
      status.phase !== "offline"
    )
      setStatus({
        phase: "synced",
        message: "All changes synced.",
        connected: true,
        lastSyncedAt: new Date().toISOString(),
      });
  } catch (error) {
    if (epoch === expectedEpoch && credentials === saved) reportError(error);
  }
}
