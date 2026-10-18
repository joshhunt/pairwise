import { openDB, type IDBPDatabase } from "idb";
import { parseArchive } from "./archive";
import type { Competition, Comparison, Film } from "./types";

interface OldCompetition extends Omit<
  Competition,
  "films" | "comparisons" | "retractedComparisons"
> {
  revision: number;
  hasRetractedComparisons: boolean;
}
interface OldFilm extends Film {
  competitionId: string;
  order: number;
}
interface OldComparison extends Comparison {
  competitionId: string;
  order: number;
  active: boolean;
  retractedAt?: string;
}

// Version 2 closes v1 writers BEFORE any snapshot is taken. Version 3 removes
// the old rows only after their complete, validated import has committed.
async function openLegacy(version?: number): Promise<IDBPDatabase> {
  return new Promise((resolve, reject) => {
    let blocked = false;
    void openDB("pairwise", version, {
      upgrade(db, oldVersion, _newVersion, transaction) {
        if (oldVersion < 2 && version === 2) {
          if (!db.objectStoreNames.contains("migration"))
            db.createObjectStore("migration");
        }
        if (oldVersion < 3 && version === 3) {
          for (const store of ["competitions", "films", "comparisons"]) {
            if (db.objectStoreNames.contains(store))
              db.deleteObjectStore(store);
          }
          if (!db.objectStoreNames.contains("migration"))
            db.createObjectStore("migration");
          transaction.objectStore("migration").put("complete", "state");
        }
      },
      blocked() {
        blocked = true;
        reject(
          new Error(
            "Close other Pairwise tabs to finish the storage upgrade, then reload.",
          ),
        );
      },
    }).then((db) => {
      if (blocked) db.close();
      else resolve(db);
    }, reject);
  });
}

function reconstruct(
  rows: OldCompetition[],
  films: OldFilm[],
  comparisons: OldComparison[],
): Competition[] {
  const competitions = rows.map(
    ({ revision: _revision, hasRetractedComparisons, ...metadata }) => {
      const orderedFilms = films
        .filter((film) => film.competitionId === metadata.id)
        .sort((a, b) => a.order - b.order)
        .map(
          ({ competitionId: _competitionId, order: _order, ...film }) => film,
        );
      const answers = comparisons.filter(
        (answer) => answer.competitionId === metadata.id,
      );
      const unpack = (active: boolean) =>
        answers
          .filter((answer) => answer.active === active)
          .sort((a, b) => a.order - b.order)
          .map(
            ({
              competitionId: _competitionId,
              order: _order,
              active: _active,
              ...answer
            }) => answer,
          );
      return {
        ...metadata,
        films: orderedFilms,
        comparisons: unpack(true),
        ...(hasRetractedComparisons && { retractedComparisons: unpack(false) }),
      } as Competition;
    },
  );
  if (
    films.some((film) => !rows.some((row) => row.id === film.competitionId)) ||
    comparisons.some(
      (answer) => !rows.some((row) => row.id === answer.competitionId),
    )
  ) {
    throw new Error(
      "Legacy storage contains orphaned ranking data. Nothing was deleted.",
    );
  }
  return parseArchive({ version: 1, competitions });
}

async function upgradeOrCompleted(
  version: 2 | 3,
): Promise<IDBPDatabase | undefined> {
  try {
    return await openLegacy(version);
  } catch (error) {
    // Another tab may commit version 3 between our initial version check
    // and the upgrade request. That is success, not a lost migration.
    if (error instanceof DOMException && error.name === "VersionError") {
      const latest = await openLegacy();
      try {
        if (latest.version >= 3) {
          if ((await latest.get("migration", "state")) !== "complete")
            throw new Error(
              "Legacy migration marker is missing. Nothing was deleted.",
            );
          return undefined;
        }
      } finally {
        latest.close();
      }
    }
    throw error;
  }
}

export async function migrateLegacy(
  importRows: (rows: Competition[]) => Promise<void>,
): Promise<void> {
  let db = await openLegacy();
  try {
    if (db.version >= 3) {
      if ((await db.get("migration", "state")) !== "complete")
        throw new Error(
          "Legacy migration marker is missing. Nothing was deleted.",
        );
      return;
    }
  } finally {
    db.close();
  }
  const guarded = await upgradeOrCompleted(2);
  if (!guarded) return;
  db = guarded;
  try {
    if (!db.objectStoreNames.contains("competitions")) {
      await importRows([]);
    } else {
      const tx = db.transaction(
        ["competitions", "films", "comparisons"],
        "readonly",
      );
      const [rows, films, comparisons] = await Promise.all([
        tx.objectStore("competitions").getAll() as Promise<OldCompetition[]>,
        tx.objectStore("films").getAll() as Promise<OldFilm[]>,
        tx.objectStore("comparisons").getAll() as Promise<OldComparison[]>,
      ]);
      await tx.done;
      await importRows(reconstruct(rows, films, comparisons));
    }
  } finally {
    db.close();
  }
  const completed = await upgradeOrCompleted(3);
  completed?.close();
}
