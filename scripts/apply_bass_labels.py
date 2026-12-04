"""Apply owner-reviewed Heavy Bass labels to tracks.jsonl (durable overlay).

Heavy Bass can never come from the centroid: the 9 audio features carry no bass
descriptor, so evaluate_moods.derive_allowlist withholds it. This layers the
owner's verdicts (docs/mood_centroid_decisions.md) back on. Keeps add Heavy
Bass, removes strip it, and both preserve co-moods. The manual source and
high confidence make those judgments durable across pipeline runs.

Run it LAST, after Phase 8, so the idempotent overlay sits on fresh pipeline output.

    python scripts/apply_bass_labels.py            # dry-run diff
    python scripts/apply_bass_labels.py --apply    # write tracks.jsonl
"""

from __future__ import annotations

import argparse
import csv
import sys
from collections import Counter
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT))

from pipeline.config import TRACKS_PATH, get_logger  # noqa: E402
from pipeline.normalize import normalize_artist, normalize_track  # noqa: E402
from pipeline.schema import (  # noqa: E402
    fill_defaults,
    read_jsonl,
    validate_dataset,
    write_jsonl,
)

log = get_logger(__name__)

BASS_MOOD = "Heavy Bass"
DEFAULT_DECISIONS = REPO_ROOT / "docs" / "bass_review_2026-06-05.csv"


