"""Phase 4 — metadata enrichment via Last.fm + MusicBrainz IDs.

One ``track.getInfo`` call per track yields all of: top tags (folksonomy), the
track MBID, the artist MBID, and listeners/playcount — so no separate
MusicBrainz lookup is needed here.

Resumable: every response, negatives included, is cached to ``.cache/lastfm.json``.

Usage:
    python -m pipeline.enrich_metadata
"""

from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path
from typing import Any

from dotenv import load_dotenv

from pipeline._http import FORCE_OFF, RateLimitedClient, classify_lastfm
from pipeline.config import (
    MissingCredentialsError,
    LASTFM_API_ROOT,
    LASTFM_CACHE,
    LASTFM_RATE_LIMIT,
    REPO_ROOT,
    TRACKS_WITH_AUDIO_PATH,
    TRACKS_WITH_METADATA_PATH,
    TRACKS_WITH_SPOTIFY_PATH,
    configure_logging,
    get_logger,
)
from pipeline.enrich_apple_library import TRACKS_WITH_APPLE_PATH
from pipeline.name_variations import lookup_variations
from pipeline.normalize import normalize_track
from pipeline.tag_filter import build_artist_block, filter_tags
from pipeline.schema import atomic_open

log = get_logger(__name__)

# Standalone-CLI fallback, deepest first. Don't drop Phase B's output: when 3c
# doesn't run, B's ISRCs and spotify_ids would never reach Phase 4 (#98).
_INPUT_PRIORITY = [
    TRACKS_WITH_AUDIO_PATH,
    TRACKS_WITH_SPOTIFY_PATH,
    TRACKS_WITH_APPLE_PATH,
    REPO_ROOT / "tracks_skeleton.jsonl",
]
DEFAULT_INPUT = TRACKS_WITH_AUDIO_PATH


_EMPTY_LASTFM_FIELDS: dict[str, Any] = {
    "lastfm_tags": [],
    "musicbrainz_id": None,
    "artist_mbid": None,
    "lastfm_duration_ms": None,
    "lastfm_listeners": None,
    "lastfm_playcount": None,
}


def _parse_positive_int(value: Any) -> int | None:
    """Last.fm returns numeric strings, and 0 for "unknown" — normalize both."""
    try:
        if value is None:
            return None
        n = int(value)
        return n if n > 0 else None
    except (TypeError, ValueError):
        return None


def _extract_lastfm_fields(response: Any) -> dict[str, Any]:
    """Pull the fields we care about out of a track.getInfo response.

    ``duration``/``listeners``/``playcount`` ride along on the same cached
    response already being fetched for tags/MBIDs — no extra API calls (#41).
    """
    if not isinstance(response, dict):
        return dict(_EMPTY_LASTFM_FIELDS)
    if response.get("_error"):
        return dict(_EMPTY_LASTFM_FIELDS)
    track = response.get("track") or {}
    if not isinstance(track, dict):
        return dict(_EMPTY_LASTFM_FIELDS)

    toptags = (track.get("toptags") or {}).get("tag") or []
    if isinstance(toptags, dict):  # single-tag responses can come as dict
        toptags = [toptags]
    tags = [t.get("name") for t in toptags if isinstance(t, dict) and t.get("name")]

    track_mbid = track.get("mbid") or None
    artist = track.get("artist") or {}
    artist_mbid = artist.get("mbid") if isinstance(artist, dict) else None

    return {
        "lastfm_tags": tags,
        "musicbrainz_id": track_mbid or None,
        "artist_mbid": artist_mbid or None,
        "lastfm_duration_ms": _parse_positive_int(track.get("duration")),
        "lastfm_listeners": _parse_positive_int(track.get("listeners")),
        "lastfm_playcount": _parse_positive_int(track.get("playcount")),
    }


def _response_is_usable(response: Any) -> bool:
    """True if the response actually carried a track payload.

    An error or a malformed body yields all-``None`` fields that say nothing
    about the track — they must not be written over what earlier phases found.
    """
    if not isinstance(response, dict) or response.get("_error"):
        return False
    return isinstance(response.get("track"), dict)


