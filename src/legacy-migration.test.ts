import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { deleteDB, openDB } from "idb";
import { migrateLegacy } from "./legacy-migration";
import { parseArchive } from "./archive";
import type { Competition } from "./types";

const original: Competition = {
  id: "legacy-ranking",
  name: "Old ranking",
  question: "Which film?",
  algorithm: "merge-sort-checks-v1",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-02T00:00:00Z",
  initialOrder: ["second", "first"],
  films: [
    { id: "first", title: "First", year: "1999" },
    { id: "second", title: "Second", source: "manual" },
  ],
  comparisons: [
    {
      id: "current",
      leftId: "second",
      rightId: "first",
      outcome: "tie",
      phase: "draft",
      timestamp: "2026-01-02T00:00:00Z",
    },
  ],
  retractedComparisons: [
    {
      id: "old",
      leftId: "second",
      rightId: "first",
      outcome: "right",
      phase: "draft",
      timestamp: "2026-01-01T00:00:00Z",
      retractedAt: "2026-01-01T00:00:01Z",
    },
  ],
};

async function seedLegacy(competition: Competition) {
  await deleteDB("pairwise");
  const db = await openDB("pairwise", 1, {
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
  });
  const tx = db.transaction(
    ["competitions", "films", "comparisons"],
    "readwrite",
  );
  const { films, comparisons, retractedComparisons, ...metadata } = competition;
  await tx
    .objectStore("competitions")
    .put({
      ...metadata,
      revision: 7,
      hasRetractedComparisons: retractedComparisons !== undefined,
    });
  for (const [order, film] of films.entries())
    await tx
      .objectStore("films")
      .put({ ...film, order, competitionId: competition.id });
  for (const [order, answer] of comparisons.entries())
    await tx
      .objectStore("comparisons")
      .put({ ...answer, order, active: true, competitionId: competition.id });
  for (const [order, answer] of (retractedComparisons ?? []).entries())
    await tx
      .objectStore("comparisons")
      .put({ ...answer, order, active: false, competitionId: competition.id });
  await tx.done;
  db.close();
}

describe("legacy storage migration", () => {
  it("retains exact optional fields and ordered histories after an interrupted copy, then guards old v1 writers", async () => {
    await seedLegacy(original);
    let attempts = 0;
    await expect(
      migrateLegacy(async (rows) => {
        attempts++;
        expect(rows).toEqual([original]);
        throw new DOMException("Storage quota exceeded", "QuotaExceededError");
      }),
    ).rejects.toMatchObject({ name: "QuotaExceededError" });
    const pending = await openDB("pairwise");
    expect(pending.version).toBe(2);
    expect(Array.from(pending.objectStoreNames)).toContain("comparisons");
    pending.close();
    let copied: Competition[] = [];
    await migrateLegacy(async (rows) => {
      attempts++;
      copied = parseArchive({ version: 1, competitions: rows });
    });
    expect(attempts).toBe(2);
    expect(copied).toEqual([original]);
    const completed = await openDB("pairwise");
    expect(completed.version).toBe(3);
    expect(await completed.get("migration", "state")).toBe("complete");
    expect(Array.from(completed.objectStoreNames)).toEqual(["migration"]);
    completed.close();
    await expect(openDB("pairwise", 1)).rejects.toMatchObject({
      name: "VersionError",
    });
    await migrateLegacy(async () => {
      throw new Error("Completed migrations do not copy again");
    });
  });

  it("does not erase malformed source records or mark migration complete", async () => {
    const invalid = structuredClone(original);
    invalid.comparisons[0].leftId = "missing";
    await seedLegacy(invalid);
    await expect(
      migrateLegacy(async () => {
        throw new Error("Should validate first");
      }),
    ).rejects.toThrow();
    const db = await openDB("pairwise");
    expect(db.version).toBe(2);
    expect(await db.count("competitions")).toBe(1);
    db.close();
  });
  it("reports a blocked legacy upgrade without hanging or deleting the source", async () => {
    await seedLegacy(original);
    const oldTab = await openDB("pairwise", 1);
    await expect(
      migrateLegacy(async () => {
        throw new Error("Must not start copying");
      }),
    ).rejects.toThrow(/Close other Pairwise tabs/);
    expect(await oldTab.count("competitions")).toBe(1);
    oldTab.close();
    await migrateLegacy(async (rows) => {
      expect(rows).toEqual([original]);
    });
  });
  it("copies v1 records into RxDB before removing old stores and preserves the complete ranking", async () => {
    await seedLegacy(original);
    // Load the repository only after seeding v1 to exercise startup migration.
    const { readCompetitions } = await import("./storage");
    expect(
      (await readCompetitions()).find(
        (item) => item.competition.id === original.id,
      )?.competition,
    ).toEqual(original);
    const db = await openDB("pairwise");
    expect(db.version).toBe(3);
    expect(await db.get("migration", "state")).toBe("complete");
    db.close();
  });
});
