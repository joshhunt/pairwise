# Pairwise

A frontend-only React app for personal movie rankings. No account, backend, or API key is required.

## Run

Requires Node.js 22 or later.

```sh
npm install
npm run dev
```

Open the URL from Vite. For a production build:

```sh
npm run build
npm run preview
```

Deploy `dist/` to a static host. Hash-based routes do not require server rewrites.

## Docker

Build and run the production image:

```sh
docker build -t pairwise:local .
docker run --rm -p 8080:8080 pairwise:local
```

Open `http://localhost:8080`. The image builds the app with Node.js, then serves the static files with non-root nginx.
The runtime listens on port 8080 and includes an HTTP health check. It does not need a volume or API keys.

Use HTTPS outside localhost. The app uses browser APIs that require a secure context.
Competition data stays in the browser, not the container. A new hostname or port uses a separate browser store.
Export and import a backup to move competitions between origins.

## Container publication

`.github/workflows/container.yml` builds images for `linux/amd64` and `linux/arm64`.
It publishes to GitHub Container Registry at `ghcr.io/<owner>/<repository>`, with the repository path in lowercase.

- Pull requests and non-default branches build without publishing.
- The default branch publishes `latest`, a branch tag, and a `sha-` tag.
- Version tags such as `v1.2.3` publish `1.2.3`, `1.2`, and a `sha-` tag. They do not change `latest`.
- Manual runs publish only from the default branch or a version tag.

The workflow uses `GITHUB_TOKEN` with `contents: read` and `packages: write`. No registry secret or personal token is required.
Repository or organization policies must permit package publication.

After the workflow publishes an image, replace `owner/repository` with the lowercase repository path:

```sh
docker run --rm -p 8080:8080 ghcr.io/owner/repository:latest
```

New packages are private by default. To allow unauthenticated pulls, change the package visibility to public in GitHub.
For a private package, authenticate with `docker login ghcr.io` and a token with `read:packages` access before you pull.

## Use

1. Create a competition and choose a fixed comparison question.
2. Search for films, or paste one title per line. Optional years use `Title (2023)` or `Title | 2023`.
3. Choose a film, select **Too close to call**, or undo the last choice.
4. Pause at any time. The homepage shows saved competitions and their progress.
5. Open the final ranking, or view a provisional ranking from an in-progress competition card.
6. Export a JSON backup to keep the data or move it to another browser.

Desktop shortcuts: left/right arrows choose a film, `T` records a tie, and `Z` undoes the last choice.

## Ranking method

- A shuffled initial order is saved once per competition.
- A deterministic top-down merge sort chooses the draft pairs. Ties keep the current merge order.
- Each film then faces the film two positions below it in the draft.
- For 20 films, the maximum is 69 draft questions and 18 consistency checks: 87 choices total.
- Displayed left/right positions are randomized. The ranking stays hidden during comparisons.
- Bradley–Terry fits all active answers with 300 simultaneous updates. A tie gives each film half a win.
- Each film receives one virtual win and loss against an average film with strength 1. This keeps unbeaten scores finite.
- Bars show strength relative to the top film, not a percentage rating.
- “Too close to call” marks tie participants, directed preference cycles, and adjacent scores with matchup probabilities from 45% to 55%.

Close-call labels are heuristics, not statistical confidence intervals. The app uses one sort and the fixed consistency checks. It does not add adaptive polish rounds.

## Data and replay

The browser saves each choice synchronously in `localStorage` under `pairwise.competitions.v1`. A failed save leaves the last saved state unchanged and shows an error.

Version 1 JSON exports contain:

- Competition ID, name, question, creation and update timestamps.
- Film IDs, titles, available metadata, and the shuffled initial order.
- The scheduler version: `merge-sort-checks-v1`.
- Each active comparison’s ID, displayed left/right IDs, outcome, phase, and timestamp.
- Retracted comparisons with their original answer and retraction timestamp. Undo excludes them from the fit without deleting the record.

An alternate ranking model can consume the active comparisons without repeating any questions. A future scheduler can use the history as evidence, but it cannot recover answers to unasked pairs.

Imports check the data structure and replay the declared scheduler before saving. Imports add missing competition IDs and leave existing IDs unchanged. They do not merge or overwrite a competition.

Data stays in this browser. There is no cloud sync. Clearing site data or using private browsing can delete competitions. Export backups regularly. An unreadable store remains untouched until you explicitly reset it.

## Movie search

Search calls the public [Wikidata API](https://www.wikidata.org/w/api.php) for film metadata and the [Wikipedia API](https://en.wikipedia.org/w/api.php) for artwork. Both support browser requests without a key.

Search needs a network connection. Wikimedia can rate-limit requests, and metadata coverage varies. Artwork is often a theatrical poster, but it is not guaranteed. Missing or failed artwork uses a placeholder. Manual entry does not require a network connection after the app loads.

The optional six-film sample uses poster images hosted by [TMDB](https://www.themoviedb.org/). It contains no fabricated comparisons or rankings. Fonts load from Google Fonts, with local fallbacks.

## Verification

```sh
npm test
npm run build
```

The regression suite covers scheduler replay, orientation, ties, undo, the 20-film bound, consistency checks, score fitting, cycle detection, and archive integrity.