def _apply_lastfm_fields(track: dict, fields: dict[str, Any], usable: bool) -> None:
    """Merge Phase 4's findings, never trading a known value for a blank.

    Don't assign the MBIDs unconditionally: Phase 2 seeds them from the export,
    and a transient Last.fm error would discard one and re-key
    ``canonical_track_id`` (CLAUDE.md invariant 4).

    Tags may go empty on a successful response (``tag_filter`` can prune them
    all), so an empty list is only refused when the response itself failed.
    """
    for field in ("musicbrainz_id", "artist_mbid"):
        incoming = fields.get(field)
        if incoming:
            track[field] = incoming
        else:
            track.setdefault(field, None)

    if usable or fields.get("lastfm_tags"):
        track["lastfm_tags"] = fields.get("lastfm_tags") or []
    else:
        track.setdefault("lastfm_tags", [])


def _is_actionable(fields: dict[str, Any]) -> bool:
    """True if the response gave us something to store — a track MBID or
    at least one surviving (noise-filtered) tag. Mirrors the keep-condition
    used for the ``matched`` stat below."""
    return bool(fields["musicbrainz_id"] or fields["lastfm_tags"])


# Scalars a later variation may fill when the original query left them blank.
# First non-null wins: the original query is the most faithful rendering of the
# credit, so a variation only ever backfills what it did not answer.
_BACKFILL_KEYS: tuple[str, ...] = (
    "musicbrainz_id", "artist_mbid",
    "lastfm_duration_ms", "lastfm_listeners", "lastfm_playcount",
)


def _lookup_with_variations(
    client: RateLimitedClient,
    api_key: str,
    track: dict,
    artist_block: frozenset[str],
) -> tuple[dict[str, Any], Any, str]:
    """Query Last.fm for a track, retrying through name variations.

    ``original`` keeps the bare cache key so prior runs still hit cache. Retries
    continue **while the tags are empty**, even once an MBID has landed: Phase
    4c derives genres from tags (#75). Fields accumulate across variations.

    Returns ``(fields, response, variation_label)``; the response is the one
    that supplied the tags, else the original's, so the caller can still
    classify a genuine error or no-match.
    """
    base_key = f"{track['artist_normalized']}|{track['track_normalized']}"
    merged: dict[str, Any] | None = None
    original_response: Any = None
    tag_response: Any = None
    tag_label = "original"

    for label, artist, title in lookup_variations(track["artist"], track["track"]):
        cache_key = base_key if label == "original" else f"{base_key}#{label}"
        params = {
            "method": "track.getInfo",
            "api_key": api_key,
            "artist": artist,
            "track": title,
            "format": "json",
            "autocorrect": "1",
        }
        response = client.get(
            LASTFM_API_ROOT, params, cache_key, classify=classify_lastfm
        )
        fields = _extract_lastfm_fields(response)
        # Drop noise tags (radio stations, artist names, "my …", years) before
        # they ever land in the JSONL — and before the empty-tags check below.
        fields["lastfm_tags"] = filter_tags(fields["lastfm_tags"], artist_block)

        if merged is None:
            merged = dict(fields)
            original_response = response
        else:
            for key in _BACKFILL_KEYS:
                if merged.get(key) is None and fields.get(key) is not None:
                    merged[key] = fields[key]

        if fields["lastfm_tags"] and not merged["lastfm_tags"]:
            merged["lastfm_tags"] = list(fields["lastfm_tags"])
            tag_response, tag_label = response, label

        if merged["lastfm_tags"]:
            break

    merged = merged or {}
    if merged.get("lastfm_tags"):
        return merged, tag_response or original_response, tag_label
    # No tags anywhere. An MBID recovered by a variation still counts as a
    # match; the original response is what says whether this was an error.
    return merged, original_response, "original"


# Lower tiers for a track whose getInfo carries no tags (#152). Not
# track.getTopTags: sampled on getInfo's misses, it returned nothing new.
# A lower tier is another entity's tags, so only its strong ones count (Last.fm
# weights 0-100): an album's or artist's long tail is noise for one track.
_TIER_MIN_WEIGHT = 10
_TIER_MAX_TAGS = 10


