"""Phase 4b — Discogs styles enrichment.

Queries ``database/search`` and takes ``style`` off the best-matching release →
``discogs_styles`` (e.g. ``["Conscious", "Boom Bap"]``, ``[]`` on no match, left
as it was on an API error).
Discogs is release-oriented, so the search is ``artist`` + ``release_title``
(the album), falling back to ``artist`` + ``track`` for rows with no album.

Cache ``.cache/discogs.json`` is keyed by (artist, album), so a 20-track album
costs ONE call rather than 20.

Requires ``DISCOGS_TOKEN`` in ``.env``; without it, raises
``MissingCredentialsError``, which the orchestrator SKIPs (the phase is optional).

Usage:
    python -m pipeline.enrich_discogs
"""

from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path
from typing import Any

from dotenv import load_dotenv

from pipeline._http import FORCE_OFF, KIND_NOT_FOUND, RateLimitedClient, classify_empty
from pipeline.config import (
    MissingCredentialsError,
    DISCOGS_API_ROOT,
    DISCOGS_CACHE,
    DISCOGS_RATE_LIMIT,
    REPO_ROOT,
    TRACKS_WITH_DISCOGS_PATH,
    TRACKS_WITH_METADATA_PATH,
    configure_logging,
    get_logger,
)
from pipeline.schema import atomic_open

log = get_logger(__name__)

DISCOGS_SEARCH_URL: str = DISCOGS_API_ROOT.rstrip("/") + "/database/search"

# Input preference: with_metadata (Phase 4 output) → with_audio → skeleton
DEFAULT_INPUT = TRACKS_WITH_METADATA_PATH

# Cap styles per track so a noisy compilation can't bloat the field.
MAX_STYLES: int = 6


def _extract_discogs_match(
    response: Any, *, max_styles: int = MAX_STYLES
) -> tuple[list[str], list[str], str | None]:
    """Pull ``(styles, genres, title)`` off the top Discogs search result only.

    Styles and genres are de-duplicated and order-preserving; styles are capped
    at ``max_styles``. ``genre`` is Discogs' broad top-level label (Hip Hop,
    Rock, Funk / Soul); ``title`` is the matched release as "Artist - Title",
    kept so a wrong match can be spotted. Returns ``([], [], None)`` on error
    responses or no results.
    """
    if not isinstance(response, dict) or response.get("_error"):
        return [], [], None
    results = response.get("results") or []
    if not isinstance(results, list) or not results or not isinstance(results[0], dict):
        return [], [], None
    # A later result can be a different release; its styles would be attributed
    # to this album even though the top match has no styles.
    result = results[0]

    def unique_strings(value: Any) -> list[str]:
        if not isinstance(value, list):
            return []
        seen: set[str] = set()
        return [s for s in value if isinstance(s, str) and s.strip()
                and not (s in seen or seen.add(s))]

    title = result.get("title")
    return (unique_strings(result.get("style"))[:max_styles],
            unique_strings(result.get("genre")), title if isinstance(title, str) else None)


def _extract_discogs_styles(response: Any, *, max_styles: int = MAX_STYLES) -> list[str]:
    """Return the top result's de-duplicated styles, capped at ``max_styles``."""
    return _extract_discogs_match(response, max_styles=max_styles)[0]


def _query_for_track(track: dict, token: str) -> tuple[dict[str, Any], str]:
    """Build the Discogs search params + cache key for a track.

    Prefer an album (release_title) search — Discogs is release-oriented and
    that matches far better than a track-title search. Cache key is keyed by
    (artist, album) so tracks sharing an album collapse to one API call.
    """
    album = (track.get("album") or "").strip()
    base = {"artist": track["artist"], "type": "release", "token": token, "per_page": 5}
    if album:
        params = {**base, "release_title": album}
        cache_key = f"{track['artist_normalized']}|album:{album.lower()}"
    else:
        params = {**base, "track": track["track"]}
        cache_key = f"{track['artist_normalized']}|track:{track['track_normalized']}"
    return params, cache_key


