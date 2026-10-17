import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  Equal,
  Info,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Trophy,
} from "lucide-react";
import type { Competition, Film, Outcome, Pair } from "./types";
import { Poster } from "./components";
import { getSchedule, rankFilms } from "./engine";
import { downloadArchive } from "./storage";

export default function CompetitionView({
  competition,
  view,
  onUpdate,
  onDelete,
  pending,
  saveError,
}: {
  competition: Competition;
  view: "compare" | "ranking";
  onUpdate: (competition: Competition) => Promise<boolean>;
  onDelete: () => Promise<void>;
  pending: boolean;
  saveError: boolean;
}) {
  const schedule = useMemo(() => getSchedule(competition), [competition]);
  const answerTime = useRef(-Infinity);
  const pendingRef = useRef(false);
  const showRanking = view === "ranking" || schedule.complete;
  const base = `#/competition/${competition.id}`;

  async function undo() {
    if (pendingRef.current || pending || !competition.comparisons.length)
      return;
    pendingRef.current = true;
    const last = competition.comparisons[competition.comparisons.length - 1];
    const now = new Date().toISOString();
    try {
      if (
        await onUpdate({
          ...competition,
          comparisons: competition.comparisons.slice(0, -1),
          retractedComparisons: [
            ...(competition.retractedComparisons ?? []),
            { ...last, retractedAt: now },
          ],
          updatedAt: now,
        })
      ) {
        answerTime.current = -Infinity;
        location.hash = `${base}/compare`;
      }
    } finally {
      pendingRef.current = false;
    }
  }

  async function answer(
    pair: Pair,
    leftId: string,
    rightId: string,
    outcome: Outcome,
  ) {
    if (
      pendingRef.current ||
      pending ||
      performance.now() - answerTime.current < 220
    )
      return;
    pendingRef.current = true;
    const now = new Date().toISOString();
    try {
      if (
        await onUpdate({
          ...competition,
          updatedAt: now,
          comparisons: [
            ...competition.comparisons,
            {
              id: crypto.randomUUID(),
              leftId,
              rightId,
              outcome,
              phase: pair.phase,
              timestamp: now,
            },
          ],
        })
      )
        answerTime.current = performance.now();
    } finally {
      pendingRef.current = false;
    }
  }

  return (
    <main className="page-width competition-page">
      <a
        className="back-link"
        href="#/"
        aria-disabled={pending}
        onClick={(event) => {
          if (pendingRef.current || pending) event.preventDefault();
        }}
      >
        <ArrowLeft size={16} /> Your competitions
      </a>
      {showRanking ? (
        <Ranking
          competition={competition}
          complete={schedule.complete}
          onUndo={undo}
          onDelete={onDelete}
          pending={pending}
        />
      ) : (
        <>
          <div className="comparison-topline">
            <div>
              <span className="eyebrow">{competition.name}</span>
              <span className="phase-label">
                {schedule.next?.phase === "insert"
                  ? "03 / New additions"
                  : schedule.next?.phase === "check"
                    ? "02 / Consistency check"
                    : "01 / First impressions"}
              </span>
            </div>
            <span className="saved-label" role="status">
              {pending ? (
                "Saving…"
              ) : saveError ? (
                "Save failed"
              ) : (
                <>
                  <Check size={13} /> Saved on this device
                </>
              )}
            </span>
          </div>
          <div
            className="comparison-progress"
            aria-label={`${competition.comparisons.length} of up to ${schedule.maxQuestions} comparisons answered`}
          >
            <div
              style={{
                width: `${(100 * competition.comparisons.length) / schedule.maxQuestions}%`,
              }}
            />
          </div>
          {schedule.next && (
            <PairChoice
              key={`${competition.comparisons.length}:${schedule.next.firstId}:${schedule.next.secondId}`}
              pair={schedule.next}
              films={competition.films}
              question={competition.question}
              count={competition.comparisons.length}
              max={schedule.maxQuestions}
              onAnswer={answer}
              onUndo={undo}
              canUndo={competition.comparisons.length > 0}
              pending={pending}
            />
          )}
          <p className="comparison-assurance">
            <Info size={15} />{" "}
            {schedule.next?.phase === "insert"
              ? "Place each new film among your earlier choices. Your saved answers stay in place."
              : schedule.next?.phase === "check"
                ? "A second look at nearby films. These checks help the model account for close calls and changed minds."
                : "Trust your first instinct. Your ranking stays hidden so it cannot influence your choices."}
          </p>
          <div className="pause-row">
            <a
              href="#/"
              aria-disabled={pending}
              onClick={(event) => {
                if (pendingRef.current || pending) event.preventDefault();
              }}
            >
              Save & take a break <ArrowRight size={14} />
            </a>
            <span>You can pick up exactly where you left off.</span>
            <a
              href={`${base}/add`}
              aria-disabled={pending}
              onClick={(event) => {
                if (pendingRef.current || pending) event.preventDefault();
              }}
            >
              <Plus size={14} /> Add films
            </a>
          </div>
        </>
      )}
    </main>
  );
}

