import { describe, expect, it } from "vitest";
import { replayComparisons } from "./replay";
import type { Comparison, Competition, Outcome, Phase } from "./types";

function competition(ids: string[]): Competition {
  return {
    id: "competition",
    name: "Cinema",
    question: "Which film?",
    films: ids.map((id) => ({ id, title: id, director: `Director ${id}` })),
    initialOrder: ids,
    comparisons: [],
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
    algorithm: "merge-sort-checks-v1",
  };
}

function comparison(
  leftId: string,
  rightId: string,
  outcome: Outcome,
  phase: Phase = "draft",
  timestamp = "2026-01-01",
): Comparison {
  return {
    id: `${leftId}-${rightId}-${phase}`,
    leftId,
    rightId,
    outcome,
    phase,
    timestamp,
  };
}

function byId(state: Competition, algorithm: "elo" | "trueskill") {
  return Object.fromEntries(
    replayComparisons(state, algorithm).map(({ film, ...rating }) => [
      film.id,
      rating,
    ]),
  );
}

describe("replayComparisons", () => {
  it("updates both players simultaneously for wins, reversed sides, and draws", () => {
    const state = competition(["a", "b"]);
    state.comparisons.push(comparison("a", "b", "left"));
    const first = byId(state, "elo");
    expect(first.a.score).toBe(1516);
    expect(first.b.score).toBe(1484);
    expect(first.a.score + first.b.score).toBe(3000);

    const reversed = competition(["a", "b"]);
    reversed.comparisons.push(comparison("b", "a", "right"));
    expect(byId(reversed, "elo")).toEqual(first);

    state.comparisons.push(comparison("b", "a", "tie", "check"));
    const afterDraw = byId(state, "elo");
    expect(afterDraw.a.score).toBeCloseTo(1514.5305, 3);
    expect(afterDraw.b.score).toBeCloseTo(1485.4695, 3);
    expect(afterDraw.a.score + afterDraw.b.score).toBe(3000);
  });

  it("uses comparison array order even if timestamps run backward", () => {
    const state = competition(["a", "b", "c"]);
    state.comparisons.push(
      comparison("a", "b", "left", "draft", "2026-02-01"),
      comparison("b", "c", "left", "check", "2026-01-01"),
    );
    const ordered = byId(state, "elo");
    expect(ordered.a.score).toBe(1516);
    expect(ordered.b.score).toBeCloseTo(1500.7363, 3);
    expect(ordered.c.score).toBeCloseTo(1483.2637, 3);
    expect(ordered.a.score + ordered.b.score + ordered.c.score).toBe(4500);

    const opposite = competition(["a", "b", "c"]);
    opposite.comparisons.push(...[...state.comparisons].reverse());
    const reversedRatings = byId(opposite, "elo");
    expect(reversedRatings.a.score).toBeGreaterThan(1516);
    expect(reversedRatings.b.score).toBeLessThan(1500);
  });

  it.each(["elo", "trueskill"] as const)(
    "includes all active phases, excludes retractions, and preserves frozen inputs (%s)",
    (algorithm) => {
      const state = competition(["d", "c", "b", "a"]);
      state.comparisons.push(
        comparison("a", "b", "left", "draft"),
        comparison("a", "c", "left", "check"),
        comparison("a", "d", "left", "insert"),
      );
      state.retractedComparisons = [
        { ...comparison("d", "a", "left"), retractedAt: "2026-02-01" },
      ];
      const before = JSON.stringify(state);
      for (const film of state.films) Object.freeze(film);
      for (const entry of state.comparisons) Object.freeze(entry);
      for (const entry of state.retractedComparisons) Object.freeze(entry);
      Object.freeze(state.films);
      Object.freeze(state.comparisons);
      Object.freeze(state.retractedComparisons);
      Object.freeze(state);

      const result = replayComparisons(state, algorithm);
      expect(result.map(({ film }) => film.id)).toEqual(["a", "d", "c", "b"]);
      expect(result.find(({ film }) => film.id === "a")?.score).toBeGreaterThan(
        algorithm === "elo" ? 1540 : 10,
      );
      expect(JSON.stringify(state)).toBe(before);
    },
  );

  it("keeps unplayed films in original order on exact ties", () => {
    const state = competition(["untouched-1", "a", "untouched-2", "b"]);
    state.comparisons.push(comparison("a", "b", "left"));
    const result = replayComparisons(state, "elo");
    expect(result.map(({ film, score }) => [film.id, score])).toEqual([
      ["a", 1516],
      ["untouched-1", 1500],
      ["untouched-2", 1500],
      ["b", 1484],
    ]);
  });
});

