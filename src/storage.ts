import {
  createRxDatabase,
  type RxCollection,
  type RxDatabase,
  type RxJsonSchema,
} from "rxdb";
import { getRxStorageDexie } from "rxdb/plugins/storage-dexie";
import { sha256 } from "js-sha256";
import { parseArchive } from "./archive";
import { createId } from "./id";
import { migrateLegacy } from "./legacy-migration";
import {
  competitionKey,
  competitionRecord,
  conflictCopy,
  deletionRecord,
  equalSyncContent,
  isInitialConflictCopy,
  parseSyncDocument,
  type CompetitionRecord,
  type SyncDocument,
} from "./sync-protocol";
import type { Competition, Film } from "./types";

export interface CompetitionSnapshot {
  competition: Competition;
  revision: string;
  conflictOf: string | null;
}

export class StorageConflictError extends Error {
  constructor() {
    super("This competition changed in another tab. Reload it before saving.");
    this.name = "StorageConflictError";
  }
}
function isRevisionConflict(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === "object" &&
    (("status" in error && error.status === 409) ||
      ("code" in error &&
        (error.code === "CONFLICT" || error.code === "DOC11")))
  );
}

const schema: RxJsonSchema<CompetitionRecord> = {
  title: "competition sync record",
  version: 0,
  primaryKey: "id",
  type: "object",
  properties: {
    id: { type: "string", maxLength: 64 },
    payload: { type: "string" },
    changeId: { type: "string" },
    conflictOf: { type: ["string", "null"] },
  },
  required: ["id", "payload", "changeId", "conflictOf"],
  // Deterministic conflict copies and other tombstones must remain locally
  // discoverable, even long after they have been acknowledged by the server.
};

type Competitions = RxCollection<CompetitionRecord>;
type PairwiseDatabase = RxDatabase<{ competitions: Competitions }>;
let databasePromise: Promise<PairwiseDatabase> | undefined;
const listeners = new Set<() => void>();

function notifyStorageChanged() {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      /* A subscriber cannot invalidate a committed write. */
    }
  }
}

async function existingRecords(collection: Competitions, ids: string[]) {
  if (!ids.length) return [];
  return collection.storageInstance.findDocumentsById(ids, true);
}

async function insertMissing(
  collection: Competitions,
  competitions: Competition[],
) {
  const existing = new Set(
    (
      await existingRecords(
        collection,
        competitions.map((item) => competitionKey(item.id)),
      )
    ).map((doc) => doc.id),
  );
  const missing = competitions.filter(
    (item) => !existing.has(competitionKey(item.id)),
  );
  if (missing.length) {
    const result = await collection.bulkInsert(
      missing.map((item) => competitionRecord(item, createId())),
    );
    // A racing tab can win a duplicate insert. Any other per-row failure must
    // surface, rather than reporting a partially completed import as successful.
    const failures = result.error.filter((error) => error.status !== 409);
    if (failures.length) throw failures[0];
    return result.success.length;
  }
  return 0;
}

async function openStorage(): Promise<PairwiseDatabase> {
  let db: PairwiseDatabase | undefined;
  try {
    db = await createRxDatabase<{ competitions: Competitions }>({
      name: "pairwise-sync",
      storage: getRxStorageDexie(),
      multiInstance: true,
      hashFunction: async (input) => {
        if (typeof input === "string") return sha256(input);
        if (input instanceof Blob)
          return sha256(new Uint8Array(await input.arrayBuffer()));
        return sha256(new Uint8Array(input));
      },
      cleanupPolicy: { minimumDeletedTime: Number.POSITIVE_INFINITY },
    });
    const { competitions } = await db.addCollections({
      competitions: {
        schema,
        conflictHandler: {
          isEqual: (a, b) =>
            equalSyncContent(a as SyncDocument, b as SyncDocument),
          async resolve({ realMasterState, newDocumentState }) {
            const master = parseSyncDocument(realMasterState);
            const local = parseSyncDocument(newDocumentState);
            if (
              equalSyncContent(master, local) ||
              (master._deleted === local._deleted &&
                master.payload === local.payload)
            )
              return master;
            // Only an unmodified, active deterministic copy is replaying the
            // initial insertion; a deleted or edited copy is a real user change.
            if (isInitialConflictCopy(local) && !local._deleted) return master;
            const losing = local._deleted && !master._deleted ? master : local;
            if (!losing._deleted) {
              const copy = conflictCopy(losing);
              if (!(await existingRecords(competitions, [copy.id])).length) {
                try {
                  await competitions.insert(copy);
                } catch (error) {
                  if (!(await existingRecords(competitions, [copy.id])).length)
                    throw error;
                }
              }
            }
            return local._deleted && !master._deleted ? local : master;
          },
        },
      },
    });
    await migrateLegacy(async (rows) => {
      await insertMissing(competitions, rows);
    });
    competitions.$.subscribe(() => notifyStorageChanged());
    return db;
  } catch (error) {
    await db?.close();
    throw error;
  }
}

