import type { Film } from "./types";

export const MOVIE_SOURCE_LABEL = "Wikidata and Wikipedia";
export const MOVIE_SOURCE_URL = "https://www.wikidata.org/";

const WIKIDATA_API = "https://www.wikidata.org/w/api.php";
const WIKIPEDIA_API = "https://en.wikipedia.org/w/api.php";
const FILM_TYPES: Record<string, true> = {
  Q11424: true, // film
  Q202866: true, // animated film
  Q20650540: true, // anime film
  Q24869: true, // feature film
  Q24862: true, // short film
  Q506240: true, // television film
};

interface Claim {
  rank?: string;
  mainsnak?: { datavalue?: { value?: unknown } };
}

interface Entity {
  labels?: { en?: { value?: string } };
  claims?: Record<string, Claim[]>;
  sitelinks?: { enwiki?: { title?: string } };
}

interface SearchResult {
  id: string;
  label?: string;
  description?: string;
}

interface ImageResponse {
  query?: {
    pages?: Record<string, { title?: string; thumbnail?: { source?: string } }>;
    redirects?: { from: string; to: string }[];
    normalized?: { from: string; to: string }[];
  };
}

function apiUrl(base: string, params: Record<string, string>): string {
  return `${base}?${new URLSearchParams({ format: "json", origin: "*", ...params })}`;
}

async function requestJson(
  url: string,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(url, { signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error(
      `Movie search could not reach Wikimedia: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (response.status === 429)
    throw new Error(
      "Movie search is rate-limited by Wikimedia. Please try again shortly.",
    );
  if (!response.ok)
    throw new Error(
      `Movie search failed: Wikimedia returned HTTP ${response.status}.`,
    );

  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error("Movie search failed: Wikimedia returned invalid JSON.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error(
      "Movie search failed: Wikimedia returned an unexpected response.",
    );
  }
  const data = body as Record<string, unknown>;
  if (data.error) {
    const apiError = data.error as { info?: string };
    throw new Error(
      `Movie search failed: ${apiError.info || "Wikimedia API error."}`,
    );
  }
  return data;
}

function claimValues(entity: Entity, property: string): unknown[] {
  return (entity.claims?.[property] || [])
    .filter((claim) => claim.rank !== "deprecated")
    .map((claim) => claim.mainsnak?.datavalue?.value)
    .filter((value) => value !== undefined);
}

function itemIds(entity: Entity, property: string): string[] {
  return claimValues(entity, property)
    .map((value) => {
      const item = value as { id?: unknown };
      return item?.id;
    })
    .filter((id): id is string => typeof id === "string" && /^Q\d+$/.test(id));
}

function releaseYear(entity: Entity): string | undefined {
  const years = claimValues(entity, "P577")
    .map((value) => {
      const date = value as { time?: unknown };
      return date?.time;
    })
    .filter((time): time is string => typeof time === "string")
    .map((time) => /^\+(\d{4})-/.exec(time)?.[1])
    .filter((year): year is string => year !== undefined);
  return years.sort()[0];
}

function wikipediaImages(data: Record<string, unknown>): Map<string, string> {
  const response = data as ImageResponse;
  const pages = response.query?.pages;
  if (!pages || typeof pages !== "object") {
    throw new Error(
      "Movie search failed: Wikipedia returned an unexpected image response.",
    );
  }
  const images = new Map<string, string>();
  for (const page of Object.values(pages)) {
    const image = page.thumbnail?.source;
    if (
      page.title &&
      typeof image === "string" &&
      image.startsWith("https://")
    ) {
      images.set(page.title, image);
    }
  }
  for (const { from, to } of [
    ...(response.query?.redirects || []),
    ...(response.query?.normalized || []),
  ]) {
    const image = images.get(to);
    if (image) images.set(from, image);
  }
  return images;
}

/** Search film items in Wikidata, then enrich them with English Wikipedia page artwork. */
export async function searchMovies(
  query: string,
  signal?: AbortSignal,
): Promise<Film[]> {
  const term = query.trim();
  if (!term) return [];

  const search = await requestJson(
    apiUrl(WIKIDATA_API, {
      action: "wbsearchentities",
      search: term,
      language: "en",
      type: "item",
      limit: "50",
    }),
    signal,
  );
  if (!Array.isArray(search.search)) {
    throw new Error(
      "Movie search failed: Wikidata returned an unexpected search response.",
    );
  }
  // Descriptions filter unrelated names before downloading their claims; film type is verified below.
  const seen = new Set<string>();
  const matches = (search.search as SearchResult[]).filter((result) => {
    if (
      !result ||
      typeof result.id !== "string" ||
      !/^Q\d+$/.test(result.id) ||
      typeof result.description !== "string" ||
      !/\bfilm\b|\bmovie\b/i.test(result.description) ||
      seen.has(result.id)
    )
      return false;
    seen.add(result.id);
    return true;
  });
  if (!matches.length) return [];

  const details = await requestJson(
    apiUrl(WIKIDATA_API, {
      action: "wbgetentities",
      ids: matches.map((match) => match.id).join("|"),
      props: "labels|claims|sitelinks",
      languages: "en",
      sitefilter: "enwiki",
    }),
    signal,
  );
  if (!details.entities || typeof details.entities !== "object") {
    throw new Error(
      "Movie search failed: Wikidata returned an unexpected film response.",
    );
  }
  const entities = details.entities as Record<string, Entity>;
  const films = matches
    .filter((match) =>
      itemIds(entities[match.id] || {}, "P31").some((id) => FILM_TYPES[id]),
    )
    .slice(0, 10);
  if (!films.length) return [];

  const directors = [
    ...new Set(films.flatMap((match) => itemIds(entities[match.id], "P57"))),
  ];
  const titles = [
    ...new Set(
      films
        .map((match) => entities[match.id]?.sitelinks?.enwiki?.title)
        .filter((title): title is string => !!title),
    ),
  ];
  const [directorData, imageData] = await Promise.all([
    directors.length
      ? requestJson(
          apiUrl(WIKIDATA_API, {
            action: "wbgetentities",
            ids: directors.join("|"),
            props: "labels",
            languages: "en",
          }),
          signal,
        )
      : Promise.resolve(null),
    titles.length
      ? requestJson(
          apiUrl(WIKIPEDIA_API, {
            action: "query",
            titles: titles.join("|"),
            redirects: "1",
            prop: "pageimages",
            piprop: "thumbnail",
            pithumbsize: "400",
            pilicense: "any",
          }),
          signal,
        )
      : Promise.resolve(null),
  ]);
  if (
    directorData &&
    (!directorData.entities || typeof directorData.entities !== "object")
  ) {
    throw new Error(
      "Movie search failed: Wikidata returned an unexpected director response.",
    );
  }
  const directorEntities = (directorData?.entities || {}) as Record<
    string,
    Entity
  >;
  const images = imageData
    ? wikipediaImages(imageData)
    : new Map<string, string>();

  return films.map((match) => {
    const entity = entities[match.id];
    const names = itemIds(entity, "P57")
      .map((id) => directorEntities[id]?.labels?.en?.value)
      .filter((name): name is string => !!name);
    return {
      id: `wikidata:${match.id}`,
      title: entity.labels?.en?.value || match.label || "",
      year:
        releaseYear(entity) || /^(\d{4})\b/.exec(match.description || "")?.[1],
      poster: images.get(entity.sitelinks?.enwiki?.title || ""),
      director: names.length ? names.join(" & ") : undefined,
      source: "Wikidata",
    };
  });
}
