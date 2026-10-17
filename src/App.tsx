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
import { getSchedule } from "./engine";
import {
  downloadArchive,
  downloadText,
  parseArchive,
  readCompetitions,
  saveCompetitions,
  shuffledIds,
  STORAGE_KEY,
} from "./storage";
import CreateCompetition from "./CreateCompetition";
import CompetitionView from "./CompetitionView";

export default function App() {
  const [initial] = useState(readCompetitions);
  const [competitions, setCompetitions] = useState(initial.competitions);
  const [loadError, setLoadError] = useState(initial.error);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [route, setRoute] = useState(location.hash.slice(1) || "/");
  const importRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const navigate = () => {
      setRoute(location.hash.slice(1) || "/");
      window.scrollTo(0, 0);
      setError("");
      setNotice("");
    };
    const synchronize = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY && event.key !== null) return;
      const next = readCompetitions();
      setCompetitions(next.competitions);
      setLoadError(next.error);
    };
    window.addEventListener("hashchange", navigate);
    window.addEventListener("storage", synchronize);
    return () => {
      window.removeEventListener("hashchange", navigate);
      window.removeEventListener("storage", synchronize);
    };
  }, []);

  function persist(next: Competition[]) {
    if (loadError) {
      setError(
        "Download and reset the unreadable browser data before you continue.",
      );
      return false;
    }
    try {
      saveCompetitions(next);
      setCompetitions(next);
      setError("");
      return true;
    } catch {
      setError(
        "Your browser could not save this change. Free some storage or allow site storage, then try again. Your last saved answer is unchanged.",
      );
      return false;
    }
  }

  function create(name: string, question: string, films: Film[]) {
    const now = new Date().toISOString();
    const competition: Competition = {
      id: crypto.randomUUID(),
      name,
      question,
      films,
      initialOrder: shuffledIds(films),
      comparisons: [],
      createdAt: now,
      updatedAt: now,
      algorithm: "merge-sort-checks-v1",
    };
    if (persist([competition, ...competitions]))
      location.hash = `/competition/${competition.id}/compare`;
  }

  function update(competition: Competition) {
    return persist(
      competitions.map((item) =>
        item.id === competition.id ? competition : item,
      ),
    );
  }

  async function importFile(file: File) {
    try {
      const incoming = parseArchive(JSON.parse(await file.text()));
      const existingIds = new Set(competitions.map((item) => item.id));
      const additions = incoming.filter((item) => !existingIds.has(item.id));
      if (persist([...additions, ...competitions]))
        setNotice(
          `Imported ${additions.length} ${additions.length === 1 ? "competition" : "competitions"}. ${incoming.length - additions.length} existing competitions left unchanged.`,
        );
    } catch {
      setError(
        "This file is not a valid Pairwise export. No saved data changed.",
      );
    }
  }

  const segments = route.split("/");
  const selected =
    segments[1] === "competition"
      ? competitions.find((item) => item.id === segments[2])
      : undefined;
  const home = route === "/" || route === "/#method";

  return (
    <div className="app-shell">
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
      {(error || loadError) && (
        <div className="page-width error-banner" role="alert">
          <span>{loadError || error}</span>
          {loadError ? (
            <div>
              <button
                onClick={() => {
                  try {
                    downloadText(
                      localStorage.getItem(STORAGE_KEY) || "",
                      "pairwise-recovery.json",
                    );
                  } catch {
                    setError("Browser storage is unavailable.");
                  }
                }}
              >
                Download raw backup
              </button>
              <button
                onClick={() => {
                  if (
                    confirm(
                      "Reset unreadable Pairwise data on this device? Download a backup first.",
                    )
                  ) {
                    try {
                      localStorage.removeItem(STORAGE_KEY);
                      setLoadError("");
                      setCompetitions([]);
                      setError("");
                    } catch {
                      setError("Browser storage is unavailable.");
                    }
                  }
                }}
              >
                Reset browser data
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
      {home ? (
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
                  onClick={() => importRef.current?.click()}
                >
                  <Upload size={15} /> Import
                </button>
                <button
                  className="text-button"
                  disabled={!competitions.length}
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
              accept="application/json,.json"
              aria-label="Import competitions"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void importFile(file);
                event.target.value = "";
              }}
            />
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
                  onClick={() =>
                    create(
                      "A few modern favorites",
                      "Which film do you prefer?",
                      SAMPLE_FILMS,
                    )
                  }
                >
                  Try 6 films <ArrowRight size={16} />
                </button>
              </div>
            )}
            <p className="library-note">
              <ShieldCheck size={13} /> Saved in this browser, not the cloud.
              Export a backup to keep your choices safe.
            </p>
          </section>
          <MethodNotes />
        </main>
      ) : route === "/new" ? (
        <CreateCompetition onCreate={create} />
      ) : selected ? (
        <CompetitionView
          key={selected.id}
          competition={selected}
          view={segments[3] === "ranking" ? "ranking" : "compare"}
          onUpdate={update}
          onDelete={() => {
            if (
              confirm(
                `Delete “${selected.name}” and its comparison history? This cannot be undone.`,
              ) &&
              persist(competitions.filter((item) => item.id !== selected.id))
            )
              location.hash = "/";
          }}
        />
      ) : (
        <main className="page-width missing-page">
          <Clapperboard size={40} />
          <h1>That competition is not here.</h1>
          <p>
            It may be saved in another browser. You can import a backup from the
            homepage.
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
