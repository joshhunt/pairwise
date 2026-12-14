import { useEffect, useRef, useState } from "react";
import { Check, LoaderCircle, Search, X } from "lucide-react";
import { Poster } from "./components";
import { searchMovies } from "./movies";
import type { Film } from "./types";

type Props = {
  films: Film[];
  disabled: boolean;
  isInList: (candidate: Film, original: Film) => boolean;
  onPick: (original: Film, match: Film) => void;
  onKeep: (film: Film) => void;
  onRemove: (film: Film) => void;
};

function yearDistance(film: Film, year?: string) {
  if (!film.year || !year) return 99;
  return Math.abs(Number(film.year) - Number(year));
}

export default function FixMatches({
  films,
  disabled,
  isInList,
  onPick,
  onKeep,
  onRemove,
}: Props) {
  const [activeId, setActiveId] = useState("");
  const active = films.find((film) => film.id === activeId) ?? films[0];
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Film[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const activeFilmId = active?.id;

  useEffect(() => {
    setQuery(active?.title ?? "");
    // Reset the query only when a different film becomes active.
  }, [activeFilmId]);

  useEffect(() => {
    setResults([]);
    setError("");
    const term = query.trim();
    if (!active || term.length < 2) {
      setBusy(false);
      return;
    }
    const controller = new AbortController();
    setBusy(true);
    const timeout = setTimeout(() => {
      searchMovies(term, controller.signal)
        .then((found) => {
          if (controller.signal.aborted) return;
          // Array.sort is stable, so TMDB's relevance order holds within a year.
          setResults(
            [...found].sort(
              (a, b) =>
                yearDistance(a, active.year) - yearDistance(b, active.year),
            ),
          );
        })
        .catch((failure) => {
          if (!controller.signal.aborted)
            setError(
              failure instanceof Error
                ? failure.message
                : "Movie search is unavailable. Try again.",
            );
        })
        .finally(() => {
          if (!controller.signal.aborted) setBusy(false);
        });
    }, 250);
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
    // `active` is read for its year only; its id keys the search.
  }, [query, activeFilmId]);

  const section = useRef<HTMLElement>(null);
  const hadFilms = useRef(false);
  const hasFilms = films.length > 0;
  useEffect(() => {
    if (hasFilms && !hadFilms.current)
      section.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    hadFilms.current = hasFilms;
  }, [hasFilms]);

  if (!active) return null;

  return (
    <section
      ref={section}
      className="form-section fix-matches"
      aria-label="Needs a match"
    >
      <h2>
        <span>!</span> Needs a match
        <span className="count-pill">{films.length}</span>
      </h2>
      <p className="field-hint">
        No confident TMDB match for {films.length === 1 ? "this film" : "these"}
        . Pick the right one, or keep it without artwork.
      </p>
      <ul className="fix-queue">
        {films.map((film) => {
          const current = film.id === active.id;
          return (
            <li key={film.id} className={current ? "current" : ""}>
              <button
                className="fix-queue-item"
                aria-expanded={current}
                disabled={disabled}
                onClick={() => setActiveId(film.id)}
              >
                <strong>{film.title}</strong>
                <small>{film.year || "Year not set"}</small>
              </button>
              {current && (
                <div className="fix-panel">
                  <div className="search-input">
                    <Search size={17} />
                    <input
                      type="search"
                      autoComplete="off"
                      aria-label={`Search TMDB for ${film.title}`}
                      value={query}
                      maxLength={200}
                      onChange={(event) => setQuery(event.target.value)}
                    />
                    {busy && <LoaderCircle className="spinner" size={16} />}
                  </div>
                  <div className="search-results" aria-live="polite">
                    {error && (
                      <p className="inline-error" role="alert">
                        {error}
                      </p>
                    )}
                    {!busy &&
                      !error &&
                      query.trim().length >= 2 &&
                      results.length === 0 && (
                        <p className="search-empty">
                          No films found. Try fewer words.
                        </p>
                      )}
                    {results.map((candidate) => {
                      const added = isInList(candidate, film);
                      return (
                        <button
                          key={candidate.id}
                          className="search-result"
                          disabled={added || disabled}
                          onClick={() => onPick(film, candidate)}
                          aria-label={`${added ? "Already added" : "Use"} ${candidate.title}${candidate.year ? ` (${candidate.year})` : ""} for ${film.title}`}
                        >
                          <Poster film={candidate} />
                          <span>
                            <strong>{candidate.title}</strong>
                            <small>{candidate.year || "Year not set"}</small>
                          </span>
                          {added ? <Check size={18} /> : null}
                        </button>
                      );
                    })}
                  </div>
                  <div className="fix-actions">
                    <button
                      className="button secondary"
                      disabled={disabled}
                      onClick={() => onKeep(film)}
                    >
                      Keep without artwork
                    </button>
                    <button
                      className="button secondary"
                      disabled={disabled}
                      onClick={() => onRemove(film)}
                    >
                      <X size={15} /> Remove
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
