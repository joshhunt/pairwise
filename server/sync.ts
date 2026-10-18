import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { Router, json, type ErrorRequestHandler } from "express";
import { z } from "zod";
import {
  equalSyncContent,
  parseSyncDocument,
  type SyncDocument,
  type SyncPushRow,
} from "../src/sync-protocol.js";

const maxBatchSize = 100;
const workspaceChanged = {
  error: "The server workspace changed. Reconnect to sync again.",
  code: "workspace_changed",
};

class CheckpointResetError extends Error {}

interface StoredRecord {
  id: string;
  payload: string;
  changeId: string;
  conflictOf: string | null;
  _deleted: number;
  sequence: number;
}

function documentFromRow(row: StoredRecord): SyncDocument {
  return {
    id: row.id,
    payload: row.payload,
    changeId: row.changeId,
    conflictOf: row.conflictOf,
    _deleted: row._deleted === 1,
  };
}

function parsePushRows(value: unknown): SyncPushRow[] {
  if (!Array.isArray(value) || value.length > maxBatchSize) {
    throw new Error("Invalid sync batch.");
  }
  return value.map((value: unknown) => {
    const row = z
      .object({
        newDocumentState: z.unknown(),
        assumedMasterState: z.unknown().optional(),
      })
      .strict()
      .parse(value);
    const newDocumentState = parseSyncDocument(row.newDocumentState);
    const assumedMasterState =
      row.assumedMasterState === undefined
        ? undefined
        : parseSyncDocument(row.assumedMasterState);
    if (assumedMasterState && assumedMasterState.id !== newDocumentState.id) {
      throw new Error("Sync assumption belongs to another competition.");
    }
    return { newDocumentState, assumedMasterState };
  });
}

export class SyncStore {
  readonly workspaceId: string;
  private readonly database: DatabaseSync;

  constructor(path: string) {
    this.database = new DatabaseSync(path);
    try {
      this.database.exec(
        "PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;",
      );
      this.database.exec(`
        CREATE TABLE IF NOT EXISTS sync_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sync_records (
          id TEXT PRIMARY KEY,
          payload TEXT NOT NULL,
          changeId TEXT NOT NULL,
          conflictOf TEXT,
          _deleted INTEGER NOT NULL,
          sequence INTEGER NOT NULL UNIQUE
        );
        CREATE TABLE IF NOT EXISTS sync_sequence_tokens (
          sequence INTEGER PRIMARY KEY,
          token TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS sync_records_sequence ON sync_records (sequence);
      `);
      this.database.exec("BEGIN IMMEDIATE");
      try {
        this.database
          .prepare(
            "INSERT OR IGNORE INTO sync_meta (key, value) VALUES ('workspaceId', ?)",
          )
          .run(randomUUID());
        this.database
          .prepare(
            "INSERT OR IGNORE INTO sync_meta (key, value) VALUES ('sequence', '0')",
          )
          .run();
        const identity = this.database
          .prepare("SELECT value FROM sync_meta WHERE key = 'workspaceId'")
          .get();
        if (typeof identity?.value !== "string")
          throw new Error("Invalid sync workspace.");
        this.workspaceId = identity.value;
        // Existing databases predate per-sequence tokens. Only the current
        // cursor can be seeded; older unknown cursors must reconnect.
        const current = this.database
          .prepare("SELECT value FROM sync_meta WHERE key = 'sequence'")
          .get();
        if (
          typeof current?.value !== "string" ||
          !/^(0|[1-9]\d*)$/.test(current.value) ||
          !Number.isSafeInteger(Number(current.value))
        ) {
          throw new Error("Invalid sync sequence.");
        }
        if (current.value !== "0") {
          this.database
            .prepare(
              "INSERT OR IGNORE INTO sync_sequence_tokens (sequence, token) VALUES (?, ?)",
            )
            .run(Number(current.value), randomUUID());
        }
        this.database.exec("COMMIT");
      } catch (error) {
        this.database.exec("ROLLBACK");
        throw error;
      }
    } catch (error) {
      this.database.close();
      throw error;
    }
  }

