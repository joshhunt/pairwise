# Pairwise

A React app for personal movie rankings, with an Express server for TMDB search and optional private sync.
The browser saves competitions offline in IndexedDB. RxDB replicates them to a shared SQLite workspace when you enable sync.

## Run

Use Node.js 24 LTS. `.node-version` pins the current version to 24.22.0.
Select this version with your Node version manager before installing dependencies.

```sh
npm install
cp .env.example .env
```

Set `TMDB_READ_ACCESS_TOKEN` in `.env` with the credential described below. Then start both development servers:

```sh
npm run dev
```

Open `http://localhost:5173`. Vite forwards `/api` and `/healthz` to the backend on port 8080.
`PORT` changes the backend port and the development proxy target. `HOST` controls the backend listen address.
Local environment values load from `.env`. They do not enter the frontend bundle.

For production:

```sh
npm run build
npm start
```

Open `http://localhost:8080`. Express serves the built frontend and API from the same origin.
The frontend uses hash-based routes. A static-only host is no longer sufficient for movie search.

## Private sync

Sync is optional. Without `SYNC_SECRET`, the server does not open a database, and competitions stay in each browser.
Every connected browser shares one workspace. There are no user accounts or per-user permissions.

1. Generate a secret:

   ```sh
   node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
   ```

2. Add the secret to the server's `.env`:

   ```dotenv
   SYNC_SECRET=paste-the-generated-secret-here
   ```

3. Restart the server.
4. Open **Sync**, enter the same secret, and select **Connect sync** on each browser.

The secret must contain at least 32 printable ASCII characters, without surrounding whitespace.
The server uses `SQLITE_PATH`, which defaults to `data/pairwise.sqlite`. It creates the parent directory if necessary.
Keep the secret out of `VITE_` variables, images, source files, and public URLs.

Connecting uploads existing local competitions and downloads the server's competitions.
The browser remembers the secret in device-only IndexedDB settings. Exports and replicated documents never contain the secret.
Anyone with the secret can read, change, and delete the entire workspace. Use HTTPS outside localhost.

After the app loads, comparisons, undo, imports, and exports work without a server connection.
A fresh page load still needs the application files. This feature does not install an offline app shell.
Local saves do not wait for the network. RxDB retries failed requests and resumes from durable checkpoints.
Other browsers discover changes within about five seconds. **Sync now** requests an immediate catch-up.
**Disconnect** stops replication and forgets the saved secret. It does not delete local or server competitions.

### Concurrent edits and deletion

Competition histories have a strict answer order. Sync never combines answer arrays from different branches.
The server version keeps the original competition ID. A divergent offline edit becomes a separate competition named **(conflict copy)**.
Each copy retains its complete film list, active answers, retractions, and insertion boundary.
Repeated retries reuse the same copy ID. You can continue either competition independently.

Deletion wins over a concurrent edit, but sync preserves the edit as a conflict copy.
Deletion markers retain only the competition ID, not film details or answers. They remain in SQLite to prevent the deleted original from returning.
Review conflict copies before deleting them. Sync is not a substitute for an independent backup.

Normal server restarts preserve the workspace identity and checkpoints.
If the server database changes or an older backup resets its checkpoint, sync stops with an error.
Select **Sync now** or reconnect to start a full catch-up without deleting local competitions.
Connected browsers can repopulate a restored backup with their local changes.
For backup-only recovery, use a new secret and a clean browser profile.

### Replication library

