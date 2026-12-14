import { useEffect, useState } from "react";
import { ChevronDown, Cloud, CloudOff, RefreshCw } from "lucide-react";
import {
  connectSync,
  disconnectSync,
  subscribeSync,
  syncNow,
  type SyncStatus,
} from "./client-sync";

const titles: Record<SyncStatus["phase"], string> = {
  local: "This browser only",
  connecting: "Connecting…",
  syncing: "Syncing…",
  synced: "Up to date",
  offline: "Offline · saved locally",
  error: "Needs attention",
};

export default function SyncPanel() {
  const [status, setStatus] = useState<SyncStatus>({
    phase: "local",
    message: "Sync is off. Competitions stay in this browser.",
    connected: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => subscribeSync(setStatus), []);

  async function run(operation: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await operation();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Sync could not connect. Your local competitions are unchanged.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page-width sync-surface">
      <details className={`sync-panel sync-${status.phase}`}>
        <summary>
          {status.connected ? (
            <Cloud size={16} aria-hidden="true" />
          ) : (
            <CloudOff size={16} aria-hidden="true" />
          )}
          <strong>Sync</strong>
          <span className="sync-state">{titles[status.phase]}</span>
          <ChevronDown className="sync-chevron" size={15} aria-hidden="true" />
        </summary>
        <div className="sync-settings">
          <div className="sync-description">
            <p role={status.phase === "error" ? "alert" : "status"}>
              {status.message}
            </p>
            <p>
              All browsers on this server share one workspace. Existing
              competitions upload when you connect.
            </p>
            <p>
              Anyone who can reach this server can read, change, or delete
              competitions.
            </p>
            <p>
              Concurrent edits stay in separate competitions marked “conflict
              copy”. Compare both histories before you delete a copy.
            </p>
            {status.connected && (
              <>
                <div className="sync-actions">
                  <button
                    className="button small secondary"
                    disabled={busy}
                    onClick={() => void run(syncNow)}
                  >
                    <RefreshCw size={14} aria-hidden="true" /> Sync now
                  </button>
                  <button
                    className="text-button"
                    disabled={busy}
                    onClick={() => void run(disconnectSync)}
                  >
                    Disconnect
                  </button>
                </div>
                <p>
                  Disconnect stops sync. It keeps the competitions in this
                  browser and on the server.
                </p>
              </>
            )}
          </div>
          {(!status.connected || status.phase === "error") && (
            <button
              className="button small primary"
              disabled={busy}
              onClick={() => void run(connectSync)}
            >
              {busy ? "Connecting…" : "Connect sync"}
            </button>
          )}
          {error && (
            <p className="sync-operation-error" role="alert">
              {error}
            </p>
          )}
        </div>
      </details>
    </div>
  );
}
