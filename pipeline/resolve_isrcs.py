"""Phase 5a — resolve ISRCs via MusicBrainz (ID join), then Deezer (name search).

First half of the Spotify-free audio-feature chain (#37). The ISRC is the key
Phase 5b's ReccoBeats lookup and every fallback corpus join on.
``spotify_id`` is not resolved here at all.

Resolver order, cheapest and most durable first:

1. **MusicBrainz** — where the track already carries ``musicbrainz_id``,
   ``recording/<mbid>?inc=isrcs``. Exact ID join, no auth, same rate-limited
   client Phase 4d already uses.
2. **Deezer** — everything else: artist/track search (retried through the shared
   ``name_variations`` cascade), then read the ISRC off the match. No auth.

A track that already holds an ``isrc`` is skipped — it came by another route and
is not this phase's to second-guess. ``update_tracks._FILL_ONLY_FIELDS`` enforces
the same rule again at the final merge.

**Runs before Phase 4e** despite the "5" in its id (order is the manifest's list
order; ids are stable labels). 4e clusters on ``isrc``, so resolving downstream of
it left that evidence unavailable and identity fell back to normalized
artist+track — where a change to ``normalize_artist`` re-keys rows and orphans
their human-edited fields at the Phase 8 merge.

Does **not** set ``canonical_track_id``; 4e owns that, and now computes it with
these ISRCs in hand.

Also records ``artwork_url`` (the album's 250px ``cover_medium``) off the same Deezer
track response the ISRC came from. Only from a Deezer-resolved row: that is the
match this phase vouched for, and the response is already cached, so the cover
costs nothing. Phase 5 falls back to iTunes artwork for the rest.

Usage:
    python -m pipeline.resolve_isrcs
    python -m pipeline.resolve_isrcs --limit 100
"""

from __future__ import annotations

import argparse
import sys
import time
from datetime import datetime, timezone
import os
from pathlib import Path
from typing import Any

from pipeline._http import (
    FORCE_OFF,
    KIND_NOT_FOUND,
    KIND_TRANSIENT,
    RateLimitedClient,
    classify_empty,
)
from pipeline.config import (
    DEEZER_API_ROOT,
    DEEZER_CACHE,
    DEEZER_RATE_LIMIT,
    MUSICBRAINZ_API_ROOT,
    MUSICBRAINZ_CACHE,
    MUSICBRAINZ_RATE_LIMIT,
    TRACKS_WITH_GENRE_BACKFILL_PATH,
    TRACKS_WITH_GENRES_PATH,
    TRACKS_WITH_ISRCS_PATH,
    configure_logging,
    get_logger,
)
from pipeline.name_variations import lookup_variations
from pipeline.normalize import normalize_artist, normalize_track
from pipeline.schema import read_jsonl, write_jsonl

log = get_logger(__name__)

# Input preference — deepest in the chain first. Phase 4d (genre backfill) is
# the immediate predecessor: this phase runs *before* 4e so that identity
# resolution has ISRCs to cluster on.
_INPUT_PRIORITY = [
    TRACKS_WITH_GENRE_BACKFILL_PATH,
    TRACKS_WITH_GENRES_PATH,
]
DEFAULT_INPUT = TRACKS_WITH_GENRE_BACKFILL_PATH


# ── MusicBrainz: recording ID → ISRC ──


def _isrc_from_musicbrainz_response(response: Any) -> str | None:
    """Pull the first ISRC off a ``recording?inc=isrcs`` response.

    A recording can carry several ISRCs (regional re-releases); the first is
    good enough — ReccoBeats only needs one that resolves.
    """
    if not isinstance(response, dict) or response.get("_error"):
        return None
    isrcs = response.get("isrcs")
    if isinstance(isrcs, list):
        for candidate in isrcs:
            if isinstance(candidate, str) and candidate.strip():
                return candidate.strip().upper()
    return None


def _resolve_musicbrainz(client: RateLimitedClient, mbid: str) -> str | None:
    url = f"{MUSICBRAINZ_API_ROOT}recording/{mbid}"
    params = {"inc": "isrcs", "fmt": "json"}
    # Distinct prefix from Phase 4d's cache keys on the same shared cache file —
    # Phase 4d never requests ``inc=isrcs``, so the two can't collide, but the
    # prefix keeps that true even if Phase 4d's key shape changes later.
    cache_key = f"recording-isrcs:{mbid}"
    response = client.get(url, params, cache_key)
    return _isrc_from_musicbrainz_response(response)


# ── Deezer: name search → track → ISRC ──


# Deezer signals failure in band: a rate-limited request comes back HTTP 200
# with {"error": {"code": 4, "message": "Quota limit exceeded"}}, and an
# unknown id with code 800. Classified as successes those bodies never expire,
# so one quota burst during this phase would mark every affected track "no
# ISRC" permanently — and _best_deezer_match, seeing no "data" list, would
# report it as a clean miss rather than an error. Quota/throttle codes get the
# 6 h transient TTL; anything else Deezer calls an error is treated as a stable
# no-match on the 30 d TTL.
_DEEZER_QUOTA_CODES = {4, 700}


