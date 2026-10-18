import { useEffect, useRef, useState } from "react";
import {
  ArrowDownToLine,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronRight,
  CirclePlus,
  Clapperboard,
  FolderOpen,
  Plus,
  ShieldCheck,
  Upload,
} from "lucide-react";
import type { Competition, Film } from "./types";
import { Brand, Footer, MethodNotes, Poster, SAMPLE_FILMS } from "./components";
import { appendFilms, getSchedule } from "./engine";
import { createId } from "./id";
import {
  createCompetition,
  deleteCompetition,
  downloadArchive,
  importCompetitions,
  readCompetitions,
  shuffledIds,
  StorageConflictError,
  subscribeToStorage,
  updateCompetition,
  type CompetitionSnapshot,
} from "./storage";
import CreateCompetition from "./CreateCompetition";
import CompetitionView from "./CompetitionView";
import { parseArchive } from "./archive";
import SyncPanel from "./SyncPanel";

export default function App() {
  const [snapshots, setSnapshots] = useState<CompetitionSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [route, setRoute] = useState(location.hash.slice(1) || "/");
  const importRef = useRef<HTMLInputElement>(null);
  const pendingRef = useRef(false);
  const refreshSequence = useRef(0);
  const competitions = snapshots.map(({ competition }) => competition);

  async function refresh() {
    const sequence = ++refreshSequence.current;
    try {
      const next = await readCompetitions();
      if (sequence !== refreshSequence.current) return;
      setSnapshots(next);
      setLoadError("");
    } catch {
      if (sequence !== refreshSequence.current) return;
      setLoadError(
        "Your saved competitions could not be loaded. Your saved data has not been reset. Retry loading.",
      );
    } finally {
      if (sequence === refreshSequence.current) setLoading(false);
    }
  }

  useEffect(() => {
    const navigate = () => {
      setRoute(location.hash.slice(1) || "/");
      window.scrollTo(0, 0);
      setError("");
      setNotice("");
    };
    const synchronize = () => void refresh();
    window.addEventListener("hashchange", navigate);
    window.addEventListener("focus", synchronize);
    const unsubscribe = subscribeToStorage(synchronize);
    void refresh();
    return () => {
      ++refreshSequence.current;
      window.removeEventListener("hashchange", navigate);
      window.removeEventListener("focus", synchronize);
      unsubscribe();
    };
  }, []);

  function beginWrite() {
    if (pendingRef.current || loading || loadError) return false;
    pendingRef.current = true;
    setPending(true);
    setError("");
    setNotice("");
    return true;
  }

  function endWrite() {
    pendingRef.current = false;
    setPending(false);
  }

  function reportWriteError(cause: unknown) {
    if (cause instanceof StorageConflictError) {
      setError(
        "This competition changed in another tab or device. Your unsaved choice was not applied. Review the latest saved data before trying again.",
      );
    } else {
      setError(
        "Your browser could not save this change. Free some storage or allow site storage, then try again. Your last saved answer is unchanged.",
      );
    }
  }

  async function create(name: string, question: string, films: Film[]) {
    if (!beginWrite()) return false;
    try {
      const now = new Date().toISOString();
      const competition: Competition = {
        id: createId(),
        name,
        question,
        films,
        initialOrder: shuffledIds(films),
        comparisons: [],
        createdAt: now,
        updatedAt: now,
        algorithm: "merge-sort-checks-v1",
      };
      await createCompetition(competition);
      await refresh();
      location.hash = `/competition/${competition.id}/compare`;
      return true;
    } catch (cause) {
      reportWriteError(cause);
      await refresh();
      return false;
    } finally {
      endWrite();
    }
  }

  async function update(competition: Competition, revision: string) {
    if (!beginWrite()) return false;
    try {
      await updateCompetition(competition, revision);
      await refresh();
      return true;
    } catch (cause) {
      await refresh();
      reportWriteError(cause);
      return false;
    } finally {
      endWrite();
    }
  }

  async function remove(id: string, revision: string) {
    if (!beginWrite()) return false;
    try {
      await deleteCompetition(id, revision);
      await refresh();
      location.hash = "/";
      return true;
    } catch (cause) {
      await refresh();
      reportWriteError(cause);
      return false;
    } finally {
      endWrite();
    }
  }

  async function importFile(file: File) {
    if (!beginWrite()) return;
    try {
      let incoming: Competition[];
      try {
        incoming = parseArchive(JSON.parse(await file.text()));
      } catch {
        setError(
          "This file is not a valid Pairwise export. No saved data changed.",
        );
        return;
      }
      try {
        const result = await importCompetitions(incoming);
        await refresh();
        setNotice(
          `Imported ${result.added} ${result.added === 1 ? "competition" : "competitions"}. ${result.skipped} existing competitions left unchanged.`,
        );
      } catch (cause) {
        await refresh();
        reportWriteError(cause);
      }
    } finally {
      endWrite();
    }
  }

  const segments = route.split("/");
  const selectedSnapshot =
    segments[1] === "competition"
      ? snapshots.find(({ competition }) => competition.id === segments[2])
      : undefined;
  const selected = selectedSnapshot?.competition;
  const home = route === "/" || route === "/#method";

  return (
    <div
      className="app-shell"
      onClickCapture={(event) => {
        if (
          pendingRef.current &&
          (event.target as Element).closest('a[href^="#/"]')
        )
          event.preventDefault();
      }}
    >
      <header className="site-header page-width">
        <Brand />
        <nav aria-label="Main navigation">
          <a className={home ? "nav-link active" : "nav-link"} href="#/">
            Your competitions
          </a>
          <a className="button small primary" href="#/new">
            <Plus size={16} />
            <span>New competition</span>
          </a>
        </nav>
      </header>
      <SyncPanel />
      {(error || loadError) && (
        <div className="page-width error-banner" role="alert">
          <span>{error || loadError}</span>
          {loadError ? (
            <div>
              <button
                onClick={() => {
                  setError("");
                  setLoading(true);
                  void refresh();
                }}
              >
                Retry loading
              </button>
            </div>
          ) : (
            <button onClick={() => setError("")} aria-label="Dismiss error">
              Dismiss
            </button>
          )}
        </div>
      )}
      {notice && (
        <div className="page-width notice-banner" role="status">
          <Check size={17} />
          {notice}
          <button onClick={() => setNotice("")}>Dismiss</button>
        </div>
      )}
      {loading || loadError ? (
        <main className="page-width missing-page" role="status">
          <Clapperboard size={40} />
          <h1>
            {loading
              ? "Loading your competitions…"
              : "Unable to load competitions."}
          </h1>
          <p>
            {loading
              ? "Your saved films and choices are being loaded from this browser."
              : "Your saved data has not been reset. Retry loading."}
          </p>
        </main>
      ) : home ? (
        <main className="page-width home-page">
          <section className="hero">
            <div className="hero-copy">
              <div className="eyebrow">
                <span className="tiny-line" /> YOUR TASTE. IN ORDER.
              </div>
              <h1>
                Great films.
                <br />
                Tough choices.
                <br />
                <em>Your ranking.</em>
              </h1>
              <p>
                Find out where your favorites really stand.
                <br className="desktop-break" /> Two films at a time. No
                five-star dilemmas.
              </p>
              <a className="button primary hero-cta" href="#/new">
                Create a competition <ArrowUpRight size={19} />
              </a>
              <span className="hero-note">
                <ShieldCheck size={14} /> No account. No crowd scores. Just you.
              </span>
            </div>
            <div className="hero-art" aria-hidden="true">
              <div className="art-orbit orbit-one" />
              <div className="art-orbit orbit-two" />
              <span className="art-cross cross-one">+</span>
              <span className="art-cross cross-two">+</span>
              <div className="hero-poster hero-poster-back">
                <Poster film={SAMPLE_FILMS[0]} />
              </div>
              <div className="hero-poster hero-poster-front">
                <Poster film={SAMPLE_FILMS[1]} />
              </div>
              <div className="hero-poster hero-poster-side">
                <Poster film={SAMPLE_FILMS[2]} />
              </div>
              <div className="choice-sticker">
                <span>
                  <Check size={14} /> A MATTER OF TASTE
                </span>
                <strong>One choice at a time.</strong>
              </div>
              <span className="art-caption">THE ONLY CRITIC HERE IS YOU.</span>
            </div>
          </section>
          <section
            className="competitions-section"
            aria-labelledby="competitions-heading"
          >
            <div className="section-heading">
              <div>
                <span className="eyebrow">YOUR PERSONAL CANON</span>
                <h2 id="competitions-heading">
                  Your competitions{" "}
                  <span>{competitions.length.toString().padStart(2, "0")}</span>
                </h2>
              </div>
              <div className="library-actions">
                <button
                  className="text-button"
                  disabled={pending}
                  onClick={() => importRef.current?.click()}
                >
                  <Upload size={15} /> Import
                </button>
                <button
                  className="text-button"
                  disabled={pending || !competitions.length}
                  onClick={() => downloadArchive(competitions)}
                >
                  <ArrowDownToLine size={15} /> Export all
                </button>
              </div>
            </div>
            <input
              className="sr-only"
              ref={importRef}
              type="file"
              disabled={pending}
              accept="application/json,.json"
              aria-label="Import competitions"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void importFile(file);
                event.target.value = "";
              }}
            />
            {snapshots.some(({ conflictOf }) => conflictOf !== null) && (
              <p className="conflict-note" role="status">
                Concurrent edits are saved as separate conflict copies. Review
                their histories before deleting any copy.
              </p>
            )}
            {competitions.length ? (
              <div className="competition-grid">
                {competitions.map((competition) => (
                  <CompetitionCard
                    key={competition.id}
                    competition={competition}
                  />
                ))}
                <a href="#/new" className="new-competition-card">
                  <CirclePlus size={30} strokeWidth={1.3} />
                  <strong>A new point of view</strong>
                  <span>
                    Create another competition <ArrowRight size={14} />
                  </span>
                </a>
              </div>
            ) : (
              <div className="empty-library">
                <div className="empty-icon">
                  <FolderOpen size={30} strokeWidth={1.25} />
                </div>
                <div>
                  <h3>Your next film debate starts here.</h3>
                  <p>
                    Create a competition to find your order, or take a quick
                    test drive.
                  </p>
                </div>
                <button
                  className="button secondary"
                  disabled={pending}
                  onClick={() =>
                    void create(
                      "A few modern favorites",
                      "Which film do you prefer?",
                      SAMPLE_FILMS,
                    )
                  }
                >
                  {pending ? "Saving…" : "Try 6 films"} <ArrowRight size={16} />
                </button>
              </div>
            )}
            <p className="library-note">
              <ShieldCheck size={13} /> Saved locally first. Enable sync to
              share between your browsers. Keep a JSON backup.
            </p>
          </section>
          <MethodNotes />
        </main>
      ) : route === "/new" ? (
        <CreateCompetition mode="create" onCreate={create} pending={pending} />
      ) : selected && selectedSnapshot && segments[3] === "add" ? (
        <CreateCompetition
          key={selected.id}
          mode="add"
          competition={selected}
          pending={pending}
          onAdd={async (films) => {
            const next = appendFilms(selected, films);
            if (next === selected) return false;
            if (
              await update(
                { ...next, updatedAt: new Date().toISOString() },
                selectedSnapshot.revision,
              )
            ) {
              location.hash = `/competition/${selected.id}/compare`;
              return true;
            }
            return false;
          }}
        />
      ) : selected && selectedSnapshot ? (
        <CompetitionView
          key={selected.id}
          competition={selected}
          view={segments[3] === "ranking" ? "ranking" : "compare"}
          onUpdate={(competition) =>
            update(competition, selectedSnapshot.revision)
          }
          onDelete={async () => {
            if (
              !pendingRef.current &&
              confirm(
                `Delete “${selected.name}” and its comparison history? This cannot be undone. If sync is enabled, this deletes it from connected browsers too.`,
              )
            )
              await remove(selected.id, selectedSnapshot.revision);
          }}
          pending={pending}
          saveError={Boolean(error)}
        />
      ) : (
        <main className="page-width missing-page">
          <Clapperboard size={40} />
          <h1>That competition is not here.</h1>
          <p>
            Connect sync to load competitions from your server, or import a
            backup from the homepage.
          </p>
          <a className="button primary" href="#/">
            Back to competitions <ArrowRight size={16} />
          </a>
        </main>
      )}
      <div className="page-width">
        <Footer />
      </div>
    </div>
  );
}

