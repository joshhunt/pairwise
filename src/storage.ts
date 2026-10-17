import type { Competition, Comparison, Film } from "./types";
import { getSchedule } from "./engine";
import {
  openDB,
  type DBSchema,
  type IDBPDatabase,
  type IDBPTransaction,
} from "idb";
import { z } from "zod";

const dateSchema = z
  .string()
  .refine((value) => Number.isFinite(Date.parse(value)), "Invalid date");
const filmSchema = z.object({
  id: z.string().min(1),
  title: z.string().trim().min(1),
  year: z.string().optional(),
  poster: z.string().url().startsWith("https://").optional(),
  director: z.string().optional(),
  source: z.string().optional(),
});
const comparisonSchema = z.object({
  id: z.string().min(1),
  leftId: z.string(),
  rightId: z.string(),
  outcome: z.enum(["left", "right", "tie"]),
  phase: z.enum(["draft", "check", "insert"]),
  timestamp: dateSchema,
});
const competitionSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().trim().min(1),
    question: z.string().trim().min(1),
    createdAt: dateSchema,
    updatedAt: dateSchema,
    algorithm: z.literal("merge-sort-checks-v1"),
    films: z.array(filmSchema).min(2),
    initialOrder: z.array(z.string()),
    initialFilmCount: z.number().int().min(2).optional(),
    comparisons: z.array(comparisonSchema),
    retractedComparisons: z
      .array(comparisonSchema.extend({ retractedAt: dateSchema }))
      .optional(),
  })
  .refine(
    (item) =>
      item.initialFilmCount === undefined ||
      item.initialFilmCount <= item.initialOrder.length,
    { message: "Invalid initial film count", path: ["initialFilmCount"] },
  );
const archiveSchema = z.object({
  version: z.literal(1),
  competitions: z.array(competitionSchema),
});

export function parseArchive(value: unknown): Competition[] {
  const archive = archiveSchema.parse(value);
  const ids = new Set<string>();
  for (const item of archive.competitions) {
    if (ids.has(item.id))
      throw new Error("The export contains duplicate competitions.");
    ids.add(item.id);
    const filmIds = new Set(item.films.map((film) => film.id));
    if (
      filmIds.size !== item.films.length ||
      item.initialOrder.length !== filmIds.size ||
      new Set(item.initialOrder).size !== filmIds.size ||
      item.initialOrder.some((id) => !filmIds.has(id))
    ) {
      throw new Error("The export contains an invalid film order.");
    }
    const comparisonIds = new Set<string>();
    for (const comparison of [
      ...item.comparisons,
      ...(item.retractedComparisons ?? []),
    ]) {
      if (
        comparisonIds.has(comparison.id) ||
        !filmIds.has(comparison.leftId) ||
        !filmIds.has(comparison.rightId) ||
        comparison.leftId === comparison.rightId
      ) {
        throw new Error("The export contains an invalid comparison.");
      }
      comparisonIds.add(comparison.id);
    }
    getSchedule(item);
  }
  return archive.competitions;
}

export interface CompetitionSnapshot {
  competition: Competition;
  revision: number;
}

export class StorageConflictError extends Error {
  constructor() {
    super("This competition changed in another tab. Reload it before saving.");
    this.name = "StorageConflictError";
  }
}

interface CompetitionRow extends Omit<
  Competition,
  "films" | "comparisons" | "retractedComparisons"
> {
  revision: number;
  hasRetractedComparisons: boolean;
}

interface FilmRow extends Film {
  competitionId: string;
  order: number;
}

interface ComparisonRow extends Comparison {
  competitionId: string;
  order: number;
  active: boolean;
  retractedAt?: string;
}

interface PairwiseDB extends DBSchema {
  competitions: { key: string; value: CompetitionRow };
  films: {
    key: [string, string];
    value: FilmRow;
    indexes: { competitionId: string };
  };
  comparisons: {
    key: [string, string];
    value: ComparisonRow;
    indexes: { competitionId: string };
  };
}

function openDatabase(): Promise<IDBPDatabase<PairwiseDB>> {
  // IndexedDB's blocked event must fail the open instead of leaving the UI waiting forever.
  return new Promise((resolve, reject) => {
    let blocked = false;
    void openDB<PairwiseDB>("pairwise", 1, {
      upgrade(db) {
        db.createObjectStore("competitions", { keyPath: "id" });
        const films = db.createObjectStore("films", {
          keyPath: ["competitionId", "id"],
        });
        films.createIndex("competitionId", "competitionId");
        const comparisons = db.createObjectStore("comparisons", {
          keyPath: ["competitionId", "id"],
        });
        comparisons.createIndex("competitionId", "competitionId");
      },
      blocked() {
        blocked = true;
        reject(new Error("Pairwise storage is blocked by another open tab."));
      },
    }).then((db) => {
      if (blocked) db.close();
      else resolve(db);
    }, reject);
  });
}

