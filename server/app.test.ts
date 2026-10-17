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

function movies(results: unknown) {
  return new Response(JSON.stringify({ results }), {
    headers: { "content-type": "application/json" },
  });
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
