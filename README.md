# Listening Atlas

A personal scrobble-history dashboard. It turns a Last.fm export into an
annotated track library and renders it — listening timelines, artist
trajectories, genre and energy structure, seasonal patterns, and the tracks you
used to play constantly and stopped.

A React SPA over a FastAPI serving layer, backed by an enrichment pipeline.
`tracks.jsonl` and `scrobbles.jsonl` are the source of truth; everything else is
derived.

> **Agents:** start with [CLAUDE.md](CLAUDE.md) — invariants, conventions, and
> gotchas in a fraction of the reading.

---

## Run it

```bash
pip install -r requirements.txt
npm install && npm run build     # compile web/*.jsx → web/app.bundle.js
uvicorn app.main:app             # http://127.0.0.1:8000
```

Only `LASTFM_API_KEY` and `LASTFM_USERNAME` are needed to serve the committed
data and sync new scrobbles. See [.env.example](.env.example) for the rest.

## Dashboard

| Group | View | What it shows |
|---|---|---|
| — | Overview | KPIs, coverage gauges, top artists/tracks, average energy |
| Library | Genre & Energy | Genre shares and measured energy by genre and year, with cross-filtering |
| Library | Albums | Album-level aggregation, gated on a minimum track count |
| Library | Tag Constellation | Tag/style co-occurrence graph, force-laid-out |
| Library | Audio Features | Feature histograms and the energy × valence scatter |
| Library | Coverage | Per-field enrichment coverage and saturation tiers |
| Listening | Listening Map | Hour × weekday matrix and a calendar heatmap |
| Listening | Trajectory | Scrobbles over time (by year or month), or per-artist plays month by month |
| Listening | Seasonal | Per-season favourites with a tracks-and-time drill-down |
| Listening | Forgotten | Tracks with a peak-then-fade listening arc |
| Browse | Tracks | Filterable, paginated track table |
| Data | Scrobble Sync | Pull new scrobbles from Last.fm; run a full refresh |

Most views accept a listening window (`2025`, `2025-03`, `2025-summer`, or
`from:to`) and cross-filter each other.

### Frontend build

The `.jsx` sources are **pre-compiled** into a single minified
`web/app.bundle.js` by [scripts/build_frontend.mjs](scripts/build_frontend.mjs)
using esbuild. There is no in-browser transpile.

```bash
npm run build     # one-shot
npm run dev       # watch mode
```

**After editing any `web/*.jsx`, rebuild and commit the regenerated bundle** —
otherwise the change simply does not appear.

`web/data-processing.js` and `web/data-worker.js` are **not** part of the bundle.
They hold the pure parse/aggregate transforms as plain JS so a Web Worker can run
the initial-load parse off the main thread; the bundle references them as
globals. Edit directly, no rebuild needed.

On first paint the dashboard fetches `/tracks.min.jsonl` — a slimmed projection
of just the fields the UI renders. The full `tracks.jsonl` stays available for
download and through `/api/*`.

Load-time profile: [PERFORMANCE_MAP.md](PERFORMANCE_MAP.md).
Visual-polish research (2026-08, partly built): [docs/WOW_FACTOR_IDEAS.md](docs/WOW_FACTOR_IDEAS.md).

## API

Served by [app/main.py](app/main.py). API routes register before the static mount
so `/api/*` always wins.

**Reads:** `/api/overview` · `/api/genres` · `/api/moods` · `/api/timeline` ·
`/api/time-of-day` · `/api/albums` · `/api/artist-trajectory` · `/api/top` ·
`/api/audio-features` · `/api/saturation` · `/api/tracks` ·
`/api/forgotten-favorites` · `/api/tag-graph` · `/api/integrity` · `/api/config` ·
`/api/lastfm/status`

**Mutations** (require `X-Dashboard-Token`): `POST /api/reload` ·
`POST /api/lastfm/sync` · `POST /api/refresh`

**Raw data:** `/tracks.jsonl` · `/scrobbles.jsonl` · `/tracks.min.jsonl` — all
served with ETag-based conditional GETs so repeat loads are a cheap `304`.

The token comes from same-origin `GET /api/config`. There is **no CORS
middleware, deliberately**: the dashboard is same-origin, and allowing all
origins would let any site the user visits read their full listening history over
the public tunnel. Set `DASHBOARD_TOKEN` to keep the token stable across
restarts.

Responses above 1 KB are gzipped.

---

## Pipeline

