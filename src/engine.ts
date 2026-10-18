import type {
  Competition,
  Film,
  Pair,
  Phase,
  RankedFilm,
  Schedule,
} from "./types.js";

type Choice = "first" | "second" | "tie";

function mergeQuestionBound(length: number): number {
  if (length < 2) return 0;
  const left = Math.floor(length / 2);
  return (
    mergeQuestionBound(left) + mergeQuestionBound(length - left) + length - 1
  );
}

// The same identity rules used by the film picker: IDs and case-insensitive
// title/year pairs are unique within a competition.
function filmKey(film: Film): string {
  const title = film.title.trim().toLowerCase();
  return `${title.length}:${title}${film.year ?? ""}`;
}

export function appendFilms(
  competition: Competition,
  additions: Film[],
): Competition {
  if (additions.length === 0) return competition;
  const ids = new Set<string>();
  const titles = new Set<string>();
  for (const film of competition.films) {
    ids.add(film.id);
    titles.add(filmKey(film));
  }
  const fresh: Film[] = [];
  for (const film of additions) {
    const key = filmKey(film);
    if (ids.has(film.id) || titles.has(key)) continue;
    ids.add(film.id);
    titles.add(key);
    fresh.push(film);
  }
  if (fresh.length === 0) return competition;
  const initialOrder = [...competition.initialOrder];
  for (const film of fresh) initialOrder.push(film.id);
  return {
    ...competition,
    films: [...competition.films, ...fresh],
    initialOrder,
    initialFilmCount:
      competition.initialFilmCount ?? competition.initialOrder.length,
  };
}

export function getSchedule(competition: Competition): Schedule {
  const { initialOrder, comparisons } = competition;
  const baseLength = competition.initialFilmCount ?? initialOrder.length;
  let cursor = 0;
  let draftCount = 0;
  let checkCount = 0;
  let insertionCount = 0;
  let next: Pair | null = null;

  function answer(
    firstId: string,
    secondId: string,
    phase: Phase,
  ): Choice | undefined {
    const comparison = comparisons[cursor];
    if (!comparison) {
      next = { firstId, secondId, phase };
      return undefined;
    }
    if (
      comparison.phase !== phase ||
      !(
        (comparison.leftId === firstId && comparison.rightId === secondId) ||
        (comparison.leftId === secondId && comparison.rightId === firstId)
      )
    ) {
      throw new Error(
        `Comparison ${comparison.id} does not match the next ${phase} question`,
      );
    }
    cursor++;
    if (phase === "draft") draftCount++;
    else if (phase === "check") checkCount++;
    else insertionCount++;
    if (comparison.outcome === "tie") return "tie";
    const winnerId =
      comparison.outcome === "left" ? comparison.leftId : comparison.rightId;
    return winnerId === firstId ? "first" : "second";
  }

  // Returning null stops replay at the first unanswered comparator, including inside a merge.
  function sort(start: number, end: number): string[] | null {
    if (end - start < 2) return initialOrder.slice(start, end);
    const middle = Math.floor((start + end) / 2);
    const left = sort(start, middle);
    if (!left) return null;
    const right = sort(middle, end);
    if (!right) return null;
    const merged: string[] = [];
    let i = 0;
    let j = 0;
    while (i < left.length && j < right.length) {
      const choice = answer(left[i], right[j], "draft");
      if (choice === undefined) return null;
      if (choice === "second") merged.push(right[j++]);
      else merged.push(left[i++]); // Ties preserve the current merge order.
    }
    while (i < left.length) merged.push(left[i++]);
    while (j < right.length) merged.push(right[j++]);
    return merged;
  }

  const draft = sort(0, baseLength);
  if (draft) {
    for (let i = 0; i + 2 < draft.length; i++) {
      if (answer(draft[i], draft[i + 2], "check") === undefined) break;
    }
  }
  const established = draft ?? initialOrder;
  let inserted = 0;
  if (draft && !next) {
    for (let i = baseLength; i < initialOrder.length; i++) {
      const newcomer = initialOrder[i];
      let low = 0;
      let high = established.length;
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        const choice = answer(newcomer, established[middle], "insert");
        if (choice === undefined) break;
        if (choice === "first") high = middle;
        else low = middle + 1; // Ties keep established films ahead.
      }
      if (next) break;
      established.splice(low, 0, newcomer);
      inserted++;
    }
  }
  if (!next && cursor !== comparisons.length) {
    throw new Error(
      "Comparison history extends beyond the scheduled questions",
    );
  }
  let maxQuestions =
    mergeQuestionBound(baseLength) + Math.max(0, baseLength - 2);
  for (let n = baseLength; n < initialOrder.length; n++) {
    maxQuestions += Math.ceil(Math.log2(n + 1));
  }
  return {
    next,
    draftOrder:
      !draft || baseLength === initialOrder.length
        ? established
        : [...established, ...initialOrder.slice(baseLength + inserted)],
    draftCount,
    checkCount,
    insertionCount,
    maxQuestions,
    complete: next === null,
  };
}

