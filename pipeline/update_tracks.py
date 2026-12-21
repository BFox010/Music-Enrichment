"""Phase 8 — final merge into canonical tracks.jsonl.

Reads the deepest available intermediate and merges it into ``tracks.jsonl``.
On re-runs: human-edited fields and higher-confidence mood data are PRESERVED,
everything else is UPDATED. ``enrichment_sources`` is recomputed every run;
``enriched_at`` is bumped only for rows that actually changed, so a no-op regen
doesn't churn every line.

Validates the schema before writing — aborts on invalid rows.

Usage:
    python -m pipeline.update_tracks
"""

from __future__ import annotations

import sys
from datetime import datetime, timezone
from pathlib import Path

from pipeline.config import (
    MOOD_CURATED_MIN_RANK,
    MOOD_SOURCE_RANK,
    REPO_ROOT,
    TRACKS_PATH,
    TRACKS_SKELETON_PATH,
    TRACKS_WITH_AUDIO_PATH,
    TRACKS_WITH_AVAILABILITY_PATH,
    TRACKS_WITH_METADATA_PATH,
    TRACKS_WITH_MOODS_PATH,
    configure_logging,
    get_logger,
)
from pipeline.apply_taste_profile import OUTPUT_PATH as TRACKS_WITH_TASTE_PATH
from pipeline.enrich_apple_library import TRACKS_WITH_APPLE_PATH
from pipeline.genre_labels import apply_genre_label, derived_genres, load_labels
from pipeline.schema import (
    HUMAN_EDITED_FIELDS,
    compute_canonical_track_id,
    fill_defaults,
    read_jsonl,
    validate_dataset,
    write_jsonl,
)

log = get_logger(__name__)

# Deepest in the chain first — the first path that exists wins, so skipping an
# optional phase doesn't drop the fields an earlier one added.
_INPUT_PRIORITY: list[Path] = [
    TRACKS_WITH_TASTE_PATH,
    TRACKS_WITH_MOODS_PATH,
    REPO_ROOT / "tracks_with_features.jsonl",
    TRACKS_WITH_AVAILABILITY_PATH,
    # 4e's output, ranked above 5a's: reading the pre-4e file dropped identity
    # resolution (#98).
    REPO_ROOT / "tracks_resolved.jsonl",
    REPO_ROOT / "tracks_with_isrcs.jsonl",
    TRACKS_WITH_METADATA_PATH,
    TRACKS_WITH_AUDIO_PATH,
    TRACKS_WITH_APPLE_PATH,
    TRACKS_SKELETON_PATH,
]

# Field present ⇒ these sources contributed.
_SOURCE_TRIGGERS: dict[str, list[str]] = {
    "lastfm_tags": ["lastfm_tags"],
    "musicbrainz_id": ["musicbrainz"],
    "discogs_styles": ["discogs"],     # populated in Phase 4b
    "itunes_persistent_id": ["itunes_xml"],
    "apple_music_checked_at": ["itunes_search"],
    "mood_source": ["mood_classifier"],
}

# Phase 4d's genre_backfill.source → its enrichment_sources marker. A row whose
# source is None was examined and yielded nothing, so it earns no marker.
_GENRE_BACKFILL_SOURCES: dict[str, str] = {
    "lastfm_artist": "lastfm_artist_tags",
    "musicbrainz_artist": "musicbrainz_artist",
    "artist_propagation": "artist_propagation",
}


def _pick_input(explicit: Path | None) -> Path:
    if explicit is not None:
        if not explicit.exists():
            raise FileNotFoundError(explicit)
        return explicit
    for p in _INPUT_PRIORITY:
        if p.exists():
            return p
    raise FileNotFoundError(
        f"No intermediate JSONL found. Expected one of: "
        f"{', '.join(p.name for p in _INPUT_PRIORITY)}"
    )


def _load_jsonl(path: Path) -> list[dict]:
    return read_jsonl(path)


