import { z } from "zod";
import type { Film } from "./types";

export const MOVIE_SOURCE_LABEL = "TMDB";
export const MOVIE_SOURCE_URL = "https://www.themoviedb.org/";

const filmSchema = z.object({
  id: z.string().regex(/^tmdb:\d+$/),
  title: z.string().min(1),
  year: z
    .string()
    .regex(/^\d{4}$/)
    .optional(),
  poster: z.string().url().optional(),
  source: z.literal("TMDB"),
});
const searchResponseSchema = z.object({ films: z.array(filmSchema).max(10) });
const matchResponseSchema = z.object({ film: filmSchema.nullable() });
const errorResponseSchema = z.object({ error: z.string().min(1) });

export async function searchMovies(
  query: string,
  signal?: AbortSignal,
): Promise<Film[]> {
  const term = query.trim();
  if (term.length < 2) return [];

  let response: Response;
  try {
    response = await fetch(
      `/api/movies/search?${new URLSearchParams({ q: term })}`,
      {
        signal,
      },
    );
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error("Movie search is unavailable.");
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error("Movie search returned an invalid response.");
  }

  if (!response.ok) {
    const parsed = errorResponseSchema.safeParse(body);
    throw new Error(
      parsed.success
        ? parsed.data.error
        : `Movie search failed (HTTP ${response.status}).`,
    );
  }

  const parsed = searchResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new Error("Movie search returned an invalid response.");
  }
  return parsed.data.films;
}

export async function matchMovie(
  title: string,
  year: string,
  signal?: AbortSignal,
): Promise<Film | null> {
  let response: Response;
  try {
    response = await fetch(
      `/api/movies/match?${new URLSearchParams({ title: title.trim(), year })}`,
      { signal },
    );
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error("Movie matching is unavailable. Try again.");
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error("Movie matching returned an invalid response. Try again.");
  }

  if (!response.ok) {
    const parsed = errorResponseSchema.safeParse(body);
    throw new Error(
      parsed.success
        ? parsed.data.error
        : `Movie matching failed (HTTP ${response.status}). Try again.`,
    );
  }

  const parsed = matchResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new Error("Movie matching returned an invalid response. Try again.");
  }
  return parsed.data.film;
}