[RxDB's replication engine](https://rxdb.info/replication.html) supplies the durable change queue, checkpoints, retry handling, and conflict callbacks.
Its free [Dexie storage](https://rxdb.info/rx-storage-dexie.html) uses IndexedDB. No paid plugin or external sync service is required.
The Express endpoints implement RxDB's [HTTP protocol](https://rxdb.info/replication-http.html) over Node's built-in SQLite driver.
SQLite uses WAL and full synchronous commits. Pushes check the assumed server state inside a write transaction.
Pull checkpoints use a server-assigned sequence, not device clocks.
Each checkpoint also carries a durable random commit token. A restored database cannot silently reuse an old sequence for different data.

[Electric](https://electric.ax/docs/sync/) and [PowerSync](https://docs.powersync.com/configuration/source-db/setup) do not support SQLite as the source database.
[Dexie.Syncable](https://github.com/dexie/Dexie.js#legacy-addons-dexie-observable-dexie-syncable) is deprecated.

## TMDB credential setup

1. Create an account at [TMDB](https://www.themoviedb.org/).
2. Open [Settings → API](https://www.themoviedb.org/settings/api).
3. Register a developer application for non-commercial use and complete the application form.
4. Copy **API Read Access Token** from the API settings page.
5. Paste the raw token into `.env`:

```dotenv
TMDB_READ_ACCESS_TOKEN=your_api_read_access_token
PORT=8080
HOST=0.0.0.0
```

Use the long API Read Access Token, not the shorter v3 API key or a user-session token.
Do not include quotes or the `Bearer ` prefix in the value. The server adds the authorization header.
Do not use a `VITE_` variable, put the token in a Docker build argument, or commit `.env`.

The server calls TMDB's v3 `/search/movie` endpoint with application-level Bearer authentication.
No TMDB login or user-session authorization is required for people who use the app.

`GET /api/movies/match?title=...&year=...` resolves a unique title-and-release-year match to TMDB metadata.
Ambiguous matches return `film: null` instead of the first search result.
TMDB developer access is free for non-commercial use with the required attribution. Commercial use requires a separate agreement.
See [TMDB authentication](https://developer.themoviedb.org/docs/authentication-application) and [usage requirements](https://developer.themoviedb.org/docs/faq).

Without a token, the app, manual film entry, and existing competitions work.
Movie search and Letterboxd matching show a configuration error.
Search and matching have no user authentication. A publicly reachable server can consume your TMDB quota even though it hides the token.

## Docker

Build and run the production image:

```sh
docker build -t pairwise:local .
docker run --rm --env-file .env -v pairwise-data:/data -p 8080:8080 pairwise:local
```

Open `http://localhost:8080`. The image builds the frontend and server with Node.js, then runs Express as the non-root `node` user.
The runtime listens on port 8080 and includes an HTTP health check at `/healthz`.
Supply `TMDB_READ_ACCESS_TOKEN` and, for sync, `SYNC_SECRET` at container startup. Image builds do not need either secret.

Local-network access works over HTTP, for example `http://10.0.0.23:8080`. IDs use `crypto.getRandomValues`, which does not require HTTPS.
Use HTTPS for deployments outside localhost to protect the sync secret and competition data.
The image sets `SQLITE_PATH=/data/pairwise.sqlite`. The named `pairwise-data` volume keeps server data when you replace the container.
Do not override this path with a relative host path in `.env`. A bind-mounted data directory must be writable by the container's `node` user.
A new protocol, hostname, or port uses a separate browser store. Connect sync or import a backup to load your competitions there.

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
docker run --rm --env-file .env -v pairwise-data:/data -p 8080:8080 ghcr.io/owner/repository:latest
```

New packages are private by default. To allow unauthenticated pulls, change the package visibility to public in GitHub.
For a private package, authenticate with `docker login ghcr.io` and a token with `read:packages` access before you pull.

## Use

1. Create a competition and choose a fixed comparison question.
2. Add films with search, a pasted list, or a Letterboxd export ZIP.
3. Choose a film, select **Too close to call**, or undo the last choice.
4. Pause at any time. The homepage shows saved competitions and their progress.
5. Open the final ranking, or view a provisional ranking from an in-progress competition card.
6. Export a JSON backup to keep the data or move it to another browser.

Desktop shortcuts: left/right arrows choose a film, `T` records a tie, and `Z` undoes the last choice.

### Delete a ranking

Export a backup first if you want to keep the history.
Choose **Delete** beside **Export results** on a final or provisional ranking.
Confirm to remove the competition, its films, and comparison history. Deletion cannot be undone.

### Add films to an existing competition

Choose **Add films** from a competition's comparison screen or ranking.
Add one or more films with search, a pasted list, or a Letterboxd ZIP, then choose **Add to competition**.
Earlier films, answers, and undo history stay intact. Cancel with **Back to comparisons** without saving.

For a running “films of the year” competition, import your latest Letterboxd ZIP and select the same release year.
Films already in the competition are skipped. Only new films are matched with TMDB and added to the shortlist.

### Import from Letterboxd

1. Export your Letterboxd data as a ZIP file.
2. On the create or **Add films** screen, choose **Letterboxd ZIP** and select the ZIP.
3. Choose a **Release year** to preview watched films released in that year.
4. Add the films for that year to your shortlist.
5. After TMDB matching finishes, save the shortlist to the competition.

The importer reads only `watched.csv` and uses its `Year` column, not watch dates.
It ignores ratings, reviews, diary entries, and watchlist files.

A unique title-and-release-year match supplies the TMDB ID, canonical title, year, and available poster.
Unmatched or ambiguous films keep their Letterboxd details and appear in a review list.
Matching errors leave the existing shortlist unchanged.

The ZIP and full watched list stay in browser memory. The ZIP is not uploaded.
Selected film titles and release years pass through the server to TMDB for matching.
Leaving or reloading the film-selection screen clears the import.
Only films saved to a competition are kept.

## Ranking method

- A shuffled original order is saved once per competition. Later additions append in selection order.
- A deterministic top-down merge sort chooses draft pairs for the original films. Ties keep the current merge order.
- Each original film then faces the film two positions below it in the draft.
- For 20 films, the maximum is 69 draft questions and 18 consistency checks: 87 choices total.
- After any pending draft questions and consistency checks, new films are binary-inserted in queue order. Each needs at most `ceil(log2(n + 1))` comparisons with `n` films already placed. Ties keep established films ahead.
- Displayed left/right positions are randomized. The ranking stays hidden during comparisons.
- Bradley–Terry fits all active answers with 300 simultaneous updates. A tie gives each film half a win.
- Each film receives one virtual win and loss against an average film with strength 1. This keeps unbeaten scores finite.
- Bars show strength relative to the top film, not a percentage rating.
- “Too close to call” marks tie participants, directed preference cycles, and adjacent scores with matchup probabilities from 45% to 55%.

Close-call labels are heuristics, not statistical confidence intervals. The app does not add adaptive polish rounds.

### View-only Elo and TrueSkill replays

Use **Ranking model** on a final or provisional ranking to compare the default Bradley–Terry order with:

- **Elo**: starts at 1500, with `K = 32` and a 400-point logistic scale. Ties count as half a point.
- **[TrueSkill](https://www.microsoft.com/en-us/research/project/trueskill-ranking-system/)**: starts with `μ = 25`, `σ = 25/3`, `β = 25/6`, `τ = 25/300`, and a 10% draw probability. Films sort by conservative score `μ − 3σ`; the view also shows mean `μ` and uncertainty `σ`.

Both models replay all active answers in saved order, including consistency checks and new-film insertions. Undone answers are excluded.
Each replay starts from fresh ratings. Answer order can affect both models.
`+N` and `−N` below each preview position show places gained or lost relative to Bradley–Terry. `0` means unchanged.

The selection and results exist only in React memory. They never enter IndexedDB, local or session storage, cookies, URLs, exports, or server replication.
Leaving or reloading the ranking resets the model to Bradley–Terry.
Exports retain the original competition data. Comparison scheduling, saved answers, revisions, and future comparisons do not change.

Replay code loads only when needed. The TrueSkill dependency is pinned to avoid [affected MathJS releases](https://github.com/advisories/GHSA-29qv-4j9f-fjw5), with a scoped [patched UUID override](https://github.com/advisories/GHSA-w5hq-g745-h8pq).

## Data and replay

The browser uses an RxDB database named `pairwise-sync`, with Dexie-backed IndexedDB storage.
Each write uses a transaction. The interface advances only after the transaction commits.
A failed save leaves the last committed state unchanged and shows an error.

Each competition is one document. Its film metadata, ordered active answers, and retracted answers commit together.
The document also carries a change ID and an optional conflict-source ID. RxDB manages local revisions and replication checkpoints separately.

Films belong to a competition. A metadata change cannot alter another competition's saved film details.
An update or delete checks the stored revision. A stale browser tab cannot overwrite a newer save.
Imports validate the complete archive before a bulk write. Existing IDs, including deletion markers, are skipped.
Deletes atomically replace the payload with an ID-only deletion marker.

On first load, Pairwise copies the legacy `pairwise` database into RxDB.
It advances the legacy schema before reading, so older app tabs cannot write after the snapshot.
A successful copy removes the old stores and keeps a completion marker. A failed copy keeps the source data for retry.
If an upgrade reports blocked storage, close the older tabs and reload.

### Export and replay

Version 1 JSON exports contain:

- Competition ID, name, question, creation and update timestamps.
- Film IDs, titles, available metadata, and the shuffled initial order.
- When films have been added, `initialFilmCount` fixes the original sort/check set. Later IDs in the initial order form the insertion queue.
- The scheduler version: `merge-sort-checks-v1`.
- Each active comparison’s ID, displayed left/right IDs, outcome, phase (`draft`, `check`, or `insert`), and timestamp.
- Retracted comparisons with their original answer and retraction timestamp. Undo excludes them from the fit without deleting the record.

An alternate ranking model can consume the active comparisons without repeating any questions. A future scheduler can use the history as evidence, but it cannot recover answers to unasked pairs.

Imports check the data structure and replay the declared scheduler before saving. Imports add missing competition IDs and leave existing IDs unchanged. They do not merge or overwrite a competition.

Clearing site data or using private browsing can delete unsynced competitions. Sync protects only changes that reach the server.
Export backups regularly. Browser storage errors never trigger an automatic reset.

## Movie search

The frontend calls the same-origin `/api/movies/search?q=...` endpoint.
The server calls [TMDB movie search](https://developer.themoviedb.org/reference/search-movie) with its server-only token.
Results include stable TMDB IDs, release years, and poster URLs when available. Existing saved film IDs and metadata remain unchanged.

Search needs a network connection. Missing credentials, rejected credentials, rate limits, and upstream failures produce explicit errors.
Missing or failed posters use a placeholder. Manual entry does not need a network connection after the app loads.
The app includes TMDB credits and the required attribution notice.

The optional six-film sample uses poster images hosted by [TMDB](https://www.themoviedb.org/). It contains no fabricated comparisons or rankings. Fonts load from Google Fonts, with local fallbacks.

## Verification

```sh
npm test
npm run build
```

The regression suite covers ranking, replay, archive integrity, local revisions, migration, conflict copies, SQLite checkpoints, authentication, API errors, and static-file serving.