function CompetitionCard({ competition }: { competition: Competition }) {
  const schedule = getSchedule(competition);
  const href = `#/competition/${competition.id}/${schedule.complete ? "ranking" : "compare"}`;
  return (
    <article className="competition-card">
      <a
        href={href}
        className="card-art"
        aria-label={`Open ${competition.name}`}
      >
        <div className="poster-fan">
          {competition.films.slice(0, 4).map((film) => (
            <Poster key={film.id} film={film} />
          ))}
        </div>
        <span className={`status-pill ${schedule.complete ? "complete" : ""}`}>
          {schedule.complete ? (
            <Check size={12} />
          ) : (
            <span className="status-dot" />
          )}
          {schedule.complete
            ? "Ranked"
            : competition.comparisons.length
              ? "In progress"
              : "Ready to compare"}
        </span>
      </a>
      <div className="card-body">
        <span className="card-meta">
          {competition.films.length} FILMS <span>·</span>{" "}
          {new Date(competition.createdAt)
            .toLocaleDateString(undefined, { month: "short", day: "numeric" })
            .toUpperCase()}
        </span>
        <h3>
          <a href={href}>{competition.name}</a>
        </h3>
        <p>
          {competition.comparisons.length} choices made
          {!schedule.complete && ` · up to ${schedule.maxQuestions} total`}
        </p>
        <div className="card-actions">
          <a href={href}>
            {schedule.complete
              ? "View ranking"
              : competition.comparisons.length
                ? "Continue comparing"
                : "Start comparing"}{" "}
            <ArrowRight size={16} />
          </a>
          {!schedule.complete && competition.comparisons.length > 0 && (
            <a
              className="preview-link"
              href={`#/competition/${competition.id}/ranking`}
              aria-label={`View current ranking for ${competition.name}`}
            >
              <ChevronRight size={18} />
            </a>
          )}
        </div>
      </div>
    </article>
  );
}
