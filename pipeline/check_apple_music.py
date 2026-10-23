"""Phase 5 — Apple Music availability check via iTunes Search API.

Queries ``itunes.apple.com/search?entity=song&country=us`` and matches back. Sets:
  - apple_music_available: bool   — *probable*, not confirmed; iTunes Search has
                                    known false positives
  - apple_music_id: str | None    — Apple's trackId, NOT iTunes Persistent ID
  - apple_music_checked_at: str   — ISO date
  - artwork_url (+ artwork_source, artwork_retrieved_at) — the match's cover,
    upsized; only where Phase 5a left the row without Deezer artwork

Cache ``.cache/apple_music.json``, keyed ``artist_norm|track_norm``. A row whose
``checked_at`` is past ``APPLE_MUSIC_CACHE_DAYS`` re-asks iTunes, bypassing the
HTTP cache for that call; ``force`` bypasses the gate and the cache everywhere.
An API error leaves the row's previous answer in place: unknown, not unavailable.

Usage:
    python -m pipeline.check_apple_music
"""

from __future__ import annotations

import json
import re
import sys
import time
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
from typing import Any

from pipeline._http import FORCE_OFF, KIND_NOT_FOUND, RateLimitedClient, classify_empty
from pipeline.config import (
    APPLE_MUSIC_CACHE,
    APPLE_MUSIC_CACHE_DAYS,
    ITUNES_RATE_LIMIT,
    ITUNES_SEARCH_API,
    REPO_ROOT,
    TRACKS_WITH_AVAILABILITY_PATH,
    TRACKS_WITH_DISCOGS_PATH,
    TRACKS_RESOLVED_PATH,
    TRACKS_WITH_GENRE_BACKFILL_PATH,
    TRACKS_WITH_ISRCS_PATH,
    TRACKS_WITH_GENRES_PATH,
    TRACKS_WITH_METADATA_PATH,
    configure_logging,
    get_logger,
)
from pipeline.normalize import normalize_artist, normalize_track
from pipeline.schema import atomic_open

log = get_logger(__name__)

# Standalone fallback, deepest first in manifest order: 4e, 5a (runs before 4e),
# 4d, 4c, 4b, 4. Don't promote an earlier file: it silently drops the later
# phases' work, and skipping 4e leaves duplicate canonical_track_ids.
_INPUT_PRIORITY = [
    TRACKS_RESOLVED_PATH,
    TRACKS_WITH_ISRCS_PATH,
    TRACKS_WITH_GENRE_BACKFILL_PATH,
    TRACKS_WITH_GENRES_PATH,
    TRACKS_WITH_DISCOGS_PATH,
    TRACKS_WITH_METADATA_PATH,
    REPO_ROOT / "tracks_with_apple.jsonl",
]
DEFAULT_INPUT = TRACKS_RESOLVED_PATH


def _best_match(response: Any, artist_norm: str, track_norm: str) -> dict[str, Any] | None:
    """Pick the iTunes Search result whose normalized artist+track matches best.

    Strategy: exact normalized match on both artist and track wins. If no
    exact match, return None (we'd rather report "not available" than guess).
    """
    if not isinstance(response, dict):
        return None
    if response.get("_error"):
        return None
    results = response.get("results") or []
    for r in results:
        if not isinstance(r, dict):
            continue
        r_artist = r.get("artistName") or ""
        r_track = r.get("trackName") or ""
        if (normalize_artist(r_artist) == artist_norm
                and normalize_track(r_track) == track_norm):
            return r
    return None


# The CDN renders the size named in the final URL segment; every cached
# artworkUrl100 ends ``/100x100bb.jpg`` (56k URLs, 2026-10-09). 300px matches 5a's
# 250px Deezer covers: sharp on a 44px tile at 3x, ~1 MB for a 60-album page
# where 1000px covers cost ~11 MB.
_ITUNES_ARTWORK_SIZE = "300x300bb"
_ITUNES_ARTWORK_SEGMENT = re.compile(r"/100x100bb(\.[A-Za-z]+)$")


def _upsize_itunes_artwork(url: str) -> str:
    """Rewrite a 100px iTunes artwork URL to ``_ITUNES_ARTWORK_SIZE``.

    A URL in any other shape is returned unchanged: a 100px cover still beats
    none, and guessing at an unknown format risks a URL that 404s.
    """
    return _ITUNES_ARTWORK_SEGMENT.sub(rf"/{_ITUNES_ARTWORK_SIZE}\1", url)


def _artwork_from_itunes(match: dict[str, Any]) -> str | None:
    url = match.get("artworkUrl100")
    if not isinstance(url, str) or not url.strip():
        return None
    return _upsize_itunes_artwork(url.strip())


def _is_stale(checked_at: str | None) -> bool:
    """True if `checked_at` is missing or older than APPLE_MUSIC_CACHE_DAYS."""
    if not checked_at:
        return True
    try:
        dt = datetime.strptime(checked_at, "%Y-%m-%d")
    except ValueError:
        return True
    age = datetime.now(timezone.utc).replace(tzinfo=None) - dt
    return age > timedelta(days=APPLE_MUSIC_CACHE_DAYS)


