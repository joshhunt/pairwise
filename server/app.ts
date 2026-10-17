import express, { type ErrorRequestHandler } from "express";
import { z } from "zod";
import type { Film } from "../src/types.js";

const searchQuerySchema = z.string().trim().min(2).max(200);
const movieSchema = z.object({
  id: z.number().int().positive(),
  title: z.string().min(1),
  release_date: z.string().nullable().optional(),
  poster_path: z.string().nullable().optional(),
  adult: z.boolean().optional(),
});
const searchResponseSchema = z.object({ results: z.array(movieSchema) });
const posterPathSchema = /^\/[A-Za-z0-9._-]+$/;
const releaseDateSchema = /^(\d{4})-\d{2}-\d{2}$/;

export interface AppOptions {
  tmdbToken?: string;
  staticDirectory?: string;
  fetchImpl?: typeof fetch;
}

export function createApp({
  tmdbToken,
  staticDirectory,
  fetchImpl = fetch,
}: AppOptions = {}) {
  const app = express();
  const token = tmdbToken?.trim();
  app.disable("x-powered-by");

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
    if (!token) {
      response
        .status(503)
        .json({
          error:
            "Movie search is unavailable. Configure TMDB_READ_ACCESS_TOKEN on the server.",
        });
      return;
    }

    const url = new URL("https://api.themoviedb.org/3/search/movie");
    url.searchParams.set("query", query.data);
    url.searchParams.set("include_adult", "false");
    url.searchParams.set("language", "en-US");
    url.searchParams.set("page", "1");
    const signal = AbortSignal.timeout(10_000);

    try {
      const upstream = await fetchImpl(url, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
        signal,
      });
      if (upstream.status === 401 || upstream.status === 403) {
        response
          .status(502)
          .json({
            error:
              "TMDB credentials were rejected. Check the server's TMDB_READ_ACCESS_TOKEN configuration.",
          });
        return;
      }
      if (upstream.status === 429) {
        response
          .status(429)
          .json({
            error:
              "Movie search is temporarily rate-limited. Please try again later.",
          });
        return;
      }
      if (!upstream.ok) {
        response
          .status(502)
          .json({
            error:
              "Movie search is temporarily unavailable. Please try again later.",
          });
        return;
      }

      const parsed = searchResponseSchema.safeParse(await upstream.json());
      if (!parsed.success) {
        response
          .status(502)
          .json({
            error:
              "Movie search is temporarily unavailable. Please try again later.",
          });
        return;
      }

      const films: Film[] = [];
      const seen = new Set<number>();
      for (const movie of parsed.data.results) {
        if (movie.adult || seen.has(movie.id)) continue;
        seen.add(movie.id);
        const year = movie.release_date?.match(releaseDateSchema)?.[1];
        const poster =
          movie.poster_path && posterPathSchema.test(movie.poster_path)
            ? `https://image.tmdb.org/t/p/w500${movie.poster_path}`
            : undefined;
        films.push({
          id: `tmdb:${movie.id}`,
          title: movie.title,
          ...(year ? { year } : {}),
          ...(poster ? { poster } : {}),
          source: "TMDB",
        });
        if (films.length === 10) break;
      }
      response.json({ films });
    } catch (error) {
      if (
        signal.aborted ||
        (error instanceof Error &&
          (error.name === "TimeoutError" || error.name === "AbortError"))
      ) {
        response
          .status(504)
          .json({ error: "Movie search timed out. Please try again later." });
      } else {
        response
          .status(502)
          .json({
            error:
              "Movie search is temporarily unavailable. Please try again later.",
          });
      }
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
