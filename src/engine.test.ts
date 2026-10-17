import { describe, expect, it } from "vitest";
import { appendFilms, getSchedule, rankFilms } from "./engine";
import type { Competition, Outcome, Pair } from "./types";

function competition(ids: string[]): Competition {
  return {
    id: "test",
    name: "Test",
    question: "Which film?",
    films: ids.map((id) => ({ id, title: id })),
    initialOrder: ids,
    comparisons: [],
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
    algorithm: "merge-sort-checks-v1",
  };
}

function answer(
  state: Competition,
  pair: Pair,
  winner: string | null,
  reverse = false,
): void {
  const leftId = reverse ? pair.secondId : pair.firstId;
  const rightId = reverse ? pair.firstId : pair.secondId;
  const outcome: Outcome =
    winner === null ? "tie" : winner === leftId ? "left" : "right";
  state.comparisons.push({
    id: `comparison-${state.comparisons.length}-${state.retractedComparisons?.length ?? 0}`,
    leftId,
    rightId,
    outcome,
    phase: pair.phase,
    timestamp: "2026-01-01",
  });
}

function play(
  state: Competition,
  preferred: (a: string, b: string) => string | null,
): Pair[] {
  const pairs: Pair[] = [];
  while (true) {
    const { next } = getSchedule(state);
    if (!next) return pairs;
    pairs.push(next);
    answer(
      state,
      next,
      preferred(next.firstId, next.secondId),
      pairs.length % 2 === 0,
    );
  }
}

describe("getSchedule", () => {
  it("replays reversed orientations and produces a sorted draft and exactly n-2 fixed checks", () => {
    const state = competition(["c", "a", "d", "b"]);
    const pairs = play(state, (a, b) => (a < b ? a : b));
    const schedule = getSchedule(state);
    expect(schedule.draftOrder).toEqual(["a", "b", "c", "d"]);
    expect(pairs.filter((pair) => pair.phase === "check")).toEqual([
      { firstId: "a", secondId: "c", phase: "check" },
      { firstId: "b", secondId: "d", phase: "check" },
    ]);
    expect(schedule.draftCount + schedule.checkCount).toBe(
      state.comparisons.length,
    );
    expect(schedule.checkCount).toBe(2);
    expect(schedule.complete).toBe(true);
    expect(schedule.next).toBeNull();
  });

  it("keeps the first merge candidate for ties, even if its stored side is right", () => {
    const state = competition(["b", "a", "c"]);
    const pairs = play(state, () => null);
    expect(getSchedule(state).draftOrder).toEqual(["b", "a", "c"]);
    expect(pairs.at(-1)).toEqual({
      firstId: "b",
      secondId: "c",
      phase: "check",
    });
    expect(getSchedule(state).checkCount).toBe(1);
  });

  it("restores the exact pending comparator after undo", () => {
    const state = competition(["e", "c", "a", "d", "b"]);
    let undonePair: Pair | null = null;
    for (let i = 0; i < 4; i++) {
      const next = getSchedule(state).next!;
      if (i === 3) undonePair = next;
      answer(state, next, next.firstId, i % 2 === 1);
    }
    const expected = getSchedule(state).next;
    const removed = state.comparisons.pop()!;
    expect(getSchedule(state).next).toEqual(undonePair);
    state.comparisons.push(removed);
    expect(getSchedule(state).next).toEqual(expected);
  });

  it("bounds 20 films by 87 questions and checks every draft position two ahead", () => {
    const ids = Array.from(
      { length: 20 },
      (_, i) => `f${String((i * 7) % 20).padStart(2, "0")}`,
    );
    const state = competition(ids);
    const pairs = play(state, (a, b) => (a < b ? a : b));
    const schedule = getSchedule(state);
    expect(schedule.maxQuestions).toBe(87);
    expect(schedule.draftOrder).toEqual([...ids].sort());
    expect(pairs.filter((pair) => pair.phase === "check")).toEqual(
      schedule.draftOrder.slice(0, -2).map((firstId, i) => ({
        firstId,
        secondId: schedule.draftOrder[i + 2],
        phase: "check",
      })),
    );
    expect(schedule.checkCount).toBe(18);
    expect(schedule.draftCount).toBeLessThanOrEqual(69);
    expect(schedule.draftCount + schedule.checkCount).toBe(
      state.comparisons.length,
    );
    expect(state.comparisons.length).toBeLessThanOrEqual(schedule.maxQuestions);
    expect(schedule.complete).toBe(true);
  });

  it("completes immediately for fewer than two films", () => {
    for (const ids of [[], ["only"]]) {
      const schedule = getSchedule(competition(ids));
      expect(schedule.complete).toBe(true);
      expect(schedule.maxQuestions).toBe(0);
      expect(schedule.draftOrder).toEqual(ids);
    }
  });
});

