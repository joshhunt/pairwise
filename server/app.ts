import express, {
  type ErrorRequestHandler,
  type Response as ExpressResponse,
} from "express";
import { z } from "zod";
import type { Film } from "../src/types.js";
import { createSyncRouter, type SyncServerOptions } from "./sync.js";

const searchQuerySchema = z.string().trim().min(2).max(200);
const matchTitleSchema = z.string().trim().min(1).max(200);
const matchYearSchema = z
  .string()
  .regex(/^\d{4}$/)
  .refine((year) => year !== "0000");
const movieSchema = z.object({
  id: z.number().int().positive(),
  title: z.string().min(1),
  original_title: z.string().optional(),
  release_date: z.string().nullable().optional(),
  poster_path: z.string().nullable().optional(),
  adult: z.boolean().optional(),
});
const searchResponseSchema = z.object({
  results: z.array(movieSchema),
  total_pages: z.number().int().nonnegative().optional(),
});
type TmdbMovie = z.infer<typeof movieSchema>;
const posterPathSchema = /^\/[A-Za-z0-9._-]+$/;
const releaseDateSchema = /^(\d{4})-\d{2}-\d{2}$/;

export interface AppOptions {
  tmdbToken?: string;
  staticDirectory?: string;
  fetchImpl?: typeof fetch;
  sync?: SyncServerOptions;
}

class TmdbFailure extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const unavailableMessage =
  "Movie search is temporarily unavailable. Please try again later.";

function respondToTmdbFailure(response: ExpressResponse, error: unknown) {
  if (response.destroyed) return;
  const failure =
    error instanceof TmdbFailure
      ? error
      : new TmdbFailure(502, unavailableMessage);
  response.status(failure.status).json({ error: failure.message });
}

async function fetchTmdbMovies(
  query: string,
  year: string | undefined,
  token: string | undefined,
  fetchImpl: typeof fetch,
  response: ExpressResponse,
) {
  if (!token) {
    throw new TmdbFailure(
      503,
      "Movie search is unavailable. Configure TMDB_READ_ACCESS_TOKEN on the server.",
    );
  }

  const url = new URL("https://api.themoviedb.org/3/search/movie");
  url.searchParams.set("query", query);
  url.searchParams.set("include_adult", "false");
  url.searchParams.set("language", "en-US");
  url.searchParams.set("page", "1");
  if (year) url.searchParams.set("primary_release_year", year);

  const timeout = AbortSignal.timeout(10_000);
  const disconnected = new AbortController();
  const onDisconnect = () => {
    if (!response.writableEnded) disconnected.abort();
  };
  response.once("close", onDisconnect);
  try {
    const upstream = await fetchImpl(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
      signal: AbortSignal.any([timeout, disconnected.signal]),
    });
    if (upstream.status === 401 || upstream.status === 403) {
      throw new TmdbFailure(
        502,
        "TMDB credentials were rejected. Check the server's TMDB_READ_ACCESS_TOKEN configuration.",
      );
    }
    if (upstream.status === 429) {
      throw new TmdbFailure(
        429,
        "Movie search is temporarily rate-limited. Please try again later.",
      );
    }
    if (!upstream.ok) throw new TmdbFailure(502, unavailableMessage);

    const parsed = searchResponseSchema.safeParse(await upstream.json());
    if (!parsed.success) throw new TmdbFailure(502, unavailableMessage);
    return parsed.data;
  } catch (error) {
    if (error instanceof TmdbFailure) throw error;
    if (
      timeout.aborted ||
      (error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError"))
    ) {
      throw new TmdbFailure(
        504,
        "Movie search timed out. Please try again later.",
      );
    }
    throw new TmdbFailure(502, unavailableMessage);
  } finally {
    response.off("close", onDisconnect);
  }
}

function toFilm(movie: TmdbMovie): Film {
  const year = movie.release_date?.match(releaseDateSchema)?.[1];
  const poster =
    movie.poster_path && posterPathSchema.test(movie.poster_path)
      ? `https://image.tmdb.org/t/p/w500${movie.poster_path}`
      : undefined;
  return {
    id: `tmdb:${movie.id}`,
    title: movie.title,
    ...(year ? { year } : {}),
    ...(poster ? { poster } : {}),
    source: "TMDB",
  };
}

function normalizedTitle(title: string) {
  const normalized = title
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  return normalized || title.trim();
}

export function createApp({
  tmdbToken,
  staticDirectory,
  fetchImpl = fetch,
  sync,
}: AppOptions = {}) {
  const app = express();
  const token = tmdbToken?.trim();
  app.disable("x-powered-by");

  if (sync) app.use("/api/sync", createSyncRouter(sync));
  app.get("/healthz", (_request, response) => {
    response.json({ status: "ok" });
  });

  app.get("/api/movies/search", async (request, response) => {
    const query = searchQuerySchema.safeParse(request.query.q);
    if (!query.success) {
      response
        .status(400)
        .json({ error: "Search query must be between 2 and 200 characters." });
      return;
    }

    try {
      const { results } = await fetchTmdbMovies(
        query.data,
        undefined,
        token,
        fetchImpl,
        response,
      );
      const films: Film[] = [];
      const seen = new Set<number>();
      for (const movie of results) {
        if (movie.adult || seen.has(movie.id)) continue;
        seen.add(movie.id);
        films.push(toFilm(movie));
        if (films.length === 10) break;
      }
      if (!response.destroyed) response.json({ films });
    } catch (error) {
      respondToTmdbFailure(response, error);
    }
  });

  app.get("/api/movies/match", async (request, response) => {
    const title = matchTitleSchema.safeParse(request.query.title);
    const year = matchYearSchema.safeParse(request.query.year);
    if (!title.success || !year.success) {
      response.status(400).json({
        error:
          "Match requires a title of 1–200 characters and a four-digit release year.",
      });
      return;
    }

    try {
      const { results, total_pages } = await fetchTmdbMovies(
        title.data,
        year.data,
        token,
        fetchImpl,
        response,
      );
      if (total_pages !== undefined && total_pages > 1) {
        if (!response.destroyed) response.json({ film: null });
        return;
      }

      const normalized = normalizedTitle(title.data);
      const matches = new Map<number, TmdbMovie>();
      for (const movie of results) {
        if (
          movie.adult ||
          movie.release_date?.match(releaseDateSchema)?.[1] !== year.data ||
          (normalizedTitle(movie.title) !== normalized &&
            (!movie.original_title ||
              normalizedTitle(movie.original_title) !== normalized))
        ) {
          continue;
        }
        if (!matches.has(movie.id)) matches.set(movie.id, movie);
      }
      const film =
        matches.size === 1 ? toFilm(matches.values().next().value!) : null;
      if (!response.destroyed) response.json({ film });
    } catch (error) {
      respondToTmdbFailure(response, error);
    }
  });

  app.use("/api", (_request, response) => {
    response.status(404).json({ error: "API route not found." });
  });

  if (staticDirectory) app.use(express.static(staticDirectory));

  app.use((_request, response) => {
    response.status(404).json({ error: "Not found." });
  });

  const handleError: ErrorRequestHandler = (
    error,
    _request,
    response,
    next,
  ) => {
    if (response.headersSent) return next(error);
    response.status(500).json({ error: "Internal server error." });
  };
  app.use(handleError);

  return app;
}