def check(
    input_path: Path | None = None,
    output_path: Path = TRACKS_WITH_AVAILABILITY_PATH,
    run_log_path: Path | None = None,
    *,
    limit: int | None = None,
    force: str = FORCE_OFF,
) -> dict[str, int]:
    """Probe iTunes Search for each track. Returns stats dict.

    ``force`` (see ``pipeline._http.FORCE_MODES``) bypasses both the HTTP cache
    and the ``apple_music_checked_at`` freshness gate — without the second, a
    forced run would skip almost every track before the client is consulted.
    """
    configure_logging(run_log_path)
    log.info("=== Phase 5: Apple Music availability ===")

    if input_path is None:
        input_path = next((p for p in _INPUT_PRIORITY if p.exists()), DEFAULT_INPUT)
    log.info("Input : %s", input_path)
    log.info("Output: %s", output_path)
    log.info("Cache : %s", APPLE_MUSIC_CACHE)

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
    log.info("Tracks to check: %d", len(tracks))

    client = RateLimitedClient(
        APPLE_MUSIC_CACHE,
        rate_per_second=ITUNES_RATE_LIMIT,
        # Reuses the MusicBrainz contact UA; enrich_discogs and
        # enrich_genre_backfill already take it from the environment, so
        # the address is not hardcoded into the repo here either.
        user_agent=os.getenv("MUSICBRAINZ_USER_AGENT") or "MusicEnrichment/1.0",
        flush_every=50,
        force=force,
    )
    client.warn_if_forced(len(tracks))

    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    stats = {
        "total": len(tracks), "available": 0, "unavailable": 0, "skipped_fresh": 0,
        "errors": 0, "artwork": 0,
    }
    t0 = time.monotonic()
    enriched: list[dict] = []

    # finally, not a trailing call: an interrupt mid-loop must still persist
    # every response already paid for at the iTunes rate limit (0.33 req/s).
    try:
        for i, track in enumerate(tracks, start=1):
            # Skip if checked recently — unless forced, in which case the
            # freshness gate would swallow the force before the client sees it.
            checked_at = track.get("apple_music_checked_at")
            cache_key = f"{track['artist_normalized']}|{track['track_normalized']}"
            if force == FORCE_OFF and not _is_stale(checked_at):
                stats["skipped_fresh"] += 1
                # A row checked before artwork existed would never get one. The
                # cached match counts only if it is the trackId the row recorded.
                if track.get("apple_music_available") and not track.get("artwork_url"):
                    match = _best_match(client.cache.get(cache_key),
                                        track["artist_normalized"], track["track_normalized"])
                    same = match and str(match.get("trackId") or "") == track.get("apple_music_id")
                    artwork = _artwork_from_itunes(match) if same else None
                    if artwork:
                        track.update({"artwork_url": artwork, "artwork_source": "itunes_search",
                                      "artwork_retrieved_at": today})
                        stats["artwork"] += 1
                enriched.append(track)
                continue

            # Build search term — limit to 200 chars per iTunes API guidance
            term = f"{track['artist']} {track['track']}"[:200]
            params = {"term": term, "entity": "song", "country": "us", "limit": 25}
            # A dated row past the gate must reach the network, or the cached
            # body answers forever. An undated row (never checked) may use it.
            response = client.get(
                ITUNES_SEARCH_API, params, cache_key,
                classify=classify_empty("results"), refresh=bool(checked_at),
            )

            # not_found is a checked miss and falls through to "unavailable".
            # Don't write False here: a blip would read as unavailable, and the
            # gate would then protect it for APPLE_MUSIC_CACHE_DAYS.
            if (isinstance(response, dict) and response.get("_error")
                    and response["_error"] != KIND_NOT_FOUND):
                stats["errors"] += 1
                enriched.append(track)
                continue

            match = _best_match(response, track["artist_normalized"], track["track_normalized"])
            if match:
                stats["available"] += 1
                track.update({
                    "apple_music_available": True,
                    "apple_music_id": str(match.get("trackId") or "") or None,
                    "apple_music_checked_at": today,
                })
                # Fallback only: 5a's Deezer cover belongs to the recording
                # whose ISRC the row carries.
                artwork = None if track.get("artwork_url") else _artwork_from_itunes(match)
                if artwork:
                    track.update({
                        "artwork_url": artwork,
                        "artwork_source": "itunes_search",
                        "artwork_retrieved_at": today,
                    })
                    stats["artwork"] += 1
            else:
                stats["unavailable"] += 1
                track.update({
                    "apple_music_available": False,
                    "apple_music_id": None,
                    "apple_music_checked_at": today,
                })
            enriched.append(track)

            if i % 250 == 0 or i == len(tracks):
                elapsed = time.monotonic() - t0
                rate = i / elapsed if elapsed > 0 else 0
                eta_min = (len(tracks) - i) / rate / 60 if rate > 0 else 0
                log.info(
                    "Progress: %d/%d (%.1f%%) — %.2f tracks/sec — ETA %.1f min — avail=%d unavail=%d errors=%d",
                    i, len(tracks), 100 * i / len(tracks), rate, eta_min,
                    stats["available"], stats["unavailable"], stats["errors"],
                )
    finally:
        client.flush()
    stats.update(client.stats)

    with atomic_open(output_path) as fh:
        for row in enriched:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")

    log.info(
        "Phase 5 done: avail=%d  unavail=%d  errors=%d  skipped_fresh=%d  artwork=%d  /  %d total",
        stats["available"], stats["unavailable"], stats["errors"], stats["skipped_fresh"],
        stats["artwork"], stats["total"],
    )
    log.info("  %s", client.cache_summary())
    log.info("Wrote → %s", output_path)
    return stats


if __name__ == "__main__":
    stats = check()
    sys.exit(0)