def _classify_deezer(body: Any) -> str | None:
    if not isinstance(body, dict):
        return None
    error = body.get("error")
    if not error:
        return None
    code = error.get("code") if isinstance(error, dict) else None
    return KIND_TRANSIENT if code in _DEEZER_QUOTA_CODES else KIND_NOT_FOUND


_classify_deezer_empty = classify_empty("data")


def _classify_deezer_search(body: Any) -> str | None:
    """``_classify_deezer`` plus an empty ``data`` list as an expiring miss (#109)."""
    return _classify_deezer(body) or _classify_deezer_empty(body)


def _best_deezer_match(
    response: Any, artist_norm: str, track_norm: str
) -> dict[str, Any] | None:
    """Pick the search result whose normalized artist+title matches exactly."""
    if not isinstance(response, dict) or response.get("_error"):
        return None
    data = response.get("data")
    if not isinstance(data, list):
        return None
    for item in data:
        if not isinstance(item, dict):
            continue
        title = item.get("title") or ""
        artist = (item.get("artist") or {}).get("name") or ""
        if (normalize_track(title) == track_norm
                and normalize_artist(artist) == artist_norm):
            return item
    return None


def _isrc_from_deezer_track(response: Any) -> str | None:
    """Pull ``isrc`` off a Deezer ``/track/<id>`` response."""
    if not isinstance(response, dict) or response.get("_error"):
        return None
    isrc = response.get("isrc")
    return isrc.strip().upper() if isinstance(isrc, str) and isrc.strip() else None


# 250px, not cover_xl's 1000px: the dashboard shows a 44px tile, and a cover_xl
# is ~194 KB against ~16 KB (12 covers sampled 2026-10-23).
_DEEZER_COVER_KEY = "cover_medium"


def _artwork_from_deezer(*responses: Any) -> str | None:
    """First ``album[_DEEZER_COVER_KEY]`` among ``responses``, in the order given.

    A coverless Deezer album carries an empty image hash, so its URL reads
    ``.../images/cover//250x250...`` and names no image; it is treated as no
    artwork rather than stored as one.
    """
    for response in responses:
        if not isinstance(response, dict) or response.get("_error"):
            continue
        album = response.get("album")
        url = album.get(_DEEZER_COVER_KEY) if isinstance(album, dict) else None
        if isinstance(url, str) and url.strip() and "/cover//" not in url:
            return url.strip()
    return None


def _resolve_deezer(
    client: RateLimitedClient, artist: str, track: str
) -> tuple[str | None, str | None]:
    """``(isrc, artwork_url)`` for the first variation whose match has an ISRC.

    Artwork is taken only alongside the ISRC, never from a match this phase
    rejected, so the cover always belongs to the recording the row now carries.
    """
    search_url = f"{DEEZER_API_ROOT}search"
    for label, var_artist, var_track in lookup_variations(artist, track):
        artist_norm = normalize_artist(var_artist)
        track_norm = normalize_track(var_track)
        cache_key = f"search:{artist_norm}|{track_norm}"
        if label != "original":
            cache_key += f"#{label}"
        query = f'artist:"{var_artist}" track:"{var_track}"'
        response = client.get(
            search_url, {"q": query}, cache_key, classify=_classify_deezer_search
        )
        match = _best_deezer_match(response, artist_norm, track_norm)
        if not match or not match.get("id"):
            continue
        track_response = client.get(
            f"{DEEZER_API_ROOT}track/{match['id']}", {}, f"track:{match['id']}",
            classify=_classify_deezer,
        )
        isrc = _isrc_from_deezer_track(track_response)
        if isrc:
            return isrc, _artwork_from_deezer(track_response, match)
    return None, None


def _cached_deezer_artwork(client: RateLimitedClient, artist: str, track: str, isrc: str) -> str | None:
    """Cover for a row that already had its ISRC, read from the cache only.

    Rows resolved before artwork existed (or by MusicBrainz, Exportify, Phase B)
    skip the resolver, so they would never get one. Only a cached Deezer track
    whose ISRC equals the row's counts, so the cover stays the row's recording.
    """
    for label, var_artist, var_track in lookup_variations(artist, track):
        cache_key = f"search:{normalize_artist(var_artist)}|{normalize_track(var_track)}"
        if label != "original":
            cache_key += f"#{label}"
        match = _best_deezer_match(client.cache.get(cache_key),
                                   normalize_artist(var_artist), normalize_track(var_track))
        if not match or not match.get("id"):
            continue
        track_response = client.cache.get(f"track:{match['id']}")
        if _isrc_from_deezer_track(track_response) == isrc:
            return _artwork_from_deezer(track_response, match)
    return None


