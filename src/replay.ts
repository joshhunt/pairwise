import { rate_1vs1, TrueSkill } from "ts-trueskill";
import type { Competition, Film } from "./types";

export type ReplayAlgorithm = "elo" | "trueskill";

export interface ReplayRankedFilm {
  film: Film;
  score: number;
  mean?: number;
  uncertainty?: number;
}

const ELO_INITIAL = 1500;
const ELO_K = 32;
const ELO_SCALE = 400;

/** Recompute a temporary leaderboard from active comparisons in their saved order. */
export function replayComparisons(
  competition: Competition,
  algorithm: ReplayAlgorithm,
): ReplayRankedFilm[] {
  let ranked: ReplayRankedFilm[];

  if (algorithm === "elo") {
    const ratings = new Map(
      competition.films.map((film) => [film.id, ELO_INITIAL]),
    );
    for (const comparison of competition.comparisons) {
      const left = ratings.get(comparison.leftId)!;
      const right = ratings.get(comparison.rightId)!;
      const expectedLeft = 1 / (1 + 10 ** ((right - left) / ELO_SCALE));
      const actualLeft =
        comparison.outcome === "tie"
          ? 0.5
          : comparison.outcome === "left"
            ? 1
            : 0;
      const change = ELO_K * (actualLeft - expectedLeft);
      ratings.set(comparison.leftId, left + change);
      ratings.set(comparison.rightId, right - change);
    }
    ranked = competition.films.map((film) => ({
      film,
      score: ratings.get(film.id)!,
    }));
  } else {
    const environment = new TrueSkill(25, 25 / 3, 25 / 6, 25 / 300, 0.1);
    const ratings = new Map(
      competition.films.map((film) => [film.id, environment.createRating()]),
    );
    for (const comparison of competition.comparisons) {
      const left = ratings.get(comparison.leftId)!;
      const right = ratings.get(comparison.rightId)!;
      // The library treats its first player as the winner; a tie uses equal ranks.
      const rightWon = comparison.outcome === "right";
      const [first, second] = rate_1vs1(
        rightWon ? right : left,
        rightWon ? left : right,
        comparison.outcome === "tie",
        0.0001,
        environment,
      );
      ratings.set(comparison.leftId, rightWon ? second : first);
      ratings.set(comparison.rightId, rightWon ? first : second);
    }
    ranked = competition.films.map((film) => {
      const { mu, sigma } = ratings.get(film.id)!;
      return { film, score: mu - 3 * sigma, mean: mu, uncertainty: sigma };
    });
  }

  // ES2019 stable sort keeps the original film order when scores match exactly.
  return ranked.sort((a, b) => b.score - a.score);
}