def _candidate_keys(row: dict, context: str) -> list[tuple[str, str]]:
    """Identity candidates for the merge, strongest first.

    Neither key alone is sufficient — both move for reasons unrelated to the
    track changing:

    - The **name pair** moves whenever normalization improves. #27's feat-credit
      work rewrote it on 183 rows; on names alone the merge saw 183 brand-new
      tracks and dropped human-edited fields that exist only in tracks.jsonl.
    - The **canonical id** moves as the identity chain promotes a row: 5a
      resolving an ISRC re-keys it ``norm:…`` → ``isrc:…``.

    Measured on this library, each alone matched fewer rows than the two
    together. An existing row is claimed at most once, so a promoted id cannot
    pull two source rows onto the same track.
    """
    keys: list[tuple[str, str]] = []

    canonical = row.get("canonical_track_id") or compute_canonical_track_id(row)
    if canonical:
        keys.append(("id", canonical))

    artist = row.get("artist_normalized")
    track = row.get("track_normalized")
    if not artist or not track:
        raise ValueError(
            f"{context} missing artist_normalized or track_normalized"
        )
    keys.append(("name", f"{artist}|{track}"))
    return keys


def _track_key(row: dict, context: str) -> str:
    """The row's own primary key — used to detect duplicates within one file."""
    return _candidate_keys(row, context)[-1][1]


def _index_by_key(rows: list[dict]) -> dict[tuple[str, str], dict]:
    """Index existing rows under every candidate key they answer to."""
    index: dict[tuple[str, str], dict] = {}
    seen_primary: set[str] = set()
    for i, row in enumerate(rows, start=1):
        candidates = _candidate_keys(row, f"existing row {i}")
        primary = candidates[-1][1]
        if primary in seen_primary:
            raise ValueError(f"duplicate existing track key {primary!r}")
        seen_primary.add(primary)
        for candidate in candidates:
            # First row wins an ambiguous key; the loser is still reachable by
            # its other candidate.
            index.setdefault(candidate, row)
    return index


def _find_existing(
    row: dict,
    index: dict[tuple[str, str], dict],
    claimed: set[int],
    context: str,
) -> dict | None:
    """Strongest unclaimed match for a source row, or None if it is new."""
    for candidate in _candidate_keys(row, context):
        existing = index.get(candidate)
        if existing is not None and id(existing) not in claimed:
            claimed.add(id(existing))
            return existing
    return None


def _find_absorbed(row: dict, index: dict[tuple[str, str], dict], claimed: set[int]) -> list[dict]:
    """Existing rows that 4e folded into ``row``, claimed so nothing else takes them.

    4e records every name it merged as an ``identity_aliases`` pair. Matching
    on the canonical id and the row's own name finds at most one existing row,
    so when two existing rows became one, the other was never claimed: with no
    new tracks the row count fell and TrackShrinkError refused the run outright,
    and with one new track the count balanced and the absorbed row's curation
    vanished silently (#100).
    """
    absorbed: list[dict] = []
    for alias in row.get("identity_aliases") or []:
        if not isinstance(alias, (list, tuple)) or len(alias) != 2:
            continue
        existing = index.get(("name", f"{alias[0]}|{alias[1]}"))
        if existing is not None and id(existing) not in claimed:
            claimed.add(id(existing))
            absorbed.append(existing)
    return absorbed


def _carries_curation(row: dict) -> bool:
    """Owner judgement that exists only in tracks.jsonl and can't be regenerated."""
    if any(row.get(f) is not None for f in HUMAN_EDITED_FIELDS):
        return True
    return MOOD_SOURCE_RANK.get(row.get("mood_source"), 0) >= MOOD_CURATED_MIN_RANK


def _fold_absorbed(existing: dict | None, absorbed: list[dict]) -> dict | None:
    """One existing row standing for the matched row plus everything 4e absorbed.

    The matched row stays the base; each absorbed row contributes a hand-edited
    field the base lacks, and its mood bundle when that outranks the base's
    under MOOD_SOURCE_RANK — the same rule _merge_with_existing applies, so a
    manual label on the absorbed row is not lost to a centroid guess on the
    survivor.
    """
    if not absorbed:
        return existing
    base = dict(existing if existing is not None else absorbed[0])
    others = absorbed if existing is not None else absorbed[1:]
    for other in others:
        for field in HUMAN_EDITED_FIELDS:
            if base.get(field) is None and other.get(field) is not None:
                base[field] = other[field]
        if (MOOD_SOURCE_RANK.get(other.get("mood_source"), 0)
                > MOOD_SOURCE_RANK.get(base.get("mood_source"), 0)):
            for field in _MOOD_BUNDLE_FIELDS:
                base[field] = other.get(field)
    return base