function competitionRow(
  competition: Competition,
  revision: number,
): CompetitionRow {
  const {
    films: _films,
    comparisons: _comparisons,
    retractedComparisons,
    ...metadata
  } = competition;
  return {
    ...metadata,
    revision,
    hasRetractedComparisons: retractedComparisons !== undefined,
  };
}

function childRows(competition: Competition) {
  const films: FilmRow[] = competition.films.map((film, order) => ({
    ...film,
    competitionId: competition.id,
    order,
  }));
  const comparisons: ComparisonRow[] = [
    ...competition.comparisons.map((answer, order) => ({
      ...answer,
      competitionId: competition.id,
      order,
      active: true,
    })),
    ...(competition.retractedComparisons ?? []).map((answer, order) => ({
      ...answer,
      competitionId: competition.id,
      order,
      active: false,
    })),
  ];
  return { films, comparisons };
}

type WriteTransaction = IDBPTransaction<
  PairwiseDB,
  ("competitions" | "films" | "comparisons")[],
  "readwrite"
>;

async function abortTransaction(tx: WriteTransaction) {
  try {
    tx.abort();
  } catch {
    // A failed request can already have aborted the transaction.
  }
  await tx.done.catch(() => {});
}
function observeWrite<T>(request: Promise<T>): Promise<T> {
  // If a later native write throws synchronously, abort rejects earlier queued requests.
  void request.catch(() => {});
  return request;
}

function queueChildren(tx: WriteTransaction, competition: Competition) {
  const { films, comparisons } = childRows(competition);
  return [
    ...films.map((film) => observeWrite(tx.objectStore("films").put(film))),
    ...comparisons.map((answer) =>
      observeWrite(tx.objectStore("comparisons").put(answer)),
    ),
  ];
}

async function deleteChildren(tx: WriteTransaction, id: string) {
  const [filmKeys, comparisonKeys] = await Promise.all([
    tx.objectStore("films").index("competitionId").getAllKeys(id),
    tx.objectStore("comparisons").index("competitionId").getAllKeys(id),
  ]);
  return [
    ...filmKeys.map((key) => observeWrite(tx.objectStore("films").delete(key))),
    ...comparisonKeys.map((key) =>
      observeWrite(tx.objectStore("comparisons").delete(key)),
    ),
  ];
}

function notifyStorageChanged() {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // A subscriber cannot turn a committed write into a reported failure.
    }
  }
  if (typeof BroadcastChannel !== "undefined") {
    try {
      const channel = new BroadcastChannel("pairwise.storage");
      channel.postMessage(sourceId);
      channel.close();
    } catch {
      // Refresh on focus still discovers commits if broadcast is unavailable.
    }
  }
}

const listeners = new Set<() => void>();
const sourceId = Math.random().toString(36).slice(2);
let subscription: BroadcastChannel | undefined;
export function subscribeToStorage(listener: () => void): () => void {
  listeners.add(listener);
  if (!subscription && typeof BroadcastChannel !== "undefined") {
    try {
      subscription = new BroadcastChannel("pairwise.storage");
      subscription.onmessage = (event) => {
        if (event.data === sourceId) return;
        for (const subscribed of listeners) subscribed();
      };
    } catch {
      // IndexedDB still works when cross-tab channels are blocked; refresh on focus.
      subscription = undefined;
    }
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      subscription?.close();
      subscription = undefined;
    }
  };
}

