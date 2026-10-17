import { describe, expect, it } from "vitest";
import type { Competition } from "./types";
import { getSchedule } from "./engine";
import { parseArchive } from "./storage";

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