def enrich(
    input_path: Path | None = None,
    output_path: Path = TRACKS_WITH_DISCOGS_PATH,
    run_log_path: Path | None = None,
    *,
    limit: int | None = None,
    force: str = FORCE_OFF,
) -> dict[str, int]:
    """Enrich tracks with Discogs styles.

    Parameters
    ----------
    input_path: Path | None
        Defaults to ``tracks_with_metadata.jsonl``, then
        ``tracks_with_audio.jsonl``, then the skeleton — first that exists.
    limit: int | None
        Process only the first N tracks (debug/dry-run). None = all.
    force: str
        Cache force mode — see ``pipeline._http.FORCE_MODES``.
    """
    configure_logging(run_log_path)
    log.info("=== Phase 4b: Discogs styles ===")

    load_dotenv(REPO_ROOT / ".env")
    token = os.getenv("DISCOGS_TOKEN")
    if not token:
        log.error("DISCOGS_TOKEN not set in .env")
        raise MissingCredentialsError("DISCOGS_TOKEN missing")
    # Discogs requires a descriptive User-Agent; reuse the MusicBrainz one if set.
    user_agent = os.getenv("MUSICBRAINZ_USER_AGENT") or "MusicEnrichment/1.0"

    if input_path is None:
        input_path = DEFAULT_INPUT if DEFAULT_INPUT.exists() else (
            REPO_ROOT / "tracks_with_audio.jsonl"
        )
        if not input_path.exists():
            input_path = REPO_ROOT / "tracks_skeleton.jsonl"
    log.info("Input : %s", input_path)
    log.info("Output: %s", output_path)
    log.info("Cache : %s", DISCOGS_CACHE)

    if not input_path.exists():
        raise FileNotFoundError(input_path)

    tracks: list[dict] = []
    with open(input_path, "r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line:
                tracks.append(json.loads(line))
    if limit is not None:
        tracks = tracks[:limit]
    log.info("Tracks to enrich: %d", len(tracks))

    client = RateLimitedClient(
        DISCOGS_CACHE,
        rate_per_second=DISCOGS_RATE_LIMIT,
        user_agent=user_agent,
        flush_every=25,
        force=force,
    )
    client.warn_if_forced(len(tracks))

    stats = {
        "total": len(tracks),
        "with_styles": 0,
        "no_styles": 0,
        "errors": 0,
        "cache_entries": len(client.cache),
    }
    t0 = time.monotonic()
    enriched: list[dict] = []

    # finally, not a trailing call: an interrupt mid-loop must still persist
    # every response already paid for at the Discogs rate limit.
    try:
        for i, track in enumerate(tracks, start=1):
            params, cache_key = _query_for_track(track, token)
            response = client.get(
                DISCOGS_SEARCH_URL, params, cache_key, classify=classify_empty("results")
            )

            # not_found is a checked miss and falls through to []. Don't write []
            # on any other error: an outage is unknown, not "no styles".
            if (isinstance(response, dict) and response.get("_error")
                    and response["_error"] != KIND_NOT_FOUND):
                stats["errors"] += 1
            else:
                styles, genres, title = _extract_discogs_match(response)
                track["discogs_styles"] = styles
                track["discogs_genres"] = genres
                track["discogs_match_title"] = title
                if styles:
                    stats["with_styles"] += 1
                else:
                    stats["no_styles"] += 1
            # Keep downstream genre field present without overwriting it
            track.setdefault("genres", [])
            enriched.append(track)

            if i % 250 == 0 or i == len(tracks):
                elapsed = time.monotonic() - t0
                rate = i / elapsed if elapsed > 0 else 0
                log.info(
                    "Progress: %d/%d (%.1f%%) — %.2f tracks/sec — with_styles=%d no_styles=%d errors=%d",
                    i, len(tracks), 100 * i / len(tracks),
                    rate, stats["with_styles"], stats["no_styles"], stats["errors"],
                )
    finally:
        client.flush()
    stats.update(client.stats)

    with atomic_open(output_path) as fh:
        for row in enriched:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")

    log.info(
        "Phase 4b done: %d/%d with styles (%.1f%%) — %d no-style, %d errors",
        stats["with_styles"], stats["total"],
        100 * stats["with_styles"] / stats["total"] if stats["total"] else 0,
        stats["no_styles"], stats["errors"],
    )
    log.info("  %s", client.cache_summary())
    log.info("Wrote → %s", output_path)
    return stats


if __name__ == "__main__":
    stats = enrich()
    sys.exit(0 if stats["with_styles"] > 0 else 1)
