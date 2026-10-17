export interface Film {
  id: string;
  title: string;
  year?: string;
  poster?: string;
  director?: string;
  source?: string;
}

export type Outcome = "left" | "right" | "tie";
export type Phase = "draft" | "check" | "insert";

export interface Comparison {
  id: string;
  leftId: string;
  rightId: string;
  outcome: Outcome;
  phase: Phase;
  timestamp: string;
}

export interface Competition {
  id: string;
  name: string;
  question: string;
  films: Film[];
  initialOrder: string[];
  initialFilmCount?: number;
  comparisons: Comparison[];
  retractedComparisons?: (Comparison & { retractedAt: string })[];
  createdAt: string;
  updatedAt: string;
  algorithm: "merge-sort-checks-v1";
}

export interface Pair {
  firstId: string;
  secondId: string;
  phase: Phase;
}

export interface Schedule {
  next: Pair | null;
  draftOrder: string[];
  draftCount: number;
  checkCount: number;
  insertionCount: number;
  maxQuestions: number;
  complete: boolean;
}

export interface RankedFilm {
  film: Film;
  score: number;
  relativeScore: number;
  close: boolean;
  tied: boolean;
  cyclic: boolean;
}