def load_decisions(path: Path) -> dict[tuple[str, str], str]:
    decisions: dict[tuple[str, str], str] = {}
    with open(path, newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            decision = (row.get("decision") or "").strip().lower()
            if decision in {"keep", "remove", "maybe"}:
                decisions[row["artist"], row["track"]] = decision
    return decisions


def apply_bass_keeps(
    tracks: list[dict], keeps: set[tuple[str, str]]
) -> tuple[list[dict], dict]:
    """Apply a keep-only review."""
    return apply_bass_decisions(tracks, dict.fromkeys(keeps, "keep"))


def apply_bass_decisions(
    tracks: list[dict], decisions: dict[tuple[str, str], str]
) -> tuple[list[dict], dict]:
    """Apply owner decisions in place and return the rows and match statistics."""
    stats = {
        "keeps_total": sum(decision == "keep" for decision in decisions.values()),
        "removes_total": sum(decision == "remove" for decision in decisions.values()),
        "matched": 0,
        "remove_matched": 0,
        "exact_matched": 0,
        "normalized_matched": 0,
        "added": 0,
        "removed": 0,
        "already_had": 0,
        "promoted": 0,
    }
    exact_index = {(t.get("artist"), t.get("track")): t for t in tracks}
    normalized_index = {
        (t.get("artist_normalized"), t.get("track_normalized")): t for t in tracks
    }
    matches: dict[int, tuple[dict, str]] = {}
    for key, decision in decisions.items():
        if decision not in {"keep", "remove"}:
            continue
        row = exact_index.get(key)
        if row is None:
            artist, track = key
            normalized_key = (normalize_artist(artist), normalize_track(track))
            row = normalized_index.get(normalized_key) if all(normalized_key) else None
            # A display-name verdict is more specific than a lossy normalized key.
            if row is None or (row.get("artist"), row.get("track")) in decisions:
                continue
            stats["normalized_matched"] += 1
        else:
            stats["exact_matched"] += 1
        stats["matched" if decision == "keep" else "remove_matched"] += 1
        matches.setdefault(id(row), (row, decision))

    for row, decision in matches.values():
        tags = list(row.get("mood_tags") or [])
        if decision == "remove" and BASS_MOOD not in tags:
            continue
        original_source = row.get("mood_source") or "unknown"
        sources = row.get("mood_tag_sources") or {}
        tag_sources = {tag: sources.get(tag, original_source) for tag in tags}
        removed_tags = list(row.get("mood_tag_removed") or [])
        if decision == "remove":
            tags = [tag for tag in tags if tag != BASS_MOOD]
            del tag_sources[BASS_MOOD]
            if BASS_MOOD not in removed_tags:
                removed_tags.append(BASS_MOOD)
            row["mood_tag_removed"] = removed_tags
            stats["removed"] += 1
        else:
            if BASS_MOOD in tags:
                stats["already_had"] += 1
            else:
                tags.append(BASS_MOOD)
                tag_sources[BASS_MOOD] = "manual"
                stats["added"] += 1
            if BASS_MOOD in removed_tags:
                row["mood_tag_removed"] = [tag for tag in removed_tags if tag != BASS_MOOD] or None
        row["mood_tags"] = tags
        row["mood_tag_sources"] = tag_sources
        if row.get("mood_source") != "manual":
            row["mood_source"] = "manual"
            stats["promoted"] += 1
        row["mood_confidence"] = "high"
    return tracks, stats


def _bass_census(tracks: list[dict]) -> int:
    return sum(1 for t in tracks if BASS_MOOD in (t.get("mood_tags") or []))


def _source_census(tracks: list[dict]) -> Counter:
    return Counter(t.get("mood_source") or "(none)" for t in tracks)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--tracks", type=Path, default=TRACKS_PATH)
    ap.add_argument("--decisions", type=Path, default=DEFAULT_DECISIONS)
    ap.add_argument("--apply", action="store_true",
                    help="write changes to tracks.jsonl (default: dry-run)")
    args = ap.parse_args(argv)

    rows = read_jsonl(args.tracks)
    if not rows:
        print(f"No tracks found at {args.tracks}", file=sys.stderr)
        return 1
    if not args.decisions.exists():
        print(f"Decisions CSV not found: {args.decisions}", file=sys.stderr)
        return 1

    decisions = load_decisions(args.decisions)
    before_bass = _bass_census(rows)
    before_src = _source_census(rows)

    cleaned, stats = apply_bass_decisions(rows, decisions)
    cleaned = [fill_defaults(r) for r in cleaned]
    cleaned.sort(key=lambda r: (r["artist_normalized"], r["track_normalized"]))

    validation = validate_dataset(cleaned)
    if validation["invalid_count"] > 0:
        log.error("Validation failed: %d invalid rows — refusing to write",
                  validation["invalid_count"])
        for idx, errs in list(validation["errors_by_row"].items())[:5]:
            log.error("  row %d: %s", idx, "; ".join(errs))
        return 1

    after_bass = _bass_census(cleaned)
    after_src = _source_census(cleaned)

    print("=" * 60)
    print(" APPLY HEAVY BASS LABELS")
    print("=" * 60)
    print(f"  keep decisions        : {stats['keeps_total']}")
    print(f"  keep decisions matched: {stats['matched']}")
    print(f"  remove decisions       : {stats['removes_total']}")
    print(f"  remove decisions matched: {stats['remove_matched']}")
    print(f"  exact matches          : {stats['exact_matched']}")
    print(f"  normalized matches     : {stats['normalized_matched']}")
    print(f"  Heavy Bass added       : {stats['added']}")
    print(f"  Heavy Bass removed     : {stats['removed']}")
    print(f"  already had Heavy Bass : {stats['already_had']}")
    print(f"  rows promoted to manual: {stats['promoted']}")
    print()
    print(f"  Heavy Bass total : {before_bass} -> {after_bass}")
    print("  mood_source census (before -> after):")
    for src in sorted(set(before_src) | set(after_src),
                      key=lambda s: -before_src.get(s, 0)):
        print(f"    {src:12s} {before_src.get(src, 0):>5d} -> {after_src.get(src, 0):>5d}")
    print()

    if stats["matched"] != stats["keeps_total"]:
        log.warning("%d keep decisions did not match a track",
                    stats["keeps_total"] - stats["matched"])
    if stats["remove_matched"] != stats["removes_total"]:
        log.warning("%d remove decisions did not match a track",
                    stats["removes_total"] - stats["remove_matched"])

    if args.apply:
        n = write_jsonl(cleaned, args.tracks)
        print(f"  WROTE {n} rows -> {args.tracks}")
    else:
        print("  DRY RUN — pass --apply to write changes.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