function PairChoice({
  pair,
  films,
  question,
  count,
  max,
  onAnswer,
  onUndo,
  canUndo,
  pending,
}: {
  pair: Pair;
  films: Film[];
  question: string;
  count: number;
  max: number;
  onAnswer: (
    pair: Pair,
    leftId: string,
    rightId: string,
    outcome: Outcome,
  ) => Promise<void>;
  onUndo: () => Promise<void>;
  canUndo: boolean;
  pending: boolean;
}) {
  const [flipped] = useState(() => Math.random() < 0.5);
  const left = films.find(
    (film) => film.id === (flipped ? pair.secondId : pair.firstId),
  )!;
  const right = films.find(
    (film) => film.id === (flipped ? pair.firstId : pair.secondId),
  )!;

  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (
        event.repeat ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        /INPUT|TEXTAREA|SELECT/.test((event.target as HTMLElement).tagName)
      )
        return;
      if (pending) return;
      if (
        event.key === "ArrowLeft" ||
        event.key === "ArrowRight" ||
        event.key.toLowerCase() === "t"
      ) {
        event.preventDefault();
        onAnswer(
          pair,
          left.id,
          right.id,
          event.key === "ArrowLeft"
            ? "left"
            : event.key === "ArrowRight"
              ? "right"
              : "tie",
        );
      } else if (event.key.toLowerCase() === "z" && canUndo) {
        event.preventDefault();
        onUndo();
      }
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [pair, left.id, right.id, onAnswer, onUndo, canUndo, pending]);

  return (
    <section className="pair-choice" aria-labelledby="comparison-question">
      <div className="comparison-heading">
        <span className="eyebrow">
          CHOICE {String(count + 1).padStart(2, "0")}{" "}
          <span className="muted">/ UP TO {max}</span>
        </span>
        <h1 id="comparison-question">{question}</h1>
        <p>No right answer. Just your answer.</p>
      </div>
      <div className="matchup">
        <button
          className="film-choice"
          disabled={pending}
          onClick={() => onAnswer(pair, left.id, right.id, "left")}
          aria-label={`Choose ${left.title}`}
        >
          <Poster film={left} />
          <div className="film-choice-caption">
            <div>
              <h2>{left.title}</h2>
              <p>
                {[left.year, left.director].filter(Boolean).join(" · ") ||
                  "Your shortlist"}
              </p>
            </div>
            <span className="choose-arrow">
              <ArrowLeft size={18} />
            </span>
          </div>
        </button>
        <span className="versus">or</span>
        <button
          className="film-choice"
          onClick={() => onAnswer(pair, left.id, right.id, "right")}
          disabled={pending}
          aria-label={`Choose ${right.title}`}
        >
          <Poster film={right} />
          <div className="film-choice-caption">
            <div>
              <h2>{right.title}</h2>
              <p>
                {[right.year, right.director].filter(Boolean).join(" · ") ||
                  "Your shortlist"}
              </p>
            </div>
            <span className="choose-arrow">
              <ArrowRight size={18} />
            </span>
          </div>
        </button>
      </div>
      <div className="comparison-controls">
        <button
          className="text-button undo-button"
          disabled={pending || !canUndo}
          onClick={onUndo}
        >
          <RotateCcw size={16} /> Undo <kbd>Z</kbd>
        </button>
        <button
          className="button secondary tie-button"
          disabled={pending}
          onClick={() => onAnswer(pair, left.id, right.id, "tie")}
        >
          <Equal size={18} /> Too close to call <kbd>T</kbd>
        </button>
        <span className="keyboard-note">
          <kbd>←</kbd>
          <kbd>→</kbd> to choose
        </span>
      </div>
    </section>
  );
}