Phase execution order is derived from [pipeline_manifest.yaml](pipeline_manifest.yaml),
which is the single source of truth. Adding a phase means adding a manifest entry
*and* implementing the module — the anti-drift test in
[tests/test_pipeline_manifest.py](tests/test_pipeline_manifest.py) catches either
half being missing.

| Phase | Module | Input | Output |
|---|---|---|---|
| 1 | [ingest_scrobbles](pipeline/ingest_scrobbles.py) | `inputs/lastfm_export.json` | `scrobbles.jsonl` |
| 2 | [dedupe](pipeline/dedupe.py) | `scrobbles.jsonl` | `tracks_skeleton.jsonl` |
| A | [enrich_apple_library](pipeline/enrich_apple_library.py) | + `inputs/apple_music_library.xml` | `tracks_with_apple.jsonl` |
| B | [enrich_spotify_ids](pipeline/enrich_spotify_ids.py) | `tracks_with_apple.jsonl` | `tracks_with_spotify.jsonl` |
| 3a | [export_tunemymusic](pipeline/export_tunemymusic.py) | `tracks_skeleton.jsonl` | `inputs/tunemymusic_upload.csv` |
| 3b | _(manual — owner)_ | `inputs/tunemymusic_upload.csv` | `inputs/exportify.csv` |
| 3c | [merge_exportify](pipeline/merge_exportify.py) | + `inputs/exportify.csv` | `tracks_with_audio.jsonl` |
| 4 | [enrich_metadata](pipeline/enrich_metadata.py) | `tracks_with_audio.jsonl` | `tracks_with_metadata.jsonl` |
| 4b | [enrich_discogs](pipeline/enrich_discogs.py) | `tracks_with_metadata.jsonl` | `tracks_with_discogs.jsonl` |
| 4c | [derive_genres](pipeline/derive_genres.py) | `tracks_with_discogs.jsonl` | `tracks_with_genres.jsonl` |
| 4d | [enrich_genre_backfill](pipeline/enrich_genre_backfill.py) | `tracks_with_genres.jsonl` | `tracks_with_genre_backfill.jsonl` |
| 5a | [resolve_isrcs](pipeline/resolve_isrcs.py) | `tracks_with_genre_backfill.jsonl` | `tracks_with_isrcs.jsonl` |
| 4e | [resolve_identity](pipeline/resolve_identity.py) | `tracks_with_isrcs.jsonl` | `tracks_resolved.jsonl` |
| 5 | [check_apple_music](pipeline/check_apple_music.py) | `tracks_resolved.jsonl` | `tracks_with_availability.jsonl` |
| 5b | [enrich_audio_features](pipeline/enrich_audio_features.py) | `tracks_with_availability.jsonl` | `tracks_with_features.jsonl` |
| 6 | [classify_moods](pipeline/classify_moods.py) | + [mood_audit.csv](mood_audit.csv) | `tracks_with_moods.jsonl` |
| 7 | [apply_taste_profile](pipeline/apply_taste_profile.py) | + [taste_profile.md](taste_profile.md) | `tracks_with_taste.jsonl` |
| 8 | [update_tracks](pipeline/update_tracks.py) | `tracks_with_taste.jsonl` | `tracks.jsonl` |

