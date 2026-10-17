import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { parseLetterboxdExport } from "./letterboxd";

const header = "Date,Name,Year,Letterboxd URI\n";
const watched = `${header}2025-07-03,Orbit of Glass,2021,https://boxd.it/film01\n`;

function archive(files: Record<string, string | Uint8Array>): Uint8Array {
  return zipSync(
    Object.fromEntries(
      Object.entries(files).map(([path, contents]) => [
        path,
        typeof contents === "string" ? strToU8(contents) : contents,
      ]),
    ),
    { level: 0 },
  );
}

async function filmsFrom(csv: string) {
  return parseLetterboxdExport(archive({ "watched.csv": csv }));
}

describe("parseLetterboxdExport", () => {
  it("uses the release year, not the watch date, and excludes other exports", async () => {
    const films = await parseLetterboxdExport(
      archive({
        "export/watched.csv": watched,
        "export/diary.csv": `${header}2025-01-01,Diary Film,2025,https://boxd.it/diary\n`,
        "export/watchlist.csv": `${header}2025-01-01,Wishlist Film,2025,https://boxd.it/list\n`,
        "export/reviews.csv": new Uint8Array(11 * 1024 * 1024),
      }),
    );
    expect(films).toEqual([
      {
        id: "letterboxd:https://boxd.it/film01",
        title: "Orbit of Glass",
        year: "2021",
        source: "letterboxd",
      },
    ]);
  });

  it("preserves Unicode, quoted commas, escaped quotes, newlines, and a BOM", async () => {
    const films = await filmsFrom(
      `\uFEFF${header}2026-01-01,"Café, \"\"Night\"\"\nPart Two",2025,https://boxd.it/abcd\n`,
    );
    expect(films[0].title).toBe('Café, "Night"\nPart Two');
    expect(films[0].year).toBe("2025");
  });

  it("deduplicates URI rows and leaves an empty release year unset", async () => {
    const films = await filmsFrom(
      `${header}2026-01-01,First,,https://boxd.it/one\n2025-12-01,Second,2024,https://boxd.it/one\n`,
    );
    expect(films).toEqual([
      {
        id: "letterboxd:https://boxd.it/one",
        title: "First",
        source: "letterboxd",
      },
    ]);
  });

  it.each([
    [
      "missing year header",
      "Date,Name,Letterboxd URI\n2026-01-01,Film,https://boxd.it/one\n",
    ],
    [
      "duplicate required header",
      "Name,Year,Year,Letterboxd URI\nFilm,2025,2026,https://boxd.it/one\n",
    ],
    ["missing title", `${header}2026-01-01,,2025,https://boxd.it/one\n`],
    ["invalid year", `${header}2026-01-01,Film,20XX,https://boxd.it/one\n`],
    ["invalid URI", `${header}2026-01-01,Film,2025,https://example.com/one\n`],
    ["short row", `${header}2026-01-01,Film,2025\n`],
    [
      "extra column",
      `${header}2026-01-01,Film,2025,https://boxd.it/one,extra\n`,
    ],
    ["unclosed quote", `${header}2026-01-01,"Film,2025,https://boxd.it/one\n`],
  ])("rejects %s", async (_description, csv) => {
    await expect(filmsFrom(csv)).rejects.toThrow();
  });

  it("rejects missing or ambiguous watched.csv", async () => {
    await expect(
      parseLetterboxdExport(archive({ "watchlist.csv": watched })),
    ).rejects.toThrow();
    await expect(
      parseLetterboxdExport(
        archive({ "watched.csv": watched, "export/watched.csv": watched }),
      ),
    ).rejects.toThrow();
  });

  it("rejects invalid and truncated ZIP data", async () => {
    await expect(parseLetterboxdExport(strToU8("not a ZIP"))).rejects.toThrow();
    await expect(
      parseLetterboxdExport(
        archive({ "watched.csv": watched }).subarray(0, 40),
      ),
    ).rejects.toThrow();
  });

  it("rejects a valid ZIP over 25 MiB before extraction", async () => {
    const oversizedArchive = archive({
      "watched.csv": watched,
      "ignored.bin": new Uint8Array(25 * 1024 * 1024),
    });
    await expect(parseLetterboxdExport(oversizedArchive)).rejects.toThrow();
  });

  it("rejects oversized watched.csv but ignores oversized non-watched files", async () => {
    const oversized = strToU8(
      `${header}2026-01-01,${"A".repeat(10 * 1024 * 1024)},2025,https://boxd.it/large\n`,
    );
    await expect(
      parseLetterboxdExport(archive({ "watched.csv": oversized })),
    ).rejects.toThrow();
    const films = await parseLetterboxdExport(
      archive({ "watched.csv": watched, "reviews.csv": oversized }),
    );
    expect(films.map((film) => film.title)).toEqual(["Orbit of Glass"]);
  });
});
