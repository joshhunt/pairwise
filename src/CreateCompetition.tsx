import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  FileArchive,
  Film as FilmIcon,
  ListPlus,
  LoaderCircle,
  Plus,
  Search,
  X,
} from "lucide-react";
import {
  MAX_LETTERBOXD_ARCHIVE_BYTES,
  parseLetterboxdExport,
} from "./letterboxd";
import type { Film } from "./types";
import { Poster } from "./components";
import {
  matchMovie,
  MOVIE_SOURCE_LABEL,
  MOVIE_SOURCE_URL,
  searchMovies,
} from "./movies";

export default function CreateCompetition({
  onCreate,
  pending,
}: {
  onCreate: (name: string, question: string, films: Film[]) => Promise<boolean>;
  pending: boolean;
}) {
  const [name, setName] = useState("");
  const [question, setQuestion] = useState("Which film do you prefer?");
  const [films, setFilms] = useState<Film[]>([]);
  const [mode, setMode] = useState<"search" | "paste" | "letterboxd">("search");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Film[]>([]);
  const [busy, setBusy] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [paste, setPaste] = useState("");
  const [message, setMessage] = useState("");
  const [importedFilms, setImportedFilms] = useState<Film[]>([]);
  const [releaseYear, setReleaseYear] = useState("");
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState("");
  const [importMessage, setImportMessage] = useState("");
  const [matching, setMatching] = useState(false);
  const [matchProgress, setMatchProgress] = useState<{
    completed: number;
    total: number;
  } | null>(null);
  const unmatched = useMemo(
    () => films.filter((film) => film.source === "letterboxd"),
    [films],
  );
  const matchController = useRef<AbortController | null>(null);
  const matchRequest = useRef(0);
  const matchingActive = useRef(false);
  const matchCache = useRef(new Map<string, Film | null>());
  const importRequest = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  useEffect(
    () => () => {
      importRequest.current += 1;
      matchRequest.current += 1;
      matchController.current?.abort();
    },
    [],
  );

  const releaseYears = useMemo(() => {
    const counts = new Map<string, number>();
    for (const film of importedFilms) {
      if (film.year) counts.set(film.year, (counts.get(film.year) ?? 0) + 1);
    }
    return [...counts].sort(([a], [b]) => Number(b) - Number(a));
  }, [importedFilms]);
  const filmsForYear = useMemo(
    () => importedFilms.filter((film) => film.year === releaseYear),
    [importedFilms, releaseYear],
  );

  function cancelMatching() {
    matchRequest.current += 1;
    matchController.current?.abort();
    matchController.current = null;
    matchingActive.current = false;
    setMatching(false);
    setMatchProgress(null);
  }

  async function importZip(file: File) {
    cancelMatching();
    matchCache.current.clear();
    const request = ++importRequest.current;
    setImportedFilms([]);
    setReleaseYear("");
    setImportMessage("");
    setImportError("");
    if (file.size > MAX_LETTERBOXD_ARCHIVE_BYTES) {
      setImportBusy(false);
      setImportError(
        "This ZIP exceeds the 25 MiB import limit. Choose a smaller export.",
      );
      return;
    }
    setImportBusy(true);
    try {
      const imported = await parseLetterboxdExport(
        new Uint8Array(await file.arrayBuffer()),
      );
      if (request !== importRequest.current) return;
      setImportedFilms(imported);
      if (!imported.some((film) => film.year)) {
        setImportError(
          "No watched films with a release year were found in this ZIP.",
        );
      }
    } catch (error) {
      if (request !== importRequest.current) return;
      setImportError(
        error instanceof Error
          ? error.message
          : "Cannot read this ZIP. Choose a Letterboxd export with watched.csv.",
      );
    } finally {
      if (request === importRequest.current) setImportBusy(false);
    }
  }

  async function addReleaseYear() {
    if (
      matchingActive.current ||
      importBusy ||
      pending ||
      !releaseYear ||
      !filmsForYear.length
    )
      return;
    matchingActive.current = true;
    const request = ++matchRequest.current;
    const controller = new AbortController();
    matchController.current = controller;
    const ids = new Set(films.map((film) => film.id));
    const titleYear = (film: Film) => {
      const title = film.title.trim().toLowerCase();
      return `${title.length}:${title}${film.year ?? ""}`;
    };
    const titles = new Set(films.map(titleYear));
    const candidates = filmsForYear.filter(
      (film) => !ids.has(film.id) && !titles.has(titleYear(film)),
    );
    const matches: (Film | null)[] = new Array(candidates.length);
    let next = 0;
    let completed = 0;
    let failure: Error | undefined;
    setMatching(true);
    setMatchProgress({ completed: 0, total: candidates.length });
    setImportError("");
    setImportMessage("");

    try {
      await Promise.all(
        Array.from({ length: Math.min(3, candidates.length) }, async () => {
          while (!controller.signal.aborted && next < candidates.length) {
            const index = next++;
            const film = candidates[index];
            const key = `${film.title.length}:${film.title}${film.year}`;
            try {
              let match: Film | null;
              if (matchCache.current.has(key)) {
                match = matchCache.current.get(key) ?? null;
              } else {
                match = await matchMovie(
                  film.title,
                  releaseYear,
                  controller.signal,
                );
                if (request !== matchRequest.current) return;
                matchCache.current.set(key, match);
              }
              if (request !== matchRequest.current) return;
              matches[index] = match;
              setMatchProgress({
                completed: ++completed,
                total: candidates.length,
              });
            } catch (error) {
              if (request !== matchRequest.current || failure) return;
              failure =
                error instanceof Error
                  ? error
                  : new Error("Movie matching failed. Try again.");
              controller.abort();
              return;
            }
          }
        }),
      );
      if (request !== matchRequest.current) return;
      if (failure) throw failure;

      const additions: Film[] = [];
      for (const [index, original] of candidates.entries()) {
        const film = matches[index] ?? original;
        const originalKey = titleYear(original);
        const matchedKey = titleYear(film);
        if (
          ids.has(original.id) ||
          ids.has(film.id) ||
          titles.has(originalKey) ||
          titles.has(matchedKey)
        )
          continue;
        additions.push(film);
        ids.add(original.id);
        ids.add(film.id);
        titles.add(originalKey);
        titles.add(matchedKey);
      }
      if (additions.length) {
        setFilms((previous) =>
          request === matchRequest.current
            ? [...previous, ...additions]
            : previous,
        );
      }
      setImportMessage(
        `${additions.length} ${additions.length === 1 ? "film" : "films"} added. ${filmsForYear.length - additions.length} already present.`,
      );
    } catch (error) {
      if (request === matchRequest.current) {
        setImportError(
          `${error instanceof Error ? error.message : "Movie matching failed."} No films were added. Try Add ${releaseYear} films again.`,
        );
      }
    } finally {
      if (request === matchRequest.current) {
        matchController.current = null;
        matchingActive.current = false;
        setMatching(false);
        setMatchProgress(null);
      }
    }
  }

  useEffect(() => {
    setResults([]);
    setSearchError("");
    if (query.trim().length < 2 || mode !== "search") {
      setBusy(false);
      return;
    }
    const controller = new AbortController();
    setBusy(true);
    const timeout = setTimeout(() => {
      searchMovies(query.trim(), controller.signal)
        .then(setResults)
        .catch((error) => {
          if (!controller.signal.aborted)
            setSearchError(
              error instanceof Error
                ? error.message
                : "Movie search is unavailable. Use Paste a list to add films.",
            );
        })
        .finally(() => {
          if (!controller.signal.aborted) setBusy(false);
        });
    }, 350);
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [query, mode]);

  function addFilm(film: Film) {
    if (matchingActive.current) return;
    if (
      films.some(
        (existing) =>
          existing.id === film.id ||
          (existing.title.toLowerCase() === film.title.toLowerCase() &&
            existing.year === film.year),
      )
    )
      return;
    setFilms((previous) => [...previous, film]);
    setMessage(`${film.title} added.`);
    inputRef.current?.focus();
  }

  function addList() {
    if (matchingActive.current) return;
    const additions: Film[] = [];
    for (const line of paste
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)) {
      const match = line.match(/^(.*?)\s*(?:\((\d{4})\)|\|\s*(\d{4}))\s*$/);
      const title = (match ? match[1] : line).trim();
      const year = match ? match[2] || match[3] : undefined;
      if (
        !title ||
        [...films, ...additions].some(
          (film) =>
            film.title.toLowerCase() === title.toLowerCase() &&
            film.year === year,
        )
      )
        continue;
      additions.push({
        id: crypto.randomUUID(),
        title,
        year,
        source: "manual",
      });
    }
    setFilms((previous) => [...previous, ...additions]);
    setMessage(
      `${additions.length} ${additions.length === 1 ? "film" : "films"} added. Duplicate entries were skipped.`,
    );
    setPaste("");
  }
  async function submit() {
    if (
      submitting.current ||
      matchingActive.current ||
      pending ||
      !name.trim() ||
      films.length < 2
    )
      return;
    submitting.current = true;
    try {
      await onCreate(name.trim(), question, films);
    } finally {
      submitting.current = false;
    }
  }

  const maxQuestions =
    films.length > 1
      ? films.length * Math.ceil(Math.log2(films.length)) -
        2 ** Math.ceil(Math.log2(films.length)) +
        1 +
        Math.max(0, films.length - 2)
      : 0;

  return (
    <main className="create-page page-width">
      <a className="back-link" href="#/">
        <ArrowLeft size={16} /> Your competitions
      </a>
      <div className="page-heading">
        <span className="eyebrow">A NEW PERSPECTIVE</span>
        <h1>Set the scene.</h1>
        <p>Pick your films. Decide what matters. Leave the rest to us.</p>
      </div>
      <div className="create-grid">
        <div className="create-fields">
          <section className="form-section">
            <h2>
              <span>01</span> The essentials
            </h2>
            <label htmlFor="competition-name">Competition name</label>
            <input
              id="competition-name"
              placeholder="e.g. The films that stayed with me"
              value={name}
              maxLength={150}
              onChange={(event) => setName(event.target.value)}
            />
            <label htmlFor="question">The question you will answer</label>
            <select
              id="question"
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
            >
              <option>Which film do you prefer?</option>
              <option>Which is the better film?</option>
              <option>Which would you rather rewatch tonight?</option>
              <option>Which would you keep if you could only keep one?</option>
            </select>
            <p className="field-hint">
              We keep this wording visible for every comparison. One question,
              one consistent ranking.
            </p>
          </section>
          <section className="form-section">
            <h2>
              <span>02</span> The shortlist
            </h2>
            <div className="tabs" aria-label="Film entry method">
              <button
                className={mode === "search" ? "active" : ""}
                aria-pressed={mode === "search"}
                disabled={matching}
                onClick={() => setMode("search")}
              >
                <Search size={16} /> Search films
              </button>
              <button
                className={mode === "paste" ? "active" : ""}
                aria-pressed={mode === "paste"}
                disabled={matching}
                onClick={() => setMode("paste")}
              >
                <ListPlus size={16} /> Paste a list
              </button>
              <button
                className={mode === "letterboxd" ? "active" : ""}
                aria-pressed={mode === "letterboxd"}
                disabled={matching}
                onClick={() => setMode("letterboxd")}
              >
                <FileArchive size={16} /> Letterboxd ZIP
              </button>
            </div>
            {mode === "search" ? (
              <>
                <label htmlFor="movie-search" className="sr-only">
                  Search for a film
                </label>
                <div className="search-input">
                  <Search size={19} />
                  <input
                    ref={inputRef}
                    id="movie-search"
                    type="search"
                    autoComplete="off"
                    placeholder="Search for a film…"
                    value={query}
                    maxLength={200}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                  {busy && <LoaderCircle className="spinner" size={18} />}
                </div>
                <p className="field-hint">
                  Movie data from{" "}
                  <a href={MOVIE_SOURCE_URL} target="_blank" rel="noreferrer">
                    {MOVIE_SOURCE_LABEL}
                  </a>
                  . Cannot find it? Use Paste a list for manual entry.
                </p>
                <div
                  className="search-results"
                  aria-live="polite"
                  aria-busy={busy}
                >
                  {searchError && (
                    <p className="inline-error" role="alert">
                      {searchError} You can still add films with Paste a list.
                    </p>
                  )}
                  {!busy &&
                    !searchError &&
                    query.trim().length >= 2 &&
                    results.length === 0 && (
                      <p className="search-empty">
                        No films found. Try another title or add it with Paste a
                        list.
                      </p>
                    )}
                  {results.map((film) => {
                    const added = films.some(
                      (existing) =>
                        existing.id === film.id ||
                        (existing.title.toLowerCase() ===
                          film.title.toLowerCase() &&
                          existing.year === film.year),
                    );
                    return (
                      <button
                        key={film.id}
                        className="search-result"
                        disabled={added || matching}
                        onClick={() => addFilm(film)}
                        aria-label={`${added ? "Added" : "Add"} ${film.title}${film.year ? ` (${film.year})` : ""}`}
                      >
                        <Poster film={film} />
                        <span>
                          <strong>{film.title}</strong>
                          <small>{film.year || "Year not set"}</small>
                        </span>
                        {added ? <Check size={18} /> : <Plus size={18} />}
                      </button>
                    );
                  })}
                </div>
              </>
            ) : (
              <div className="paste-entry" hidden={mode !== "paste"}>
                <label htmlFor="film-list">
                  One film per line. Add the year in parentheses if you know it.
                </label>
                <textarea
                  id="film-list"
                  rows={7}
                  placeholder={
                    "Aftersun (2022)\nIn the Mood for Love (2000)\nPerfect Days (2023)"
                  }
                  value={paste}
                  onChange={(event) => setPaste(event.target.value)}
                />
                <button
                  className="button secondary"
                  disabled={!paste.trim() || matching}
                  onClick={addList}
                >
                  <Plus size={16} /> Add films
                </button>
                <p className="field-hint">
                  Manual entries work offline. Posters are optional.
                </p>
              </div>
            )}
            {mode === "letterboxd" && (
              <div className="letterboxd-entry">
                <label htmlFor="letterboxd-zip">Letterboxd export ZIP</label>
                <input
                  id="letterboxd-zip"
                  type="file"
                  accept=".zip,application/zip"
                  disabled={pending}
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = "";
                    if (file) void importZip(file);
                  }}
                />
                <p className="field-hint">
                  Your ZIP stays in this browser. We read only watched.csv. When
                  you add a release year, its film titles and years go through
                  our server to TMDB for matching.
                </p>
                {importBusy && (
                  <p className="field-hint" role="status">
                    <LoaderCircle className="spinner" size={16} /> Reading ZIP…
                  </p>
                )}
                {importError && (
                  <p className="inline-error" role="alert">
                    {importError}
                  </p>
                )}
                {releaseYears.length > 0 && (
                  <>
                    <label htmlFor="letterboxd-release-year">
                      Release year
                    </label>
                    <select
                      id="letterboxd-release-year"
                      value={releaseYear}
                      disabled={importBusy || pending}
                      onChange={(event) => {
                        cancelMatching();
                        setReleaseYear(event.target.value);
                        setImportMessage("");
                      }}
                    >
                      <option value="">Choose a release year</option>
                      {releaseYears.map(([year, count]) => (
                        <option key={year} value={year}>
                          {year} ({count} {count === 1 ? "film" : "films"})
                        </option>
                      ))}
                    </select>
                    <p className="field-hint">
                      Release year is the film&apos;s Year column, not the year
                      you watched it.
                    </p>
                    {releaseYear && (
                      <>
                        <p className="letterboxd-preview-label">
                          Watched films released in {releaseYear} (
                          {filmsForYear.length})
                        </p>
                        <ol
                          className="letterboxd-preview"
                          aria-label={`Watched films released in ${releaseYear}`}
                        >
                          {filmsForYear.map((film) => (
                            <li className="search-result" key={film.id}>
                              <Poster film={film} />
                              <span>
                                <strong>{film.title}</strong>
                                <small>{film.year}</small>
                              </span>
                            </li>
                          ))}
                        </ol>
                        <button
                          className="button secondary"
                          disabled={
                            importBusy ||
                            matching ||
                            pending ||
                            !filmsForYear.length
                          }
                          onClick={addReleaseYear}
                        >
                          <Plus size={16} /> Add {releaseYear} films
                        </button>
                        {matchProgress && (
                          <p className="field-hint" role="status">
                            <LoaderCircle className="spinner" size={16} />{" "}
                            Matching films to TMDB:{" "}
                            {`${matchProgress.completed}/${matchProgress.total}`}
                          </p>
                        )}
                        {importMessage && (
                          <p className="field-hint" role="status">
                            {importMessage}
                          </p>
                        )}
                        {unmatched.length > 0 && (
                          <div className="letterboxd-unmatched" role="status">
                            <p>
                              {unmatched.length}{" "}
                              {unmatched.length === 1 ? "film" : "films"} had no
                              confident TMDB match. These films have no TMDB
                              artwork. Remove them from Your films. Then use
                              Search films to select a match manually.
                            </p>
                            <ul>
                              {unmatched.map((film) => (
                                <li key={film.id}>
                                  {film.title} ({film.year})
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </>
                    )}
                  </>
                )}
              </div>
            )}
            <p className="sr-only" role="status">
              {message}
            </p>
          </section>
        </div>
        <aside className="shortlist-panel">
          <div className="shortlist-header">
            <h2>Your films</h2>
            <span className="count-pill">{films.length}</span>
          </div>
          {films.length ? (
            <ol className="shortlist">
              {films.map((film, index) => (
                <li key={film.id}>
                  <span className="shortlist-number">
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  <Poster film={film} />
                  <div>
                    <strong>{film.title}</strong>
                    <small>{film.year || "Year not set"}</small>
                    {film.source === "letterboxd" && (
                      <small>No confident TMDB match</small>
                    )}
                  </div>
                  <button
                    className="icon-button"
                    disabled={matching}
                    onClick={() => {
                      setFilms((previous) =>
                        previous.filter((item) => item.id !== film.id),
                      );
                    }}
                    aria-label={`Remove ${film.title}`}
                  >
                    <X size={16} />
                  </button>
                </li>
              ))}
            </ol>
          ) : (
            <div className="shortlist-empty">
              <FilmIcon size={32} strokeWidth={1} />
              <h3>A good list starts somewhere.</h3>
              <p>
                Add at least two films.
                <br />
                Around 20 is a great collection.
              </p>
            </div>
          )}
          <div className="shortlist-bottom">
            {films.length >= 2 && (
              <p>
                Up to{" "}
                <strong>
                  {maxQuestions}{" "}
                  {maxQuestions === 1 ? "comparison" : "comparisons"}
                </strong>{" "}
                · Pause at any time
              </p>
            )}
            <button
              className="button primary full-width"
              disabled={pending || matching || !name.trim() || films.length < 2}
              onClick={() => void submit()}
            >
              {pending
                ? "Saving…"
                : matching
                  ? "Matching films…"
                  : "Let’s compare"}{" "}
              <ArrowRight size={17} />
            </button>
            <small>Your progress saves after every choice.</small>
          </div>
        </aside>
      </div>
    </main>
  );
}