**Optional phases** (`B`, `4b`, `4d`, `6`, `7`) skip gracefully when their
credentials or input files are absent. **`B` and `3a`/`3b`/`3c` are legacy** —
[#37](https://github.com/BFox010/Music-Enrichment/issues/37) replaced the
Spotify-dependent TuneMyMusic/Exportify round-trip with `5a`/`5b`, a chain that
needs no owner action and no Spotify account. All four are `optional: true` and
keep working for tracks the automated chain misses; `3b` no longer pauses a run
when its output is absent.

Within a run, the orchestrator hands each phase the tracks file its nearest
**successful** predecessor wrote *in this run*, so skipping or failing an
optional phase doesn't drop the fields an earlier one added, and a previous
run's intermediate is never read (#98). Each phase's own fallback list is only
for running it standalone.

**Phase 6's mood labels:** `mood_audit.csv` at the repo root is the canonical
hand-labelled set (#66) and the only one a fresh clone has. The older
`inputs/existing_audit.csv` is gitignored and never authoritative: if it is
present, Phase 6 logs a warning and ignores it (#83/F-06). Reconcile any local
edits into `mood_audit.csv`.

```bash
python -m pipeline.run_full_pipeline
python -m pipeline.run_full_pipeline --start-from 4
python -m pipeline.run_full_pipeline --skip-tests --skip-pause
```

### Phase 1 is additive

The owner's export workflow is a partial pull covering "today back to the last
pull", so ingest merges into `scrobbles.jsonl` and dedupes on
`(scrobbled_at, artist_normalized, track_normalized)` rather than overwriting.

A write that would leave *fewer* rows than are already on disk is **refused**.
`scrobbles.jsonl` is the base record every play-weighted number derives from, and
Phase 2 recomputes `play_count`, `first_scrobbled`, `last_scrobbled` and
`peak_year` from whatever survives.

```bash
python -m pipeline.ingest_scrobbles                            # merge (default)
python -m pipeline.ingest_scrobbles --replace                  # rebuild; still refuses to shrink
python -m pipeline.ingest_scrobbles --replace --allow-shrink   # genuinely drop history
```

For incremental updates without a manual export, `POST /api/lastfm/sync`
([app/lastfm_sync.py](app/lastfm_sync.py)) fetches from the last stored timestamp
and appends through the same guarded path.

### On Phase B

Its real output is the **ISRC** — an open standard accepted by ReccoBeats,
MusicBrainz and AcousticBrainz alike, which keeps the audio-feature source
swappable. `spotify_id` is stored because ReccoBeats also accepts it, not as the
identifier of record.

B is the **last-resort resolver**. Phases 5a/5b (issue #37) are the primary
route: MusicBrainz `musicbrainz_id` → ISRC needing no auth, then Deezer name
search, then ReccoBeats for the feature vector itself. B runs earlier in the
chain (after A) but needs Spotify credentials and skips without them. It stays
in the manifest, `optional: true`, for whatever 5a/5b don't resolve. See the
module docstring.

### On phases 3a/3c and 7

These look like playlist machinery. They aren't:

- **3a/3b/3c** exist to acquire *audio features*. The playlist detour was
  always a means, never a feature. #37 superseded them for audio features, but
  they are **not** retirable: the Exportify CSV is also the only bulk source of
  `explicit`, `release_year` and `spotify_id`. The measurement behind that is in
  [docs/capture_coverage_2026-08-24.md](docs/capture_coverage_2026-08-24.md).
- **Phase 7** produces `saturation_tier` and `curation_state` — dashboard-facing
  curation metadata. Its `playlists` field is a grouping label read out of
  `taste_profile.md`, not a generated playlist.

An earlier iteration aimed at a natural-language playlist builder that pushed to
Spotify/Apple. That direction was dropped.

## API reliability

Every phase that hits an external API:

- Caches every response — **successes and failures** — to `.cache/<api>.json`,
  and skips anything already cached.
- **Expires error entries.** A stable negative (`not_found`, `bad_request`) after
  `HTTP_NEGATIVE_TTL_SECONDS` (30 days); a transient one (`auth_error`,
  `max_retries`, `invalid_json`, in-band rate limits) after
  `HTTP_TRANSIENT_TTL_SECONDS` (6 hours). A network blip heals itself on the
  next run instead of freezing that track permanently.
- **Expires search misses too.** An API that answers "no match" with a 200 and
  an empty result (iTunes, Deezer, Discogs, Spotify, ReccoBeats) has that
  answer stored as a `not_found` on the 30-day TTL. Other successes are cached
  until `--force`; Phase 5 re-asks iTunes for a row whose `apple_music_checked_at`
  is older than 90 days. Cache files written before this keep their old empty
  successes until `--force`.
- **Keeps the old value on an error.** A failed lookup is *unknown*, not "not
  available" or "no styles", so the row keeps what it had.
- **Is crash-safe** — flushes its cache from a `finally`, so an interrupted run
  keeps every response it already paid for at the rate limit.
- Retries 429/408/425 and 5xx with exponential backoff up to
  `HTTP_MAX_RETRIES`, waiting for a 429/503 `Retry-After` when sent (capped at
  `HTTP_BACKOFF_MAX`). Any other 4xx fails fast; a 401/403 is logged at ERROR
  and is not retried within the run. After `HTTP_AUTH_BREAKER_THRESHOLD`
  consecutive auth errors the client stops sending requests for the rest of
  the run and logs one ERROR, so a dead credential costs a handful of requests,
  not one per key.
- Logs a cache summary (entries, cached `not_found` vs transient, hits/misses/
  refetches) so a low coverage number traces back to genuine no-match versus a
  cached failure.

| Flag | Effect |
|---|---|
| `--force-errors` | Re-fetch cached failures only, ignoring their TTL. The cheap way to clear poisoned entries. |
| `--force` | Bypass the cache entirely. Slow — each phase logs an ETA first. |

Both dispatch off the manifest's `accepts_force` flag, so a phase only receives
them if its callable actually takes `force=`. Phase B does not.

Shared HTTP layer: [pipeline/_http.py](pipeline/_http.py). Rate limits and TTLs:
[pipeline/config.py](pipeline/config.py).

Provenance is uneven. 5a and B write `isrc_source`/`isrc_retrieved_at`, 5b stamps
`retrieved_at` on the feature vector, Phase 6 writes `mood_source`, and only 4d
writes a full block (`source`, `retrieved_at`, `confidence`). Check a field
before assuming it carries provenance.

## Schema

Canonical version lives in `SCHEMA_VERSION` ([pipeline/config.py](pipeline/config.py)),
currently `6`, mirrored in the manifest. Integer, monotonic.

- Every record emits `_schema_version` as its **first** field. `read_jsonl` also
  loads legacy records without it.
- Writers emit fields in stable order — `FIELD_DEFAULTS` in
  [pipeline/schema.py](pipeline/schema.py) defines it.
- Readers ignore unknown fields; `fill_defaults()` preserves forward-compat.
- Additive fields **do not** bump the version. Breaking renames or removals
  **do**, and require migration tests
  ([tests/test_schema_v6.py](tests/test_schema_v6.py); v5 stays covered as a
  legacy-read compat test in
  [tests/test_schema_v5.py](tests/test_schema_v5.py)).
- v6 (#63) dropped `blacklisted`/`rejected_reason` — playlist-generator
  leftovers computed on every run but rendered nowhere on the dashboard — and
  added `isrc_source`/`isrc_retrieved_at` (#37) as provenance for Phase 5a's
  resolved ISRCs.
- `artwork_url` (+ `artwork_source`, `artwork_retrieved_at`) was added within v6,
  additively. Phase 5a takes Deezer's 250px `cover_medium` from the track it resolved
  the ISRC from; Phase 5 falls back to the iTunes match's cover, rewritten to 300px.
  Both read responses the phases already cache, so no extra requests.

Canonical track identity, used for every cross-phase join:

1. MusicBrainz recording MBID (`musicbrainz_id`)
2. ISRC
3. Normalized artist + track (`artist_normalized` + `track_normalized`)
4. Fallback hash

**Only Phase 4e writes `canonical_track_id`**, recomputing it every run, so it
moves as better identifiers arrive. Every other phase must carry it through
untouched. Phase 8 matches on the id and then the name pair, so a moved id
doesn't orphan a row (#108).

## Where files live

| Path | Contents | Tracked |
|---|---|---|
| `tracks.jsonl` | Canonical enriched library — Phase 8 output | yes |
| `scrobbles.jsonl` | Raw play history — Phase 1 output | yes |
| `taste_profile.md` | Hand-edited curation reference, read by Phase 7 | yes |
| `taste_profile_template.md` | Blank starter for the above | yes |
| `mood_audit.csv` | Canonical hand-labelled mood training set, read by Phase 6 | yes |
| `docs/` | Provenance — audit findings, adjudicated decisions, dated measurements | yes |
| `identity_review.jsonl` | Phase 4e near-misses, regenerated each run | no |
| `taste_profile_unmatched.jsonl` | Phase 7 entries that matched no track (#65) | no |
| `tracks_*.jsonl` | Per-phase intermediates | no |
| `inputs/` | Owner-provided exports and audit CSVs | no |
| `.cache/` | Per-API response caches | no |
| `runs/` | Timestamped pipeline logs | no |
| `views/` | Generated XLSX/CSV from `scripts/make_view.py` | no |

`taste_profile.md` is **never written by the pipeline**. Markdown is truth for
human judgement; JSONL is the derived index, regenerated each run.

## Scripts

| Script | Purpose |
|---|---|
| [library_stats.py](scripts/library_stats.py) | Coverage and distribution pulse-check between runs |
| [coverage_snapshot.py](scripts/coverage_snapshot.py) | Field-coverage snapshot, and before/after diff of two runs |
| [make_view.py](scripts/make_view.py) | XLSX/CSV view of `tracks.jsonl` for inspection |
| [build_label_queue.py](scripts/build_label_queue.py) | Mood-labeling queue ranked by plays explained |
| [write_mood_results.py](scripts/write_mood_results.py) | Replay the committed Claude mood verdicts into the file Phase 6 reads |
| [apply_bass_labels.py](scripts/apply_bass_labels.py) | Re-apply the owner's Heavy Bass overlay — **must follow Phase 8**, see below |
| [backfill_audio_features.py](scripts/backfill_audio_features.py) | Run 5a/5b straight against `tracks.jsonl`, without the intermediate chain |
| [eval_spotify_resolution.py](scripts/eval_spotify_resolution.py) | Precision/recall of the Phase B matcher against known IDs |
| [test_match_variations.py](scripts/test_match_variations.py) | Diagnostic: which name variation recovers an unmatched track |
| [generate_library_js.py](scripts/generate_library_js.py) | Static offline snapshot for the `file://` workflow |
| [build_frontend.mjs](scripts/build_frontend.mjs) | esbuild JSX → `web/app.bundle.js` |

**After any full pipeline run, run `apply_bass_labels.py --apply` after Phase
8.** Heavy Bass cannot come from the centroid — the 9 audio features carry no
bass descriptor, so the measured allowlist withholds it — and the owner's
hand-reviewed verdicts are a durable overlay, not a pipeline output. Phase 8's
rank merge keeps `manual` labels already in `tracks.jsonl`, but a new row, or
one whose identity changed, only gets its verdict back from the overlay. The
overlay's own gaps are #111.

[scripts/archive/](scripts/archive/README.md) holds one-off utilities kept for
provenance. Nothing imports them.

Coverage percentages move whenever the library grows — a fuller export adds
tracks the enrichment phases haven't run across, so coverage can drop without
anything breaking. Run `library_stats.py` rather than trusting a number written
down here.

## Tests

CI runs Python 3.13; the suite also passes on 3.11 and 3.12. Install the
pinned dev set once per interpreter, then run:

```bash
pip install -r requirements.lock   # runtime + pytest, ruff, pip-audit
python -m pytest -q
ruff check .
```

Below 3.11 the suite fails fast with one clear message rather than a cascade of
unrelated failures; see [tests/conftest.py](tests/conftest.py).

Self-contained — temp fixtures, no network, no secrets. CI runs lint, the full
suite, the JS tests and a stale-bundle check on every push to `main` and every
pull request ([.github/workflows/ci.yml](.github/workflows/ci.yml)). A separate
weekly job audits the Python and npm lockfiles
([.github/workflows/audit.yml](.github/workflows/audit.yml)).

`requirements.txt` holds the runtime floors and `requirements-dev.txt` the test
tools. After changing either, regenerate the lock with the command at the top of
`requirements-dev.txt`.

## Reference

- [CLAUDE.md](CLAUDE.md) — agent orientation: invariants, conventions, gotchas
- [docs/apple-music-xml.md](docs/apple-music-xml.md) — iTunes XML field mapping
- [PERFORMANCE_MAP.md](PERFORMANCE_MAP.md) — load-time and compute profile
- [docs/WOW_FACTOR_IDEAS.md](docs/WOW_FACTOR_IDEAS.md) — visual-polish research shortlist (2026-08)

Provenance — decisions and dated measurements, kept because the reasoning is not
recoverable from the code:

- [docs/capture_coverage_2026-08-24.md](docs/capture_coverage_2026-08-24.md) —
  what the 5a/5b chain actually covers versus Exportify, and why 3a/3b/3c stay
- [docs/mood_centroid_decisions.md](docs/mood_centroid_decisions.md) — how the
  mood allowlist was measured, and which labels it withholds
- [docs/blacklist_archive_2026-08.md](docs/blacklist_archive_2026-08.md) — the
  `blacklisted` values as they stood when #63 dropped the field
- [docs/bass_review_2026-06-05.csv](docs/bass_review_2026-06-05.csv) ·
  [docs/claude_mood_verdicts_2026-08-25.jsonl](docs/claude_mood_verdicts_2026-08-25.jsonl)
  — the raw label verdicts the two overlays replay from

Open work is tracked in GitHub issues. The epics are
[#97](https://github.com/BFox010/Music-Enrichment/issues/97) (the 2026-09-25 code
audit) and [#77](https://github.com/BFox010/Music-Enrichment/issues/77) (pipeline
data quality). Figures in an issue body are a snapshot of its filing date —
re-measure before implementing.

The git log is the authoritative history.