  pull(
    after: number,
    token: string,
    limit: number,
  ): {
    documents: SyncDocument[];
    checkpoint: { sequence: number; token: string };
  } {
    // A snapshot keeps checkpoint validation, documents, and the resulting
    // cursor consistent when another connection commits concurrently.
    this.database.exec("BEGIN");
    try {
      const current = this.database
        .prepare("SELECT value FROM sync_meta WHERE key = 'sequence'")
        .get();
      if (
        typeof current?.value !== "string" ||
        !/^(0|[1-9]\d*)$/.test(current.value)
      ) {
        throw new Error("Invalid sync sequence.");
      }
      const highWatermark = Number(current.value);
      if (!Number.isSafeInteger(highWatermark))
        throw new Error("Invalid sync sequence.");
      if (after > highWatermark) throw new CheckpointResetError();
      const findToken = this.database.prepare(
        "SELECT token FROM sync_sequence_tokens WHERE sequence = ?",
      );
      if (after > 0) {
        const previous = findToken.get(after);
        if (typeof previous?.token !== "string" || previous.token !== token)
          throw new CheckpointResetError();
      }
      const rows = this.database
        .prepare(
          "SELECT id, payload, changeId, conflictOf, _deleted, sequence FROM sync_records WHERE sequence > ? ORDER BY sequence LIMIT ?",
        )
        .all(after, limit) as unknown as StoredRecord[];
      const documents = rows.map(documentFromRow);
      const sequence =
        rows.length === limit ? rows[rows.length - 1].sequence : highWatermark;
      const checkpointToken =
        sequence === 0 ? "" : findToken.get(sequence)?.token;
      if (typeof checkpointToken !== "string")
        throw new Error("Missing sync checkpoint token.");
      this.database.exec("COMMIT");
      return { documents, checkpoint: { sequence, token: checkpointToken } };
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  push(rows: SyncPushRow[]): SyncDocument[] {
    const conflicts: SyncDocument[] = [];
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const select = this.database.prepare(
        "SELECT id, payload, changeId, conflictOf, _deleted, sequence FROM sync_records WHERE id = ?",
      );
      const write = this.database.prepare(`
        INSERT INTO sync_records (id, payload, changeId, conflictOf, _deleted, sequence)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          payload = excluded.payload, changeId = excluded.changeId,
          conflictOf = excluded.conflictOf, _deleted = excluded._deleted,
          sequence = excluded.sequence
      `);
      const writeToken = this.database.prepare(
        "INSERT INTO sync_sequence_tokens (sequence, token) VALUES (?, ?)",
      );
      const readSequence = this.database.prepare(
        "SELECT value FROM sync_meta WHERE key = 'sequence'",
      );
      const updateSequence = this.database.prepare(
        "UPDATE sync_meta SET value = ? WHERE key = 'sequence'",
      );
      const current = readSequence.get();
      if (
        typeof current?.value !== "string" ||
        !/^(0|[1-9]\d*)$/.test(current.value)
      ) {
        throw new Error("Invalid sync sequence.");
      }
      let sequence = Number(current.value);
      if (!Number.isSafeInteger(sequence))
        throw new Error("Invalid sync sequence.");
      for (const { newDocumentState, assumedMasterState } of rows) {
        const stored = select.get(newDocumentState.id) as unknown as
          StoredRecord | undefined;
        const master = stored && documentFromRow(stored);
        // The same proposed content has already committed: a retried request must not
        // change its sequence or original changeId, even when its assumption is stale.
        if (master && equalSyncContent(master, newDocumentState)) continue;
        if (
          master &&
          (!assumedMasterState || !equalSyncContent(master, assumedMasterState))
        ) {
          conflicts.push(master);
          continue;
        }
        if (!master && assumedMasterState) {
          throw new Error("Sync assumption has no master record.");
        }
        if (sequence >= Number.MAX_SAFE_INTEGER)
          throw new Error("Sync sequence exhausted.");
        sequence++;
        write.run(
          newDocumentState.id,
          newDocumentState.payload,
          newDocumentState.changeId,
          newDocumentState.conflictOf,
          newDocumentState._deleted ? 1 : 0,
          sequence,
        );
        writeToken.run(sequence, randomUUID());
      }
      updateSequence.run(String(sequence));
      this.database.exec("COMMIT");
      return conflicts;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  close(): void {
    this.database.close();
  }
}

export function openSyncStore(path: string): SyncStore {
  return new SyncStore(path);
}

export interface SyncServerOptions {
  secret: string;
  store: SyncStore;
}

export function validateSyncSecret(secret: string): void {
  if (
    secret.length < 32 ||
    secret.trim() !== secret ||
    /[^\x20-\x7e]/.test(secret)
  ) {
    throw new Error(
      "SYNC_SECRET must be at least 32 printable ASCII characters with no surrounding whitespace.",
    );
  }
}

function credentialMatches(
  header: string | undefined,
  secretDigest: Buffer,
): boolean {
  const token = header?.match(/^Bearer (.+)$/)?.[1];
  if (!token) return false;
  const digest = createHash("sha256").update(token).digest();
  return timingSafeEqual(digest, secretDigest);
}

export function createSyncRouter(options?: SyncServerOptions): Router {
  if (options) validateSyncSecret(options.secret);
  const router = Router();
  router.get("/config", (_request, response) => {
    response.json({ enabled: options !== undefined });
  });
  const secretDigest =
    options && createHash("sha256").update(options.secret).digest();
  router.use((request, response, next) => {
    if (!options || !secretDigest) {
      response
        .status(503)
        .json({
          error: "Sync is not configured on this server.",
          code: "sync_disabled",
        });
      return;
    }
    if (!credentialMatches(request.headers.authorization, secretDigest)) {
      response.status(401).json({ error: "Invalid sync credentials." });
      return;
    }
    next();
  });
  router.get("/identity", (_request, response) => {
    response.json({ workspaceId: options!.store.workspaceId });
  });
  router.use(["/pull", "/push"], (request, response, next) => {
    if (request.get("X-Pairwise-Workspace") !== options!.store.workspaceId) {
      response.status(409).json(workspaceChanged);
      return;
    }
    next();
  });
  router.get("/pull", (request, response) => {
    const { after, limit, token } = request.query;
    if (
      typeof after !== "string" ||
      !/^(0|[1-9]\d*)$/.test(after) ||
      typeof limit !== "string" ||
      !/^[1-9]\d*$/.test(limit) ||
      (token !== undefined && typeof token !== "string")
    ) {
      response.status(400).json({ error: "Invalid sync checkpoint or limit." });
      return;
    }
    const checkpoint = Number(after);
    const pageSize = Number(limit);
    if (
      !Number.isSafeInteger(checkpoint) ||
      !Number.isSafeInteger(pageSize) ||
      pageSize > maxBatchSize
    ) {
      response.status(400).json({ error: "Invalid sync checkpoint or limit." });
      return;
    }
    if (checkpoint === 0 && token !== undefined && token !== "") {
      response.status(400).json({ error: "Invalid sync checkpoint or limit." });
      return;
    }
    try {
      response.json(options!.store.pull(checkpoint, token ?? "", pageSize));
    } catch (error) {
      if (error instanceof CheckpointResetError) {
        response.status(409).json({
          error: "The server checkpoint was reset. Reconnect to sync again.",
          code: "checkpoint_reset",
        });
        return;
      }
      throw error;
    }
  });
  router.post("/push", json({ limit: "32mb" }), (request, response) => {
    let rows: SyncPushRow[];
    try {
      rows = parsePushRows(request.body);
    } catch {
      response.status(400).json({ error: "Invalid sync batch." });
      return;
    }
    response.json(options!.store.push(rows));
  });
  const handleParserError: ErrorRequestHandler = (
    error: unknown,
    _request,
    response,
    next,
  ) => {
    if (response.headersSent) return next(error);
    if (
      error &&
      typeof error === "object" &&
      "type" in error &&
      error.type === "entity.too.large"
    ) {
      response.status(413).json({ error: "Sync batch is too large." });
      return;
    }
    if (
      error instanceof SyntaxError ||
      (error &&
        typeof error === "object" &&
        "type" in error &&
        error.type === "entity.parse.failed")
    ) {
      response.status(400).json({ error: "Invalid sync batch." });
      return;
    }
    next(error);
  };
  router.use(handleParserError);
  return router;
}
