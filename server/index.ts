import { resolve } from "node:path";
import { createApp } from "./app.js";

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
const app = createApp({
  tmdbToken,
  staticDirectory: resolve(process.cwd(), "dist"),
});
const server = app.listen(port, host, () => {
  console.log(
    `Listening on http://${host}:${port} (TMDB search ${tmdbToken ? "configured" : "unconfigured"})`,
  );
});

function shutdown() {
  server.close((error) => {
    if (error) {
      console.error("Failed to close HTTP server.");
      process.exitCode = 1;
    }
  });
}

process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