def _enrichment_sources(row: dict) -> list[str]:
    """Determine which enrichment sources contributed to this row."""
    sources: list[str] = []
    for trigger, src_list in _SOURCE_TRIGGERS.items():
        value = row.get(trigger)
        if value:
            for src in src_list:
                if src not in sources:
                    sources.append(src)

    # audio_features, isrc and artwork carry their own provenance, so read the
    # actual source rather than mapping from a fixed trigger.
    af = row.get("audio_features")
    if isinstance(af, dict) and af.get("source") and af["source"] not in sources:
        sources.append(af["source"])
    for own_source in (row.get("isrc_source"), row.get("artwork_source")):
        if own_source and own_source not in sources:
            sources.append(own_source)

    # Phase 4d's two routes are distinct provenance: an artist-level genre from
    # Last.fm's folksonomy is weaker evidence than one from MusicBrainz. Read the
    # recorded source rather than inferring from the raw-tag fields, which are
    # written even when the row recovered nothing.
    backfill = row.get("genre_backfill")
    if isinstance(backfill, dict):
        marker = _GENRE_BACKFILL_SOURCES.get(backfill.get("source"))
        if marker and marker not in sources:
            sources.append(marker)

    return sources


# Fill a gap, never overwrite. These feed compute_canonical_track_id() and 4e's
# clustering, so churn reshuffles which rows merge between runs. A scrobble-derived
# MBID may fill a blank but must not displace a dedicated lookup's answer.
_FILL_ONLY_FIELDS: frozenset[str] = frozenset({"musicbrainz_id", "artist_mbid", "isrc"})

# Phase 6 writes all of these on every row it touches, so they move as one
# bundle never mixed across sources — per-tag provenance (#179) included. An
# explicit null means "no value", not "this file lacked the field": a verdict.
_MOOD_TAG_PROVENANCE_FIELDS = ("mood_tag_sources", "mood_tag_removed")
_MOOD_BUNDLE_FIELDS: tuple[str, ...] = (
    "mood_tags", "mood_source", "mood_confidence", "mood_distance",
    *_MOOD_TAG_PROVENANCE_FIELDS,
)
_AUTHORITATIVE_NULL_FIELDS: frozenset[str] = frozenset(_MOOD_BUNDLE_FIELDS)