describe("growing a competition", () => {
  it("keeps the original answer prefix and inserts films across multiple batches", () => {
    let state = competition(["d", "b", "f", "a"]);
    play(state, (a, b) => (a < b ? a : b));
    const original = [...state.comparisons];
    const originalOrder = [...state.initialOrder];
    const originalBound = getSchedule(state).maxQuestions;

    state = appendFilms(state, [{ id: "z", title: "Z" }]);
    expect(state.initialFilmCount).toBe(4);
    expect(state.initialOrder.slice(0, 4)).toEqual(originalOrder);
    expect(state.comparisons).toEqual(original);
    expect(getSchedule(state)).toMatchObject({
      complete: false,
      draftCount: original.filter((answer) => answer.phase === "draft").length,
      checkCount: original.filter((answer) => answer.phase === "check").length,
      insertionCount: 0,
      maxQuestions: originalBound + 3,
    });
    expect(getSchedule(state).next?.phase).toBe("insert");
    const firstBatch = play(state, (a, b) => (a < b ? a : b));
    expect(firstBatch.every((pair) => pair.phase === "insert")).toBe(true);
    expect(getSchedule(state).draftOrder).toEqual(["a", "b", "d", "f", "z"]);

    const answeredBeforeSecondBatch = [...state.comparisons];
    state = appendFilms(state, [
      { id: "c", title: "C" },
      { id: "0", title: "Zero" },
    ]);
    expect(state.initialFilmCount).toBe(4);
    expect(state.comparisons).toEqual(answeredBeforeSecondBatch);
    expect(getSchedule(state).maxQuestions).toBe(originalBound + 9);
    play(state, (a, b) => (a < b ? a : b));
    const schedule = getSchedule(state);
    expect(schedule).toMatchObject({
      complete: true,
      draftOrder: ["0", "a", "b", "c", "d", "f", "z"],
      insertionCount: state.comparisons.length - original.length,
    });
    expect(
      schedule.draftCount + schedule.checkCount + schedule.insertionCount,
    ).toBe(state.comparisons.length);
    expect(state.comparisons.length).toBeLessThanOrEqual(schedule.maxQuestions);
    expect(state.comparisons.slice(0, original.length)).toEqual(original);
  });

  it("inserts at both extremes and the middle, keeping established films before ties", () => {
    let state = competition(["h", "d", "b", "f"]);
    const ranking = new Map([
      ["a", 0],
      ["b", 1],
      ["d", 2],
      ["d2", 2],
      ["e", 3],
      ["f", 4],
      ["h", 5],
      ["z", 6],
    ]);
    const preferred = (a: string, b: string) => {
      const difference = ranking.get(a)! - ranking.get(b)!;
      return difference === 0 ? null : difference < 0 ? a : b;
    };
    play(state, preferred);
    state = appendFilms(state, [
      { id: "a", title: "A" },
      { id: "z", title: "Z" },
      { id: "e", title: "E" },
      { id: "d2", title: "Another D" },
    ]);
    const pairs = play(state, preferred);
    expect(pairs.every((pair) => pair.phase === "insert")).toBe(true);
    expect(getSchedule(state).draftOrder).toEqual([
      "a",
      "b",
      "d",
      "d2",
      "e",
      "f",
      "h",
      "z",
    ]);
    expect(state.comparisons.some((answer) => answer.outcome === "tie")).toBe(
      true,
    );
  });

  it("preserves the pending base question and all IDs when films arrive during sorting", () => {
    let state = competition(["e", "c", "a", "d", "b"]);
    const first = getSchedule(state).next!;
    answer(
      state,
      first,
      first.firstId < first.secondId ? first.firstId : first.secondId,
    );
    const pending = getSchedule(state).next;
    const original = [...state.comparisons];
    state = appendFilms(state, [{ id: "f", title: "F" }]);
    state = appendFilms(state, [{ id: "g", title: "G" }]);
    expect(getSchedule(state).next).toEqual(pending);
    expect(getSchedule(state).draftOrder).toEqual(state.initialOrder);
    expect(state.comparisons).toEqual(original);
    play(state, (a, b) => (a < b ? a : b));
    expect(getSchedule(state).draftOrder).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
      "f",
      "g",
    ]);
    expect(state.comparisons.slice(0, original.length)).toEqual(original);
  });

  it("finishes the original checks before asking about newly added films", () => {
    let state = competition(["c", "a", "d", "b"]);
    while (getSchedule(state).next?.phase === "draft") {
      const next = getSchedule(state).next!;
      answer(
        state,
        next,
        next.firstId < next.secondId ? next.firstId : next.secondId,
      );
    }
    const pending = getSchedule(state).next;
    expect(pending?.phase).toBe("check");
    const prefix = [...state.comparisons];
    state = appendFilms(state, [{ id: "e", title: "E" }]);
    expect(getSchedule(state).next).toEqual(pending);
    expect(getSchedule(state).draftOrder).toEqual(["a", "b", "c", "d", "e"]);
    play(state, (a, b) => (a < b ? a : b));
    expect(state.comparisons.slice(0, prefix.length)).toEqual(prefix);
    expect(getSchedule(state).draftOrder).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("queues subsequent batches behind an unfinished insertion and replays undo across the addition boundary", () => {
    let state = competition(["a", "b", "d", "e"]);
    play(state, (a, b) => (a < b ? a : b));
    const original = [...state.comparisons];
    state = appendFilms(state, [{ id: "c", title: "C" }]);
    const firstInsertion = getSchedule(state).next!;
    answer(state, firstInsertion, firstInsertion.firstId);
    const pending = getSchedule(state).next!;
    state = appendFilms(state, [{ id: "f", title: "F" }]);
    expect(getSchedule(state).next).toEqual(pending);
    expect(getSchedule(state).draftOrder).toEqual([
      "a",
      "b",
      "d",
      "e",
      "c",
      "f",
    ]);
    answer(state, pending, pending.secondId);
    const afterPending = getSchedule(state).next;
    const undone = state.comparisons.pop()!;
    state.retractedComparisons = [{ ...undone, retractedAt: "2026-01-02" }];
    expect(getSchedule(state).next).toEqual(pending);
    expect(state.comparisons.slice(0, original.length)).toEqual(original);
    answer(state, pending, pending.secondId);
    expect(getSchedule(state).next).toEqual(afterPending);
    play(state, (a, b) => (a < b ? a : b));
    expect(getSchedule(state).draftOrder).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
      "f",
    ]);
    expect(state.retractedComparisons).toHaveLength(1);

    state.comparisons.splice(original.length);
    expect(getSchedule(state).next).toEqual(firstInsertion);
    expect(getSchedule(state).insertionCount).toBe(0);
    expect(getSchedule(state).draftOrder).toEqual([
      "a",
      "b",
      "d",
      "e",
      "c",
      "f",
    ]);
  });

  it("replays base answers after undo across the first addition boundary", () => {
    let state = competition(["a", "b"]);
    play(state, (a, b) => (a < b ? a : b));
    state = appendFilms(state, [{ id: "c", title: "C" }]);
    const insertion = getSchedule(state).next;
    const undone = state.comparisons.pop()!;
    state.retractedComparisons = [{ ...undone, retractedAt: "2026-01-02" }];
    expect(getSchedule(state).next).toEqual({
      firstId: "a",
      secondId: "b",
      phase: "draft",
    });
    expect(getSchedule(state).draftOrder).toEqual(["a", "b", "c"]);
    answer(state, getSchedule(state).next!, "a");
    expect(getSchedule(state).next).toEqual(insertion);
    play(state, (a, b) => (a < b ? a : b));
    expect(getSchedule(state)).toMatchObject({
      complete: true,
      draftOrder: ["a", "b", "c"],
      draftCount: 1,
      insertionCount: 1,
    });
    expect(state.retractedComparisons?.[0].id).toBe(undone.id);
  });

  it("skips duplicate IDs and title/year pairs without changing old film snapshots", () => {
    const original = competition(["a", "b"]);
    original.films[0] = {
      id: "a",
      title: "Original",
      year: "2025",
      poster: "https://example.com/old",
    };
    const same = appendFilms(original, [
      { id: "a", title: "Replacement" },
      { id: "different", title: " original ", year: "2025" },
    ]);
    expect(same).toBe(original);
    const updated = appendFilms(original, [
      { id: "c", title: "New", year: "2026" },
      { id: "d", title: " NEW ", year: "2026" },
      { id: "c", title: "Other" },
      { id: "e", title: "New", year: "2027" },
    ]);
    expect(updated.films).toEqual([
      ...original.films,
      { id: "c", title: "New", year: "2026" },
      { id: "e", title: "New", year: "2027" },
    ]);
    expect(updated.initialOrder).toEqual(["a", "b", "c", "e"]);
    expect(updated.initialFilmCount).toBe(2);
    expect(updated.updatedAt).toBe(original.updatedAt);
  });
});

