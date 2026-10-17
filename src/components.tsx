import { useState } from "react";
import { ArrowUpRight, Film as FilmIcon, Layers2 } from "lucide-react";
import type { Film } from "./types";
import { MOVIE_SOURCE_URL } from "./movies";

export const SAMPLE_FILMS: Film[] = [
  {
    id: "sample-interstellar",
    title: "Interstellar",
    year: "2014",
    director: "Christopher Nolan",
    poster: "https://image.tmdb.org/t/p/w500/gEU2QniE6E77NI6lCU6MxlNBvIx.jpg",
  },
  {
    id: "sample-grand-budapest",
    title: "The Grand Budapest Hotel",
    year: "2014",
    director: "Wes Anderson",
    poster: "https://image.tmdb.org/t/p/w500/eWdyYQreja6JGCzqHWXpWHDrrPo.jpg",
  },
  {
    id: "sample-parasite",
    title: "Parasite",
    year: "2019",
    director: "Bong Joon Ho",
    poster: "https://image.tmdb.org/t/p/w500/7IiTTgloJzvGI1TAYymCfbfl3vT.jpg",
  },
  {
    id: "sample-aftersun",
    title: "Aftersun",
    year: "2022",
    director: "Charlotte Wells",
    poster: "https://image.tmdb.org/t/p/w500/evKz85EKouVbIr51zy5fOtpNRPg.jpg",
  },
  {
    id: "sample-moonlight",
    title: "Moonlight",
    year: "2016",
    director: "Barry Jenkins",
    poster: "https://image.tmdb.org/t/p/w500/rcICfiL9fvwRjoWHxW8QeroLYrJ.jpg",
  },
  {
    id: "sample-arrival",
    title: "Arrival",
    year: "2016",
    director: "Denis Villeneuve",
    poster: "https://image.tmdb.org/t/p/w500/x2FJsf1ElAgr63Y3PNPtJrcmpoe.jpg",
  },
];

export function Poster({
  film,
  className = "",
}: {
  film: Film;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <div className={`poster ${className}`}>
      {film.poster && !failed ? (
        <img
          src={film.poster}
          alt={`Artwork for ${film.title}`}
          loading="lazy"
          onError={() => setFailed(true)}
        />
      ) : (
        <div className="poster-fallback">
          <FilmIcon size={30} strokeWidth={1} />
          <span>{film.title}</span>
          {film.year && <small>{film.year}</small>}
        </div>
      )}
    </div>
  );
}

export function Brand() {
  return (
    <a className="brand" href="#/" aria-label="Pairwise home">
      <span className="brand-icon">
        <Layers2 size={22} strokeWidth={2} />
      </span>
      pairwise<span className="brand-dot">.</span>
    </a>
  );
}

export function MethodNotes() {
  return (
    <section
      className="method-section"
      id="method"
      aria-labelledby="method-title"
    >
      <div className="method-intro">
        <span className="eyebrow">A LITTLE SCIENCE. ALL YOUR TASTE.</span>
        <h2 id="method-title">
          Not a rating.
          <br />A little perspective.
        </h2>
        <p>
          No stars to overthink. No public scores to sway you. Just two films,
          and your honest opinion.
        </p>
      </div>
      <div className="method-steps">
        <div>
          <span className="step-number">01</span>
          <div>
            <h3>Make your shortlist</h3>
            <p>
              A director’s best work. Your year in cinema. Any collection worth
              putting in order.
            </p>
          </div>
        </div>
        <div>
          <span className="step-number">02</span>
          <div>
            <h3>Take them two at a time</h3>
            <p>
              Merge sort finds the useful questions. A few extra checks make
              room for second thoughts.
            </p>
          </div>
        </div>
        <div>
          <span className="step-number">03</span>
          <div>
            <h3>Find your order</h3>
            <p>
              A Bradley–Terry model weighs every answer, including ties. Close
              calls stay close.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}

export function Footer() {
  return (
    <footer>
      <div className="tmdb-credits">
        <div>
          <h2>Movie data &amp; credits</h2>
          <p>Movie data and posters from TMDB.</p>
        </div>
        <a href={MOVIE_SOURCE_URL} target="_blank" rel="noreferrer">
          <img src="/tmdb-logo.svg" alt="The Movie Database (TMDB)" />
        </a>
        <p>
          This product uses the TMDB API but is not endorsed or certified by
          TMDB.
        </p>
      </div>
      <div className="site-footer">
        <span>Good films. Difficult choices.</span>
        <span>
          <span className="privacy-dot" /> Stored on this device. Yours to
          export.
        </span>
        <a
          href="#/#method"
          onClick={() =>
            setTimeout(
              () =>
                document
                  .getElementById("method")
                  ?.scrollIntoView({ behavior: "smooth" }),
              50,
            )
          }
        >
          The method <ArrowUpRight size={13} />
        </a>
      </div>
    </footer>
  );
}