def _merge_with_existing(new: dict, existing: dict | None) -> dict:
    """Merge a freshly enriched row into the existing tracks.jsonl row.

    Priority: (1) human-edited fields, (2) higher-ranked mood source per
    MOOD_SOURCE_RANK, then (3) new wins unless it is None/empty — which keeps
    enrichment a later phase simply didn't carry forward.
    """
    if existing is None:
        return new

    # Layer new over existing, but only where new carries a non-empty value.
    merged: dict = dict(existing)
    for key, new_value in new.items():
        if new_value is None:
            # A null mood from Phase 6 is a verdict, not a gap — the classifier
            # declined to guess, and that blank must survive. Rule 3 is for fields
            # an intermediate didn't carry, which arrive as an *absent* key.
            if key in _AUTHORITATIVE_NULL_FIELDS:
                merged[key] = None
            continue
        if (isinstance(new_value, (list, dict)) and len(new_value) == 0
                and key not in _AUTHORITATIVE_NULL_FIELDS):
            # Outside mood verdicts, an empty container never clears a populated one.
            if merged.get(key):
                continue
        if key in _FILL_ONLY_FIELDS and merged.get(key):
            continue
        merged[key] = new_value

    # Human-edited fields always win over anything regenerated.
    for field in HUMAN_EDITED_FIELDS:
        if existing.get(field) is not None:
            merged[field] = existing[field]

    # Mood is one provenance bundle — the row-level fields and per-tag
    # provenance must describe the winning tags, never mix across sources.
    # MOOD_SOURCE_RANK (pipeline/config.py) is the single trust order both this
    # module and resolve_identity consult; a tie favors the fresh row, matching
    # the "new wins by default" rule the loop above already applies.
    #
    # Only arbitrate when the new row actually carries the bundle. An
    # intermediate that never went through Phase 6 omits these keys entirely,
    # and that absence is not a claim about mood.
    if not _AUTHORITATIVE_NULL_FIELDS.isdisjoint(new):
        existing_source = existing.get("mood_source")
        new_source = new.get("mood_source")
        if new_source is None:
            # Phase 6 declined to label this row. That verdict outranks a stale
            # machine guess, so it stands — but ranking alone would let *any*
            # ranked existing source beat rank-0 None and resurrect exactly the
            # guess the classifier just withdrew. Only a curated label survives
            # a decline.
            existing_wins = (
                MOOD_SOURCE_RANK.get(existing_source, 0) >= MOOD_CURATED_MIN_RANK
            )
        else:
            existing_wins = (
                MOOD_SOURCE_RANK.get(existing_source, 0)
                > MOOD_SOURCE_RANK.get(new_source, 0)
            )
        if existing_wins:
            for field in _MOOD_BUNDLE_FIELDS:
                merged[field] = existing.get(field)
        else:
            # The winning tags' provenance, even when new omits it: an absent key
            # would otherwise keep existing's map, describing tags it no longer has.
            # Phase 6 re-emits a recovered owner label with its provenance intact.
            for field in _MOOD_TAG_PROVENANCE_FIELDS:
                merged[field] = new.get(field)

    # playlists is derived from taste_profile.md by Phase 7, not hand-edited, so the
    # latest output always wins — preserving it strands tracks in sections the
    # markdown no longer has. curation_state is the hand-edited half (HUMAN_EDITED_FIELDS).
    #
    # Only when the source row went through Phase 7 at all. Phase 7 is optional
    # (it needs taste_profile.md), so a run that skips it merges tracks_with_moods
    # — where the key is simply absent, saying nothing about curation. Reading the
    # absence as "no playlists" wiped every grouping label out of tracks.jsonl,
    # the same absent-vs-null distinction the mood bundle above turns on.
    if "playlists" in new:
        merged["playlists"] = list(new.get("playlists") or [])

    return merged


class TrackShrinkError(RuntimeError):
    """Phase 8 was asked to write fewer rows than tracks.jsonl already holds.

    The merge loop walks the *source* rows only, so an existing row with no
    counterpart is simply not carried forward. That is fine when the source is
    a full run, and destructive when it is not: ``enrich_metadata(limit=100)``
    followed by ``update_tracks()`` rewrote the canonical file with 100 rows
    and took every other row's ``curation_state``, ``mood_source: "audit"`` and
    hand-edited fields with it.

    Invariant 3 already refuses this for scrobbles.jsonl (``ScrobbleShrinkError``);
    tracks.jsonl carries the human judgement, so it has more to lose, not less.
    """