export function getStorageDatabase(): Promise<PairwiseDatabase> {
  if (!databasePromise) {
    databasePromise = openStorage().catch((error) => {
      databasePromise = undefined;
      throw error;
    });
  }
  return databasePromise;
}

export function subscribeToStorage(listener: () => void): () => void {
  listeners.add(listener);
  void getStorageDatabase().catch(() => listener());
  return () => {
    listeners.delete(listener);
  };
}

export async function readCompetitions(): Promise<CompetitionSnapshot[]> {
  const db = await getStorageDatabase();
  const docs = await db.competitions.find().exec();
  return docs
    .map((doc) => {
      const record = doc.toJSON();
      return {
        competition: JSON.parse(record.payload) as Competition,
        revision: doc.revision,
        conflictOf: record.conflictOf,
      };
    })
    .sort(
      (a, b) =>
        Date.parse(b.competition.createdAt) -
        Date.parse(a.competition.createdAt),
    );
}

export async function createCompetition(
  competition: Competition,
): Promise<CompetitionSnapshot> {
  const validated = parseArchive({
    version: 1,
    competitions: [competition],
  })[0];
  const db = await getStorageDatabase();
  if (
    (await existingRecords(db.competitions, [competitionKey(validated.id)]))
      .length
  )
    throw new StorageConflictError();
  try {
    const doc = await db.competitions.insert(
      competitionRecord(validated, createId()),
    );
    return { competition: validated, revision: doc.revision, conflictOf: null };
  } catch (error) {
    if (isRevisionConflict(error)) throw new StorageConflictError();
    throw error;
  }
}

export async function updateCompetition(
  competition: Competition,
  expectedRevision: string,
): Promise<CompetitionSnapshot> {
  const validated = parseArchive({
    version: 1,
    competitions: [competition],
  })[0];
  const db = await getStorageDatabase();
  const doc = await db.competitions
    .findOne(competitionKey(validated.id))
    .exec();
  if (!doc || doc.revision !== expectedRevision)
    throw new StorageConflictError();
  try {
    const updated = await doc.patch({
      ...competitionRecord(validated, createId(), doc.get("conflictOf")),
    });
    return {
      competition: validated,
      revision: updated.revision,
      conflictOf: updated.get("conflictOf"),
    };
  } catch (error) {
    if (isRevisionConflict(error)) throw new StorageConflictError();
    throw error;
  }
}

export async function deleteCompetition(
  id: string,
  expectedRevision: string,
): Promise<void> {
  const db = await getStorageDatabase();
  const doc = await db.competitions.findOne(competitionKey(id)).exec();
  if (!doc || doc.revision !== expectedRevision)
    throw new StorageConflictError();
  try {
    await doc.incrementalModify(async (current) => {
      // Incremental writes retry storage conflicts. Re-read the durable
      // revision on *each* attempt so retry never applies a stale delete.
      const persisted = (
        await existingRecords(db.competitions, [competitionKey(id)])
      )[0];
      if (!persisted || persisted._rev !== expectedRevision || current._deleted)
        throw new StorageConflictError();
      return deletionRecord(current, createId());
    });
  } catch (error) {
    if (isRevisionConflict(error)) throw new StorageConflictError();
    throw error;
  }
}

export async function importCompetitions(
  competitions: Competition[],
): Promise<{ added: number; skipped: number }> {
  const validated = parseArchive({ version: 1, competitions });
  const db = await getStorageDatabase();
  const added = await insertMissing(db.competitions, validated);
  return { added, skipped: validated.length - added };
}

export function downloadArchive(
  competitions: Competition[],
  filename = "pairwise-backup.json",
) {
  downloadText(
    JSON.stringify(
      { version: 1, exportedAt: new Date().toISOString(), competitions },
      null,
      2,
    ),
    filename,
  );
}

export function downloadText(content: string, filename: string) {
  const url = URL.createObjectURL(
    new Blob([content], { type: "application/json" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function shuffledIds(films: Film[]): string[] {
  const ids = films.map((film) => film.id);
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  return ids;
}
