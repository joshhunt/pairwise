import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createApp } from "./app.js";
import { openSyncStore, validateSyncSecret } from "./sync.js";

function listenPort(value: string | undefined): number {
  if (value === undefined) return 8080;
  if (!/^\d+$/.test(value))
    throw new Error("PORT must be a TCP port between 1 and 65535.");
  const port = Number(value);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be a TCP port between 1 and 65535.");
  }
  return port;
}

const port = listenPort(process.env.PORT);
const host = process.env.HOST?.trim() || "0.0.0.0";
const tmdbToken = process.env.TMDB_READ_ACCESS_TOKEN?.trim();
const syncSecret = process.env.SYNC_SECRET;
if (syncSecret !== undefined) validateSyncSecret(syncSecret);
const sqlitePath = resolve(process.env.SQLITE_PATH ?? "data/pairwise.sqlite");
if (syncSecret !== undefined)
  mkdirSync(dirname(sqlitePath), { recursive: true });
const store = syncSecret === undefined ? undefined : openSyncStore(sqlitePath);
const app = createApp({
  tmdbToken,
  staticDirectory: resolve(process.cwd(), "dist"),
  sync: store && syncSecret ? { secret: syncSecret, store } : undefined,
});
const server = app.listen(port, host, () => {
  console.log(
    `Listening on http://${host}:${port} (TMDB search ${tmdbToken ? "configured" : "unconfigured"})`,
  );
});

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  server.close((error) => {
    try {
      store?.close();
    } catch {
      console.error("Failed to close sync database.");
      process.exitCode = 1;
    }
    if (error) {
      console.error("Failed to close HTTP server.");
      process.exitCode = 1;
    }
  });
}

process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
