import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deleteDB, openDB } from "idb";
import type { Competition } from "./types";
import { getSchedule } from "./engine";
import {
  createCompetition,
  deleteCompetition,
  importCompetitions,
  parseArchive,
  readCompetitions,
  StorageConflictError,
  subscribeToStorage,
  updateCompetition,
} from "./storage";

function fixture(): Competition {
  return {
    id: "competition",
    name: "Favorites",
    question: "Which film do you prefer?",
    films: [
      { id: "a", title: "Film A", year: "2000" },
      { id: "b", title: "Film B", year: "2001" },
    ],
    initialOrder: ["a", "b"],
    algorithm: "merge-sort-checks-v1",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    comparisons: [
      {
        id: "answer",
        leftId: "b",
        rightId: "a",
        outcome: "tie",
        phase: "draft",
        timestamp: "2026-01-01T00:00:01Z",
      },
    ],
    retractedComparisons: [
      {
        id: "misclick",
        leftId: "a",
        rightId: "b",
        outcome: "left",
        phase: "draft",
        timestamp: "2026-01-01T00:00:00Z",
        retractedAt: "2026-01-01T00:00:01Z",
      },
    ],
  };
}

describe("competition archives", () => {
  it("preserves oriented answers and retracted answers across export/import without replaying retractions", () => {
    const competition = fixture();
    const restored = parseArchive(
      JSON.parse(JSON.stringify({ version: 1, competitions: [competition] })),
    )[0];
    expect(restored).toEqual(competition);
    expect(getSchedule(restored)).toMatchObject({
      complete: true,
      draftCount: 1,
      checkCount: 0,
    });
  });

  it("rejects histories that cannot be replayed against their declared initial order", () => {
    const competition = fixture();
    competition.comparisons[0].phase = "check";
    expect(() =>
      parseArchive({ version: 1, competitions: [competition] }),
    ).toThrow();
  });

  it("rejects unknown film references, duplicate answer IDs, and unsafe artwork URLs", () => {
    const unknownFilm = fixture();
    unknownFilm.comparisons[0].leftId = "missing";
    expect(() =>
      parseArchive({ version: 1, competitions: [unknownFilm] }),
    ).toThrow();
    const duplicate = fixture();
    duplicate.retractedComparisons![0].id = "answer";
    expect(() =>
      parseArchive({ version: 1, competitions: [duplicate] }),
    ).toThrow();
    const unsafe = fixture();
    unsafe.films[0].poster = "javascript:alert(1)";
    expect(() =>
      parseArchive({ version: 1, competitions: [unsafe] }),
    ).toThrow();
  });
});

