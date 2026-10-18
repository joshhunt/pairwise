import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { parseArchive } from "./archive";
import {
  competitionKey,
  competitionRecord,
  conflictCopy,
  deletionRecord,
  type SyncDocument,
} from "./sync-protocol";
import { createId } from "./id";
import type { Competition } from "./types";
import {
  createCompetition,
  deleteCompetition,
  getStorageDatabase,
  importCompetitions,
  readCompetitions,
  StorageConflictError,
  subscribeToStorage,
  updateCompetition,
} from "./storage";

function fixture(id: string): Competition {
  return {
    id,
    name: "Favorites",
    question: "Which film do you prefer?",
    algorithm: "merge-sort-checks-v1",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-02T00:00:00Z",
    initialOrder: ["b", "a"],
    films: [
      { id: "a", title: "Film A", year: "1999", director: "Director A" },
      { id: "b", title: "Film B", source: "handwritten" },
    ],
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
        id: "retracted",
        leftId: "b",
        rightId: "a",
        outcome: "left",
        phase: "draft",
        timestamp: "2026-01-01T00:00:00Z",
        retractedAt: "2026-01-01T00:00:01Z",
      },
    ],
  };
}

function state(
  competition: Competition,
  changeId = createId(),
  deleted = false,
): SyncDocument {
  const record = competitionRecord(competition, changeId);
  return deleted
    ? deletionRecord(record, changeId)
    : { ...record, _deleted: false };
}

it("validates the archive and keeps complete ordered histories and optional fields", () => {
  const competition = fixture("archive-behavior");
  expect(parseArchive({ version: 1, competitions: [competition] })).toEqual([
    competition,
  ]);
  const bad = structuredClone(competition);
  bad.comparisons[0].phase = "check";
  expect(() => parseArchive({ version: 1, competitions: [bad] })).toThrow();
});

describe("RxDB competition repository", () => {
  it("roundtrips full documents and protects stale answers and deletes across readers", async () => {
    const initial = fixture("repository-revisions");
    const created = await createCompetition(initial);
    expect(typeof created.revision).toBe("string");
    const oldTab = (await readCompetitions()).find(
      (item) => item.competition.id === initial.id,
    )!;
    const changed = { ...initial, name: "Updated", retractedComparisons: [] };
    const updated = await updateCompetition(changed, created.revision);
    expect(updated.revision).not.toBe(created.revision);
    expect(
      (await readCompetitions()).find(
        (item) => item.competition.id === initial.id,
      ),
    ).toEqual({
      competition: changed,
      revision: updated.revision,
      conflictOf: null,
    });
    await expect(
      updateCompetition(initial, oldTab.revision),
    ).rejects.toBeInstanceOf(StorageConflictError);
    await expect(
      deleteCompetition(initial.id, oldTab.revision),
    ).rejects.toBeInstanceOf(StorageConflictError);
    const noRetractions = { ...changed };
    delete (noRetractions as Partial<Competition>).retractedComparisons;
    const final = await updateCompetition(noRetractions, updated.revision);
    expect(
      (await readCompetitions()).find(
        (item) => item.competition.id === initial.id,
      )?.competition,
    ).toEqual(noRetractions);
    const previousChangeId = (
      await (
        await getStorageDatabase()
      ).competitions.storageInstance.findDocumentsById(
        [competitionKey(initial.id)],
        true,
      )
    )[0].changeId;
    await deleteCompetition(initial.id, final.revision);
    const tombstone = (
      await (
        await getStorageDatabase()
      ).competitions.storageInstance.findDocumentsById(
        [competitionKey(initial.id)],
        true,
      )
    )[0];
    expect(JSON.parse(tombstone.payload)).toEqual({ id: initial.id });
    expect(tombstone.changeId).not.toBe(previousChangeId);
    await expect(
      updateCompetition(initial, final.revision),
    ).rejects.toBeInstanceOf(StorageConflictError);
    expect(
      (await readCompetitions()).some(
        (item) => item.competition.id === initial.id,
      ),
    ).toBe(false);
  });

  it("imports complete validated batches, skips existing documents including tombstones", async () => {
    const first = fixture("import-first");
    const second = fixture("import-second");
    const invalid = fixture("import-invalid");
    invalid.films[0].poster = "javascript:alert(1)";
    await expect(importCompetitions([first, invalid])).rejects.toThrow();
    expect(
      (await readCompetitions()).some(
        (item) => item.competition.id === first.id,
      ),
    ).toBe(false);
    expect(await importCompetitions([first, second])).toEqual({
      added: 2,
      skipped: 0,
    });
    const original = (await readCompetitions()).find(
      (item) => item.competition.id === first.id,
    )!;
    await deleteCompetition(
      second.id,
      (await readCompetitions()).find(
        (item) => item.competition.id === second.id,
      )!.revision,
    );
    expect(
      await importCompetitions([{ ...first, name: "Old export" }, second]),
    ).toEqual({ added: 0, skipped: 2 });
    expect(
      (await readCompetitions()).find(
        (item) => item.competition.id === first.id,
      ),
    ).toEqual(original);
    expect(
      (await readCompetitions()).some(
        (item) => item.competition.id === second.id,
      ),
    ).toBe(false);
  });

  it("notifies subscribers after committed writes", async () => {
    let calls = 0;
    const unsubscribe = subscribeToStorage(() => {
      calls++;
    });
    await createCompetition(fixture("notifications"));
    expect(calls).toBeGreaterThan(0);
    unsubscribe();
  });
});