function Ranking({
  competition,
  complete,
  onUndo,
  onDelete,
  pending,
}: {
  competition: Competition;
  complete: boolean;
  onUndo: () => Promise<void>;
  onDelete: () => Promise<void>;
  pending: boolean;
}) {
  const ranked = useMemo(() => rankFilms(competition), [competition]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const films = new Map(competition.films.map((film) => [film.id, film]));
  const leader = ranked[0];
  return (
    <>
      <div className="ranking-heading">
        <div>
          <span className="eyebrow">
            <span className="tiny-line" />{" "}
            {complete ? "THE CHOICES ARE IN" : "A WORK IN PROGRESS"}
          </span>
          <h1>{complete ? "Your personal canon." : "The picture so far."}</h1>
          <p>
            {competition.name} <span>·</span> {competition.films.length} films{" "}
            <span>·</span> {competition.comparisons.length} comparisons
          </p>
        </div>
        <div className="ranking-header-actions">
          <a
            className="button secondary"
            href={`#/competition/${competition.id}/add`}
            aria-disabled={pending}
            onClick={(event) => {
              if (pending) event.preventDefault();
            }}
          >
            <Plus size={16} /> Add films
          </a>
          <button
            className="button secondary"
            disabled={pending}
            onClick={() =>
              downloadArchive([competition], `pairwise-${competition.id}.json`)
            }
          >
            <ArrowDownToLine size={16} /> Export results
          </button>
        </div>
      </div>
      {!complete && (
        <div className="provisional-note">
          <Info size={18} />
          <p>
            This ranking is provisional. More choices will give the model a
            clearer picture.
          </p>
          <a
            href={`#/competition/${competition.id}/compare`}
            aria-disabled={pending}
            onClick={(event) => {
              if (pending) event.preventDefault();
            }}
          >
            Continue comparing <ArrowRight size={16} />
          </a>
        </div>
      )}
      <div className="question-banner">
        <span>THE QUESTION</span>
        <strong>{competition.question}</strong>
      </div>
      {complete && leader && (
        <div className="winner-banner">
          <Poster film={leader.film} />
          <div>
            <span className="eyebrow">
              <Trophy size={14} /> YOUR NUMBER ONE
            </span>
            <h2>{leader.film.title}</h2>
            <p>
              {[leader.film.year, leader.film.director]
                .filter(Boolean)
                .join(" · ")}
            </p>
            {leader.close && (
              <small>A close call, not a clear-cut winner.</small>
            )}
          </div>
          <span className="winner-number">01</span>
        </div>
      )}
      <section className="ranking-list" aria-label="Film ranking">
        <div className="ranking-list-header">
          <span>THE ORDER, ACCORDING TO YOU</span>
          <span>
            RELATIVE STRENGTH <Info size={13} />
          </span>
        </div>
        <ol>
          {ranked.map((item, index) => (
            <li key={item.film.id}>
              <span className={`rank-number ${index === 0 ? "first" : ""}`}>
                {String(index + 1).padStart(2, "0")}
              </span>
              <Poster film={item.film} />
              <div className="rank-film">
                <h3>{item.film.title}</h3>
                <span>
                  {item.film.year || "Year not set"}
                  {item.close && (
                    <span
                      className="close-badge"
                      title={
                        item.cyclic
                          ? "Your answers include a preference cycle involving this film."
                          : item.tied
                            ? "You marked a comparison involving this film as a tie."
                            : "The model gives a nearby film a similar score."
                      }
                    >
                      Too close to call
                    </span>
                  )}
                </span>
              </div>
              <div
                className="score-track"
                aria-label={`Relative strength ${item.relativeScore.toFixed(1)} out of 100`}
              >
                <div style={{ width: `${item.relativeScore}%` }} />
              </div>
              <span className="score-value">
                {item.relativeScore.toFixed(1)}
              </span>
            </li>
          ))}
        </ol>
      </section>
      <div className="ranking-explainer">
        <Sparkles size={19} />
        <div>
          <h3>A ranking, not a verdict.</h3>
          <p>
            Bradley–Terry scores use every answer. Ties count as half a win
            each. A weak prior keeps unbeaten films finite. Bars show strength
            relative to your top film, not a percentage rating.
          </p>
          <p>
            “Too close to call” marks ties, preference cycles, or nearby scores
            with a predicted matchup within 45–55%. It is a caution, not a
            confidence interval.
          </p>
        </div>
      </div>
      <div className="ranking-actions">
        <a
          className="button primary"
          href="#/"
          aria-disabled={pending}
          onClick={(event) => {
            if (pending) event.preventDefault();
          }}
        >
          Back to your competitions <ArrowRight size={16} />
        </a>
        <button
          className="text-button"
          disabled={pending || !competition.comparisons.length}
          onClick={onUndo}
        >
          <RotateCcw size={15} /> {pending ? "Saving…" : "Undo last choice"}
        </button>
      </div>
      <section className="history-section">
        <button
          className="history-toggle"
          onClick={() => setHistoryOpen(!historyOpen)}
          aria-expanded={historyOpen}
        >
          <span>
            Every choice, on the record{" "}
            <small>{competition.comparisons.length} comparisons</small>
          </span>
          <ChevronDown size={18} className={historyOpen ? "rotated" : ""} />
        </button>
        {historyOpen && (
          <>
            <p>
              The export includes film metadata, the initial order, algorithm
              version, timestamps, and each displayed pair and outcome.{" "}
              Retracted answers stay in the export, but do not affect the
              ranking.
            </p>
            <ol className="history-list">
              {competition.comparisons.map((comparison, index) => (
                <li key={comparison.id}>
                  <span>{String(index + 1).padStart(2, "0")}</span>
                  <div>
                    <strong>
                      {comparison.outcome === "tie"
                        ? `${films.get(comparison.leftId)?.title} = ${films.get(comparison.rightId)?.title}`
                        : `${films.get(comparison.outcome === "left" ? comparison.leftId : comparison.rightId)?.title} over ${films.get(comparison.outcome === "left" ? comparison.rightId : comparison.leftId)?.title}`}
                    </strong>
                    <small>
                      {comparison.phase === "insert"
                        ? "New additions"
                        : comparison.phase === "check"
                          ? "Consistency check"
                          : "Merge-sort draft"}{" "}
                      · {new Date(comparison.timestamp).toLocaleString()}
                    </small>
                  </div>
                </li>
              ))}
            </ol>
          </>
        )}
      </section>
      <div className="danger-row">
        <button className="text-button" disabled={pending} onClick={onDelete}>
          <Trash2 size={14} /> {pending ? "Saving…" : "Delete competition"}
        </button>
        <span>Export a backup first if you want to keep the history.</span>
      </div>
    </>
  );
}
