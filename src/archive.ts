import { z } from "zod";
import { getSchedule } from "./engine.js";
import type { Competition } from "./types.js";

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
  phase: z.enum(["draft", "check", "insert"]),
  timestamp: dateSchema,
});
const competitionSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().trim().min(1),
    question: z.string().trim().min(1),
    createdAt: dateSchema,
    updatedAt: dateSchema,
    algorithm: z.literal("merge-sort-checks-v1"),
    films: z.array(filmSchema).min(2),
    initialOrder: z.array(z.string()),
    initialFilmCount: z.number().int().min(2).optional(),
    comparisons: z.array(comparisonSchema),
    retractedComparisons: z
      .array(comparisonSchema.extend({ retractedAt: dateSchema }))
      .optional(),
  })
  .refine(
    (item) =>
      item.initialFilmCount === undefined ||
      item.initialFilmCount <= item.initialOrder.length,
    { message: "Invalid initial film count", path: ["initialFilmCount"] },
  );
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