describe("replayComparisons TrueSkill", () => {
  it("matches the standard equal-prior 1v1 win benchmark", () => {
    const state = competition(["loser", "unplayed", "winner"]);
    state.comparisons.push(comparison("winner", "loser", "left"));
    const result = replayComparisons(state, "trueskill");
    expect(result.map(({ film }) => film.id)).toEqual([
      "winner",
      "unplayed",
      "loser",
    ]);
    const ratings = byId(state, "trueskill");
    expect(ratings.winner.mean).toBeCloseTo(29.3958, 3);
    expect(ratings.loser.mean).toBeCloseTo(20.6042, 3);
    expect(ratings.winner.uncertainty).toBeCloseTo(7.1715, 3);
    expect(ratings.loser.uncertainty).toBeCloseTo(7.1715, 3);
    expect(ratings.unplayed.mean).toBe(25);
    expect(ratings.unplayed.uncertainty).toBe(25 / 3);
    for (const rating of Object.values(ratings)) {
      expect(rating.score).toBeCloseTo(
        rating.mean! - 3 * rating.uncertainty!,
        10,
      );
    }
  });

  it("handles reversed winners and draws without changing the mean", () => {
    const forward = competition(["a", "b"]);
    forward.comparisons.push(comparison("a", "b", "left"));
    const reverse = competition(["a", "b"]);
    reverse.comparisons.push(comparison("b", "a", "right"));
    const forwardRatings = byId(forward, "trueskill");
    const reverseRatings = byId(reverse, "trueskill");
    for (const id of ["a", "b"]) {
      expect(reverseRatings[id].mean).toBeCloseTo(forwardRatings[id].mean!, 10);
      expect(reverseRatings[id].uncertainty).toBeCloseTo(
        forwardRatings[id].uncertainty!,
        10,
      );
    }

    const tied = competition(["b", "a", "unplayed"]);
    tied.comparisons.push(comparison("a", "b", "tie", "check"));
    const ratings = byId(tied, "trueskill");
    expect(ratings.a.mean).toBeCloseTo(25, 10);
    expect(ratings.b.mean).toBeCloseTo(25, 10);
    expect(ratings.a.uncertainty).toBeLessThan(25 / 3);
    expect(ratings.b.uncertainty).toBeCloseTo(ratings.a.uncertainty!, 10);
    expect(
      replayComparisons(tied, "trueskill").map(({ film }) => film.id),
    ).toEqual(["b", "a", "unplayed"]);
  });

  it("starts from fresh priors on each invocation, including empty histories", () => {
    const state = competition(["a", "b"]);
    const before = replayComparisons(state, "trueskill");
    expect(
      before.map(({ score, mean, uncertainty }) => [score, mean, uncertainty]),
    ).toEqual([
      [0, 25, 25 / 3],
      [0, 25, 25 / 3],
    ]);
    state.comparisons.push(comparison("a", "b", "left", "insert"));
    const after = replayComparisons(state, "trueskill");
    expect(after[0].mean).toBeCloseTo(29.3958, 3);
    expect(replayComparisons(state, "trueskill")).toEqual(after);
    expect(before[0].mean).toBe(25);
    state.comparisons.pop();
    expect(replayComparisons(state, "trueskill")).toEqual(before);
  });
});
