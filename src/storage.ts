import type { Competition, Film } from "./types";
import { getSchedule } from "./engine";
import { z } from "zod";

export const STORAGE_KEY = "pairwise.competitions.v1";
const dateSchema = z
  .string()
  .refine((value) => Number.isFinite(Date.parse(value)), "Invalid date");
const filmSchema = z.object({
  id: z.string().min(1),
  title: z.string().trim().min(1),
  year: z.string().optional(),
  poster: z.string().url().startsWith("https://").optional(),
  director: z.string().optional(),
  source: z.string().optional(),
});
const comparisonSchema = z.object({
  id: z.string().min(1),
  leftId: z.string(),
  rightId: z.string(),
  outcome: z.enum(["left", "right", "tie"]),
  phase: z.enum(["draft", "check"]),
  timestamp: dateSchema,
});
const competitionSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1),
  question: z.string().trim().min(1),
  createdAt: dateSchema,
  updatedAt: dateSchema,
  algorithm: z.literal("merge-sort-checks-v1"),
  films: z.array(filmSchema).min(2),
  initialOrder: z.array(z.string()),
  comparisons: z.array(comparisonSchema),
  retractedComparisons: z
    .array(comparisonSchema.extend({ retractedAt: dateSchema }))
    .optional(),
});
const archiveSchema = z.object({
  version: z.literal(1),
  competitions: z.array(competitionSchema),
});

export function parseArchive(value: unknown): Competition[] {
  const archive = archiveSchema.parse(value);
  const ids = new Set<string>();
  for (const item of archive.competitions) {
    if (ids.has(item.id))
      throw new Error("The export contains duplicate competitions.");
    ids.add(item.id);
    const filmIds = new Set(item.films.map((film) => film.id));
    if (
      filmIds.size !== item.films.length ||
      item.initialOrder.length !== filmIds.size ||
      new Set(item.initialOrder).size !== filmIds.size ||
      item.initialOrder.some((id) => !filmIds.has(id))
    ) {
      throw new Error("The export contains an invalid film order.");
    }
    const comparisonIds = new Set<string>();
    for (const comparison of [
      ...item.comparisons,
      ...(item.retractedComparisons ?? []),
    ]) {
      if (
        comparisonIds.has(comparison.id) ||
        !filmIds.has(comparison.leftId) ||
        !filmIds.has(comparison.rightId) ||
        comparison.leftId === comparison.rightId
      ) {
        throw new Error("The export contains an invalid comparison.");
      }
      comparisonIds.add(comparison.id);
    }
    getSchedule(item);
  }
  return archive.competitions;
}

export function readCompetitions(): {
  competitions: Competition[];
  error: string;
} {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return {
      competitions: raw ? parseArchive(JSON.parse(raw)) : [],
      error: "",
    };
  } catch {
    return {
      competitions: [],
      error:
        "Your saved data could not be read. Download a backup before you reset this browser’s data.",
    };
  }
}

export function saveCompetitions(competitions: Competition[]) {
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ version: 1, competitions }),
  );
}

export function downloadArchive(
  competitions: Competition[],
  filename = "pairwise-backup.json",
) {
  downloadText(
    JSON.stringify(
      { version: 1, exportedAt: new Date().toISOString(), competitions },
      null,
      2,
    ),
    filename,
  );
}

export function downloadText(content: string, filename: string) {
  const url = URL.createObjectURL(
    new Blob([content], { type: "application/json" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function shuffledIds(films: Film[]): string[] {
  const ids = films.map((film) => film.id);
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  return ids;
}