describe("rankFilms", () => {
  it("keeps undefeated scores finite and counts repeated check answers", () => {
    const state = competition(["a", "b", "c"]);
    answer(state, { firstId: "a", secondId: "b", phase: "draft" }, "a");
    answer(state, { firstId: "a", secondId: "c", phase: "draft" }, "a");
    const before = rankFilms(state);
    expect(before.map((row) => row.film.id)).toEqual(["a", "b", "c"]);
    expect(
      before.every((row) => Number.isFinite(row.score) && row.score > 0),
    ).toBe(true);
    expect(before[0].relativeScore).toBeCloseTo(100);
    answer(state, { firstId: "a", secondId: "b", phase: "check" }, "a");
    const after = rankFilms(state);
    expect(after[0].score).toBeGreaterThan(before[0].score);
    expect(after.find((row) => row.film.id === "b")!.score).toBeLessThan(
      before[1].score,
    );
  });

  it("fits added films from their actual insertion outcomes alongside old answers", () => {
    let state = competition(["a", "b"]);
    play(state, (a, b) => (a < b ? a : b));
    state = appendFilms(state, [{ id: "z", title: "Z" }]);
    play(state, (a, b) => (a === "z" ? a : b === "z" ? b : a));
    expect(getSchedule(state).complete).toBe(true);
    expect(rankFilms(state).map(({ film }) => film.id)).toEqual([
      "z",
      "a",
      "b",
    ]);
  });

  it("pulls strengths closer together when a win is followed by a tie", () => {
    const state = competition(["a", "b"]);
    const pair: Pair = { firstId: "a", secondId: "b", phase: "draft" };
    answer(state, pair, "a");
    const before = rankFilms(state);
    const beforeProbability =
      before[0].score / (before[0].score + before[1].score);
    answer(state, { ...pair, phase: "check" }, null, true);
    const after = rankFilms(state);
    const afterProbability = after[0].score / (after[0].score + after[1].score);
    expect(after.map((row) => row.film.id)).toEqual(["a", "b"]);
    expect(afterProbability).toBeGreaterThan(0.5);
    expect(afterProbability).toBeLessThan(beforeProbability);
    expect(after[0].score * after[1].score).toBeCloseTo(1, 8);
  });

  it("fits the same strengths when history is reordered and pair orientations are flipped", () => {
    const state = competition(["a", "b", "c"]);
    answer(state, { firstId: "a", secondId: "b", phase: "draft" }, "a");
    answer(state, { firstId: "b", secondId: "c", phase: "draft" }, null);
    answer(state, { firstId: "c", secondId: "a", phase: "check" }, "c");
    const expected = rankFilms(state);
    const reordered = competition(["a", "b", "c"]);
    reordered.comparisons = [...state.comparisons].reverse().map((entry) => ({
      ...entry,
      leftId: entry.rightId,
      rightId: entry.leftId,
      outcome:
        entry.outcome === "left"
          ? "right"
          : entry.outcome === "right"
            ? "left"
            : "tie",
    }));
    const actual = rankFilms(reordered);
    expect(actual.map((row) => row.film.id)).toEqual(
      expected.map((row) => row.film.id),
    );
    for (let i = 0; i < actual.length; i++) {
      expect(actual[i].score).toBeCloseTo(expected[i].score, 10);
      expect(actual[i].relativeScore).toBeCloseTo(
        expected[i].relativeScore,
        10,
      );
    }
  });

  it("marks exactly directed-cycle participants, and separately marks tie participants", () => {
    const state = competition(["a", "b", "c", "d", "e", "f", "g"]);
    for (const [firstId, secondId] of [
      ["a", "b"],
      ["b", "c"],
      ["c", "a"],
      ["c", "d"],
      ["d", "e"],
    ]) {
      answer(state, { firstId, secondId, phase: "draft" }, firstId);
    }
    answer(state, { firstId: "f", secondId: "g", phase: "check" }, null, true);
    const byId = new Map(rankFilms(state).map((row) => [row.film.id, row]));
    for (const id of ["a", "b", "c"]) expect(byId.get(id)?.cyclic).toBe(true);
    for (const id of ["d", "e", "f", "g"])
      expect(byId.get(id)?.cyclic).toBe(false);
    for (const id of ["f", "g"]) {
      expect(byId.get(id)?.tied).toBe(true);
      expect(byId.get(id)?.close).toBe(true);
    }
    for (const id of ["a", "b", "c", "d", "e"])
      expect(byId.get(id)?.tied).toBe(false);
  });
});
