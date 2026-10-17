import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp, type AppOptions } from "./app.js";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        }),
    ),
  );
});

async function start(options: AppOptions = {}) {
  const server = createApp(options).listen(0, "127.0.0.1");
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Expected a TCP port");
  return `http://127.0.0.1:${address.port}`;
}

function movies(results: unknown, totalPages?: number) {
  return new Response(
    JSON.stringify({
      results,
      ...(totalPages === undefined ? {} : { total_pages: totalPages }),
    }),
    { headers: { "content-type": "application/json" } },
  );
}

describe("movie search HTTP API", () => {
  it("normalizes films, excludes adult and repeated IDs, and caps the returned unique films at ten", async () => {
    let requestedUrl: URL | undefined;
    let authorized = false;
    const fetchImpl: typeof fetch = async (input, init) => {
      requestedUrl = new URL(input.toString());
      authorized =
        new Headers(init?.headers).get("Authorization") ===
        "Bearer private-token";
      return movies([
        {
          id: 1,
          title: "First",
          release_date: "2001-02-03",
          poster_path: "/first.jpg",
          adult: false,
        },
        { id: 1, title: "Duplicate", release_date: "2009-01-01" },
        { id: 2, title: "Explicit", adult: true },
        { id: 3, title: "No metadata", release_date: null, poster_path: null },
        ...Array.from({ length: 10 }, (_, index) => ({
          id: index + 4,
          title: `Film ${index + 4}`,
        })),
      ]);
    };
    const base = await start({ tmdbToken: " private-token ", fetchImpl });
    const response = await fetch(
      `${base}/api/movies/search?q=%20%20two%20words%20%20`,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      films: [
        {
          id: "tmdb:1",
          title: "First",
          year: "2001",
          poster: "https://image.tmdb.org/t/p/w500/first.jpg",
          source: "TMDB",
        },
        { id: "tmdb:3", title: "No metadata", source: "TMDB" },
        ...Array.from({ length: 8 }, (_, index) => ({
          id: `tmdb:${index + 4}`,
          title: `Film ${index + 4}`,
          source: "TMDB",
        })),
      ],
    });
    expect(authorized).toBe(true);
    expect(requestedUrl?.origin).toBe("https://api.themoviedb.org");
    expect(requestedUrl?.pathname).toBe("/3/search/movie");
    expect(requestedUrl?.searchParams.get("query")).toBe("two words");
    expect(requestedUrl?.searchParams.get("include_adult")).toBe("false");
    expect(requestedUrl?.searchParams.get("language")).toBe("en-US");
    expect(JSON.stringify(requestedUrl)).not.toContain("private-token");
  });

  it("returns an empty successful result for a valid search with no movies", async () => {
    const base = await start({
      tmdbToken: "token",
      fetchImpl: async () => movies([]),
    });
    const response = await fetch(`${base}/api/movies/search?q=unfindable`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ films: [] });
  });

  it("rejects missing, short, long, and non-string queries without contacting TMDB", async () => {
    let calls = 0;
    const base = await start({
      tmdbToken: "token",
      fetchImpl: async () => {
        calls++;
        return movies([]);
      },
    });
    for (const query of [
      "",
      "?q=%20a%20",
      `?q=${"x".repeat(201)}`,
      "?q=film&q=again",
      "?q%5Bname%5D=film",
    ]) {
      const response = await fetch(`${base}/api/movies/search${query}`);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: expect.any(String) });
    }
    expect(calls).toBe(0);
    const boundary = await fetch(
      `${base}/api/movies/search?q=${"x".repeat(200)}`,
    );
    expect(boundary.status).toBe(200);
  });

  it("keeps health available with no configured token", async () => {
    const base = await start({ tmdbToken: " \t " });
    const health = await fetch(`${base}/healthz`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: "ok" });
    expect(health.headers.get("x-powered-by")).toBeNull();
    const response = await fetch(`${base}/api/movies/search?q=films`);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: expect.stringContaining("TMDB_READ_ACCESS_TOKEN"),
    });
  });

  it.each([
    {
      name: "bad credentials",
      upstream: async () =>
        new Response("private-token upstream secret", { status: 401 }),
      status: 502,
    },
    {
      name: "forbidden credentials",
      upstream: async () =>
        new Response("private-token upstream secret", { status: 403 }),
      status: 502,
    },
    {
      name: "rate limiting",
      upstream: async () =>
        new Response("private-token upstream secret", { status: 429 }),
      status: 429,
    },
    {
      name: "upstream failure",
      upstream: async () =>
        new Response("private-token upstream secret", { status: 500 }),
      status: 502,
    },
    {
      name: "non-JSON data",
      upstream: async () => new Response("private-token upstream secret"),
      status: 502,
    },
    {
      name: "invalid JSON shape",
      upstream: async () =>
        new Response(
          JSON.stringify({ results: [{ id: "private-token", title: "Bad" }] }),
        ),
      status: 502,
    },
    {
      name: "network failure",
      upstream: async () => {
        throw new Error("private-token upstream secret");
      },
      status: 502,
    },
    {
      name: "timeout",
      upstream: async () => {
        throw new DOMException("private-token upstream secret", "TimeoutError");
      },
      status: 504,
    },
  ])(
    "redacts $name while reporting the appropriate status",
    async ({ upstream, status }) => {
      const base = await start({
        tmdbToken: "private-token",
        fetchImpl: upstream,
      });
      const response = await fetch(`${base}/api/movies/search?q=films`);
      expect(response.status).toBe(status);
      const body = await response.text();
      expect(body).not.toContain("private-token");
      expect(body).not.toContain("upstream secret");
      expect(JSON.parse(body)).toEqual({ error: expect.any(String) });
    },
  );

  it("serves built files but never returns the app index for missing paths or API routes", async () => {
    const directory = await mkdtemp(join(tmpdir(), "pairwise-server-"));
    try {
      await writeFile(join(directory, "index.html"), "<h1>Pairwise app</h1>");
      await writeFile(
        join(directory, "asset.js"),
        "window.assetLoaded = true;",
      );
      const base = await start({ staticDirectory: directory });
      const index = await fetch(base);
      expect(index.status).toBe(200);
      expect(await index.text()).toContain("Pairwise app");
      const asset = await fetch(`${base}/asset.js`);
      expect(asset.status).toBe(200);
      expect(await asset.text()).toContain("assetLoaded");
      const missingAsset = await fetch(`${base}/missing.js`);
      expect(missingAsset.status).toBe(404);
      expect(await missingAsset.text()).not.toContain("Pairwise app");
      const unknownApi = await fetch(`${base}/api/missing`);
      expect(unknownApi.status).toBe(404);
      expect(await unknownApi.json()).toEqual({
        error: "API route not found.",
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("movie match HTTP API", () => {
  it("returns a unique exact-year TMDB film with its canonical metadata and safe poster", async () => {
    let requestedUrl: URL | undefined;
    let authorized = false;
    const base = await start({
      tmdbToken: " private-token ",
      fetchImpl: async (input, init) => {
        requestedUrl = new URL(input.toString());
        authorized =
          new Headers(init?.headers).get("Authorization") ===
          "Bearer private-token";
        return movies(
          [
            {
              id: 71,
              title: "Matched Film",
              release_date: "2008-06-12",
              poster_path: "/matched.jpg",
              adult: false,
            },
            { id: 72, title: "Matched Film", release_date: "2007-04-01" },
            { id: 73, title: "Unrelated Film", release_date: "2008-01-01" },
          ],
          1,
        );
      },
    });
    const response = await fetch(
      `${base}/api/movies/match?title=%20Matched%20Film%20&year=2008`,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      film: {
        id: "tmdb:71",
        title: "Matched Film",
        year: "2008",
        poster: "https://image.tmdb.org/t/p/w500/matched.jpg",
        source: "TMDB",
      },
    });
    expect(authorized).toBe(true);
    expect(requestedUrl?.origin).toBe("https://api.themoviedb.org");
    expect(requestedUrl?.pathname).toBe("/3/search/movie");
    expect(requestedUrl?.searchParams.get("query")).toBe("Matched Film");
    expect(requestedUrl?.searchParams.get("primary_release_year")).toBe("2008");
    expect(requestedUrl?.searchParams.get("include_adult")).toBe("false");
    expect(requestedUrl?.searchParams.get("page")).toBe("1");
    expect(JSON.stringify(requestedUrl)).not.toContain("private-token");
  });

  it("matches accents, case, punctuation and original titles without discarding words", async () => {
    const base = await start({
      tmdbToken: "token",
      fetchImpl: async () =>
        movies([
          {
            id: 8,
            title: "The International Title",
            original_title: "Amélie, À Paris",
            release_date: "2001-11-03",
            poster_path: "//invalid.jpg",
          },
          {
            id: 9,
            title: "Amelie in Paris",
            release_date: "2001-01-01",
          },
        ]),
    });
    const response = await fetch(
      `${base}/api/movies/match?title=${encodeURIComponent("  AMELIE: a PARIS! ")}&year=2001`,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      film: {
        id: "tmdb:8",
        title: "The International Title",
        year: "2001",
        source: "TMDB",
      },
    });
  });

  it("keeps distinct punctuation-only titles separate", async () => {
    const base = await start({
      tmdbToken: "token",
      fetchImpl: async () =>
        movies([{ id: 9, title: "!", release_date: "2011-01-01" }]),
    });
    const different = await fetch(
      `${base}/api/movies/match?title=%3F&year=2011`,
    );
    expect(await different.json()).toEqual({ film: null });
    const exact = await fetch(`${base}/api/movies/match?title=!&year=2011`);
    expect(await exact.json()).toEqual({
      film: { id: "tmdb:9", title: "!", year: "2011", source: "TMDB" },
    });
  });

  it.each([
    { name: "no results", results: [] },
    {
      name: "wrong release year",
      results: [{ id: 1, title: "Exact Film", release_date: "2012-01-01" }],
    },
    {
      name: "wrong title",
      results: [{ id: 1, title: "Different Film", release_date: "2011-01-01" }],
    },
    {
      name: "missing a word",
      results: [
        { id: 1, title: "Exact Film Extended", release_date: "2011-01-01" },
      ],
    },
    {
      name: "missing release date",
      results: [{ id: 1, title: "Exact Film" }],
    },
    {
      name: "multiple matching IDs",
      results: [
        { id: 1, title: "Exact Film", release_date: "2011-01-01" },
        { id: 2, title: "Exact Film", release_date: "2011-06-01" },
      ],
    },
  ])("returns null for $name", async ({ results }) => {
    const base = await start({
      tmdbToken: "token",
      fetchImpl: async () => movies(results),
    });
    const response = await fetch(
      `${base}/api/movies/match?title=Exact%20Film&year=2011`,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ film: null });
  });

  it("treats repeated IDs as one candidate and excludes adult films", async () => {
    const base = await start({
      tmdbToken: "token",
      fetchImpl: async () =>
        movies([
          { id: 42, title: "One Film", release_date: "2014-02-01" },
          { id: 42, title: "One Film", release_date: "2014-03-01" },
          {
            id: 43,
            title: "One Film",
            release_date: "2014-04-01",
            adult: true,
          },
        ]),
    });
    const response = await fetch(
      `${base}/api/movies/match?title=One%20Film&year=2014`,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      film: { id: "tmdb:42", title: "One Film", year: "2014", source: "TMDB" },
    });
  });

  it("returns null instead of guessing when TMDB has more result pages", async () => {
    const base = await start({
      tmdbToken: "token",
      fetchImpl: async () =>
        movies(
          [{ id: 1, title: "Only Visible", release_date: "2006-01-01" }],
          2,
        ),
    });
    const response = await fetch(
      `${base}/api/movies/match?title=Only%20Visible&year=2006`,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ film: null });
  });

  it("accepts one-character titles and nonzero four-digit years", async () => {
    const base = await start({
      tmdbToken: "token",
      fetchImpl: async () =>
        movies([{ id: 6, title: "X", release_date: "0001-02-01" }]),
    });
    const response = await fetch(
      `${base}/api/movies/match?title=%20X%20&year=0001`,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      film: { id: "tmdb:6", title: "X", year: "0001", source: "TMDB" },
    });
  });

  it("rejects missing, malformed and out-of-range input without contacting TMDB", async () => {
    let calls = 0;
    const base = await start({
      tmdbToken: "token",
      fetchImpl: async () => {
        calls++;
        return movies([]);
      },
    });
    for (const query of [
      "",
      "?title=X",
      "?year=2010",
      "?title=%20%20&year=2010",
      `?title=${"x".repeat(201)}&year=2010`,
      "?title=X&title=Y&year=2010",
      "?title%5Bname%5D=X&year=2010",
      "?title=X&year=0000",
      "?title=X&year=201",
      "?title=X&year=20100",
      "?title=X&year=20ab",
      "?title=X&year=2010&year=2011",
    ]) {
      const response = await fetch(`${base}/api/movies/match${query}`);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: expect.any(String) });
    }
    expect(calls).toBe(0);
    const boundary = await fetch(
      `${base}/api/movies/match?title=${"x".repeat(200)}&year=2010`,
    );
    expect(boundary.status).toBe(200);
    expect(await boundary.json()).toEqual({ film: null });
  });

  it("reports a missing server credential without exposing it", async () => {
    const base = await start({ tmdbToken: " " });
    const response = await fetch(
      `${base}/api/movies/match?title=Film&year=2010`,
    );
    expect(response.status).toBe(503);
    const body = await response.text();
    expect(body).toContain("TMDB_READ_ACCESS_TOKEN");
    expect(JSON.parse(body)).toEqual({ error: expect.any(String) });
  });

  it.each([
    {
      name: "rejected credentials",
      upstream: async () =>
        new Response("sensitive-upstream-diagnostic", { status: 401 }),
      status: 502,
    },
    {
      name: "rate limit",
      upstream: async () =>
        new Response("sensitive-upstream-diagnostic", { status: 429 }),
      status: 429,
    },
    {
      name: "upstream error",
      upstream: async () =>
        new Response("sensitive-upstream-diagnostic", { status: 503 }),
      status: 502,
    },
    {
      name: "malformed payload",
      upstream: async () =>
        new Response(
          JSON.stringify({
            results: [{ id: "sensitive-upstream-diagnostic" }],
          }),
        ),
      status: 502,
    },
    {
      name: "network error",
      upstream: async () => {
        throw new Error("sensitive-upstream-diagnostic");
      },
      status: 502,
    },
    {
      name: "timeout",
      upstream: async () => {
        throw new DOMException("sensitive-upstream-diagnostic", "TimeoutError");
      },
      status: 504,
    },
  ])("maps $name to a safe HTTP error", async ({ upstream, status }) => {
    const base = await start({
      tmdbToken: "private-token",
      fetchImpl: upstream,
    });
    const response = await fetch(
      `${base}/api/movies/match?title=Film&year=2010`,
    );
    expect(response.status).toBe(status);
    const body = await response.text();
    expect(body).not.toContain("private-token");
    expect(body).not.toContain("sensitive-upstream-diagnostic");
    expect(JSON.parse(body)).toEqual({ error: expect.any(String) });
  });
});