def update(
    input_path: Path | None = None,
    output_path: Path = TRACKS_PATH,
    run_log_path: Path | None = None,
    *,
    allow_shrink: bool = False,
    genre_labels_path: Path | None = None,
) -> dict[str, int]:
    """Merge intermediate → tracks.jsonl. Returns stats dict.

    Raises ``TrackShrinkError`` if the merge would leave fewer rows than
    ``output_path`` already holds, unless ``allow_shrink`` is set.
    """
    configure_logging(run_log_path)
    log.info("=== Phase 8: final merge → tracks.jsonl ===")

    chosen = _pick_input(input_path)
    log.info("Source: %s", chosen)
    log.info("Output: %s", output_path)

    new_rows = _load_jsonl(chosen)
    log.info("Loaded %d source rows", len(new_rows))

    existing_index: dict[tuple[str, str], dict] = {}
    existing_count = 0
    existing_rows: list[dict] = []
    if output_path.exists():
        existing_rows = _load_jsonl(output_path)
        existing_count = len(existing_rows)
        existing_index = _index_by_key(existing_rows)
        log.info("Existing tracks.jsonl has %d rows — merging", existing_count)

    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    merged_rows: list[dict] = []
    new_count = 0
    updated_count = 0

    seen_new: set[str] = set()
    claimed: set[int] = set()
    matched: list[tuple[dict, dict | None]] = []
    for i, row in enumerate(new_rows, start=1):
        context = f"source row {i}"
        key = _track_key(row, context)
        if key in seen_new:
            raise ValueError(f"duplicate source track key {key!r}")
        seen_new.add(key)
        matched.append((row, _find_existing(row, existing_index, claimed, context)))

    # Absorbed rows are claimed only after every source row has had its direct
    # match: an alias must never steal a row that is still a track in its own
    # right this run.
    absorbed_count = 0
    genre_labels = load_labels(genre_labels_path)
    for row, existing in matched:
        absorbed = _find_absorbed(row, existing_index, claimed)
        absorbed_count += len(absorbed)
        existing = _fold_absorbed(existing, absorbed)
        merged = _merge_with_existing(row, existing)
        merged = fill_defaults(merged)
        apply_genre_label(merged, derived_genres(row, existing), genre_labels)
        merged["enrichment_sources"] = _enrichment_sources(merged)
        # Stamp enriched_at only when the row actually changed, so a no-op regen
        # crossing midnight UTC doesn't churn every line of tracks.jsonl.
        prev_stamp = existing.get("enriched_at") if existing else None
        if existing is not None and {**merged, "enriched_at": prev_stamp} == existing:
            merged["enriched_at"] = prev_stamp
        else:
            merged["enriched_at"] = today
        merged_rows.append(merged)
        if existing is None:
            new_count += 1
        else:
            updated_count += 1

    merged_rows.sort(key=lambda r: (r["artist_normalized"], r["track_normalized"]))

    if absorbed_count:
        log.info("Folded %d existing rows that 4e merged into another track", absorbed_count)

    # The count check alone can be balanced by an unrelated new track, so it
    # missed exactly the case that loses data. Check curation directly too.
    dropped_curated = [
        r for r in existing_rows if id(r) not in claimed and _carries_curation(r)
    ]
    if dropped_curated and not allow_shrink:
        names = ", ".join(f"{r.get('artist')} — {r.get('track')}" for r in dropped_curated[:5])
        raise TrackShrinkError(
            f"Refusing to write {output_path}: {len(dropped_curated)} existing "
            f"row(s) carrying curation (curation_state or a curated mood) have no "
            f"counterpart in {chosen.name}, e.g. {names}. Re-run the pipeline "
            f"without a limit, or pass allow_shrink=True (CLI: --allow-shrink) "
            f"if dropping them is deliberate."
        )

    # Rows 4e absorbed are accounted for, not lost.
    if len(merged_rows) < existing_count - absorbed_count and not allow_shrink:
        raise TrackShrinkError(
            f"Refusing to write {len(merged_rows)} tracks over the "
            f"{existing_count} already in {output_path} — that would drop "
            f"{existing_count - absorbed_count - len(merged_rows)} rows and every curated field "
            f"on them. This usually means the source intermediate ({chosen.name}) "
            f"is a partial run (a phase called with limit=...). Re-run the "
            f"pipeline without a limit, or pass allow_shrink=True (CLI: "
            f"--allow-shrink) if you really do mean to shrink the library."
        )

    validation = validate_dataset(merged_rows)
    if validation["invalid_count"] > 0:
        log.error("Validation failed: %d invalid rows", validation["invalid_count"])
        for idx, errs in list(validation["errors_by_row"].items())[:5]:
            log.error("  row %d: %s", idx, "; ".join(errs))
        raise ValueError(
            f"{validation['invalid_count']} invalid rows — refusing to write tracks.jsonl"
        )

    write_jsonl(merged_rows, output_path)

    log.info(
        "Phase 8 done: %d total (%d new, %d updated) → %s",
        len(merged_rows), new_count, updated_count, output_path,
    )
    return {
        "total": len(merged_rows),
        "new": new_count,
        "updated": updated_count,
        "absorbed": absorbed_count,
    }


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser(description="Phase 8: merge the deepest intermediate into tracks.jsonl.")
    p.add_argument("--input", type=Path, default=None, help="Source intermediate (default: deepest existing).")
    p.add_argument("--allow-shrink", action="store_true",
                   help="Permit a write that drops existing rows or their curation.")
    args = p.parse_args()
    update(input_path=args.input, allow_shrink=args.allow_shrink)
    sys.exit(0)