def enrich(
    input_path: Path | None = None,
    output_path: Path = TRACKS_WITH_ISRCS_PATH,
    run_log_path: Path | None = None,
    *,
    limit: int | None = None,
    force: str = FORCE_OFF,
) -> dict[str, int]:
    """Resolve ISRCs for tracks that lack one. Returns a stats dict."""
    configure_logging(run_log_path)
    log.info("=== Phase 5a: ISRC resolution (MusicBrainz -> Deezer) ===")

    if input_path is None:
        input_path = next((p for p in _INPUT_PRIORITY if p.exists()), DEFAULT_INPUT)
    log.info("Input : %s", input_path)
    log.info("Output: %s", output_path)

    if not input_path.exists():
        raise FileNotFoundError(input_path)

    tracks = read_jsonl(input_path)
    # `limit` caps the work, never the output: scripts/backfill_audio_features.py
    # runs this phase in place on tracks.jsonl, where writing back only the
    # slice deleted every other row (#99).
    work = tracks if limit is None else tracks[:limit]
    log.info("Tracks loaded: %d (processing %d)", len(tracks), len(work))

    mb_client = RateLimitedClient(
        MUSICBRAINZ_CACHE,
        rate_per_second=MUSICBRAINZ_RATE_LIMIT,
        # MusicBrainz requires a contact in the UA; enrich_discogs and
        # enrich_genre_backfill already take it from the environment, so
        # the address is not hardcoded into the repo here either.
        user_agent=os.getenv("MUSICBRAINZ_USER_AGENT") or "MusicEnrichment/1.0",
        flush_every=50,
        force=force,
    )
    dz_client = RateLimitedClient(
        DEEZER_CACHE,
        rate_per_second=DEEZER_RATE_LIMIT,
        user_agent="MusicEnrichment/1.0",
        flush_every=50,
        force=force,
    )
    mb_client.warn_if_forced(sum(1 for t in work if not t.get("isrc") and t.get("musicbrainz_id")))
    dz_client.warn_if_forced(sum(1 for t in work if not t.get("isrc")))

    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    stats = {
        "total": len(work), "already_had": 0,
        "resolved_musicbrainz": 0, "resolved_deezer": 0, "unresolved": 0,
        "artwork": 0,
    }
    t0 = time.monotonic()
    to_resolve = sum(1 for t in work if not t.get("isrc"))
    done = 0

    try:
        for track in work:
            if track.get("isrc"):
                stats["already_had"] += 1
                if not track.get("artwork_url"):
                    artwork = _cached_deezer_artwork(
                        dz_client, track.get("artist", ""), track.get("track", ""), track["isrc"])
                    if artwork:
                        track.update({"artwork_url": artwork, "artwork_source": "deezer",
                                      "artwork_retrieved_at": today})
                        stats["artwork"] += 1
                continue

            isrc: str | None = None
            source: str | None = None
            artwork: str | None = None
            mbid = track.get("musicbrainz_id")
            if mbid:
                isrc = _resolve_musicbrainz(mb_client, mbid)
                if isrc:
                    source = "musicbrainz"
            if not isrc:
                isrc, artwork = _resolve_deezer(
                    dz_client, track.get("artist", ""), track.get("track", "")
                )
                if isrc:
                    source = "deezer"

            if isrc:
                track["isrc"] = isrc
                track["isrc_source"] = source
                track["isrc_retrieved_at"] = today
                sources = track.setdefault("enrichment_sources", [])
                if source not in sources:
                    sources.append(source)
                stats[f"resolved_{source}"] += 1
                if artwork:
                    track["artwork_url"] = artwork
                    track["artwork_source"] = "deezer"
                    track["artwork_retrieved_at"] = today
                    stats["artwork"] += 1
            else:
                stats["unresolved"] += 1

            done += 1
            if done % 250 == 0 or done == to_resolve:
                elapsed = time.monotonic() - t0
                rate = done / elapsed if elapsed > 0 else 0
                eta_min = (to_resolve - done) / rate / 60 if rate > 0 else 0
                log.info(
                    "Progress: %d/%d to-resolve (%.2f/s, ETA %.1f min) — "
                    "mb=%d deezer=%d unresolved=%d",
                    done, to_resolve, rate, eta_min,
                    stats["resolved_musicbrainz"], stats["resolved_deezer"],
                    stats["unresolved"],
                )
    finally:
        mb_client.flush()
        dz_client.flush()

    write_jsonl(tracks, output_path)
    resolved = stats["resolved_musicbrainz"] + stats["resolved_deezer"]
    log.info(
        "Phase 5a done: resolved=%d (musicbrainz=%d deezer=%d)  unresolved=%d  "
        "already_had=%d  artwork=%d  /  %d total",
        resolved, stats["resolved_musicbrainz"], stats["resolved_deezer"],
        stats["unresolved"], stats["already_had"], stats["artwork"], stats["total"],
    )
    log.info("  %s", mb_client.cache_summary())
    log.info("  %s", dz_client.cache_summary())
    log.info("Wrote -> %s", output_path)
    return stats


def _parse_args(argv: list[str]) -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Resolve ISRCs via MusicBrainz then Deezer.")
    p.add_argument("--input", type=Path, default=None)
    p.add_argument("--output", type=Path, default=TRACKS_WITH_ISRCS_PATH)
    p.add_argument("--limit", type=int, default=None)
    return p.parse_args(argv)


if __name__ == "__main__":
    args = _parse_args(sys.argv[1:])
    enrich(input_path=args.input, output_path=args.output, limit=args.limit)
    sys.exit(0)