def _weighted_toptags(response: Any) -> list[str]:
    """Names from an album/artist ``getTopTags`` response, strong ones only."""
    if not isinstance(response, dict) or response.get("_error"):
        return []
    tags = (response.get("toptags") or {}).get("tag") or []
    if isinstance(tags, dict):  # single-tag responses can come as dict
        tags = [tags]
    names = []
    for t in tags:
        if not isinstance(t, dict) or not t.get("name"):
            continue
        try:
            weight = int(t.get("count") or 0)
        except (TypeError, ValueError):
            weight = 0
        if weight >= _TIER_MIN_WEIGHT:
            names.append(t["name"])
    return names[:_TIER_MAX_TAGS]


def _fallback_tags(
    client: RateLimitedClient,
    api_key: str,
    track: dict,
    artist_block: frozenset[str],
) -> tuple[list[str], str | None]:
    """``(tags, tier)`` from the album, else the artist; ``([], None)`` if neither.

    The artist call shares Phase 4d's cache key and params, so each artist is
    fetched once across both phases.
    """
    artist = track["artist"]
    artist_norm = track["artist_normalized"]
    album = (track.get("album") or "").strip()
    if album:
        album_norm = normalize_track(album)
        params = {
            "method": "album.getTopTags", "api_key": api_key,
            "artist": artist, "album": album, "format": "json", "autocorrect": "1",
        }
        response = client.get(
            LASTFM_API_ROOT, params, f"albumtags|{artist_norm}|{album_norm}",
            classify=classify_lastfm,
        )
        # An album's own title is a common tag on it and says nothing about genre.
        tags = [t for t in filter_tags(_weighted_toptags(response), artist_block)
                if normalize_track(t) != album_norm]
        if tags:
            return tags, "album"
    params = {
        "method": "artist.getTopTags", "api_key": api_key,
        "artist": artist, "format": "json", "autocorrect": "1",
    }
    response = client.get(
        LASTFM_API_ROOT, params, f"artisttags|{artist_norm}", classify=classify_lastfm,
    )
    tags = filter_tags(_weighted_toptags(response), artist_block)
    return (tags, "artist") if tags else ([], None)