describe("durable replication conflict copies", () => {
  it("copies the losing full history before resolving and does not duplicate or resurrect a deleted copy", async () => {
    const original = fixture("conflict-original");
    const local = state({ ...original, name: "Local answer" });
    const master = state({ ...original, name: "Remote answer" });
    const { competitions } = await getStorageDatabase();
    const resolved = await competitions.conflictHandler.resolve(
      { newDocumentState: local, realMasterState: master },
      "test",
    );
    expect(resolved).toEqual(master);
    const copy = conflictCopy(local);
    const stored = (await readCompetitions()).find(
      (item) => item.competition.id === JSON.parse(copy.payload).id,
    )!;
    expect(stored.conflictOf).toBe(original.id);
    expect(stored.competition.name).toBe("Local answer (conflict copy)");
    expect(stored.competition.comparisons).toEqual(original.comparisons);
    expect(stored.competition.retractedComparisons).toEqual(
      original.retractedComparisons,
    );
    await competitions.conflictHandler.resolve(
      { newDocumentState: local, realMasterState: master },
      "test",
    );
    expect(
      await competitions.storageInstance.findDocumentsById([copy.id], true),
    ).toHaveLength(1);
    await deleteCompetition(stored.competition.id, stored.revision);
    await competitions.conflictHandler.resolve(
      { newDocumentState: local, realMasterState: master },
      "test",
    );
    expect(
      (await competitions.storageInstance.findDocumentsById([copy.id], true))[0]
        ._deleted,
    ).toBe(true);
  });

  it("preserves remote edits when the local original was deleted, then resolves the original to a tombstone", async () => {
    const original = fixture("delete-vs-edit");
    const local = state(original, createId(), true);
    const master = state({ ...original, name: "Remote new answer" });
    const { competitions } = await getStorageDatabase();
    const resolution = await competitions.conflictHandler.resolve(
      { newDocumentState: local, realMasterState: master },
      "test",
    );
    expect(resolution._deleted).toBe(true);
    const copy = conflictCopy(master);
    const stored = await competitions.findOne(copy.id).exec();
    expect(stored?.get("conflictOf")).toBe(original.id);
    expect(JSON.parse(stored!.get("payload")).name).toBe(
      "Remote new answer (conflict copy)",
    );
  });

  it("copies a local edit before accepting a remote deletion", async () => {
    const original = fixture("edit-vs-delete");
    const local = state({ ...original, name: "Local new answer" });
    const master = deletionRecord(state(original), createId());
    const { competitions } = await getStorageDatabase();
    const resolution = await competitions.conflictHandler.resolve(
      {
        newDocumentState: local,
        realMasterState: master,
      },
      "test",
    );
    expect(resolution).toEqual(master);
    const copy = await competitions.findOne(conflictCopy(local).id).exec();
    expect(JSON.parse(copy!.get("payload")).name).toBe(
      "Local new answer (conflict copy)",
    );
  });

  it("does not resurrect an initial conflict copy deleted on the server; edited copies preserve divergent edits", async () => {
    const original = fixture("conflict-copy-origin");
    const initial = { ...conflictCopy(state(original)), _deleted: false };
    const { competitions } = await getStorageDatabase();
    const tombstone = deletionRecord(initial, createId());
    const resolved = await competitions.conflictHandler.resolve(
      { newDocumentState: initial, realMasterState: tombstone },
      "test",
    );
    expect(resolved).toEqual(tombstone);
    const edited = {
      ...initial,
      changeId: createId(),
      payload: JSON.stringify({
        ...JSON.parse(initial.payload),
        name: "User edit",
      }),
    };
    const remote = {
      ...initial,
      changeId: createId(),
      payload: JSON.stringify({
        ...JSON.parse(initial.payload),
        name: "Different edit",
      }),
    };
    await competitions.conflictHandler.resolve(
      { newDocumentState: edited, realMasterState: remote },
      "test",
    );
    expect(
      await competitions.findOne(conflictCopy(edited).id).exec(),
    ).not.toBeNull();
  });
});
