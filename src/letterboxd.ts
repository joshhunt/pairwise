import { unzip } from "fflate";
import Papa from "papaparse";
import type { Film } from "./types";

export const MAX_LETTERBOXD_ARCHIVE_BYTES = 25 * 1024 * 1024;
const MAX_WATCHED_BYTES = 10 * 1024 * 1024;
const WATCHED_PATH = /^(?:[^/]+\/)?watched\.csv$/;

function readWatched(data: Uint8Array): Promise<Uint8Array> {
  if (data.length > MAX_LETTERBOXD_ARCHIVE_BYTES) {
    throw new Error("The Letterboxd ZIP is larger than 25 MiB.");
  }
  if (
    data.length < 4 ||
    data[0] !== 0x50 ||
    data[1] !== 0x4b ||
    !((data[2] === 3 && data[3] === 4) || (data[2] === 5 && data[3] === 6))
  ) {
    throw new Error("The selected file is not a ZIP export.");
  }

  return new Promise((resolve, reject) => {
    let count = 0;
    let tooLarge = false;
    try {
      unzip(
        data,
        {
          filter: (file) => {
            if (!WATCHED_PATH.test(file.name)) return false;
            count++;
            if (
              file.originalSize > MAX_WATCHED_BYTES ||
              file.size > MAX_WATCHED_BYTES
            ) {
              tooLarge = true;
              return false;
            }
            return count === 1;
          },
        },
        (error, files) => {
          if (error) {
            reject(
              new Error("The Letterboxd ZIP is corrupt or cannot be read.", {
                cause: error,
              }),
            );
          } else if (tooLarge) {
            reject(new Error("The watched.csv file is larger than 10 MiB."));
          } else if (count !== 1) {
            reject(
              new Error(
                count
                  ? "The ZIP contains more than one watched.csv file."
                  : "The ZIP has no watched.csv file.",
              ),
            );
          } else {
            const watched = Object.values(files)[0];
            if (!watched || watched.length > MAX_WATCHED_BYTES) {
              reject(
                new Error(
                  "The watched.csv file is missing or larger than 10 MiB.",
                ),
              );
            } else {
              resolve(watched);
            }
          }
        },
      );
    } catch (error) {
      reject(
        new Error("The Letterboxd ZIP is corrupt or cannot be read.", {
          cause: error,
        }),
      );
    }
  });
}

export async function parseLetterboxdExport(data: Uint8Array): Promise<Film[]> {
  const watched = await readWatched(data);
  let csv: string;
  try {
    csv = new TextDecoder("utf-8", { fatal: true })
      .decode(watched)
      .replace(/^\uFEFF/, "");
  } catch {
    throw new Error("The watched.csv file is not valid UTF-8.");
  }

  const parsed = Papa.parse<string[]>(csv, {
    delimiter: ",",
    skipEmptyLines: "greedy",
  });
  if (parsed.errors.length) {
    throw new Error(
      `The watched.csv file has malformed CSV near row ${(parsed.errors[0].row ?? 0) + 1}.`,
    );
  }
  const headers = parsed.data[0];
  const required = ["Name", "Year", "Letterboxd URI"];
  if (
    !headers ||
    required.some((name) => {
      const index = headers.indexOf(name);
      return index < 0 || headers.lastIndexOf(name) !== index;
    })
  ) {
    throw new Error(
      "The watched.csv file needs one Name, Year, and Letterboxd URI column each.",
    );
  }
  const nameIndex = headers.indexOf("Name");
  const yearIndex = headers.indexOf("Year");
  const uriIndex = headers.indexOf("Letterboxd URI");
  const films: Film[] = [];
  const ids = new Set<string>();

  for (let index = 1; index < parsed.data.length; index++) {
    const row = parsed.data[index];
    const rowNumber = index + 1;
    if (row.length !== headers.length) {
      throw new Error(
        `Row ${rowNumber} in watched.csv has the wrong number of columns.`,
      );
    }
    const title = row[nameIndex].trim();
    const year = row[yearIndex].trim();
    const uri = row[uriIndex].trim();
    if (!title || (year && (!/^\d{4}$/.test(year) || Number(year) === 0))) {
      throw new Error(
        `Row ${rowNumber} in watched.csv has an invalid name or release year.`,
      );
    }
    let link: URL;
    try {
      link = new URL(uri);
    } catch {
      throw new Error(
        `Row ${rowNumber} in watched.csv has an invalid Letterboxd URI.`,
      );
    }
    if (
      link.protocol !== "https:" ||
      (link.hostname !== "boxd.it" &&
        link.hostname !== "letterboxd.com" &&
        link.hostname !== "www.letterboxd.com") ||
      link.pathname === "/" ||
      link.username ||
      link.password
    ) {
      throw new Error(
        `Row ${rowNumber} in watched.csv has an invalid Letterboxd URI.`,
      );
    }
    const id = `letterboxd:${link.href}`;
    if (ids.has(id)) continue;
    ids.add(id);
    films.push({ id, title, ...(year ? { year } : {}), source: "letterboxd" });
  }
  return films;
}