function cycleParticipants(edges: Set<number>[]): boolean[] {
  const indices = Array<number>(edges.length).fill(-1);
  const lowLinks = Array<number>(edges.length).fill(-1);
  const onStack = Array<boolean>(edges.length).fill(false);
  const cyclic = Array<boolean>(edges.length).fill(false);
  const stack: number[] = [];
  let index = 0;

  function visit(vertex: number): void {
    indices[vertex] = lowLinks[vertex] = index++;
    stack.push(vertex);
    onStack[vertex] = true;
    for (const neighbor of edges[vertex]) {
      if (indices[neighbor] < 0) {
        visit(neighbor);
        lowLinks[vertex] = Math.min(lowLinks[vertex], lowLinks[neighbor]);
      } else if (onStack[neighbor]) {
        lowLinks[vertex] = Math.min(lowLinks[vertex], indices[neighbor]);
      }
    }
    if (lowLinks[vertex] !== indices[vertex]) return;
    const members: number[] = [];
    let member: number;
    do {
      member = stack.pop()!;
      onStack[member] = false;
      members.push(member);
    } while (member !== vertex);
    if (members.length > 1 || edges[vertex].has(vertex)) {
      for (const participant of members) cyclic[participant] = true;
    }
  }

  for (let i = 0; i < edges.length; i++) {
    if (indices[i] < 0) visit(i);
  }
  return cyclic;
}

export function rankFilms(competition: Competition): RankedFilm[] {
  const { films, comparisons } = competition;
  const idToIndex = new Map(films.map((film, index) => [film.id, index]));
  const wins = Array<number>(films.length).fill(1); // Virtual win and loss against score 1.
  const tied = Array<boolean>(films.length).fill(false);
  const edges = Array.from({ length: films.length }, () => new Set<number>());
  const matchups: [number, number][] = [];

  for (const comparison of comparisons) {
    const left = idToIndex.get(comparison.leftId);
    const right = idToIndex.get(comparison.rightId);
    if (left === undefined || right === undefined) {
      throw new Error(`Comparison ${comparison.id} refers to an unknown film`);
    }
    matchups.push([left, right]);
    if (comparison.outcome === "tie") {
      wins[left] += 0.5;
      wins[right] += 0.5;
      tied[left] = tied[right] = true;
    } else {
      const winner = comparison.outcome === "left" ? left : right;
      wins[winner]++;
      edges[winner].add(winner === left ? right : left);
    }
  }

  let scores = Array<number>(films.length).fill(1);
  let updated = Array<number>(films.length).fill(1);
  const denominators = Array<number>(films.length).fill(0);
  for (let iteration = 0; iteration < 300; iteration++) {
    for (let i = 0; i < scores.length; i++) {
      denominators[i] = 2 / (scores[i] + 1);
    }
    for (const [left, right] of matchups) {
      const contribution = 1 / (scores[left] + scores[right]);
      denominators[left] += contribution;
      denominators[right] += contribution;
    }
    for (let i = 0; i < scores.length; i++) {
      updated[i] = wins[i] / denominators[i];
    }
    const previous = scores;
    scores = updated;
    updated = previous;
  }

  const cyclic = cycleParticipants(edges);
  const ranked: RankedFilm[] = films.map((film, index) => ({
    film,
    score: scores[index],
    relativeScore: 0,
    close: tied[index] || cyclic[index],
    tied: tied[index],
    cyclic: cyclic[index],
  }));
  ranked.sort((a, b) => b.score - a.score); // JavaScript sort is stable for equal scores.
  const topScore = ranked[0]?.score ?? 1;
  for (let i = 0; i < ranked.length; i++) {
    ranked[i].relativeScore = (100 * ranked[i].score) / topScore;
    const score = ranked[i].score;
    const previous = ranked[i - 1]?.score;
    const following = ranked[i + 1]?.score;
    if (
      (previous !== undefined &&
        Math.abs(score / (score + previous) - 0.5) <= 0.05) ||
      (following !== undefined &&
        Math.abs(score / (score + following) - 0.5) <= 0.05)
    ) {
      ranked[i].close = true;
    }
  }
  return ranked;
}
