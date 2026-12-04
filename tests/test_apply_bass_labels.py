"""Tests for scripts/apply_bass_labels (owner Heavy Bass overlay)."""

from __future__ import annotations

import sys
from copy import deepcopy
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT))
sys.path.insert(0, str(REPO_ROOT / "scripts"))

from apply_bass_labels import BASS_MOOD, apply_bass_decisions, apply_bass_keeps, main  # noqa: E402
from pipeline.schema import fill_defaults, read_jsonl, validate_dataset, write_jsonl  # noqa: E402


def _row(artist: str, track: str, *, mood_tags, mood_source) -> dict:
    return fill_defaults({
        "artist": artist, "track": track,
        "artist_normalized": artist.lower(), "track_normalized": track.lower(),
        "mood_tags": mood_tags,
        "mood_source": mood_source,
        "mood_confidence": "medium" if mood_source == "centroid" else "high",
    })


def test_adds_heavy_bass_and_keeps_co_moods() -> None:
    rows = [_row("A", "x", mood_tags=["Love", "Happy"], mood_source="centroid")]
    cleaned, stats = apply_bass_keeps(rows, {("A", "x")})
    assert cleaned[0]["mood_tags"] == ["Love", "Happy", BASS_MOOD]
    assert cleaned[0]["mood_source"] == "manual"
    assert cleaned[0]["mood_confidence"] == "high"
    assert cleaned[0]["mood_tag_sources"] == {
        "Love": "centroid", "Happy": "centroid", BASS_MOOD: "manual",
    }
    assert stats["added"] == 1 and stats["promoted"] == 1


def test_non_keep_rows_untouched() -> None:
    rows = [_row("A", "x", mood_tags=["Dance"], mood_source="centroid")]
    cleaned, stats = apply_bass_keeps(rows, set())
    assert cleaned[0]["mood_tags"] == ["Dance"]
    assert cleaned[0]["mood_source"] == "centroid"
    assert stats["matched"] == 0


def test_empty_row_gets_heavy_bass() -> None:
    rows = [_row("A", "x", mood_tags=None, mood_source=None)]
    cleaned, _ = apply_bass_keeps(rows, {("A", "x")})
    assert cleaned[0]["mood_tags"] == [BASS_MOOD]
    assert cleaned[0]["mood_source"] == "manual"


def test_idempotent() -> None:
    rows = [
        _row("A", "x", mood_tags=["Dance"], mood_source="centroid"),
        _row("B", "y", mood_tags=[BASS_MOOD], mood_source="claude_batch"),
    ]
    decisions = {("A", "x"): "keep", ("B", "y"): "remove"}
    once, _ = apply_bass_decisions(rows, decisions)
    snapshot = deepcopy(once)
    twice, stats2 = apply_bass_decisions(once, decisions)
    assert twice == snapshot
    assert twice[1]["mood_tags"] == []
    assert twice[1]["mood_tag_sources"] == {}
    assert stats2["added"] == 0 and stats2["already_had"] == 1
    assert stats2["removed"] == 0 and stats2["remove_matched"] == 1
    assert stats2["promoted"] == 0  # already manual


def test_no_duplicate_when_already_heavy_bass() -> None:
    rows = [_row("A", "x", mood_tags=["Heavy Bass", "Dance"], mood_source="claude_batch")]
    cleaned, stats = apply_bass_keeps(rows, {("A", "x")})
    assert cleaned[0]["mood_tags"].count(BASS_MOOD) == 1
    assert cleaned[0]["mood_tag_sources"][BASS_MOOD] == "claude_batch"
    assert stats["already_had"] == 1


def test_remove_strips_heavy_bass_and_preserves_co_mood_sources() -> None:
    row = _row("A", "x", mood_tags=[BASS_MOOD, "Dance", "Moody"], mood_source="centroid")
    row["mood_tag_sources"] = {"Dance": "audit", BASS_MOOD: "claude_batch"}

    [cleaned], stats = apply_bass_decisions([row], {("A", "x"): "remove"})

    assert cleaned["mood_tags"] == ["Dance", "Moody"]
    assert cleaned["mood_source"] == "manual"
    assert cleaned["mood_confidence"] == "high"
    assert cleaned["mood_tag_sources"] == {"Dance": "audit", "Moody": "centroid"}
    assert cleaned["mood_tag_removed"] == [BASS_MOOD]
    assert stats["removed"] == stats["remove_matched"] == stats["promoted"] == 1


def test_remove_without_heavy_bass_leaves_no_removal_record() -> None:
    row = _row("A", "x", mood_tags=["Dance"], mood_source="centroid")
    snapshot = deepcopy(row)
    [cleaned], stats = apply_bass_decisions([row], {("A", "x"): "remove"})
    assert cleaned == snapshot
    assert stats["remove_matched"] == 1 and stats["removed"] == 0


def test_cli_matches_normalized_keys_and_leaves_maybe_alone(tmp_path, capsys) -> None:
    tracks_path = tmp_path / "tracks.jsonl"
    decisions_path = tmp_path / "review.csv"
    maybe = _row("A", "x", mood_tags=[BASS_MOOD], mood_source="claude_batch")
    remove = _row("Kali Uchis", "Dead to Me", mood_tags=[BASS_MOOD], mood_source="claude_batch")
    write_jsonl([maybe, remove], tracks_path)
    decisions_path.write_text(
        "artist,track,decision\nA,x,maybe\nThe Káli Uchis,Dead-to-Me,remove\n",
        encoding="utf-8",
    )

    assert main(["--tracks", str(tracks_path), "--decisions", str(decisions_path), "--apply"]) == 0

    unchanged, cleaned = read_jsonl(tracks_path)
    assert unchanged == maybe
    assert cleaned["mood_tag_removed"] == [BASS_MOOD]
    assert cleaned["mood_tags"] == []
    output = capsys.readouterr().out
    assert "exact matches          : 0" in output
    assert "normalized matches     : 1" in output
    assert "remove decisions matched: 1" in output


def test_output_passes_schema_validation() -> None:
    rows = [
        _row("A", "x", mood_tags=["Love", "Happy"], mood_source="centroid"),
        _row("B", "y", mood_tags=None, mood_source=None),
        _row("C", "z", mood_tags=["Dance"], mood_source="audit"),
    ]
    cleaned, _ = apply_bass_keeps(rows, {("A", "x"), ("B", "y")})
    cleaned = [fill_defaults(r) for r in cleaned]
    assert validate_dataset(cleaned)["invalid_count"] == 0