export async function readCompetitions(): Promise<CompetitionSnapshot[]> {
  const db = await openDatabase();
  try {
    const tx = db.transaction(
      ["competitions", "films", "comparisons"],
      "readonly",
    );
    const [rows, films, comparisons] = await Promise.all([
      tx.objectStore("competitions").getAll(),
      tx.objectStore("films").getAll(),
      tx.objectStore("comparisons").getAll(),
    ]);
    await tx.done;
    const filmsByCompetition = new Map<string, FilmRow[]>();
    const comparisonsByCompetition = new Map<string, ComparisonRow[]>();
    for (const film of films) {
      const group = filmsByCompetition.get(film.competitionId) ?? [];
      group.push(film);
      filmsByCompetition.set(film.competitionId, group);
    }
    for (const answer of comparisons) {
      const group = comparisonsByCompetition.get(answer.competitionId) ?? [];
      group.push(answer);
      comparisonsByCompetition.set(answer.competitionId, group);
    }
    return rows
      .map(({ revision, hasRetractedComparisons, ...metadata }) => {
        const childFilms = filmsByCompetition.get(metadata.id) ?? [];
        const answers = comparisonsByCompetition.get(metadata.id) ?? [];
        const competition: Competition = {
          ...metadata,
          films: childFilms
            .sort((a, b) => a.order - b.order)
            .map(
              ({ competitionId: _competitionId, order: _order, ...film }) =>
                film,
            ),
          comparisons: answers
            .filter((answer) => answer.active)
            .sort((a, b) => a.order - b.order)
            .map(
              ({
                competitionId: _competitionId,
                order: _order,
                active: _active,
                ...answer
              }) => answer,
            ),
          ...(hasRetractedComparisons && {
            retractedComparisons: answers
              .filter((answer) => !answer.active)
              .sort((a, b) => a.order - b.order)
              .map(
                ({
                  competitionId: _competitionId,
                  order: _order,
                  active: _active,
                  ...answer
                }) => answer as Comparison & { retractedAt: string },
              ),
          }),
        };
        return { competition, revision };
      })
      .sort(
        (a, b) =>
          Date.parse(b.competition.createdAt) -
          Date.parse(a.competition.createdAt),
      );
  } finally {
    db.close();
  }
}

export async function createCompetition(
  competition: Competition,
): Promise<CompetitionSnapshot> {
  const validated = parseArchive({
    version: 1,
    competitions: [competition],
  })[0];
  const db = await openDatabase();
  try {
    const tx = db.transaction(
      ["competitions", "films", "comparisons"],
      "readwrite",
    );
    try {
      if (await tx.objectStore("competitions").get(validated.id))
        throw new StorageConflictError();
      await Promise.all([
        observeWrite(
          tx.objectStore("competitions").add(competitionRow(validated, 1)),
        ),
        ...queueChildren(tx, validated),
      ]);
      await tx.done;
    } catch (error) {
      await abortTransaction(tx);
      throw error;
    }
    notifyStorageChanged();
    return { competition: validated, revision: 1 };
  } finally {
    db.close();
  }
}

export async function updateCompetition(
  competition: Competition,
  expectedRevision: number,
): Promise<CompetitionSnapshot> {
  const validated = parseArchive({
    version: 1,
    competitions: [competition],
  })[0];
  const db = await openDatabase();
  try {
    const tx = db.transaction(
      ["competitions", "films", "comparisons"],
      "readwrite",
    );
    const revision = expectedRevision + 1;
    try {
      const previous = await tx.objectStore("competitions").get(validated.id);
      if (!previous || previous.revision !== expectedRevision)
        throw new StorageConflictError();
      const deletions = await deleteChildren(tx, validated.id);
      await Promise.all([
        ...deletions,
        observeWrite(
          tx
            .objectStore("competitions")
            .put(competitionRow(validated, revision)),
        ),
      ]);
      await Promise.all(queueChildren(tx, validated));
      await tx.done;
    } catch (error) {
      await abortTransaction(tx);
      throw error;
    }
    notifyStorageChanged();
    return { competition: validated, revision };
  } finally {
    db.close();
  }
}

export async function deleteCompetition(
  id: string,
  expectedRevision: number,
): Promise<void> {
  const db = await openDatabase();
  try {
    const tx = db.transaction(
      ["competitions", "films", "comparisons"],
      "readwrite",
    );
    try {
      const previous = await tx.objectStore("competitions").get(id);
      if (!previous || previous.revision !== expectedRevision)
        throw new StorageConflictError();
      await Promise.all([
        ...(await deleteChildren(tx, id)),
        observeWrite(tx.objectStore("competitions").delete(id)),
      ]);
      await tx.done;
    } catch (error) {
      await abortTransaction(tx);
      throw error;
    }
    notifyStorageChanged();
  } finally {
    db.close();
  }
}

export async function importCompetitions(
  competitions: Competition[],
): Promise<{ added: number; skipped: number }> {
  const validated = parseArchive({ version: 1, competitions });
  const db = await openDatabase();
  let added = 0;
  try {
    const tx = db.transaction(
      ["competitions", "films", "comparisons"],
      "readwrite",
    );
    try {
      for (const competition of validated) {
        if (await tx.objectStore("competitions").get(competition.id)) continue;
        await Promise.all([
          observeWrite(
            tx.objectStore("competitions").add(competitionRow(competition, 1)),
          ),
          ...queueChildren(tx, competition),
        ]);
        added++;
      }
      await tx.done;
    } catch (error) {
      await abortTransaction(tx);
      throw error;
    }
    if (added) notifyStorageChanged();
    return { added, skipped: validated.length - added };
  } finally {
    db.close();
  }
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