def enrich(
    input_path: Path | None = None,
    output_path: Path = TRACKS_WITH_METADATA_PATH,
    run_log_path: Path | None = None,
    *,
    limit: int | None = None,
    force: str = FORCE_OFF,
) -> dict[str, int]:
    """Enrich tracks with Last.fm tags and MusicBrainz IDs.

    Parameters
    ----------
    input_path: Path | None
        Defaults to the first existing of ``_INPUT_PRIORITY``.
    limit: int | None
        Process only the first N tracks (debug/dry-run). None = all.
    force: str
        Cache force mode — see ``pipeline._http.FORCE_MODES``.
    """
    configure_logging(run_log_path)
    log.info("=== Phase 4: Last.fm + MusicBrainz enrichment ===")

    # Load .env from repo root explicitly (CWD may differ)
    load_dotenv(REPO_ROOT / ".env")
    api_key = os.getenv("LASTFM_API_KEY")
    if not api_key:
        log.error("LASTFM_API_KEY not set in .env")
        raise MissingCredentialsError("LASTFM_API_KEY missing")

    if input_path is None:
        input_path = next((p for p in _INPUT_PRIORITY if p.exists()), DEFAULT_INPUT)
    log.info("Input : %s", input_path)
    log.info("Output: %s", output_path)
    log.info("Cache : %s", LASTFM_CACHE)

    if not input_path.exists():
        raise FileNotFoundError(input_path)

    tracks: list[dict] = []
    with open(input_path, "r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line:
                tracks.append(json.loads(line))
    # Noise-tag filtering drops artist-name-as-tag entries using the library's own
    # artist set. Don't build it after the limit= slice: a debug run's set is partial.
    artist_block = build_artist_block(tracks)
    log.info("Artist-name block set: %d names", len(artist_block))
    if limit is not None:
        tracks = tracks[:limit]
    log.info("Tracks to enrich: %d", len(tracks))

    client = RateLimitedClient(
        LASTFM_CACHE,
        rate_per_second=LASTFM_RATE_LIMIT,
        user_agent="MusicEnrichment/1.0",
        flush_every=100,
        force=force,
    )
    client.warn_if_forced(len(tracks))

    stats = {
        "total": len(tracks),
        "matched": 0,
        "recovered_via_variation": 0,
        "no_match": 0,
        "errors": 0,
        "cache_entries": len(client.cache),
        "tags_track": 0,
        "tags_album": 0,
        "tags_artist": 0,
    }
    variation_hits: dict[str, int] = {}
    t0 = time.monotonic()

    enriched: list[dict] = []
    # finally, not a trailing call: an interrupt mid-loop must still persist
    # every response already paid for at the Last.fm rate limit.
    try:
        for i, track in enumerate(tracks, start=1):
            fields, response, variation = _lookup_with_variations(
                client, api_key, track, artist_block
            )

            transient = (isinstance(response, dict) and response.get("_error")
                         and response["_error"] != "not_found")
            # Before the fallback: "matched" means Last.fm knew the track.
            actionable = _is_actionable(fields)
            tier = "track" if fields["lastfm_tags"] else None
            # Not on a transient error: a retry may still find the track's own tags.
            if tier is None and not transient:
                fields["lastfm_tags"], tier = _fallback_tags(
                    client, api_key, track, artist_block
                )

            if actionable:
                stats["matched"] += 1
                if variation != "original":
                    stats["recovered_via_variation"] += 1
                    variation_hits[variation] = variation_hits.get(variation, 0) + 1
            elif transient:
                stats["errors"] += 1
            else:
                stats["no_match"] += 1

            # Gap-fill only: Last.fm's duration backs duration_ms up only
            # where a prior phase (Exportify) left it null, and never
            # overwrites an existing value. listeners/playcount are new
            # fields with no other source, so they're stored outright.
            lastfm_duration_ms = fields.pop("lastfm_duration_ms")
            lastfm_listeners = fields.pop("lastfm_listeners")
            lastfm_playcount = fields.pop("lastfm_playcount")

            _apply_lastfm_fields(
                track, fields, _response_is_usable(response) or tier is not None
            )
            # Tags kept from before (a transient error) keep their tier too.
            if fields["lastfm_tags"]:
                track["lastfm_tags_source"] = tier
                stats[f"tags_{tier}"] += 1
            elif not track.get("lastfm_tags"):
                track["lastfm_tags_source"] = None
            if not track.get("duration_ms") and lastfm_duration_ms:
                track["duration_ms"] = lastfm_duration_ms
            if lastfm_listeners is not None:
                track["lastfm_listeners"] = lastfm_listeners
            if lastfm_playcount is not None:
                track["lastfm_playcount"] = lastfm_playcount
            track.setdefault("genres", [])
            track.setdefault("discogs_styles", [])
            enriched.append(track)

            if i % 250 == 0 or i == len(tracks):
                elapsed = time.monotonic() - t0
                rate = i / elapsed if elapsed > 0 else 0
                log.info(
                    "Progress: %d/%d (%.1f%%) — %.1f tracks/sec — matched=%d no_match=%d errors=%d",
                    i, len(tracks), 100 * i / len(tracks),
                    rate, stats["matched"], stats["no_match"], stats["errors"],
                )
    finally:
        client.flush()
    stats.update(client.stats)

    with atomic_open(output_path) as fh:
        for row in enriched:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")

    log.info(
        "Phase 4 done: %d/%d matched (%.1f%%) — %d no-match, %d errors",
        stats["matched"], stats["total"],
        100 * stats["matched"] / stats["total"] if stats["total"] else 0,
        stats["no_match"], stats["errors"],
    )
    log.info(
        "  tags: track %d, album %d, artist %d, none %d",
        stats["tags_track"], stats["tags_album"], stats["tags_artist"],
        stats["total"] - stats["tags_track"] - stats["tags_album"] - stats["tags_artist"],
    )
    log.info("  %s", client.cache_summary())
    if stats["recovered_via_variation"]:
        breakdown = ", ".join(
            f"{label} {n}" for label, n in sorted(variation_hits.items(), key=lambda x: -x[1])
        )
        log.info(
            "  of which %d recovered via name-variation retry (%s)",
            stats["recovered_via_variation"], breakdown,
        )
    log.info("Wrote → %s", output_path)
    return stats


if __name__ == "__main__":
    stats = enrich()
    sys.exit(0 if stats["matched"] > 0 else 1)