beforeEach(async () => {
  await deleteDB("pairwise");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function richFixture(id = "competition"): Competition {
  const competition = fixture();
  competition.id = id;
  competition.films = [
    { id: "b", title: "Film B", director: "Director B" },
    { id: "c", title: "Film C", source: "handwritten" },
    { id: "a", title: "Film A", year: "1999" },
  ];
  competition.initialOrder = ["c", "a", "b"];
  competition.comparisons = [];
  competition.retractedComparisons = [
    {
      id: "old-2",
      leftId: "c",
      rightId: "a",
      outcome: "right",
      phase: "draft",
      timestamp: "2026-01-01T00:00:01Z",
      retractedAt: "2026-01-01T00:00:03Z",
    },
    {
      id: "old-1",
      leftId: "b",
      rightId: "a",
      outcome: "tie",
      phase: "draft",
      timestamp: "2026-01-01T00:00:00Z",
      retractedAt: "2026-01-01T00:00:02Z",
    },
  ];
  while (getSchedule(competition).next) {
    const next = getSchedule(competition).next!;
    competition.comparisons.push({
      id: `answer-${competition.comparisons.length}`,
      leftId: next.firstId,
      rightId: next.secondId,
      outcome: "left",
      phase: next.phase,
      timestamp: "2026-01-01T00:00:04Z",
    });
  }
  return competition;
}

describe("IndexedDB competition repository", () => {
  it("roundtrips exact active/retracted histories and independent film order in newest-first listing", async () => {
    const older = richFixture("older");
    const newer = richFixture("newer");
    newer.createdAt = "2026-02-01T00:00:00Z";
    await createCompetition(older);
    await createCompetition(newer);
    expect(await readCompetitions()).toEqual([
      { competition: newer, revision: 1 },
      { competition: older, revision: 1 },
    ]);
    const changed = { ...older, retractedComparisons: [] };
    expect(await updateCompetition(changed, 1)).toEqual({
      competition: changed,
      revision: 2,
    });
    expect(
      (await readCompetitions()).find(
        ({ competition }) => competition.id === "older",
      ),
    ).toEqual({
      competition: changed,
      revision: 2,
    });
    const absent: Competition = { ...changed };
    delete absent.retractedComparisons;
    await updateCompetition(absent, 2);
    expect(
      (await readCompetitions()).find(
        ({ competition }) => competition.id === "older",
      )?.competition,
    ).toEqual(absent);
  });

  it("stores normalized rows with competition-scoped film and answer identifiers", async () => {
    const first = richFixture("first");
    const second = richFixture("second");
    second.films[2].title = "A different snapshot of Film A";
    await importCompetitions([first, second]);
    expect(
      (await readCompetitions()).find(
        ({ competition }) => competition.id === "second",
      )?.competition,
    ).toEqual(second);
    const db = await openDB("pairwise", 1);
    try {
      expect(Array.from(db.objectStoreNames)).toEqual([
        "comparisons",
        "competitions",
        "films",
      ]);
      const tx = db.transaction(["competitions", "films", "comparisons"]);
      const [parents, films, answers] = await Promise.all([
        tx.objectStore("competitions").getAll(),
        tx.objectStore("films").getAll(),
        tx.objectStore("comparisons").getAll(),
      ]);
      await tx.done;
      expect(parents).toHaveLength(2);
      expect(parents[0]).not.toHaveProperty("films");
      expect(parents[0]).not.toHaveProperty("comparisons");
      expect(
        films.filter((row) => row.id === "a").map((row) => row.competitionId),
      ).toEqual(["first", "second"]);
      expect(
        answers
          .filter((row) => row.id === "answer-0")
          .map((row) => row.competitionId),
      ).toEqual(["first", "second"]);
      expect(
        films.find((row) => row.competitionId === "first" && row.id === "a"),
      ).toMatchObject({ order: 2, year: "1999" });
      expect(
        answers.find(
          (row) => row.competitionId === "first" && row.id === "old-2",
        ),
      ).toMatchObject({
        active: false,
        order: 0,
        retractedAt: "2026-01-01T00:00:03Z",
      });
    } finally {
      db.close();
    }
  });

  it("keeps committed competitions usable when the browser blocks cross-tab channels", async () => {
    vi.stubGlobal(
      "BroadcastChannel",
      class {
        constructor() {
          throw new DOMException("Channels unavailable", "SecurityError");
        }
      },
    );
    const unsubscribe = subscribeToStorage(() => {});
    try {
      const initial = fixture();
      await createCompetition(initial);
      const changed = { ...initial, name: "Saved without a channel" };
      await updateCompetition(changed, 1);
      expect(await readCompetitions()).toEqual([
        { competition: changed, revision: 2 },
      ]);
    } finally {
      unsubscribe();
    }
  });

  it("rejects stale updates/deletes, including missing targets, without losing committed changes", async () => {
    const initial = richFixture();
    await createCompetition(initial);
    const newer = { ...initial, name: "Renamed elsewhere" };
    await updateCompetition(newer, 1);
    await expect(
      updateCompetition({ ...initial, name: "Stale answer" }, 1),
    ).rejects.toBeInstanceOf(StorageConflictError);
    await expect(deleteCompetition(initial.id, 1)).rejects.toBeInstanceOf(
      StorageConflictError,
    );
    await expect(
      updateCompetition({ ...initial, id: "missing" }, 1),
    ).rejects.toBeInstanceOf(StorageConflictError);
    await expect(deleteCompetition("missing", 1)).rejects.toBeInstanceOf(
      StorageConflictError,
    );
    expect(await readCompetitions()).toEqual([
      { competition: newer, revision: 2 },
    ]);
  });

  it("rolls back an update when a child write fails after deleting old rows", async () => {
    const initial = richFixture();
    await createCompetition(initial);
    const put = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
      this: IDBObjectStore,
      ...args
    ) {
      if (
        this.name === "films" &&
        args[0] &&
        typeof args[0] === "object" &&
        "title" in args[0] &&
        args[0].title === "Broken"
      ) {
        throw new DOMException("Storage quota exceeded", "QuotaExceededError");
      }
      return put.apply(this, args);
    });
    const updated = {
      ...initial,
      films: initial.films.map((film) =>
        film.id === "a" ? { ...film, title: "Broken" } : film,
      ),
    };
    await expect(updateCompetition(updated, 1)).rejects.toMatchObject({
      name: "QuotaExceededError",
    });
    expect(await readCompetitions()).toEqual([
      { competition: initial, revision: 1 },
    ]);
  });

  it("deletes only the selected competition and its children", async () => {
    const first = richFixture("first");
    const second = richFixture("second");
    await importCompetitions([first, second]);
    await deleteCompetition("first", 1);
    expect(await readCompetitions()).toEqual([
      { competition: second, revision: 1 },
    ]);
    const db = await openDB("pairwise", 1);
    try {
      const tx = db.transaction(["films", "comparisons"]);
      const [films, answers] = await Promise.all([
        tx.objectStore("films").getAll(),
        tx.objectStore("comparisons").getAll(),
      ]);
      await tx.done;
      expect(films.every((row) => row.competitionId === "second")).toBe(true);
      expect(answers.every((row) => row.competitionId === "second")).toBe(true);
    } finally {
      db.close();
    }
  });

  it("imports only missing IDs without replacing existing answers or revision", async () => {
    const first = richFixture("first");
    const second = richFixture("second");
    await createCompetition(first);
    const changed = { ...first, name: "Local edits" };
    await updateCompetition(changed, 1);
    expect(
      await importCompetitions([{ ...first, name: "Old export" }, second]),
    ).toEqual({ added: 1, skipped: 1 });
    expect(await readCompetitions()).toEqual([
      { competition: changed, revision: 2 },
      { competition: second, revision: 1 },
    ]);
  });

  it("aborts an entire multi-ID import on a child write failure", async () => {
    const first = richFixture("first");
    const second = richFixture("second");
    const put = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
      this: IDBObjectStore,
      ...args
    ) {
      if (
        this.name === "films" &&
        args[0] &&
        typeof args[0] === "object" &&
        "competitionId" in args[0] &&
        args[0].competitionId === "second"
      ) {
        throw new DOMException("Storage quota exceeded", "QuotaExceededError");
      }
      return put.apply(this, args);
    });
    await expect(importCompetitions([first, second])).rejects.toMatchObject({
      name: "QuotaExceededError",
    });
    expect(await readCompetitions()).toEqual([]);
  });
});
